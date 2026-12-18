"""Unified equal message channel & always-on background Agent dispatcher.

All senders — user, another Agent (`say` / `ask`), and scheduled tasks (`cron`) —
are equal citizens routed through the same per-agent serial queue into that
Agent's single conversational session in ``SessionDB``.

Because the desktop backend (``plobi_cli.web_server``) runs for the full lifetime
of the app, hosting this dispatcher in-process (plus a lightweight authenticated
localhost TCP socket for out-of-process callers such as ACP/CLI) ensures an
Agent responds immediately even when its chat window is closed, without fragile
subprocess spawning.
"""

from __future__ import annotations

import concurrent.futures
import json
import logging
import os
import queue
import secrets
import socket
import socketserver
import threading
import time
import uuid
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path
from typing import Any, Callable, Optional

logger = logging.getLogger(__name__)

_DISPATCHER_FILE = "dispatcher.json"
_WAKE_DIRNAME = "channel-wake"
_HISTORY_LIMIT = 40
_DEFAULT_WAIT_TIMEOUT = 180.0
_IPC_CONNECT_TIMEOUT = 2.0


def _plobi_root() -> Path:
    try:
        from plobi_constants import get_plobi_home

        return get_plobi_home()
    except Exception:  # noqa: BLE001
        return Path.home() / ".plobi"


def dispatcher_info_path(root: Optional[Path] = None) -> Path:
    base = (root or _plobi_root()) / "plobi" / _WAKE_DIRNAME
    base.mkdir(parents=True, exist_ok=True)
    return base / _DISPATCHER_FILE


def _pid_alive(pid: int) -> bool:
    if pid <= 0:
        return False
    try:
        os.kill(pid, 0)
        return True
    except PermissionError:
        return True
    except OSError:
        return False


def resolve_agent_entry(agent_name: str):
    """Resolve an Agent roster entry by name or identity alias."""
    raw = (agent_name or "").strip()
    if not raw:
        return None, "未指定目标 Agent"
    try:
        from plobi.agents.identity_aliases import resolve_identity_alias

        raw = resolve_identity_alias(raw) or raw
    except Exception:  # noqa: BLE001
        pass
    try:
        from plobi.agents.registry import load_registry

        registry = load_registry()
    except Exception as exc:  # noqa: BLE001
        return None, f"无法读取 Agent 名册：{exc}"
    entry = registry.get(raw)
    if entry is None:
        lowered = raw.casefold()
        entry = next(
            (row for row in registry.agents.values() if row.name.casefold() == lowered),
            None,
        )
    if entry is None:
        return None, f"名册里没有叫「{raw}」的 Agent"
    if getattr(entry, "archived", False):
        return None, f"「{entry.name}」已归档"
    return entry, None


def ensure_conversational_session(db: Any, agent_name: str, session_id: str = "") -> str:
    """Return the Agent's single conversational session, creating one if absent."""
    sid = (session_id or "").strip()
    if sid:
        return sid
    existing = db.latest_conversational_session_for_agent(agent_name)
    if existing:
        return existing
    new_sid = "chan_" + uuid.uuid4().hex[:16]
    db.create_session(new_sid, source="agent_message", agent_id=agent_name)
    return new_sid


@dataclass
class DispatchRequest:
    agent_name: str
    content: str
    sender_kind: str = "user"  # "user" | "agent" | "cron"
    sender_name: str = "user"
    session_id: str = ""
    reply_to: str = ""
    extra_prompt: str = ""
    persist_user_message: bool = True
    asked_by: Optional[str] = None
    message_kind: Optional[str] = None
    source_tag: str = ""
    model_override: str = ""
    provider_override: str = ""
    wait: bool = False
    timeout: float = _DEFAULT_WAIT_TIMEOUT


@dataclass
class DispatchResult:
    ok: bool
    agent_name: str = ""
    session_id: str = ""
    user_message_id: str = ""
    assistant_message_id: str = ""
    reply: str = ""
    mode: str = "queued"  # "queued" | "completed" | "error"
    error: str = ""

    def to_dict(self) -> dict[str, Any]:
        return {
            "ok": self.ok,
            "agent_name": self.agent_name,
            "session_id": self.session_id,
            "user_message_id": self.user_message_id,
            "assistant_message_id": self.assistant_message_id,
            "reply": self.reply,
            "mode": self.mode,
            "error": self.error,
        }


