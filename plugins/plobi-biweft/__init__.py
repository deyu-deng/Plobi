"""`plobi-biweft` — Biweft 人机双向协同编辑官方插件。

职责：
1. 将 Biweft 引擎桥接为宿主 `plobi.files.coedit.CoEditProvider`（宿主零耦合 Biweft）；
2. 注册 `plobi-biweft:biweft-coedit` Skill，规范 Agent 协同修改行为；
3. 通过统一上下文注入口（`ctx.register_context_provider`）将当前工作区中最近的人类 GUI
   语义差异（`.biweft/last_diff.txt`）注入给 Agent，使 Agent 天然感知用户在外部软件中的修改。
"""

from __future__ import annotations

import logging
import os
import sys
from pathlib import Path
from typing import Any, Dict, List, Optional

from plobi.files.coedit import CoEditError, register_coedit_provider

logger = logging.getLogger(__name__)

_PLUGIN_KEY = "plobi-biweft"
_PLUGIN_DIR = Path(__file__).resolve().parent
_SKILL_PATH = _PLUGIN_DIR / "skills" / "biweft-coedit" / "SKILL.md"
_MAX_INJECTED_DIFF_CHARS = 3000
_MAX_INJECTED_FILES = 5


def _ensure_biweft_importable() -> bool:
    """Make sure the ``biweft`` package is importable.

    Checks already-installed package first, then optional ``BIWEFT_REPO_PATH``
    env var, then a sibling ``Biweft`` checkout next to the Plobi repo (local
    development layout).
    """
    try:
        import biweft  # noqa: F401
        return True
    except ImportError:
        pass

    candidates: List[Path] = []
    env_path = (os.environ.get("BIWEFT_REPO_PATH") or "").strip()
    if env_path:
        candidates.append(Path(env_path).expanduser())

    # Repo layout: .../Projects/Plobi/Plobi-Desktop/plugins/plobi-biweft -> .../Projects/Biweft
    repo_root = _PLUGIN_DIR.parent.parent
    candidates.extend(
        [
            repo_root.parent / "Biweft",
            repo_root.parent.parent / "Biweft",
        ]
    )

    for candidate in candidates:
        pkg_init = candidate / "biweft" / "__init__.py"
        if pkg_init.is_file():
            resolved = str(candidate.resolve())
            if resolved not in sys.path:
                sys.path.insert(0, resolved)
            try:
                import biweft  # noqa: F401
                return True
            except ImportError:
                continue
    return False


def _spec_path_for(file_path: Path) -> Path:
    """Return the sidecar ``.weft.json`` path for a target document."""
    return file_path.with_name(f"{file_path.name}.weft.json")


def _find_adapter_for(file_path: Path):
    """Resolve the matching Biweft adapter for *file_path*, or None."""
    if not _ensure_biweft_importable():
        return None
    import biweft.adapters  # noqa: F401 — triggers built-in adapter registration
    from biweft.core.adapter import get_registry

    ext = file_path.suffix.lower()
    if not ext:
        return None
    registry = get_registry()
    for adapter_cls in registry.list_adapters():
        exts = tuple(e.lower() for e in getattr(adapter_cls, "file_extensions", ()))
        if ext in exts:
            return registry.get(adapter_cls.name)
    return None


def _read_last_diff(spec_path: Path) -> str:
    if not _ensure_biweft_importable():
        return ""
    from biweft.core.history import biweft_state_dir

    diff_file = biweft_state_dir(spec_path) / "last_diff.txt"
    if not diff_file.is_file():
        return ""
    try:
        return diff_file.read_text(encoding="utf-8", errors="replace").strip()
    except OSError:
        return ""


def _serialize_history_entry(entry: Any) -> Dict[str, Any]:
    if isinstance(entry, dict):
        return {
            "id": str(entry.get("id", "")),
            "timestamp": str(entry.get("timestamp", "")),
            "actor": str(entry.get("actor", "")),
            "adapter": str(entry.get("adapter", "")),
            "summary": str(entry.get("summary", "")),
            "changes": list(entry.get("changes") or []),
        }
    return {
        "id": str(getattr(entry, "id", "")),
        "timestamp": str(getattr(entry, "timestamp", getattr(entry, "ts", ""))),
        "actor": str(getattr(entry, "actor", "")),
        "adapter": str(getattr(entry, "adapter", "")),
        "summary": str(getattr(entry, "summary", "")),
        "changes": list(getattr(entry, "changes", []) or []),
    }


