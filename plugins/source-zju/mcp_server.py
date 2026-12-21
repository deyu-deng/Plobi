#!/usr/bin/env python3
"""Self-contained MCP stdio server (JSON-RPC 2.0) for `zju-source` (学在浙大).

Uses only the Python 3 standard library and respects `PLOBI_HOME`,
`PLOBI_PLUGIN_DIR`, and `PLOBI_PLUGIN_DATA_DIR` injected by the host.
"""

from __future__ import annotations

import datetime
import http.cookiejar
import json
import os
import re
import ssl
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

PROTOCOL_VERSION = "2024-11-05"
SERVER_NAME = "plobi-zju-source"
SERVER_VERSION = "0.2.0"
SOURCE_ID = "zju-source"
DATA_DIRS = ["cache"]
ENV_PREFIX = "ZJU"
LABEL = "学在浙大"
SUPPORTED_CACHE_EXTS = {".json", ".ics", ".csv", ".md", ".txt"}

ZJU_TODOS_URL = "https://courses.zju.edu.cn/api/todos?no-intercept=true"
CAS_LOGIN_BASE = "https://zjuam.zju.edu.cn/cas/login"
CAS_PUBKEY_URL = "https://zjuam.zju.edu.cn/cas/v2/getPubKey"
USER_AGENT = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
)


class LoginError(Exception):
    """Raised when ZJU CAS authentication fails."""


def _plobi_home() -> Path:
    env_home = os.environ.get("PLOBI_HOME")
    return Path(env_home) if env_home else Path.home() / ".plobi"


def _data_dir() -> Path:
    env_data = os.environ.get("PLOBI_PLUGIN_DATA_DIR")
    return Path(env_data) if env_data else _plobi_home() / "data" / SOURCE_ID


def _pool_path() -> Path:
    return _plobi_home() / "sources" / "pool.json"


def _load_json(path: Path, default: Any) -> Any:
    if not path.is_file():
        return default
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return default