def _default_asked_by(req: DispatchRequest) -> Optional[str]:
    if req.asked_by is not None:
        return req.asked_by
    if req.sender_kind == "cron":
        return req.sender_name if req.sender_name.startswith("cron") else f"cron:{req.sender_name}"
    if req.sender_kind == "agent":
        return req.sender_name or "agent"
    return None


def _default_message_kind(req: DispatchRequest) -> Optional[str]:
    if req.message_kind is not None:
        return req.message_kind
    if req.sender_kind in ("cron", "agent"):
        return req.sender_kind
    return None


def _format_persisted_user_message(req: DispatchRequest) -> str:
    stamp = datetime.now().replace(microsecond=0).isoformat()
    body = (req.content or "").strip()
    if req.sender_kind == "cron":
        label = (req.sender_name or "cron").removeprefix("cron:")
        return f"[定时任务 · {label} · {stamp}]\n{body}"
    if req.sender_kind == "agent":
        return f"[来自 {req.sender_name} · {stamp}]\n{body}"
    return body


def _load_runtime_for_agent(entry: Any, *, model_override: str = "", provider_override: str = "") -> dict[str, Any]:
    """Resolve model, provider, credentials, and config for an in-process turn."""
    import yaml
    from plobi_cli.env_loader import load_plobi_dotenv
    from plobi_cli.runtime_provider import resolve_runtime_provider
    from plobi_constants import config_path_for_home

    home = _plobi_root()
    try:
        load_plobi_dotenv(plobi_home=home)
    except Exception:  # noqa: BLE001
        pass

    cfg: dict[str, Any] = {}
    cfg_path = config_path_for_home(home)
    if cfg_path.exists():
        try:
            with cfg_path.open(encoding="utf-8") as handle:
                cfg = yaml.safe_load(handle) or {}
        except Exception:  # noqa: BLE001
            cfg = {}

    entry_provider = str(getattr(entry, "provider", "") or "").strip()
    entry_model = str(getattr(entry, "model", "") or "").strip()
    model = (model_override or entry_model or os.getenv("PLOBI_MODEL") or "").strip()
    if not model:
        model_cfg = cfg.get("model") or {}
        if isinstance(model_cfg, str):
            model = model_cfg.strip()
        elif isinstance(model_cfg, dict):
            model = str(model_cfg.get("default") or model_cfg.get("model") or "").strip()

    requested_provider = (provider_override or entry_provider or "").strip() or None
    runtime = resolve_runtime_provider(requested=requested_provider)
    if not model:
        model = str(runtime.get("model") or "").strip()
    if not model:
        raise RuntimeError(f"Agent「{entry.name}」未配置可用模型")

    return {
        "model": model,
        "runtime": runtime,
        "cfg": cfg,
    }


def _session_max_message_id(db: Any, session_id: str) -> int:
    try:
        rows = db.get_messages(session_id) or []
    except Exception:  # noqa: BLE001
        return 0
    best = 0
    for row in rows:
        try:
            val = int(row.get("id") or 0)
            if val > best:
                best = val
        except (TypeError, ValueError):
            pass
    return best


