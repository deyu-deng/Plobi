#!/usr/bin/env python3
"""Self-contained MCP stdio server (JSON-RPC 2.0) for `zdbk-source` (浙大教务).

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
SERVER_NAME = "plobi-zdbk-source"
SERVER_VERSION = "0.2.0"
SOURCE_ID = "zdbk-source"
DATA_DIRS = ["cache"]
ENV_PREFIX = "ZDBK"
LABEL = "浙大教务"
SUPPORTED_CACHE_EXTS = {".json", ".ics", ".csv", ".md", ".txt"}

ZDBK_CAS_LOGIN_URL = (
    "https://zjuam.zju.edu.cn/cas/login"
    "?service=http%3A%2F%2Fzdbk.zju.edu.cn%2Fjwglxt%2Fxtgl%2Flogin_ssologin.html"
)
ZDBK_KB_URL_TEMPLATE = (
    "https://zdbk.zju.edu.cn/jwglxt/kbcx/xskbcx_cxXsKb.html?gnmkdm=N253508&su={username}"
)
CAS_PUBKEY_URL = "https://zjuam.zju.edu.cn/cas/v2/getPubKey"
USER_AGENT = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
)

WEEKDAY_NAMES = {
    1: "周一",
    2: "周二",
    3: "周三",
    4: "周四",
    5: "周五",
    6: "周六",
    7: "周日",
}

PERIOD_START_TIMES = [
    "08:00", "08:50", "10:00", "10:50", "11:40",
    "13:25", "14:15", "15:05", "16:15", "17:05",
    "18:50", "19:40", "20:30",
]
PERIOD_END_TIMES = [
    "08:45", "09:35", "10:45", "11:35", "12:25",
    "14:10", "15:00", "15:50", "17:00", "17:50",
    "19:35", "20:25", "21:15",
]

KCB_RE = re.compile(
    r"(?P<name>.*?)<br>.*?\|(?P<timeinfo>.*?)\}<br>(?P<teacher>.*?)<br>(?P<location>.*?)(?:#|\(|zwf|$)"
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
            "kind": "schedule",
            "title": file_path.stem,
            "content": content,
            "path": str(file_path),
            "imported_at": int(time.time()),
        })
    added = _append_to_pool(items) if items else 0
    return scanned, added


def _current_academic_year() -> str:
    today = datetime.date.today()
    start_year = today.year if today.month >= 8 else today.year - 1
    return f"{start_year}-{start_year + 1}"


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


def _cas_login(opener: urllib.request.OpenerDirector, username: str, password: str) -> None:
    req = urllib.request.Request(ZDBK_CAS_LOGIN_URL, headers={"Accept": "text/html"})
    with opener.open(req, timeout=15) as resp:
        final_url = resp.geturl()
        body = resp.read().decode("utf-8", errors="replace")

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
    login_url = final_url if "zjuam.zju.edu.cn/cas/login" in final_url else ZDBK_CAS_LOGIN_URL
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
        raise LoginError("统一身份认证触发了验证码验证，请先在浏览器登录一次浙大教务后重试。")
    if "zjuam.zju.edu.cn/cas/login" in post_url and 'name="execution"' in post_body:
        raise LoginError("统一身份认证登录未通过，请确认学号、密码正确且网络可访问浙大认证。")


def _parse_kb_entry(raw_entry: dict[str, Any], academic_year: str) -> dict[str, Any]:
    kcb = str(raw_entry.get("kcb") or "").strip()
    xxq = str(raw_entry.get("xxq") or "").strip()
    try:
        weekday = int(raw_entry.get("xqj") or 0)
    except (TypeError, ValueError):
        weekday = 0
    try:
        start_period = int(raw_entry.get("djj") or 0)
    except (TypeError, ValueError):
        start_period = 0

    name = ""
    teacher = ""
    location = ""
    timeinfo = ""
    m = KCB_RE.match(kcb)
    if m:
        name = m.group("name").strip()
        timeinfo = m.group("timeinfo").strip()
        teacher = m.group("teacher").strip()
        location = m.group("location").strip()
    else:
        parts = [p.strip() for p in re.split(r"<br\s*/?>", kcb) if p.strip()]
        name = parts[0] if parts else str(raw_entry.get("kcmc") or "未命名课程")
        if len(parts) >= 3:
            teacher = parts[2]
        if len(parts) >= 4:
            location = parts[3]

    nums = re.findall(r"\d+", timeinfo)
    length = int(nums[0]) if nums else 1
    if start_period >= 1 and start_period <= len(PERIOD_START_TIMES):
        start_time = PERIOD_START_TIMES[start_period - 1]
        end_idx = min(start_period + max(length, 1) - 2, len(PERIOD_END_TIMES) - 1)
        end_time = PERIOD_END_TIMES[max(end_idx, start_period - 1)]
    else:
        start_time = ""
        end_time = ""

    weekday_label = WEEKDAY_NAMES.get(weekday, f"周{weekday}" if weekday else "")
    time_range = f"{start_time}-{end_time}" if (start_time and end_time) else ""
    lines = [f"课程：{name}"]
    if academic_year or xxq:
        lines.append(f"学期：{academic_year} {xxq}".strip())
    if weekday_label:
        period_str = f"第 {start_period}–{start_period + max(length, 1) - 1} 节" if start_period else ""
        lines.append(f"时间：{weekday_label} {period_str} {time_range}".strip())
    if timeinfo:
        lines.append(f"周次：{timeinfo}")
    if teacher:
        lines.append(f"教师：{teacher}")
    if location:
        lines.append(f"地点：{location}")

    return {
        "id": f"{SOURCE_ID}:kb:{academic_year}:{xxq}:{weekday}:{start_period}:{name}",
        "source": SOURCE_ID,
        "kind": "schedule",
        "title": name,
        "content": "\n".join(lines),
        "meta": {
            "academic_year": academic_year,
            "semester": xxq,
            "weekday": weekday,
            "weekday_label": weekday_label,
            "start_period": start_period,
            "length": length,
            "start_time": start_time,
            "end_time": end_time,
            "timeinfo": timeinfo,
            "teacher": teacher,
            "location": location,
        },
        "imported_at": int(time.time()),
    }


def _fetch_live_zdbk(
    username: str,
    password: str,
    cookie_header: str,
    academic_year: str,
    cache_dir: Path,
) -> dict[str, Any]:
    opener = _build_opener(cookie_header=cookie_header)
    if username and password and not cookie_header:
        _cas_login(opener, username, password)

    kb_url = ZDBK_KB_URL_TEMPLATE.format(username=urllib.parse.quote(username, safe=""))
    form_data = urllib.parse.urlencode({"xnm": academic_year}).encode("utf-8")
    req = urllib.request.Request(
        kb_url,
        data=form_data,
        headers={
            "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8",
            "Accept": "application/json, text/javascript, */*; q=0.01",
            "X-Requested-With": "XMLHttpRequest",
        },
        method="POST",
    )
    with opener.open(req, timeout=15) as resp:
        raw_body = resp.read().decode("utf-8", errors="replace")

    try:
        kb_payload = json.loads(raw_body)
    except ValueError as exc:
        if "zjuam.zju.edu.cn" in raw_body or "统一身份认证" in raw_body:
            raise LoginError("浙大教务会话未生效或已过期，请核对学号和密码后重试。") from exc
        raise LoginError("浙大教务返回了非 JSON 数据，可能需要先通过校园网或浏览器登录验证。") from exc

    kb_list = kb_payload.get("kbList")
    if not isinstance(kb_list, list):
        raise LoginError("浙大教务响应缺少 kbList 字段，接口可能已变更或该学年暂无课表。")

    cache_dir.mkdir(parents=True, exist_ok=True)
    cache_file = cache_dir / f"zdbk_timetable_{academic_year}.json"
    _save_json(cache_file, kb_payload)

    pool_items = [_parse_kb_entry(item, academic_year) for item in kb_list if isinstance(item, dict)]
    added = _append_to_pool(pool_items) if pool_items else 0

    return {
        "ok": True,
        "source": SOURCE_ID,
        "state": "ok",
        "academic_year": academic_year,
        "fetched_lessons": len(pool_items),
        "added": added,
        "cache_file": str(cache_file),
        "detail": (
            f"已通过统一身份认证实时抓取 {LABEL} {academic_year} 学年课表："
            f"{len(pool_items)} 条课程安排，新增 {added} 条到信源池。"
        ),
    }


def _text_result(payload: Any, is_error: bool = False) -> dict[str, Any]:
    return {
        "content": [{"type": "text", "text": json.dumps(payload, ensure_ascii=False)}],
        "isError": is_error,
    }


TOOLS = [
    {
        "name": "zdbk_status",
        "description": "检查 浙大教务 插件数据目录、缓存状态与配置完整性。",
        "inputSchema": {"type": "object", "properties": {}},
    },
    {
        "name": "zdbk_collect",
        "description": "通过统一身份认证实时抓取 浙大教务 的个人课表，并同步到统一信源池；无凭据时回退读取本地缓存。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "academic_year": {
                    "type": "string",
                    "description": "可选学年（如 2026-2027），留空时自动按当前日期推断。",
                }
            },
        },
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
    academic_year = str(
        args.get("academic_year")
        or args.get("xnm")
        or setup.get("academic_year")
        or _current_academic_year()
    ).strip()

    if name == "zdbk_status":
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
            "academic_year": academic_year,
            "declared_dirs": DATA_DIRS,
            "pool_count": pool_count,
        })

    if name == "zdbk_collect":
        if (username and password) or cookie:
            try:
                return _text_result(
                    _fetch_live_zdbk(username, password, cookie, academic_year, cache_dir)
                )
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