def _save_json(path: Path, data: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    tmp.replace(path)


def _configured_setup() -> dict[str, Any]:
    merged: dict[str, Any] = {}
    plugin_dir_name = Path(os.environ.get("PLOBI_PLUGIN_DIR", "")).name

    # 1. Read plugin settings saved from the Plugin Details page (config.json)
    host_cfg = _load_json(_plobi_home() / "config.json", {})
    if isinstance(host_cfg, dict):
        plugins_node = host_cfg.get("plugins")
        if isinstance(plugins_node, dict):
            settings_map = plugins_node.get("settings")
            if isinstance(settings_map, dict):
                for key in (SOURCE_ID, plugin_dir_name):
                    if key and isinstance(settings_map.get(key), dict):
                        merged.update(settings_map[key])

    # 2. Overlay sources.json setup (saved from the Sources page)
    cfg = _load_json(_plobi_home() / "sources.json", {})
    if isinstance(cfg, dict):
        sources = cfg.get("sources")
        if isinstance(sources, dict):
            entry = sources.get(SOURCE_ID)
            if isinstance(entry, dict) and isinstance(entry.get("setup"), dict):
                merged.update(entry["setup"])

    return merged


def _append_to_pool(items: list[dict[str, Any]]) -> int:
    pool_file = _pool_path()
    pool = _load_json(pool_file, [])
    if not isinstance(pool, list):
        pool = []
    existing_ids = {str(it.get("id")) for it in pool if isinstance(it, dict)}
    added = 0
    for item in items:
        if item["id"] not in existing_ids:
            pool.append(item)
            existing_ids.add(item["id"])
            added += 1
    _save_json(pool_file, pool)
    return added


def _collect_cached_files(cache_dir: Path) -> tuple[int, int]:
    if not cache_dir.is_dir():
        return 0, 0
    items: list[dict[str, Any]] = []
    scanned = 0
    for file_path in sorted(cache_dir.rglob("*")):
        if not file_path.is_file() or file_path.suffix.lower() not in SUPPORTED_CACHE_EXTS:
            continue
        scanned += 1
        try:
            content = file_path.read_text(encoding="utf-8")
        except (OSError, UnicodeDecodeError):
            continue
        rel = str(file_path.relative_to(cache_dir))
        stat = file_path.stat()
        items.append({
            "id": f"{SOURCE_ID}:{rel}:{int(stat.st_mtime)}",
            "source": SOURCE_ID,
            "kind": "assignment",
            "title": file_path.stem,
            "content": content,
            "path": str(file_path),
            "imported_at": int(time.time()),
        })
    added = _append_to_pool(items) if items else 0
    return scanned, added


def _rsa_encrypt_password(password: str, exponent_hex: str, modulus_hex: str) -> str:
    pw_bytes = password.encode("ascii") if password.isascii() else password.encode("utf-8")
    pw_int = int.from_bytes(pw_bytes, "big")
    e_int = int(exponent_hex, 16)
    m_int = int(modulus_hex, 16)
    return hex(pow(pw_int, e_int, m_int))[2:].rjust(128, "0")


def _build_opener(cookie_header: str = "") -> urllib.request.OpenerDirector:
    cj = http.cookiejar.CookieJar()
    ctx = ssl.create_default_context()
    opener = urllib.request.build_opener(
        urllib.request.HTTPCookieProcessor(cj),
        urllib.request.HTTPSHandler(context=ctx),
    )
    headers = [("User-Agent", USER_AGENT)]
    if cookie_header:
        headers.append(("Cookie", cookie_header))
    opener.addheaders = headers
    return opener


def _cas_login(opener: urllib.request.OpenerDirector, target_url: str, username: str, password: str) -> None:
    req = urllib.request.Request(target_url, headers={"Accept": "text/html,application/json"})
    with opener.open(req, timeout=15) as resp:
        final_url = resp.geturl()
        body = resp.read().decode("utf-8", errors="replace")

    # Already authenticated if redirected to JSON/API without CAS login form
    if "zjuam.zju.edu.cn/cas/login" not in final_url and 'name="execution"' not in body:
        return

    m = re.search(r'name="execution"\s+value="([^"]+)"', body)
    if not m:
        raise LoginError("未能在统一身份认证页面找到 execution 参数，请检查网络或校园网连接。")
    execution = m.group(1)

    with opener.open(urllib.request.Request(CAS_PUBKEY_URL), timeout=15) as pub_resp:
        pubkey = json.loads(pub_resp.read().decode("utf-8"))
    modulus = str(pubkey.get("modulus") or "")
    exponent = str(pubkey.get("exponent") or "")
    if not modulus or not exponent:
        raise LoginError("获取统一身份认证 RSA 公钥失败。")

    enc_password = _rsa_encrypt_password(password, exponent, modulus)
    login_url = final_url if "zjuam.zju.edu.cn/cas/login" in final_url else (
        f"{CAS_LOGIN_BASE}?service={urllib.parse.quote('http://service.zju.edu.cn/', safe='')}"
    )
    form_data = urllib.parse.urlencode({
        "username": username,
        "password": enc_password,
        "execution": execution,
        "_eventId": "submit",
        "authcode": "",
    }).encode("utf-8")
    post_req = urllib.request.Request(
        login_url,
        data=form_data,
        headers={
            "Content-Type": "application/x-www-form-urlencoded",
            "Referer": login_url,
        },
        method="POST",
    )
    with opener.open(post_req, timeout=15) as post_resp:
        post_url = post_resp.geturl()
        post_body = post_resp.read().decode("utf-8", errors="replace")

    if "用户名或密码错误" in post_body or "账号或密码错误" in post_body:
        raise LoginError("统一身份认证登录失败：用户名或密码错误。")
    if "验证码" in post_body and "zjuam.zju.edu.cn/cas/login" in post_url:
        raise LoginError("统一身份认证触发了验证码验证，请先在浏览器登录一次学在浙大后重试。")
    if "zjuam.zju.edu.cn/cas/login" in post_url and 'name="execution"' in post_body:
        raise LoginError("统一身份认证登录未通过，请确认学号、密码正确且网络可访问浙大认证。")


def _format_beijing_time(iso_str: str) -> str:
    raw = iso_str.strip()
    if not raw:
        return ""
    try:
        dt = datetime.datetime.fromisoformat(raw.replace("Z", "+00:00"))
        bj = dt.astimezone(datetime.timezone(datetime.timedelta(hours=8)))
        return bj.strftime("%Y-%m-%d %H:%M")
    except ValueError:
        return raw


def _todo_to_pool_item(event: dict[str, Any]) -> dict[str, Any]:
    event_id = str(event.get("id") or event.get("homework_id") or "")
    course_name = str(event.get("course_name") or "").strip()
    title = str(event.get("title") or "未命名任务").strip()
    end_time = str(event.get("end_time") or "").strip()
    item_type = str(event.get("type") or "homework").strip()
    due_local = _format_beijing_time(end_time)
    if not event_id:
        event_id = f"{course_name}:{title}:{end_time}"
    display_title = f"{course_name} · {title}" if course_name else title
    parts = [f"任务：{title}"]
    if course_name:
        parts.append(f"课程：{course_name}")
    if item_type:
        parts.append(f"类型：{item_type}")
    if due_local:
        parts.append(f"截止：{due_local} (UTC+8)")
    return {
        "id": f"{SOURCE_ID}:todo:{event_id}",
        "source": SOURCE_ID,
        "kind": "assignment",
        "title": display_title,
        "due_at": end_time or None,
        "content": "\n".join(parts),
        "meta": {
            "course_name": course_name,
            "course_id": event.get("course_id"),
            "type": item_type,
            "end_time": end_time,
            "end_time_local": due_local,
            "is_locked": event.get("is_locked"),
        },
        "imported_at": int(time.time()),
    }


def _fetch_live_zju(
    username: str,
    password: str,
    cookie_header: str,
    cache_dir: Path,
) -> dict[str, Any]:
    opener = _build_opener(cookie_header=cookie_header)
    if username and password and not cookie_header:
        _cas_login(opener, ZJU_TODOS_URL, username, password)

    req_todos = urllib.request.Request(ZJU_TODOS_URL, headers={"Accept": "application/json"})
    with opener.open(req_todos, timeout=15) as resp:
        raw_todos = resp.read().decode("utf-8", errors="replace")
    try:
        todos_payload = json.loads(raw_todos)
    except ValueError as exc:
        if "zjuam.zju.edu.cn" in raw_todos or "统一身份认证" in raw_todos:
            raise LoginError("学在浙大会话未生效或已过期，请核对学号和密码后重试。") from exc
        raise LoginError("学在浙大返回了非 JSON 数据，可能需要先通过校园网或浏览器完成验证。") from exc

    todo_list = todos_payload.get("todo_list")
    if not isinstance(todo_list, list):
        raise LoginError("学在浙大响应缺少 todo_list 字段，接口可能已变更或未登录。")

    cache_dir.mkdir(parents=True, exist_ok=True)
    todos_cache_file = cache_dir / "zju_todos_latest.json"
    _save_json(todos_cache_file, todos_payload)

    pool_items = [_todo_to_pool_item(ev) for ev in todo_list if isinstance(ev, dict)]
    added = _append_to_pool(pool_items) if pool_items else 0

    return {
        "ok": True,
        "source": SOURCE_ID,
        "state": "ok",
        "fetched_todos": len(pool_items),
        "added": added,
        "cache_file": str(todos_cache_file),
        "detail": (
            f"已通过统一身份认证实时抓取 {LABEL}：{len(pool_items)} 条待办/DDL，"
            f"新增 {added} 条到信源池。"
        ),
    }


def _text_result(payload: Any, is_error: bool = False) -> dict[str, Any]:
    return {
        "content": [{"type": "text", "text": json.dumps(payload, ensure_ascii=False)}],
        "isError": is_error,
    }


TOOLS = [
    {
        "name": "zju_status",
        "description": "检查 学在浙大 插件数据目录、缓存状态与配置完整性。",
        "inputSchema": {"type": "object", "properties": {}},
    },
    {
        "name": "zju_collect",
        "description": "通过统一身份认证实时抓取 学在浙大 的作业/DDL，并同步到统一信源池；无凭据时回退读取本地缓存。",
        "inputSchema": {"type": "object", "properties": {}},
    },
]


def _handle_tool_call(name: str, args: dict[str, Any]) -> dict[str, Any]:
    cache_dir = _data_dir() / "cache"
    setup = _configured_setup()
    username = str(
        args.get("username")
        or setup.get("username")
        or os.environ.get(f"{ENV_PREFIX}_USERNAME")
        or ""
    ).strip()
    password = str(
        args.get("password")
        or setup.get("password")
        or os.environ.get(f"{ENV_PREFIX}_PASSWORD")
        or ""
    ).strip()
    cookie = str(
        args.get("cookie")
        or setup.get("cookie")
        or os.environ.get(f"{ENV_PREFIX}_COOKIE")
        or os.environ.get("SOURCE_TOKEN")
        or ""
    ).strip()

    if name == "zju_status":
        pool = _load_json(_pool_path(), [])
        pool_count = sum(
            1 for it in (pool if isinstance(pool, list) else [])
            if isinstance(it, dict) and it.get("source") == SOURCE_ID
        )
        return _text_result({
            "source": SOURCE_ID,
            "data_dir": str(_data_dir()),
            "cache_dir": str(cache_dir),
            "configured": bool((username and password) or cookie),
            "declared_dirs": DATA_DIRS,
            "pool_count": pool_count,
        })

    if name == "zju_collect":
        if (username and password) or cookie:
            try:
                return _text_result(_fetch_live_zju(username, password, cookie, cache_dir))
            except LoginError as exc:
                return _text_result({
                    "ok": False,
                    "source": SOURCE_ID,
                    "state": "auth_error",
                    "detail": str(exc),
                })
            except (urllib.error.URLError, TimeoutError, OSError) as exc:
                scanned, added = _collect_cached_files(cache_dir)
                if scanned > 0:
                    return _text_result({
                        "ok": True,
                        "source": SOURCE_ID,
                        "state": "cached_fallback",
                        "scanned": scanned,
                        "added": added,
                        "detail": f"实时抓取网络异常（{exc}），已回退从缓存扫描 {scanned} 个文件，新增 {added} 条。",
                    })
                return _text_result({
                    "ok": False,
                    "source": SOURCE_ID,
                    "state": "network_error",
                    "detail": f"连接 {LABEL} 或统一身份认证失败：{exc}",
                })

        scanned, added = _collect_cached_files(cache_dir)
        if scanned > 0:
            return _text_result({
                "ok": True,
                "source": SOURCE_ID,
                "state": "ok",
                "scanned": scanned,
                "added": added,
                "detail": f"已从 {LABEL} 缓存扫描 {scanned} 个文件，新增 {added} 条到信源池。",
            })
        return _text_result({
            "ok": False,
            "source": SOURCE_ID,
            "state": "needs_config",
            "detail": f"请在 {LABEL} 插件详情页填写统一身份认证学号和密码。",
        })

    return _text_result({"error": f"unknown tool '{name}'"}, is_error=True)


def _handle_request(req: dict[str, Any]) -> dict[str, Any] | None:
    method = req.get("method")
    req_id = req.get("id")
    params = req.get("params") or {}
    if method == "notifications/initialized":
        return None
    if method == "initialize":
        return {
            "jsonrpc": "2.0",
            "id": req_id,
            "result": {
                "protocolVersion": PROTOCOL_VERSION,
                "capabilities": {"tools": {}},
                "serverInfo": {"name": SERVER_NAME, "version": SERVER_VERSION},
            },
        }
    if method == "tools/list":
        return {"jsonrpc": "2.0", "id": req_id, "result": {"tools": TOOLS}}
    if method == "tools/call":
        return {
            "jsonrpc": "2.0",
            "id": req_id,
            "result": _handle_tool_call(
                str(params.get("name") or ""),
                dict(params.get("arguments") or {}),
            ),
        }
    if method == "ping":
        return {"jsonrpc": "2.0", "id": req_id, "result": {}}
    if req_id is None:
        return None
    return {
        "jsonrpc": "2.0",
        "id": req_id,
        "error": {"code": -32601, "message": f"Method not found: {method}"},
    }


def main() -> int:
    for raw in sys.stdin:
        line = raw.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
        except ValueError:
            resp = {"jsonrpc": "2.0", "id": None, "error": {"code": -32700, "message": "Parse error"}}
        else:
            resp = _handle_request(req)
        if resp is not None:
            sys.stdout.write(json.dumps(resp, ensure_ascii=False) + "\n")
            sys.stdout.flush()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