def _default_turn_runner(
    entry: Any,
    session_id: str,
    turn_prompt: str,
    req: DispatchRequest,
    db: Any,
) -> tuple[str, str]:
    """Execute one Agent turn in-process against ``session_id`` and return (reply, assistant_msg_id)."""
    from run_agent import AIAgent

    resolved = _load_runtime_for_agent(
        entry,
        model_override=req.model_override,
        provider_override=req.provider_override,
    )
    runtime = resolved["runtime"]
    cfg = resolved["cfg"]
    model = resolved["model"]

    # Build recent conversation history from the Agent's single conversational session.
    rows = db.get_messages(session_id) or []
    history = [
        {"role": row.get("role"), "content": row.get("content")}
        for row in rows[-_HISTORY_LIMIT:]
        if row.get("role") in ("user", "assistant") and row.get("content")
    ]
    # Avoid duplicating the message we are about to send as user_message if it's already the tail.
    if history and history[-1].get("role") == "user":
        tail = str(history[-1].get("content") or "").strip()
        if tail == (turn_prompt or "").strip():
            history = history[:-1]

    # Identity note so the Agent knows its exact roster identity & sender context.
    identity_note = (
        f"你是「{entry.name}」。这条消息通过统一消息通道送达你的对话窗口，"
        f"发送者类型={req.sender_kind}，发送者={req.sender_name}。"
    )
    enabled_toolsets = getattr(entry, "enabled_toolsets", None) or None
    disabled_toolsets = getattr(entry, "disabled_toolsets", None) or None

    before_max_id = _session_max_message_id(db, session_id)
    prev_wake = os.environ.get("PLOBI_WAKE")
    if req.sender_kind == "agent":
        os.environ["PLOBI_WAKE"] = "1"
    fallback_chain = None
    try:
        from plobi_cli.fallback_config import resolve_effective_fallback_chain

        fallback_chain = (
            resolve_effective_fallback_chain(
                cfg,
                primary_provider=str(runtime.get("provider") or ""),
                primary_model=str(model or ""),
                primary_base_url=str(runtime.get("base_url") or ""),
            )
            or None
        )
    except Exception:
        fallback_chain = None

    try:
        agent = AIAgent(
            model=model,
            api_key=runtime.get("api_key"),
            base_url=runtime.get("base_url"),
            provider=runtime.get("provider"),
            api_mode=runtime.get("api_mode"),
            acp_command=runtime.get("command"),
            acp_args=runtime.get("args"),
            max_iterations=int((cfg.get("agent") or {}).get("max_iterations") or 40),
            enabled_toolsets=enabled_toolsets,
            disabled_toolsets=disabled_toolsets,
            quiet_mode=True,
            load_soul_identity=True,
            ephemeral_system_prompt=identity_note,
            platform=req.sender_kind if req.sender_kind in ("cron", "agent") else "desktop",
            session_id=session_id,
            session_db=db,
            fallback_model=fallback_chain,
        )
        result = agent.run_conversation(
            turn_prompt,
            conversation_history=history or None,
        )
    finally:
        if req.sender_kind == "agent":
            if prev_wake is None:
                os.environ.pop("PLOBI_WAKE", None)
            else:
                os.environ["PLOBI_WAKE"] = prev_wake

    reply_text = ""
    if isinstance(result, dict):
        reply_text = str(result.get("final_response") or result.get("response") or "").strip()
    elif isinstance(result, str):
        reply_text = result.strip()

    # Check if AIAgent already persisted an assistant message into session_id.
    assistant_msg_id = ""
    try:
        after_rows = db.get_messages(session_id) or []
        for row in reversed(after_rows):
            try:
                rid = int(row.get("id") or 0)
            except (TypeError, ValueError):
                rid = 0
            if rid > before_max_id and row.get("role") == "assistant":
                assistant_msg_id = str(rid)
                if not reply_text and row.get("content"):
                    reply_text = str(row.get("content")).strip()
                break
    except Exception:  # noqa: BLE001
        pass

    if reply_text and not assistant_msg_id:
        assistant_msg_id = str(
            db.append_message(
                session_id,
                role="assistant",
                content=reply_text,
                asked_by=_default_asked_by(req),
                kind=_default_message_kind(req),
            )
        )

    return reply_text, assistant_msg_id


@dataclass
class _QueuedWork:
    req: DispatchRequest
    entry: Any
    session_id: str
    user_message_id: str
    future: concurrent.futures.Future = field(default_factory=concurrent.futures.Future)