class BiweftCoEditProvider:
    """Host ``CoEditProvider`` backed by Biweft."""

    name = "biweft"
    label = "Biweft 协同编辑"
    plugin_key = _PLUGIN_KEY

    def supports(self, file_path: Path) -> bool:
        return _find_adapter_for(file_path) is not None

    def status(self, file_path: Path) -> Dict[str, Any]:
        adapter = _find_adapter_for(file_path)
        if adapter is None:
            return {"supported": False, "initialized": False, "history": [], "last_diff": ""}

        spec_path = _spec_path_for(file_path)
        initialized = spec_path.is_file()
        history: List[Dict[str, Any]] = []
        last_diff = ""
        pending_human_edits = False
        override_count = 0

        if initialized:
            from biweft.core.history import list_history
            from biweft.core.spec import load_spec

            try:
                spec = load_spec(spec_path)
                overrides = spec.overrides or {}
                if isinstance(overrides, dict):
                    override_count = sum(
                        len(v) if isinstance(v, dict) else 1 for v in overrides.values()
                    )
            except Exception as exc:
                logger.debug("Biweft status failed to load spec %s: %s", spec_path, exc)

            try:
                entries = list_history(spec_path, limit=15)
                history = [_serialize_history_entry(e) for e in reversed(entries)]
            except Exception as exc:
                logger.debug("Biweft status failed to load history for %s: %s", spec_path, exc)

            last_diff = _read_last_diff(spec_path)
            try:
                if file_path.is_file():
                    pending_human_edits = (
                        file_path.stat().st_mtime > spec_path.stat().st_mtime + 0.5
                    )
            except OSError:
                pending_human_edits = False

        return {
            "supported": True,
            "adapter": adapter.name,
            "initialized": initialized,
            "spec_path": str(spec_path) if initialized else None,
            "override_count": override_count,
            "pending_human_edits": pending_human_edits,
            "last_diff": last_diff,
            "history": history,
        }

    def init(self, file_path: Path) -> Dict[str, Any]:
        adapter = _find_adapter_for(file_path)
        if adapter is None:
            raise CoEditError(f"Unsupported file type for Biweft: {file_path.suffix}")
        if not file_path.is_file():
            raise CoEditError(f"File not found: {file_path}")

        from biweft.core.history import record_event
        from biweft.core.spec import WeftSpec, save_spec

        spec_path = _spec_path_for(file_path)
        spec = WeftSpec(
            adapter=adapter.name,
            meta={"target": str(file_path)},
        )
        extracted, _ = adapter.extract(file_path, spec)
        # On initial bootstrap, fold any initial overrides into base fields so overrides start clean.
        resolved = extracted.resolved()
        bootstrapped = WeftSpec(
            biweft=extracted.biweft,
            adapter=adapter.name,
            meta={**(resolved.get("meta") or {}), "target": str(file_path)},
            params=dict(resolved.get("params") or {}),
            scene=dict(resolved.get("scene") or {}),
            timeline=dict(resolved.get("timeline") or {}),
            overrides={},
            extras=dict(extracted.extras or {}),
        )
        save_spec(bootstrapped, spec_path)
        entry = record_event(
            spec_path,
            actor="ai",
            adapter=adapter.name,
            changes=[],
            summary=f"初始化协同编辑 ({file_path.name})",
        )
        status_payload = self.status(file_path)
        status_payload["event"] = _serialize_history_entry(entry)
        return status_payload

    def extract(self, file_path: Path) -> Dict[str, Any]:
        adapter = _find_adapter_for(file_path)
        if adapter is None:
            raise CoEditError(f"Unsupported file type for Biweft: {file_path.suffix}")
        if not file_path.is_file():
            raise CoEditError(f"File not found: {file_path}")

        spec_path = _spec_path_for(file_path)
        if not spec_path.is_file():
            return self.init(file_path)

        from biweft.core.history import record_event
        from biweft.core.spec import load_spec, save_spec

        before = load_spec(spec_path)
        updated, raw_changes = adapter.extract(file_path, before)
        updated.meta = {**(updated.meta or {}), "target": str(file_path)}
        save_spec(updated, spec_path)

        changes: List[Dict[str, Any]] = [
            {
                "path": str(getattr(c, "path", "")),
                "kind": str(getattr(c, "kind", "modified")),
                "old": getattr(c, "old", None),
                "new": getattr(c, "new", None),
                "note": str(getattr(c, "note", "")),
            }
            for c in (raw_changes or [])
        ]

        summary = (
            f"提取 {len(changes)} 处人工修改 ({file_path.name})"
            if changes
            else f"无新增人工修改 ({file_path.name})"
        )
        entry = record_event(
            spec_path,
            actor="human",
            adapter=adapter.name,
            changes=raw_changes or [],
            summary=summary,
        )
        status_payload = self.status(file_path)
        status_payload["changes"] = changes
        status_payload["event"] = _serialize_history_entry(entry)
        return status_payload

    def compile(self, file_path: Path) -> Dict[str, Any]:
        adapter = _find_adapter_for(file_path)
        if adapter is None:
            raise CoEditError(f"Unsupported file type for Biweft: {file_path.suffix}")

        spec_path = _spec_path_for(file_path)
        if not spec_path.is_file():
            raise CoEditError(f"Co-edit spec not initialized for {file_path.name}")

        from biweft.core.history import record_event
        from biweft.core.spec import load_spec

        spec = load_spec(spec_path)
        adapter.compile(spec, file_path)
        entry = record_event(
            spec_path,
            actor="ai",
            adapter=adapter.name,
            changes=[],
            summary=f"编译回写目标文档 ({file_path.name})",
        )
        status_payload = self.status(file_path)
        status_payload["event"] = _serialize_history_entry(entry)
        return status_payload

    def rollback(
        self,
        file_path: Path,
        *,
        snapshot_id: Optional[str] = None,
        steps: int = 1,
    ) -> Dict[str, Any]:
        adapter = _find_adapter_for(file_path)
        if adapter is None:
            raise CoEditError(f"Unsupported file type for Biweft: {file_path.suffix}")

        spec_path = _spec_path_for(file_path)
        if not spec_path.is_file():
            raise CoEditError(f"Co-edit spec not initialized for {file_path.name}")

        from biweft.core.history import rollback_spec

        target_id: Optional[int] = None
        if snapshot_id is not None and str(snapshot_id).strip():
            try:
                target_id = int(str(snapshot_id).strip())
            except ValueError as exc:
                raise CoEditError(f"Invalid snapshot_id: {snapshot_id}") from exc

        try:
            restored_spec, chosen = rollback_spec(
                spec_path, steps=steps, target_id=target_id
            )
        except Exception as exc:
            raise CoEditError(str(exc)) from exc

        adapter.compile(restored_spec, file_path)
        status_payload = self.status(file_path)
        status_payload["restored"] = _serialize_history_entry(chosen)
        return status_payload


def _resolve_workspace_dir(context: Dict[str, Any]) -> Optional[Path]:
    for key in ("workspace", "cwd", "workspace_cwd"):
        raw = str(context.get(key) or "").strip()
        if raw:
            p = Path(raw).expanduser()
            if p.is_dir():
                return p
    agent_obj = context.get("agent")
    if agent_obj is not None:
        for attr in ("workspace", "cwd"):
            raw = str(getattr(agent_obj, attr, "") or "").strip()
            if raw:
                p = Path(raw).expanduser()
                if p.is_dir():
                    return p
    return None


def _build_coedit_diff_context(context: Dict[str, Any]) -> Optional[str]:
    """Inject recent human GUI semantic diffs from `.biweft/last_diff.txt`."""
    workspace = _resolve_workspace_dir(context or {})
    if workspace is None:
        return None

    diff_files: List[Path] = []
    # Check workspace root and up to 2 levels deep to avoid expensive walks.
    direct = workspace / ".biweft" / "last_diff.txt"
    if direct.is_file():
        diff_files.append(direct)

    try:
        for child in sorted(workspace.iterdir()):
            if not child.is_dir() or child.name.startswith(".") or child.name in {"node_modules", ".git", "dist"}:
                continue
            nested = child / ".biweft" / "last_diff.txt"
            if nested.is_file():
                diff_files.append(nested)
            if len(diff_files) >= _MAX_INJECTED_FILES:
                break
    except OSError:
        pass

    blocks: List[str] = []
    total_chars = 0
    for diff_file in diff_files[:_MAX_INJECTED_FILES]:
        try:
            content = diff_file.read_text(encoding="utf-8", errors="replace").strip()
        except OSError:
            continue
        if not content:
            continue
        rel_dir = str(diff_file.parent.parent)
        block = f"### {rel_dir}\n{content}"
        if total_chars + len(block) > _MAX_INJECTED_DIFF_CHARS:
            remaining = max(0, _MAX_INJECTED_DIFF_CHARS - total_chars)
            if remaining > 64:
                blocks.append(block[:remaining] + "\n…")
            break
        blocks.append(block)
        total_chars += len(block)

    if not blocks:
        return None

    return (
        "<coedit_human_diffs>\n"
        "以下为人类在外部 GUI 软件中对协同编辑文档做出的最新语义修改（由 Biweft 提取）。"
        "继续编辑相关文档时请尊重这些修改，并参考 skill `plobi-biweft:biweft-coedit`：\n"
        + "\n\n".join(blocks)
        + "\n</coedit_human_diffs>"
    )


def register(ctx) -> None:
    """Register Biweft co-edit provider, skill, and turn-level diff context injector."""
    if _ensure_biweft_importable():
        register_coedit_provider(BiweftCoEditProvider())
    else:
        logger.info(
            "plobi-biweft loaded, but `biweft` package is not installed; "
            "co-edit provider not registered."
        )

    if _SKILL_PATH.is_file():
        try:
            ctx.register_skill(
                "biweft-coedit",
                _SKILL_PATH,
                description="规范 Agent 与人类基于 Biweft 协同编辑 Office 等文档的工作流。",
            )
        except Exception as exc:  # noqa: BLE001
            logger.warning("plobi-biweft failed to register skill biweft-coedit: %s", exc)

    ctx.register_context_provider(
        _build_coedit_diff_context,
        key="plobi-biweft:human-diffs",
        priority=50,
        scope="turn",
        position="suffix",
    )