class AgentDispatcher:
    """Always-on per-agent serial dispatcher for equal user / agent / cron messages."""

    def __init__(
        self,
        *,
        turn_runner: Optional[Callable[[Any, str, str, DispatchRequest, Any], tuple[str, str]]] = None,
        db_factory: Optional[Callable[[], Any]] = None,
        entry_resolver: Optional[Callable[[str], tuple[Any, Optional[str]]]] = None,
        root: Optional[Path] = None,
    ) -> None:
        self._turn_runner = turn_runner or _default_turn_runner
        self._db_factory = db_factory
        self._entry_resolver = entry_resolver or resolve_agent_entry
        self._root = root
        self._lock = threading.Lock()
        self._queues: dict[str, queue.Queue[_QueuedWork | None]] = {}
        self._workers: dict[str, threading.Thread] = {}
        self._stopped = False
        self._ipc_server: Optional[_DispatcherTCPServer] = None
        self._ipc_thread: Optional[threading.Thread] = None
        self._ipc_token: str = ""
        self._ipc_port: int = 0

    def _get_db(self) -> Any:
        if self._db_factory is not None:
            return self._db_factory()
        from plobi_state import SessionDB

        return SessionDB()

    def _ensure_worker(self, agent_key: str) -> queue.Queue[_QueuedWork | None]:
        with self._lock:
            q = self._queues.get(agent_key)
            if q is None:
                q = queue.Queue()
                self._queues[agent_key] = q
            worker = self._workers.get(agent_key)
            if worker is None or not worker.is_alive():
                worker = threading.Thread(
                    target=self._worker_loop,
                    args=(agent_key, q),
                    daemon=True,
                    name=f"agent-dispatch-{agent_key[:24]}",
                )
                self._workers[agent_key] = worker
                worker.start()
            return q

    def _worker_loop(self, agent_key: str, q: queue.Queue[_QueuedWork | None]) -> None:
        while not self._stopped:
            try:
                item = q.get(timeout=5.0)
            except queue.Empty:
                continue
            if item is None:
                q.task_done()
                return
            try:
                res = self._execute_item(item)
                if not item.future.done():
                    item.future.set_result(res)
            except Exception as exc:  # noqa: BLE001
                logger.exception("AgentDispatcher turn failed for %s", agent_key)
                if not item.future.done():
                    item.future.set_result(
                        DispatchResult(
                            ok=False,
                            agent_name=getattr(item.entry, "name", item.req.agent_name),
                            session_id=item.session_id,
                            user_message_id=item.user_message_id,
                            mode="error",
                            error=str(exc),
                        )
                    )
            finally:
                q.task_done()

    def _execute_item(self, item: _QueuedWork) -> DispatchResult:
        req = item.req
        entry = item.entry
        db = self._get_db()
        round_marker = None
        try:
            import plobi_round_lock as RL

            holder = f"dispatch:{req.sender_kind}:{req.sender_name}"
            # Wait briefly if another process holds the round lock so messages serialize cleanly.
            deadline = time.monotonic() + 30.0
            while True:
                round_marker = RL.acquire(entry.name, self._root or _plobi_root(), holder=holder)
                if round_marker is not None or time.monotonic() >= deadline:
                    break
                time.sleep(0.25)
        except Exception:  # noqa: BLE001
            round_marker = None

        try:
            turn_prompt = (req.extra_prompt or req.content or "").strip()
            reply_text, assistant_msg_id = self._turn_runner(
                entry, item.session_id, turn_prompt, req, db
            )
            return DispatchResult(
                ok=True,
                agent_name=entry.name,
                session_id=item.session_id,
                user_message_id=item.user_message_id,
                assistant_message_id=assistant_msg_id,
                reply=reply_text,
                mode="completed",
            )
        finally:
            if round_marker is not None:
                try:
                    import plobi_round_lock as RL

                    RL.release(round_marker)
                except Exception:  # noqa: BLE001
                    pass

    def dispatch(self, req: DispatchRequest) -> DispatchResult:
        """Persist (if requested) and enqueue an equal message to the target Agent."""
        if self._stopped:
            return DispatchResult(ok=False, error="调度器已停止", mode="error")

        entry, err = self._entry_resolver(req.agent_name)
        if entry is None:
            return DispatchResult(ok=False, error=err or "找不到目标 Agent", mode="error")

        db = self._get_db()
        session_id = ensure_conversational_session(db, entry.name, req.session_id)
        user_message_id = ""
        if req.persist_user_message and (req.content or "").strip():
            persisted_content = _format_persisted_user_message(req)
            user_message_id = str(
                db.append_message(
                    session_id,
                    role="user",
                    content=persisted_content,
                    asked_by=_default_asked_by(req),
                    kind=_default_message_kind(req),
                    reply_to=(req.reply_to or "").strip() or None,
                )
            )

        work = _QueuedWork(
            req=req,
            entry=entry,
            session_id=session_id,
            user_message_id=user_message_id,
        )
        agent_key = entry.name.strip().casefold()
        q = self._ensure_worker(agent_key)
        q.put(work)

        if not req.wait:
            return DispatchResult(
                ok=True,
                agent_name=entry.name,
                session_id=session_id,
                user_message_id=user_message_id,
                mode="queued",
            )

        try:
            return work.future.result(timeout=max(1.0, float(req.timeout or _DEFAULT_WAIT_TIMEOUT)))
        except concurrent.futures.TimeoutError:
            return DispatchResult(
                ok=False,
                agent_name=entry.name,
                session_id=session_id,
                user_message_id=user_message_id,
                mode="error",
                error=f"等待「{entry.name}」回复超时",
            )

    def start_ipc_server(self) -> int:
        """Start an authenticated localhost TCP server for out-of-process callers."""
        if self._ipc_server is not None:
            return self._ipc_port
        self._ipc_token = secrets.token_hex(24)
        server = _DispatcherTCPServer(("127.0.0.1", 0), _DispatcherTCPHandler, dispatcher=self)
        self._ipc_server = server
        self._ipc_port = int(server.server_address[1])
        self._ipc_thread = threading.Thread(
            target=server.serve_forever,
            kwargs={"poll_interval": 0.25},
            daemon=True,
            name="agent-dispatcher-ipc",
        )
        self._ipc_thread.start()
        info_path = dispatcher_info_path(self._root)
        try:
            info_path.write_text(
                json.dumps(
                    {
                        "pid": os.getpid(),
                        "host": "127.0.0.1",
                        "port": self._ipc_port,
                        "token": self._ipc_token,
                        "started_at": datetime.now().replace(microsecond=0).isoformat(),
                    },
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )
        except OSError:
            logger.warning("AgentDispatcher: failed to write %s", info_path, exc_info=True)
        logger.info("AgentDispatcher IPC listening on 127.0.0.1:%d", self._ipc_port)
        return self._ipc_port

    def stop(self) -> None:
        self._stopped = True
        if self._ipc_server is not None:
            try:
                self._ipc_server.shutdown()
                self._ipc_server.server_close()
            except Exception:  # noqa: BLE001
                pass
            self._ipc_server = None
        try:
            info_path = dispatcher_info_path(self._root)
            if info_path.exists():
                data = json.loads(info_path.read_text(encoding="utf-8") or "{}")
                if int(data.get("pid") or 0) == os.getpid():
                    info_path.unlink(missing_ok=True)
        except Exception:  # noqa: BLE001
            pass
        with self._lock:
            for q in self._queues.values():
                q.put(None)
            self._queues.clear()


class _DispatcherTCPServer(socketserver.ThreadingTCPServer):
    allow_reuse_address = True
    daemon_threads = True

    def __init__(self, server_address, handler_cls, *, dispatcher: AgentDispatcher):
        self.dispatcher = dispatcher
        super().__init__(server_address, handler_cls)


class _DispatcherTCPHandler(socketserver.StreamRequestHandler):
    def handle(self) -> None:
        dispatcher: AgentDispatcher = self.server.dispatcher  # type: ignore[attr-defined]
        reply: dict[str, Any] = {"ok": False, "error": "bad_request"}
        try:
            raw = self.rfile.readline(1024 * 1024)
            payload = json.loads(raw.decode("utf-8") or "{}")
            if not isinstance(payload, dict) or payload.get("token") != dispatcher._ipc_token:
                reply = {"ok": False, "error": "unauthorized"}
            else:
                req = DispatchRequest(
                    agent_name=str(payload.get("agent_name") or ""),
                    content=str(payload.get("content") or ""),
                    sender_kind=str(payload.get("sender_kind") or "agent"),
                    sender_name=str(payload.get("sender_name") or "agent"),
                    session_id=str(payload.get("session_id") or ""),
                    reply_to=str(payload.get("reply_to") or ""),
                    extra_prompt=str(payload.get("extra_prompt") or ""),
                    persist_user_message=bool(payload.get("persist_user_message", False)),
                    asked_by=payload.get("asked_by"),
                    message_kind=payload.get("message_kind"),
                    source_tag=str(payload.get("source_tag") or ""),
                    model_override=str(payload.get("model_override") or ""),
                    provider_override=str(payload.get("provider_override") or ""),
                    wait=bool(payload.get("wait", False)),
                    timeout=float(payload.get("timeout") or _DEFAULT_WAIT_TIMEOUT),
                )
                reply = dispatcher.dispatch(req).to_dict()
        except Exception as exc:  # noqa: BLE001
            logger.exception("AgentDispatcher IPC request failed")
            reply = {"ok": False, "error": str(exc)}
        try:
            self.wfile.write((json.dumps(reply, ensure_ascii=False) + "\n").encode("utf-8"))
            self.wfile.flush()
        except OSError:
            pass


_GLOBAL_LOCK = threading.Lock()
_GLOBAL_DISPATCHER: Optional[AgentDispatcher] = None


def get_running_dispatcher() -> Optional[AgentDispatcher]:
    with _GLOBAL_LOCK:
        if _GLOBAL_DISPATCHER is not None and not _GLOBAL_DISPATCHER._stopped:
            return _GLOBAL_DISPATCHER
        return None


def start_dispatcher_server(*, root: Optional[Path] = None) -> AgentDispatcher:
    global _GLOBAL_DISPATCHER
    with _GLOBAL_LOCK:
        if _GLOBAL_DISPATCHER is not None and not _GLOBAL_DISPATCHER._stopped:
            return _GLOBAL_DISPATCHER
        disp = AgentDispatcher(root=root)
        disp.start_ipc_server()
        _GLOBAL_DISPATCHER = disp
        return disp


def stop_dispatcher_server() -> None:
    global _GLOBAL_DISPATCHER
    with _GLOBAL_LOCK:
        disp = _GLOBAL_DISPATCHER
        _GLOBAL_DISPATCHER = None
    if disp is not None:
        disp.stop()


def dispatch_remote_or_local(
    req: DispatchRequest,
    *,
    root: Optional[Path] = None,
) -> tuple[bool, str, dict[str, Any]]:
    """Dispatch via in-process dispatcher if running, else via localhost IPC socket."""
    local = get_running_dispatcher()
    if local is not None:
        res = local.dispatch(req)
        if res.ok:
            return True, f"backend:{res.mode}", res.to_dict()
        return False, res.error or "dispatcher_error", res.to_dict()

    info_path = dispatcher_info_path(root)
    if not info_path.exists():
        return False, "no_dispatcher", {}
    try:
        info = json.loads(info_path.read_text(encoding="utf-8") or "{}")
    except (OSError, ValueError):
        return False, "bad_dispatcher_info", {}

    pid = int(info.get("pid") or 0)
    if pid and not _pid_alive(pid):
        try:
            info_path.unlink(missing_ok=True)
        except OSError:
            pass
        return False, "dispatcher_dead", {}

    host = str(info.get("host") or "127.0.0.1")
    port = int(info.get("port") or 0)
    token = str(info.get("token") or "")
    if port <= 0 or not token:
        return False, "bad_dispatcher_info", {}

    payload = {
        "token": token,
        "agent_name": req.agent_name,
        "content": req.content,
        "sender_kind": req.sender_kind,
        "sender_name": req.sender_name,
        "session_id": req.session_id,
        "reply_to": req.reply_to,
        "extra_prompt": req.extra_prompt,
        "persist_user_message": req.persist_user_message,
        "asked_by": req.asked_by,
        "message_kind": req.message_kind,
        "source_tag": req.source_tag,
        "model_override": req.model_override,
        "provider_override": req.provider_override,
        "wait": req.wait,
        "timeout": req.timeout,
    }
    read_timeout = (req.timeout + 5.0) if req.wait else 10.0
    try:
        with socket.create_connection((host, port), timeout=_IPC_CONNECT_TIMEOUT) as sock:
            sock.settimeout(read_timeout)
            sock.sendall((json.dumps(payload, ensure_ascii=False) + "\n").encode("utf-8"))
            chunks: list[bytes] = []
            while True:
                buf = sock.recv(65536)
                if not buf:
                    break
                chunks.append(buf)
                if b"\n" in buf:
                    break
        raw = b"".join(chunks).decode("utf-8", errors="replace").strip()
        data = json.loads(raw) if raw else {}
    except (OSError, ValueError) as exc:
        return False, f"dispatcher_ipc_error:{exc}", {}

    if data.get("ok"):
        return True, f"backend_ipc:{data.get('mode', 'queued')}", data
    return False, str(data.get("error") or "dispatcher_error"), data
