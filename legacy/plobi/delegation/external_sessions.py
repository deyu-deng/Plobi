"""外部软件自己的会话：自动发现、按首席归属过滤、读得到、说得上话（WP-EXTERNAL-SESSIONS）。

用户 10-27 要的是「首席拥有和用户一样的会话列表」：自动认出本机上各家 AI 软件的对话，
由首席自己判断哪条与它有关，然后在左栏按应用分组展开。

**只在 Plobi 这一侧做**：Qoder 桌面 App 的索引是另一套，实测不认 CLI 写的会话，
所以不假装能驱动它的窗口。

已核过的存放形状（10-27 现读，11-08 再核一遍）：

- ``qoder``      ``~/.qoder/projects/<项目键>/<会话号>.jsonl`` + ``<会话号>/state.json``
- ``qoder-cn``   ``~/.qoder-cn/projects/<项目键>/<会话号>.jsonl``（与 qoder 同形，**另一个安装**：
  ``product: qodercn``、另一个账号、另一个二进制 ⇒ 单列一家）
- ``codebuddy``  ``~/.codebuddy/projects/<项目键>/<会话号>.jsonl``（记录顶层带 ``cwd``）
- ``kiro``       ``~/.kiro/sessions/cli/<会话号>.json``（**元数据**：title／cwd／updated_at）
  ＋同名 ``<会话号>.jsonl``（正文：判别键是 ``kind``，块是 ``{"kind":"text","data":…}``）
- ``copilot``    ``~/.copilot/session-store.db`` 的 ``sessions``／``turns`` 两张表
  （正文那一层**角色编在列名里**：``user_message``／``assistant_response``）
- ``marvis``     ``~/.marvis/database/data.db`` 的 ``conversations`` / ``messages`` 两张表（只读）
- ``cursor``     ``state.vscdb`` 里的 ``composerData:<id>``（只读）——**这台机器上没留下可读的对话**
  （库在，6 条 composer 全是草稿或已归档；说「这台没留下」，不说「它没有对话」）
- ``agy``        ``~/.gemini/antigravity-cli/brain/<会话号>/…/transcript.jsonl``（只读）
- ``opencode``   ``~/.local/share/opencode/opencode.db`` 的 ``session_v2`` / ``session_message`` 两张表（只读）
  ——**路径不写死**（用户 11-09：「每个用户安装的应用的位置可是不一样的」）：
  环境变量 override → ``XDG_DATA_HOME`` 规矩 → 各平台默认，取第一个存在的。

两处**照实**（不许猜）：

- **Marvis 不记这条会话在哪个目录**：库里（``conversations.metadata``／``messages.metadata``／
  工具调用参数）三处都没有工作目录这一格，AppData 下那圈目录里也只有产物 ⇒ ``project`` 留空，
  归属留给首席按标题判（``related=None``＝待判断），**不从产物名反推**（那是猜）。
- **Cursor 在这台机器上没留下可读的对话** ⇒ 来源那一格照实写「没留下」，不假装读得到。

三条判据：

- 发现：扫每家的固定根目录，不扫盘；项目路径只从会话自己的记录里读，或从名册登记里比。
- 过滤：首席的三个来源依次是「它自己标过的（sidecar）」→「项目目录命中」→「标题里点到它的名字」；
  会话自己写明在**别的目录**的记 ``related=False``（这是筛完，不是待判），
  只有连目录都没有（如 Marvis）的才留 ``None``（待判断），不冒充「不相关」。
- 说：``qodercli --resume <id> -p <text>`` —— 这条旗标实测过（10-23、10-27 各一次真回话）。
"""

from __future__ import annotations

import json
import os
import re
import sqlite3
import subprocess
import sys
import time
from datetime import datetime
from fnmatch import fnmatch
from pathlib import Path
from typing import Any, Iterable, Optional, Sequence

#: **形状读法只有一份**（11-17）：opencode 那套「逐行 JSON 事件」住在通道层
#: （``agent/external_offload.py``）——「厂商的回包长什么样」是通道的事，
#: 派活腿与会话面共用同一份读法（裁定 94 族）。这里仍用这两个名字，别处引用不动。
from agent.external_offload import _opencode_events, _parse_opencode_stream  # noqa: E402,F401

VENDOR_QODER = "qoder"
VENDOR_CODEBUDDY = "codebuddy"
VENDOR_MARVIS = "marvis"
VENDOR_CURSOR = "cursor"
VENDOR_AGY = "agy"
VENDOR_OPENCODE = "opencode"

#: 这一版能真的把话送进去的：Qoder ＋ OpenCode。其余只读。
#: 能力表在 `external_capabilities.py` 里，这里只留一份**兼容旧调用**的派生集合。
def _known_vendors() -> tuple[str, ...]:
    from plobi.delegation.external_capabilities import vendor_names

    return vendor_names()


def capabilities_for(vendor: str):
    """这一家的能力位；不认识就返回 None。"""
    from plobi.delegation.external_capabilities import capabilities

    return capabilities(vendor)


#: 能真的把话送进去的那几家从能力表派生，不在这里再列第二份。
#: 今天有 Qoder 与 OpenCode；其余只读，不是漏做，是没实测过回跳旗标。
SENDABLE = frozenset(
    v for v in _known_vendors()
    if (spec := capabilities_for(v)) is not None and spec.send
)

#: 会话号会拼进文件名/argv/DB 查询，先于任何拼接校一遍。``_`` 留给 Marvis 的 ``conv_…``。
SESSION_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$")

MAX_MESSAGE_CHARS = 8000
MAX_MESSAGES = 300

#: 读回来的正文里，**单条**的上限（Marvis 有几万字的一条，整段塞进列表页会卡）。
MAX_TRANSCRIPT_CHARS = 8000
#: 截断时留的那句人话（只说「截了」，不解释机制）。
TRUNCATED_MARK = "……（后面截断了）"


# ── 各家的根目录 ──────────────────────────────────────────────────────────

# ── 各家的根目录与库文件：落点规矩在真源表里 ─────────────────────────────
#
# 这一族原先是六套手写路径（每家一个函数、规矩各自抄一遍）。现在**规矩在真源表**
# （``agent/vendor_registry.py`` 的 ``SessionSpec``：候选怎么排、取哪一个），
# 这里只留**兼容面**：模块级那几个函数名还在（别处与测试都按名字调），
# 内容一律从表里读。

from agent.vendor_registry import SESSION_SPECS, resolve_path  # noqa: E402


def _spec(vendor: str):
    """这一家的会话规格（真源表里那一行）。"""
    return SESSION_SPECS.get(vendor)


def _resolved(name: str, rule) -> Path:
    """按名字去调那几只模块级函数（它们读的就是表里那条规矩）。

    **为什么绕这一下**：别线（与测试）会 monkeypatch ``opencode_db`` 那种函数；
    通用读取器要是自己算路径，那只补丁就白打了 ⇒ 这里按名字取，补丁照样生效。
    """
    resolver = globals().get(name or "")
    if callable(resolver):
        return resolver()
    return resolve_path(rule)


def qoder_root() -> Path:
    """Qoder 的会话目录（``<家>/.qoder/projects``）。"""
    spec = _spec("qoder")
    return resolve_path(spec.root_rule) if spec else Path()


def codebuddy_root() -> Path:
    """CodeBuddy 的会话目录（``<家>/.codebuddy/projects``）。"""
    spec = _spec("codebuddy")
    return resolve_path(spec.root_rule) if spec else Path()


def qoder_cn_root() -> Path:
    """Qoder 中国版的会话目录（``<家>/.qoder-cn/projects``）。

    11-15 现读：这是**另一件安装**（``product: "qodercn"``、另一个账号、另一个二进制），
    与 ``~/.qoder`` 的会话零重叠 ⇒ 单列一家，不并进 qoder。
    """
    spec = _spec("qoder-cn")
    return resolve_path(spec.root_rule) if spec else Path()


def kiro_root() -> Path:
    """Kiro 的会话目录（``<家>/.kiro/sessions/cli``）。

    11-15 现读：会话**直接躺在根下**（没有 Qoder 那种按项目分的子目录），
    每个会话一对文件：``<会话号>.json``（元数据）＋ ``<会话号>.jsonl``（正文）。
    """
    spec = _spec("kiro")
    return resolve_path(spec.root_rule) if spec else Path()


def copilot_db() -> Path:
    """GitHub Copilot 的会话库（SQLite，只读）。"""
    spec = _spec("copilot")
    return resolve_path(spec.db_rule) if spec else Path()


def gemini_root() -> Path:
    """Gemini CLI 的会话目录（``<家>/.gemini/tmp``）。

    11-15 现读：会话落在 ``tmp/<项目>/chats/session-<时间>-<短号>.jsonl``，
    **会话号在首记录里**（``sessionId``），工作目录在旁挂那个小文件里
    （``.project_root``）。
    """
    spec = _spec("gemini")
    return resolve_path(spec.root_rule) if spec else Path()


def kilo_db() -> Path:
    """Kilo Code 的会话库（SQLite，只读）。

    11-15 现读：会话层 ``session`` 表；正文层**两张表**——``message`` ＋ ``part``。
    """
    spec = _spec("kilo")
    return resolve_path(spec.db_rule) if spec else Path()


def cline_root() -> Path:
    """Cline 的会话目录（``<家>/.cline/data/sessions``）。

    11-15 现读：**每个会话一个目录**，里面两份 JSON（元数据 ＋ 消息数组）。
    """
    spec = _spec("cline")
    return resolve_path(spec.root_rule) if spec else Path()


def marvis_db() -> Path:
    """Marvis 的会话库（SQLite，只读）。"""
    spec = _spec("marvis")
    return resolve_path(spec.db_rule) if spec else Path()


def cursor_db() -> Path:
    """Cursor 的 composer 存在 VS Code 那套 ``state.vscdb`` 里（只读打开）。"""
    spec = _spec("cursor")
    return resolve_path(spec.db_rule) if spec else Path()


def agy_db() -> Path:
    """agy（Antigravity CLI）的会话摘要库。"""
    spec = _spec("agy")
    return resolve_path(spec.db_rule) if spec else Path()


def opencode_db() -> Path:
    """OpenCode 的会话库（SQLite，只读）。

    **路径不写死**（用户 11-09：「每个用户安装的应用的位置可是不一样的」）：
    候选顺序＝环境变量 override → ``XDG_DATA_HOME`` 规矩 → 各平台默认，取**第一个存在的**。
    找不到就交回第一个候选（调用方按「没有」处理），不编一个路径出来。
    """
    spec = _spec("opencode")
    return resolve_path(spec.db_rule) if spec else Path()


def agy_brain_root() -> Path:
    """agy（Antigravity CLI）的会话正文根：``brain/<会话号>/.system_generated/logs/``。"""
    spec = _spec("agy")
    return resolve_path(spec.transcript_root_rule) if spec else Path()



def project_key(path: str) -> str:
    """绝对路径 → 那两家按项目分目录的键（所有非字母数字都变 ``-``）。"""
    return re.sub(r"[^A-Za-z0-9]", "-", str(path or "").strip())


# ── 通用小工具 ────────────────────────────────────────────────────────────

def _records(path: Path) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    try:
        with path.open(encoding="utf-8", errors="replace") as handle:
            for line in handle:
                line = line.strip()
                if not line:
                    continue
                try:
                    record = json.loads(line)
                except json.JSONDecodeError:
                    continue
                if isinstance(record, dict):
                    out.append(record)
    except OSError:
        return []

    return out


def _records_head(path: Path, limit: int = 200) -> list[dict[str, Any]]:
    """列表只要「标题 + 项目」：读前 200 行就够，别为了列一行把整份历史吞进来。"""
    out: list[dict[str, Any]] = []
    try:
        with path.open(encoding="utf-8", errors="replace") as handle:
            for index, line in enumerate(handle):
                if index >= limit:
                    break
                line = line.strip()
                if not line:
                    continue
                try:
                    record = json.loads(line)
                except json.JSONDecodeError:
                    continue
                if isinstance(record, dict):
                    out.append(record)
    except OSError:
        return []

    return out


#: 每家会话文件的解析缓存：``path -> (mtime, meta)``。首次扫一遍，之后只看变过的文件。
_META_CACHE: dict[str, tuple[float, dict[str, Any]]] = {}
_ALL_CACHE: dict[str, Any] = {"at": 0.0, "rows": []}
_ALL_TTL = 15.0


def _cached_meta(path: Path, build) -> dict[str, Any]:
    try:
        mtime = path.stat().st_mtime
    except OSError:
        return build()
    key = str(path)
    hit = _META_CACHE.get(key)
    if hit is not None and hit[0] == mtime:
        return hit[1]
    meta = build()
    _META_CACHE[key] = (mtime, meta)

    return meta


def _block_text(content: Any, spec=None) -> str:
    """一层 jsonl 里的正文：字符串、或块数组（``text`` / ``input_text`` / ``output_text``）。

    **块里那两格的名字由表写**（``content_block_kind_field``／``content_block_text_field``）：
    kiro 的块把类型写在 ``kind``、正文写在 ``data``（不是 ``type``／``text``）。
    也有家**根本不写块类型**（gemini：块里只有 ``text``）⇒ 有正文那一格就算正文。
    """
    if isinstance(content, str):
        return content.strip()
    if isinstance(content, list):
        kind_field = getattr(spec, "content_block_kind_field", "") or "type"
        text_field = getattr(spec, "content_block_text_field", "") or "text"
        parts: list[str] = []
        for block in content:
            if not isinstance(block, dict):
                continue
            kind = block.get(kind_field)
            if kind in ("text", "input_text", "output_text") or (
                    kind is None and text_field in block):
                value = block.get(text_field)
                if isinstance(value, str) and value.strip():
                    parts.append(value.strip())

        return "\n".join(parts).strip()

    return ""

def _mtime_iso(path: Path) -> str:
    try:
        return time.strftime("%Y-%m-%dT%H:%M:%S", time.localtime(path.stat().st_mtime))
    except OSError:
        return ""


def _local_stamp(value: Any) -> str:
    """各家的时间戳形状不一样（ISO 带时区／ISO 带 ``Z``／空格分隔），统一收成**本地时间串**。

    **为什么非转不可**：排序是拿字符串比的（屏上也是按字符串排的），带时区偏移的 ISO 串
    与本地串混在一起比，时区那一截会把序比错——Marvis 的 ``+00:00`` 串就是这样排反的。
    读不出来就原样返回（宁可原样，不编一个时间）。

    **转不动不许抛**（11-14 现读修）：`astimezone()` 会算本地偏移，越界时 Windows 抛
    `OSError [Errno 22]`——agy 的库里就有一条 `'0001-01-01 00:00:00+00:00'`（公元 1 年，
    转本地时区时越界）。那一条**把整个 agy 那家掀了** ⇒
    `all_sessions()` 抛 ⇒ `session_sources()` 抛 ⇒ 左栏「外部会话」整格 500（不是「agy 那家少几条」）。
    ⇒ 现在：**转不动就原样返回那串**（它已经是 ISO 串，屏上照样能显示与排序），**不编一个时间**。
    """
    text = str(value or "").strip()
    if not text:
        return ""
    # **零值时间戳**：`'0001-01-01 …'` 不是「很早」，是「没有」。留着它会把一堆空会话
    # 顶到列表最前面（那串转成本地时间是公元 1 年，排序上等于最新）。
    if text.startswith("0001-01-01"):
        return ""
    try:
        moment = datetime.fromisoformat(text)
    except ValueError:
        return text
    if moment.tzinfo is not None:
        try:
            moment = moment.astimezone()
        except (OSError, OverflowError, ValueError):
            # 越界／本机时区算不出 ⇒ 原样留着那串 ISO，不编一个时间，也不让一家的坏掀了整格。
            return text

    return moment.strftime("%Y-%m-%dT%H:%M:%S")


def _epoch_stamp(value: Any) -> str:
    """epoch **毫秒** → 本地时间串（OpenCode 的时间戳是毫秒，不是 ISO 串）。

    与 `_local_stamp` 收成同一种形状：排序是拿字符串比的，两种格式混在一起排不对。
    读不出来就空串——宁可空着，不编一个时间。
    """
    try:
        millis = int(value)
    except (TypeError, ValueError):
        return ""
    if millis <= 0:
        return ""

    return datetime.fromtimestamp(millis / 1000).strftime("%Y-%m-%dT%H:%M:%S")


def _clamp_text(text: str, limit: int = MAX_TRANSCRIPT_CHARS) -> str:
    """超长的一条截掉（几万字的一条会卡住列表页）。"""
    if len(text) <= limit:
        return text

    return text[:limit] + TRUNCATED_MARK


def _entry(directory: Path, jsonl: Path, *, project: str, title: str, updated: str,
           sendable: bool, session_id: str = "") -> dict[str, Any]:
    return {
        "id": session_id or jsonl.stem,
        "project": project,
        "sendable": sendable,
        "title": (title or jsonl.stem).splitlines()[0][:120],
        "updated_at": _local_stamp(updated) or _mtime_iso(jsonl),
        "vendor": "",
    }

def _sendable_for(spec, project: str) -> bool:
    """这一家的会话能不能把话送进去（表里写：永远不能／有项目目录才能／问能力表）。"""
    if spec.sendable_mode == "has-project":
        return bool(project)
    if spec.sendable_mode == "capability":
        return spec.vendor in SENDABLE
    return False


def _dig(source: Any, path: str) -> Any:
    """点路径取值（``data.meta.timestamp``）；取不到就是 ``None``（不编一个值）。"""
    current = source
    for part in str(path or "").split("."):
        if not part or not isinstance(current, dict) or part not in current:
            return None
        current = current[part]

    return current


def _record_kind(record: dict[str, Any], spec) -> str:
    """这一条的**类型**（表里写在哪一格：``type``／kiro 的 ``kind``）。"""
    field = getattr(spec, "record_kind_field", "") or "type"
    return str(record.get(field) or "")


def _record_matches(record: dict[str, Any], spec) -> bool:
    """这一条算不算一句对话（表里写收哪几种类型／角色）。

    **登记了「类型 → 角色」那张映射就按它收**（kiro：``Prompt``／``AssistantMessage``），
    没登记的走老路（``accept_types``／``accept_roles``）。
    """
    if getattr(spec, "kind_roles", None):
        return _record_kind(record, spec) in dict(spec.kind_roles)
    if spec.accept_types and _record_kind(record, spec) not in spec.accept_types:
        return False
    if spec.accept_roles and str(record.get("role") or "") not in spec.accept_roles:
        return False
    return True


def _record_role(record: dict[str, Any], spec) -> str:
    """一条记录是谁说的（表里写角色在哪一格：``type`` 自己，还是 ``role`` 那一格）。"""
    if getattr(spec, "kind_roles", None):
        return dict(spec.kind_roles).get(_record_kind(record, spec), "")
    if spec.role_from_type:
        return _record_kind(record, spec)
    return str(record.get("role") or "")


def _record_text(record: dict[str, Any], spec) -> str:
    """一条记录里的正文（表里写它在哪一格，取不到时退到哪一格）。"""
    current: Any = record
    for part in spec.content_path.split("."):
        if not isinstance(current, dict) or part not in current:
            current = None
            break
        current = current[part]
    if current is None and spec.content_fallback:
        current = record.get(spec.content_fallback)
    return _block_text(current, spec)


def _jsonl_project(records: Sequence[dict[str, Any]], spec) -> str:
    """项目／工作目录（表里写从哪一格取）。"""
    if spec.project_mode == "jsonl-workspace":
        for record in records:
            if record.get("type") == "workspace-directories":
                directories = record.get("directories")
                if isinstance(directories, list):
                    for item in directories:
                        if isinstance(item, str) and item.strip():
                            return item.strip()
        return ""
    if spec.project_mode == "jsonl-field":
        for record in records:
            value = record.get(spec.project_field)
            if isinstance(value, str) and value.strip():
                return value.strip()
    return ""


def _jsonl_title(records: Sequence[dict[str, Any]], spec) -> str:
    """标题：**先问厂商自己起的名字**，没有才退到第一条那个角色说的话。

    两条路都在表里（**不按厂商分叉**）：

    1. ``title_record_type``／``title_record_field`` —— 厂商自己在 jsonl 里留了一条
       「这条会话叫什么」��记录（CodeBuddy／WorkBuddy 的 ``ai-title`` 带 ``aiTitle``）。
       这一格是**厂商起的人话**，比人随口打的第一句更好认。
    2. 退到第一条那个角色说的话（表里写角色是哪一格、是哪一种），
       并按 ``title_strip_wrapper`` 剥掉那层包裹 —— 厂商把**人说的那一句**裹在
       ``<user_query>`` 里，外面还压着 ``<system-reminder>`` ⇒ 不剥就是一句机器话。
    """
    if spec.title_record_type and spec.title_record_field:
        for record in records:
            if str(record.get("type") or "") != spec.title_record_type:
                continue
            value = record.get(spec.title_record_field)
            if isinstance(value, str) and value.strip():
                return value.strip()

    for record in records:
        if not _record_matches(record, spec):
            continue
        if _record_role(record, spec) != spec.title_role:
            continue
        text = _record_text(record, spec)
        if spec.title_strip_wrapper:
            text = _strip_wrapper(text, spec.title_strip_wrapper,
                                 getattr(spec, "strip_wrapper_mode", "inside"))
        if text:
            return text
    return ""


def _jsonl_updated(spec, directory: Path, jsonl: Path) -> str:
    """时间（表里写从哪儿取：文件修改时间／会话目录里的 ``state.json``）。"""
    if spec.updated_mode == "state-json":
        try:
            payload = json.loads((directory / jsonl.stem / "state.json").read_text(encoding="utf-8"))
            value = payload.get("updatedAt") or payload.get("createdAt")
            if isinstance(value, str) and value.strip():
                return value.strip()
        except (OSError, ValueError, TypeError, AttributeError):
            pass
    return _mtime_iso(jsonl)


def _norm_title(value: Any, norm: str) -> str:
    """标题怎么归一（表里写：原样／只留第一行）。"""
    text = "" if value is None else str(value)
    if not text.strip():
        return ""
    if norm == "first-line":
        return text.splitlines()[0][:120]
    return text[:120]


def _json_payload(raw: Any) -> Any:
    """一格里的 JSON（解不开就当没有）。"""
    data: Any = raw
    if isinstance(raw, (str, bytes)):
        try:
            data = json.loads(raw)
        except (json.JSONDecodeError, UnicodeDecodeError):
            return None
    return data


def _text_from_cell(mode: str, field: str, raw: Any) -> str:
    """一格里的正文怎么取（表里写：原样／JSON 里那一格）。"""
    if mode == "json-field":
        data = _json_payload(raw)
        value = data.get(field) if isinstance(data, dict) else None
        return value.strip() if isinstance(value, str) else ""
    return str(raw or "").strip()


def _first_user_line(con, spec, session_id: str) -> str:
    """去消息表取第一句人话（表里写那张表、那一列、怎么取字）。"""
    first = spec.first_user
    if first is None:
        return ""
    sql = (f"select {first.content_column} from {first.table} "
           f"where {first.id_column} = ? and {first.role_column} = ?")
    if first.require_content:
        sql += f" and {first.content_column} is not null"
    sql += f" order by {first.order_column} limit 1"
    try:
        row = con.execute(sql, (session_id, first.role_value)).fetchone()
    except sqlite3.Error:
        return ""
    text = _text_from_cell(first.text_mode, first.text_field, row[0] if row else "")
    return text.splitlines()[0][:120] if text else ""


def _sqlite_title(spec, spoken: str, values: dict[str, Any], session_id: str) -> str:
    """标题：先看人说的第一句，再看它自己起的名字，再退回会话号。"""
    if spec.title_source == "first-user" and spoken:
        return spoken
    own = _norm_title(values.get("title"), spec.title_norm)
    if own:
        return own
    fallback = _norm_title(values.get("title_fallback"), spec.title_norm)
    if fallback:
        return fallback
    return session_id[:120]


def _sqlite_project(spec, raw: Any) -> str:
    """项目／工作目录（表里写：哪一列／一列 JSON 列表）。"""
    if spec.project_mode == "column":
        return str(raw or "").strip()
    if spec.project_mode == "json-uri-list":
        try:
            parsed = json.loads(raw) if isinstance(raw, str) else raw
        except (json.JSONDecodeError, TypeError):
            return ""
        if isinstance(parsed, list) and parsed:
            return _file_uri_to_path(str(parsed[0]))
    return ""


def _sqlite_updated(spec, raw: Any) -> str:
    """时间（表里写：本地 ISO／epoch 毫秒）。"""
    if spec.updated_mode == "column-local":
        return _local_stamp(raw)
    if spec.updated_mode == "column-epoch-ms":
        return _epoch_stamp(raw)
    return ""


def _kv_messages(data: dict[str, Any], spec) -> list[dict[str, Any]]:
    """大块里的对话（表里写对话在哪、顺序在哪、气泡类型怎么分派）。"""
    cmap = data.get(spec.kv_map_key)
    if not isinstance(cmap, dict):
        return []
    order = [
        str(item.get("bubbleId"))
        for item in (data.get(spec.kv_order_key) or [])
        if isinstance(item, dict) and item.get("bubbleId")
    ] or list(cmap.keys())
    roles = {kind: role for kind, role in spec.kv_role_types}
    messages: list[dict[str, Any]] = []
    for bubble_id in order:
        bubble = cmap.get(bubble_id)
        if not isinstance(bubble, dict):
            continue
        role = roles.get(bubble.get("type"), "")
        if not role:
            continue
        text = ""
        for key in spec.kv_text_keys:
            value = bubble.get(key)
            if isinstance(value, str) and value.strip():
                text = value
                break
        if text:
            messages.append({"role": role, "text": text.strip(), "ts": ""})

    return messages


def _file_uri_to_path(uri: str) -> str:
    """``file:///d%3A/Projects/Plobi`` → ``d:\\Projects\\Plobi``；读不出就原样。"""
    from urllib.parse import unquote

    text = unquote(str(uri or "").strip())
    if text.lower().startswith("file:///"):
        text = text[8:]
    text = text.replace("/", "\\")
    if len(text) >= 2 and text[1] == ":":
        text = text[0].upper() + text[1:]

    return text


def _workspace_path(db: Path, spec, workspace_id: str) -> str:
    """工作区那一列指的是 ``workspaceStorage/<id>/workspace.json`` 里的一格。"""
    if not workspace_id:
        return ""
    candidate = db.parent.parent / "workspaceStorage" / workspace_id / "workspace.json"
    try:
        payload = json.loads(candidate.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return ""
    for key in spec.workspace_json_keys:
        value = payload.get(key) if isinstance(payload, dict) else None
        if isinstance(value, str) and value.strip():
            return _file_uri_to_path(value)

    return ""


def _sidecar(spec, directory: Path, session_id: str) -> dict[str, Any]:
    """旁挂的元数据文件（kiro 的 ``<会话号>.json``）：标题／工作目录／时间都在那儿。

    读不出来就交回空 dict（**不编一个值**）⇒ 调用方退回 jsonl 那一侧。
    """
    if not spec.sidecar_glob:
        return {}
    path = directory / spec.sidecar_glob.format(session_id=session_id)
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}

    return payload if isinstance(payload, dict) else {}


def _sidecar_title(sidecar: dict[str, Any], spec) -> str:
    """旁挂文件里的标题；**占位值不算标题**（kiro 的 ``[user]``／``None``）。"""
    if not sidecar or not spec.sidecar_title_field:
        return ""
    value = sidecar.get(spec.sidecar_title_field)
    if not isinstance(value, str):
        return ""
    text = value.strip()
    if not text or text in spec.title_placeholder_values:
        return ""

    return text


def _sidecar_project(sidecar: dict[str, Any], spec) -> str:
    """旁挂文件里的工作目录。"""
    if not sidecar or not spec.sidecar_project_field:
        return ""
    value = sidecar.get(spec.sidecar_project_field)
    if isinstance(value, str) and value.strip():
        return value.strip()

    return ""


def _sidecar_updated(sidecar: dict[str, Any], spec) -> str:
    """旁挂文件里的时间（ISO → 本地串）。"""
    if not sidecar or not spec.sidecar_updated_field:
        return ""
    value = sidecar.get(spec.sidecar_updated_field)
    if isinstance(value, (str, int, float)) and str(value).strip():
        return _local_stamp(value)

    return ""


def _project_file(spec, directory: Path) -> str:
    """工作目录写在旁挂那个**小文件**里（gemini 的 ``.project_root``，一行一个路径）。"""
    if not spec.project_file:
        return ""
    try:
        text = (directory / spec.project_file).read_text(encoding="utf-8", errors="replace")
    except OSError:
        return ""
    lines = [line.strip() for line in text.splitlines() if line.strip()]
    return lines[0] if lines else ""


def _header_updated(spec, header: dict[str, Any]) -> str:
    """时间写在**首记录**那一格（gemini 的 ``lastUpdated``）。"""
    if not spec.header_updated_field:
        return ""
    value = header.get(spec.header_updated_field)
    if isinstance(value, (str, int, float)) and str(value).strip():
        return _local_stamp(value)

    return ""


def _read_jsonl_dir(spec) -> list[dict[str, Any]]:
    """读法一：目录里一堆 ``*.jsonl``（Qoder、CodeBuddy、kiro、gemini）。"""
    root = _resolved(spec.root_resolver, spec.root_rule)
    if not root.is_dir():
        return []
    out: list[dict[str, Any]] = []
    # **两种摆法**（表里写）：``project-dir``＝``<根>/<项目>/<会话号>.jsonl``；
    # ``flat``＝``<根>/<会话号>.jsonl``（kiro：会话直接躺在根下，没有项目目录）。
    directories = ([root] if spec.layout == "flat"
                   else [item for item in root.iterdir() if item.is_dir()])
    for directory in directories:
        # 正文那层可能再套一个子目录（gemini：``chats/``）。
        holder = directory / spec.jsonl_subdir if spec.jsonl_subdir else directory
        if not holder.is_dir():
            continue
        for jsonl in holder.glob("*.jsonl"):
            if not SESSION_ID_RE.match(jsonl.stem):
                continue

            def build(jsonl=jsonl, directory=directory) -> dict[str, Any]:
                records = _records_head(jsonl)
                header = records[0] if records else {}
                sidecar = _sidecar(spec, directory, jsonl.stem)
                session_id = jsonl.stem
                if spec.header_id_field:
                    value = header.get(spec.header_id_field)
                    if isinstance(value, str) and value.strip():
                        session_id = value.strip()
                project = (_project_file(spec, directory)
                           or _sidecar_project(sidecar, spec)
                           or _jsonl_project(records, spec))
                # 标题：先看它自己起的（旁挂文件里那个），没有才退到 jsonl 那句人话。
                title = _sidecar_title(sidecar, spec) or _jsonl_title(records, spec)
                updated = (_header_updated(spec, header)
                           or _sidecar_updated(sidecar, spec)
                           or _jsonl_updated(spec, directory, jsonl))

                return {
                    **_entry(directory, jsonl, session_id=session_id, project=project,
                             title=title,
                             updated=updated,
                             sendable=_sendable_for(spec, project)),
                    "vendor": spec.vendor,
                }

            out.append(_cached_meta(jsonl, build))

    return out

def _read_sqlite_rows(spec) -> list[dict[str, Any]]:
    """读法二：一张表若干列（Marvis、agy、OpenCode）。"""
    db = _resolved(spec.db_resolver, spec.db_rule)
    if not db.is_file():
        return []
    columns: list[str] = []
    index: dict[str, int] = {}

    def add(key: str, column: str) -> None:
        if not column:
            return
        if column not in columns:
            columns.append(column)
        index[key] = columns.index(column)

    add("id", spec.id_column)
    add("title", spec.title_column)
    add("title_fallback", spec.title_fallback_column)
    add("project", spec.project_column)
    add("updated", spec.updated_column)
    sql = f"select {', '.join(columns)} from {spec.table}"
    if spec.order_by:
        sql += f" order by {spec.order_by}"
    out: list[dict[str, Any]] = []
    try:
        con = sqlite3.connect(f"file:{db.as_posix()}?mode=ro", uri=True)
        try:
            rows = con.execute(sql).fetchall()
            spoken = ({row[0]: _first_user_line(con, spec, row[0]) for row in rows}
                      if spec.first_user else {})
        finally:
            con.close()
    except sqlite3.Error:
        return []
    for row in rows:
        values = {key: row[pos] for key, pos in index.items()}
        session_id = str(values.get("id") or "")
        if not SESSION_ID_RE.match(session_id):
            continue
        title = _sqlite_title(spec, spoken.get(session_id, ""), values, session_id)
        project = _sqlite_project(spec, values.get("project"))
        entry: dict[str, Any] = {
            "id": session_id,
            "project": project,
            "sendable": _sendable_for(spec, project),
            "title": title,
        }
        if spec.emit_source_title:
            # 它自己起的会话名（多半是人写的标题）：另放一格，不丢信息。
            entry["source_title"] = _norm_title(values.get("title"), "first-line")
        entry["updated_at"] = _sqlite_updated(spec, values.get("updated"))
        entry["vendor"] = spec.vendor
        out.append(entry)

    return out


def _read_sqlite_kv_json(spec) -> list[dict[str, Any]]:
    """读法三：表头行 ＋ 一段 JSON 大块（Cursor）。

    **这台机器上读不出**（11-08 现读）：``composerHeaders`` 6 条全是 ``empty-window`` 的草稿
    或已归档，唯一那条真会话的 ``conversationMap`` 是空的 ⇒ 返回 0 条。
    这是**照实**：库在，但没有留下可读的对话——不是「它没有对话」，也不是「读坏了」。
    """
    db = _resolved(spec.db_resolver, spec.db_rule)
    if not db.is_file():
        return []
    columns: list[str] = []
    index: dict[str, int] = {}

    def add(key: str, column: str) -> None:
        if not column:
            return
        if column not in columns:
            columns.append(column)
        index[key] = columns.index(column)

    add("id", spec.id_column)
    add("workspace", spec.workspace_column)
    add("updated", spec.updated_column)
    add("updated_fallback", spec.updated_fallback_column)
    add("archived", spec.archived_column)
    sql = f"select {', '.join(columns)} from {spec.headers_table}"
    out: list[dict[str, Any]] = []
    try:
        con = sqlite3.connect(f"file:{db.as_posix()}?mode=ro", uri=True)
        try:
            for row in con.execute(sql).fetchall():
                values = {key: row[pos] for key, pos in index.items()}
                session_id = str(values.get("id") or "")
                if values.get("archived"):
                    continue
                if not SESSION_ID_RE.match(session_id):
                    continue
                if any(session_id.startswith(prefix) for prefix in spec.skip_id_prefixes):
                    continue
                if session_id in spec.skip_ids:
                    continue
                blob = con.execute(
                    f"select value from {spec.kv_table} where key = ?",
                    (f"{spec.kv_key_prefix}{session_id}",),
                ).fetchone()
                if not blob:
                    continue
                data = json.loads(blob[0])
                messages = _kv_messages(data, spec)
                first_user = next((m["text"] for m in messages if m["role"] == "user"), "")
                if not first_user:
                    continue
                stamp = values.get("updated") or values.get("updated_fallback")
                when = (time.strftime("%Y-%m-%dT%H:%M:%S", time.localtime(int(stamp) / 1000))
                        if stamp else "")
                project = _workspace_path(db, spec, str(values.get("workspace") or ""))
                out.append({
                    "id": session_id,
                    "project": project,
                    "sendable": _sendable_for(spec, project),
                    "title": first_user.splitlines()[0][:120],
                    "updated_at": when,
                    "vendor": spec.vendor,
                })
        finally:
            con.close()
    except (sqlite3.Error, json.JSONDecodeError, ValueError):
        return []

    return out


def _read_json_file(path: Path) -> dict[str, Any]:
    """读一份 JSON 对象（解不开就当没有——**不编一个值**）。"""
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}

    return payload if isinstance(payload, dict) else {}


def _read_json_session_dir(spec) -> list[dict[str, Any]]:
    """读法四：**每个会话一个目录**，里面两份 JSON（cline）。

    元数据那份是 ``<会话号>.json``，正文那份是 ``<会话号>.messages.json``；
    认元数据时**跳过正文那份**（它的文件名也匹配 ``*.json``）。
    """
    root = _resolved(spec.root_resolver, spec.root_rule)
    if not root.is_dir():
        return []
    out: list[dict[str, Any]] = []
    for directory in sorted(root.iterdir()):
        if not directory.is_dir():
            continue
        for meta_file in sorted(directory.glob(spec.meta_glob)):
            if spec.messages_glob and fnmatch(meta_file.name, spec.messages_glob):
                continue
            payload = _read_json_file(meta_file)
            if not payload:
                continue
            session_id = str(payload.get(spec.meta_id_field) or "").strip()
            if not SESSION_ID_RE.match(session_id):
                continue
            title = _norm_title(payload.get(spec.meta_title_field), spec.title_norm)
            if spec.title_strip_wrapper:
                title = _strip_wrapper(title, spec.title_strip_wrapper)
            project = str(payload.get(spec.meta_project_field) or "").strip()
            updated = _local_stamp(payload.get(spec.meta_updated_field))
            if not updated:
                updated = _local_stamp(payload.get(spec.meta_updated_fallback_field))
            out.append({
                "id": session_id,
                "project": project,
                "sendable": _sendable_for(spec, project),
                "title": (title or session_id).splitlines()[0][:120],
                "updated_at": updated,
                "vendor": spec.vendor,
            })

    return out


_GUI_AX_CHROME_LABELS = frozenset({
    "new chat", "settings", "help", "send", "close", "minimize", "maximize",
    "back", "forward", "reload", "search", "menu", "share", "edit", "delete",
    "新建对话", "新对话", "设置", "帮助", "发送", "关闭", "搜索", "菜单", "分享", "删除",
})


def _gui_ax_session_id(label: str) -> str:
    import hashlib

    digest = hashlib.sha1(label.encode("utf-8", "replace")).hexdigest()[:12]
    return f"gui-{digest}"


def _read_gui_ax(spec) -> list[dict[str, Any]]:
    """读法五：纯 GUI/网页客席，通过官方 ``cua-driver`` 后台读取侧边栏已有对话列表。"""
    from agent import external_offload as channel

    vendor = spec.vendor
    if not channel.gui_driver_ready(vendor):
        return []
    contract = channel.OFFLOAD_CONTRACT.get(vendor)
    app_name = str(getattr(contract, "gui_app", "") or "").strip()
    if not app_name:
        return []
    try:
        backend = channel._get_gui_backend()
        ok_focus, resolved_app, _ = channel._focus_gui_target(
            backend, app_name, is_web_gui=bool(getattr(contract, "gui_web_fallback", False)),
        )
        if not ok_focus:
            return []
        cap = backend.capture(mode="som", app=resolved_app)
        elements = getattr(cap, "elements", ()) or ()
    except Exception:  # noqa: BLE001 - GUI 不可用或窗口未开不拖垮列表
        return []

    skip_roles = ("textarea", "textfield", "textbox", "input", "combobox")
    left_items: list[str] = []
    all_items: list[str] = []
    seen: set[str] = set()
    for elem in elements:
        role = str(getattr(elem, "role", "") or "").lower()
        if any(r in role for r in skip_roles):
            continue
        label = str(getattr(elem, "label", "") or "").strip().splitlines()[0][:120]
        low = label.lower()
        if len(label) < 2 or low in _GUI_AX_CHROME_LABELS or low in seen:
            continue
        seen.add(low)
        all_items.append(label)
        bounds = getattr(elem, "bounds", None) or ()
        if len(bounds) >= 1 and isinstance(bounds[0], (int, float)) and bounds[0] < 520:
            left_items.append(label)

    chosen = (left_items or all_items)[:30]
    sendable = _sendable_for(spec, "")
    return [
        {
            "id": _gui_ax_session_id(title),
            "project": "",
            "sendable": sendable,
            "title": title,
            "updated_at": "",
            "vendor": vendor,
        }
        for title in chosen
    ]


def read_sessions(spec) -> list[dict[str, Any]]:
    """**通用会话读取器**：一个入口，五种形状（真源表里写哪一种）。

    若同一家插件同时声明了文件/库会话与允许网页回退的 GUI 腿（如统一后的 Gemini 插件），
    会自动合并读取侧边栏 GUI 会话（``gui-...``），避免把同一软件拆成两个插件。
    """
    rows: list[dict[str, Any]] = []
    if spec.shape == "jsonl-dir":
        rows = _read_jsonl_dir(spec)
    elif spec.shape == "sqlite-rows":
        rows = _read_sqlite_rows(spec)
    elif spec.shape == "sqlite-kv-json":
        rows = _read_sqlite_kv_json(spec)
    elif spec.shape == "json-session-dir":
        rows = _read_json_session_dir(spec)
    elif spec.shape == "gui-ax":
        return _read_gui_ax(spec)
    from agent import external_offload as channel

    contract = channel.OFFLOAD_CONTRACT.get(spec.vendor)
    if contract is not None and getattr(contract, "gui_web_fallback", False) and channel.has_gui_entry(contract):
        seen_ids = {str(item.get("id") or "") for item in rows}
        for gui_item in _read_gui_ax(spec):
            if str(gui_item.get("id") or "") not in seen_ids:
                rows.append(gui_item)
    return rows

def all_sessions() -> list[dict[str, Any]]:
    now = time.time()
    if _ALL_CACHE["rows"] and now - float(_ALL_CACHE["at"]) < _ALL_TTL:
        return list(_ALL_CACHE["rows"])
    sessions: list[dict[str, Any]] = []
    # **一家坏不掀整格**（11-14 现读修）：六家各一个读取器，其中任何一家抛异常，
    # 以前整份 `all_sessions()` 就抛 ⇒ `session_sources()` 抛 ⇒ 左栏「外部会话」整格 500。
    # （现读的真样本：agy 那家读 `last_modified_time` 时越界，`OSError [Errno 22]`。）
    # ⇒ 现在逐家兜住：**这一家少几条或一条没有，其余五家照常出数**。
    # （读取器本身在真源表里：``SESSION_SPECS`` 一家一行 ⇒ 加一家不用改这个函数。）
    for spec in SESSION_SPECS.values():
        try:
            sessions.extend(read_sessions(spec))
        except Exception:  # noqa: BLE001 - 一家读不动不是整格的理由
            continue
    # 纯 ACP 客席没有会话库读法 ⇒ 它们那几条从我们自己的台账补上（见 ``acp_ledger``）。
    sessions.extend(_acp_sessions())
    sessions.sort(key=lambda item: str(item.get("updated_at") or ""), reverse=True)
    _ALL_CACHE["rows"] = sessions
    _ALL_CACHE["at"] = now

    return list(sessions)


def session_sources() -> list[dict[str, Any]]:
    """设置那一屏要看的：这台上每家外部软件、会话在哪、读不读得动、能不能说。"""
    counts: dict[str, int] = {}
    for item in all_sessions():
        counts[item["vendor"]] = counts.get(item["vendor"], 0) + 1

    sources: list[dict[str, Any]] = []
    for vendor, spec in SESSION_SPECS.items():
        db = _resolved(spec.db_resolver, spec.db_rule) if spec.db_rule.candidates else None
        root = (_resolved(spec.root_resolver, spec.root_rule)
                if spec.shape in ("jsonl-dir", "json-session-dir")
                else (db.parent if db is not None else Path()))
        readable = True
        reason = ""
        if spec.shape == "gui-ax":
            from agent import external_offload as channel

            readable = bool(channel.gui_driver_ready(vendor))
            reason = "" if readable else (spec.missing_reason or "cua-driver 或对应窗口未就绪")
        elif spec.readable_mode == "db-exists":
            # 库在 = 读得动；库不在 ⇒ 照实说没找到，**不说成「它没有对话」**。
            readable = bool(db is not None and db.is_file())
            reason = "" if readable else spec.missing_reason
        elif spec.readable_mode == "db-and-sessions":
            # 库在但一条会话都没有 ⇒ 照实说没留下（它装了、库在，只是里面没有可读的内容）。
            readable = bool(db is not None and db.is_file())
            reason = "" if readable else spec.missing_reason
            if readable and not counts.get(vendor, 0):
                readable = False
                reason = spec.empty_reason
        sources.append({
            "readable": readable,
            "reason": reason,
            "root": "" if spec.shape == "gui-ax" else str(root),
            "sessions": counts.get(vendor, 0),
            "sendable": vendor in SENDABLE,
            "vendor": vendor,
        })

    # 账上有、这里却没有读法的家（纯 ACP 客席）：也照实出一行。
    # 两件事都得说出来：**读不动它们的库**是事实，**会话号在我们账上**也是事实。
    acp_rows = _acp_sessions()
    known = {item["vendor"] for item in acp_rows}
    for vendor in sorted(known - set(SESSION_SPECS)):
        mine = [item for item in acp_rows if item["vendor"] == vendor]
        sources.append({
            "readable": False,
            "reason": "这家没有本地会话库读法；从 Plobi 派过去的活按会话号记在账上",
            "root": "",
            "sessions": len(mine),
            "sendable": any(item["sendable"] for item in mine),
            "vendor": vendor,
        })

    return sources


# ── Plobi 侧的会话账本：改名 / 置顶 / 归档 / 删除（回收站）────────────────
#
# 用户 10-28 拍：首席要像他一样「支配」这些对话。账本只放**我们这一侧**——
# Qoder 桌面 App 的索引是另一套（实测不认 CLI 写的会话），所以名字只在 Plobi 里生效。
# 删除是**搬家**，永远不 rm：搬到 `$PLOBI_HOME/external_sessions/trash/…`，账本记原路径，可恢复。

INDEX_VERSION = 1


def index_file() -> Path:
    from plobi_constants import get_plobi_home

    return get_plobi_home() / "external_sessions" / "index.json"


def _load_index() -> dict[str, Any]:
    try:
        payload = json.loads(index_file().read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return {}
    return payload if isinstance(payload, dict) else {}


def _save_index(payload: dict[str, Any]) -> bool:
    path = index_file()
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_suffix(".tmp")
        tmp.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
        os.replace(tmp, path)
    except OSError:
        return False

    return True


def _agent_index(payload: dict[str, Any], agent: str) -> dict[str, Any]:
    entries = payload.get(agent)
    if not isinstance(entries, dict):
        entries = {}
        payload[agent] = entries

    return entries


def _key(vendor: str, session_id: str) -> str:
    return f"{vendor}:{session_id}"


def _entry_for_session(entries: dict[str, Any], vendor: str, session_id: str) -> dict[str, Any]:
    entry = entries.get(_key(vendor, session_id))
    return entry if isinstance(entry, dict) else {}


def update_entry(
    agent: str, vendor: str, session_id: str, *,
    title: Optional[str] = None, pinned: Optional[bool] = None, archived: Optional[bool] = None,
    model: Optional[str] = None, permission_level: Optional[str] = None,
) -> dict[str, Any]:
    """改名 / 置顶 / 归档 / 会话预设。只记这一家这一条，别处不动。

    `model` / `permission_level` 是 **Plobi 侧的会话预设**（下次从 Plobi 续接时用），
    不是去改对方软件里那条会话。传空串＝清掉那一格；传 None＝不动。
    """
    if vendor not in _known_vendors():
        return {"ok": False, "status": 400, "error": "不认识这家软件"}
    if not SESSION_ID_RE.match(str(session_id or "")):
        return {"ok": False, "status": 400, "error": "会话号不是可执行形状"}
    payload = _load_index()
    entries = _agent_index(payload, agent)
    entry = dict(_entry_for_session(entries, vendor, session_id))
    if title is not None:
        entry["title"] = str(title).strip()[:120]
    if pinned is not None:
        entry["pinned"] = bool(pinned)
    if archived is not None:
        entry["archived"] = bool(archived)
    if model is not None:
        value = str(model).strip()
        if value:
            entry["model"] = value[:160]
        else:
            entry.pop("model", None)
    if permission_level is not None:
        value = str(permission_level).strip().lower()
        if value:
            entry["permission_level"] = value
        else:
            entry.pop("permission_level", None)
    entries[_key(vendor, session_id)] = entry
    if not _save_index(payload):
        return {"ok": False, "status": 500, "error": "账本写不进去（磁盘只读？）"}

    return {"ok": True, "data": {"entry": entry}}


def prefs_for_agent(agent_name: str, vendor: str, session_id: str) -> dict[str, Any]:
    """这条会话在 Plobi 侧记下的模型 / 权限预设（没记就是 None）。"""
    entry = _entry_for(agent_name)
    if entry is None:
        return {"model": None, "permission_level": None}
    key = entry.name if hasattr(entry, "name") else agent_name
    record = _entry_for_session(_agent_index(_load_index(), key), vendor, session_id)

    return {
        "model": record.get("model") or None,
        "permission_level": record.get("permission_level") or None,
    }


def set_prefs_for_agent(
    agent_name: str, vendor: str, session_id: str, *,
    model: Optional[str] = None, permission_level: Optional[str] = None,
) -> dict[str, Any]:
    """给一条会话写预设。先确认这条会话真的在名单里，再落到账本。"""
    from plobi.delegation.external_capabilities import supports, unsupported_note

    for action in (("model" if model is not None else None), ("permission" if permission_level is not None else None)):
        if action and not supports(vendor, action):
            return {"ok": False, "status": 400, "error": unsupported_note(vendor, action)}
    if not _in_agent_scope(agent_name, vendor, session_id):
        return {"ok": False, "status": 404, "error": "这条会话不在这个 Agent 的名单里"}
    if _locate(vendor, session_id) is None:
        return {"ok": False, "status": 404, "error": "没发现这条会话"}

    result = update_entry(agent_name, vendor, session_id, model=model, permission_level=permission_level)
    if not result.get("ok"):
        return result

    spec = capabilities_for(vendor)
    result["data"]["apply_on_send"] = bool(spec and spec.apply_on_send)
    result["data"]["note"] = (
        "预设已记下；续接时会自动带上。"
        if result["data"]["apply_on_send"]
        else "预设已记下，但这家续接时还不能自动应用——只作为 Plobi 侧的设置，不是改对方软件里那条会话。"
    )

    return result


def _vendor_root(vendor: str) -> Path:
    return {
        VENDOR_QODER: qoder_root(),
        VENDOR_CODEBUDDY: codebuddy_root(),
        VENDOR_AGY: agy_brain_root(),
    }.get(vendor, Path(""))


def _session_payload_paths(vendor: str, session_id: str) -> list[Path]:
    """这一条会话在本机上的落盘物：Qoder/CodeBuddy 是 jsonl(+state 目录)，agy 是 brain 目录。"""
    paths: list[Path] = []
    if vendor in (VENDOR_QODER, VENDOR_CODEBUDDY):
        root = _vendor_root(vendor)
        if not root.is_dir():
            return []
        for jsonl in root.glob(f"*/{session_id}.jsonl"):
            paths.append(jsonl)
            state = jsonl.parent / session_id
            if state.is_dir():
                paths.append(state)
    elif vendor == VENDOR_AGY:
        brain = agy_brain_root() / session_id
        if brain.is_dir():
            paths.append(brain)

    return paths


def delete_entry(agent: str, vendor: str, session_id: str) -> dict[str, Any]:
    """删除＝搬到回收站。数据库那两家（Marvis/Cursor）只隐藏，不动它们的库。"""
    if vendor not in _known_vendors():
        return {"ok": False, "status": 400, "error": "不认识这家软件"}
    if not SESSION_ID_RE.match(str(session_id or "")):
        return {"ok": False, "status": 400, "error": "会话号不是可执行形状"}
    if _locate(vendor, session_id) is None:
        return {"ok": False, "status": 404, "error": "没发现这条会话"}

    payload = _load_index()
    entries = _agent_index(payload, agent)
    paths = _session_payload_paths(vendor, session_id)
    moved: list[dict[str, str]] = []
    trash_dir: Optional[Path] = None
    if paths:
        stamp = time.strftime("%Y%m%d-%H%M%S")
        trash_dir = index_file().parent / "trash" / vendor / f"{session_id}-{stamp}"
        try:
            trash_dir.mkdir(parents=True, exist_ok=True)
            root = _vendor_root(vendor).resolve()
            for path in paths:
                resolved = path.resolve()
                if root not in resolved.parents and resolved != root:
                    return {"ok": False, "status": 400, "error": "目标不在那家软件的目录里，拒绝搬"}
                target = trash_dir / resolved.name
                os.replace(resolved, target)
                moved.append({"from": str(path), "to": str(target)})
        except OSError as exc:
            return {"ok": False, "status": 500, "error": f"搬去回收站失败：{exc}"}

    entry = dict(_entry_for_session(entries, vendor, session_id))
    entry["deleted"] = {
        "at": time.strftime("%Y-%m-%dT%H:%M:%S"),
        "moved": moved,
        "trash": str(trash_dir) if trash_dir else "",
        "hid_only": not paths,
    }
    entries[_key(vendor, session_id)] = entry
    if not _save_index(payload):
        return {"ok": False, "status": 500, "error": "账本写不进去（磁盘只读？）"}

    return {"ok": True, "data": {"deleted": entry["deleted"]}}


def restore_entry(agent: str, vendor: str, session_id: str) -> dict[str, Any]:
    payload = _load_index()
    entries = _agent_index(payload, agent)
    entry = dict(_entry_for_session(entries, vendor, session_id))
    deleted = entry.get("deleted")
    if not isinstance(deleted, dict):
        return {"ok": False, "status": 409, "error": "账本里没有这一条的删除记录"}
    for item in deleted.get("moved") or []:
        if not isinstance(item, dict):
            continue
        src = Path(str(item.get("to") or ""))
        dst = Path(str(item.get("from") or ""))
        try:
            if src.exists():
                dst.parent.mkdir(parents=True, exist_ok=True)
                os.replace(src, dst)
        except OSError as exc:
            return {"ok": False, "status": 500, "error": f"搬回来失败：{exc}"}
    entry.pop("deleted", None)
    entries[_key(vendor, session_id)] = entry
    if not _save_index(payload):
        return {"ok": False, "status": 500, "error": "账本写不进去（磁盘只读？）"}

    return {"ok": True, "data": {"entry": entry}}


# ── 「这条会话归谁」：账本顶层的 `_owners` 段（WP-EXTERNAL-THREAD-OWNER §2.1）──
#
# 用户 11-22 拍：**归属由 Principal 自己判**，不靠代码猜标题（「毕竟有些会话看标题
# 是看不出来的」）。于是账本里长出**一份归属名单**：一条会话可以同时记在几个首席名下
# （用户 11-22 二次拍板：「其实我觉得一个会话可以多归属的。没必要限制单归属」——
# 前半程聊建模、后半程说写稿的活，硬塞给一个人就是失真），改归属就是改这份名单。
# 与 `relevance.json` 的关系是**并列不是替换**——那边是「每个 Agent 各记一条与它有关
# 的 bool」（同一会话可以既 A 说有关、B 没说话＝多份意见），这里是「这一条归谁」
# （一份名单）；老段原样留着当中立兜底。
#
# 四个语义**必须分得开**（这一笔的要害）：
#   * **没有这条记录** ⇒ 没人判过 ⇒ 走老那条四层判链，行为与今天一个字不差；
#   * **`owners=[]`**  ⇒ 判过了、明确无主／待重判 ⇒ `related=None`；
#   * **`owners=["A"]`** ⇒ A 得 True，**其余所有首席得 False**（判过就是判过）；
#   * **`owners=["A","B"]`** ⇒ A、B 都得 True，其余得 False。
#
# **兼容早期单值形**：读到字符串形 `owner` ⇒ 当 `[owner]` 用；`owner=""` ⇒ 当 `[]` 用。
# 旧账本一律**不迁移、不报错**。

#: 账本顶层的**保留段**。下划线打头 ⇒ 与 agent 名不可能撞（名册里的名字不带这个形状），
#: 而 `_agent_index()` 只按 agent 名取桶，也不会把这段读成某一家的会话。
OWNERS_KEY = "_owners"

#: 软约束（**只提示、不拦截**，用户明确说不是受控词表）：语义标签的建议词表。
PURPOSE_HINTS = ("建模仿真", "代码改动", "资料调研", "文档写作", "数据处理", "排障诊断", "其他")
#: 软约束：会话名的建议形状与长度（只进 `notes`，绝不写成 400）。
TITLE_SHAPE_HINT = "[<首席名>] <这件事>"
TITLE_SOFT_LIMIT = 40


def _owners_of(payload: dict[str, Any]) -> dict[str, Any]:
    """账本里那一整段 `_owners`。旧账本没有这一段 ⇒ `{}`（**不迁移、不报错**）。"""
    owners = payload.get(OWNERS_KEY)
    return owners if isinstance(owners, dict) else {}


def owners_snapshot() -> dict[str, Any]:
    """只读：`_owners` 的当前形状（键＝`<vendor>:<id>`），判归属前后都能照一眼。"""
    return {
        str(key): dict(value)
        for key, value in _owners_of(_load_index()).items()
        if isinstance(value, dict)
    }


def roster_names() -> Optional[set[str]]:
    """名册上**现在还在**的首席名单。

    返回 `None` ＝ 名册读不出来（工具外面那一层没起来？）——这与「名册里一个人都没有」
    是两句不同的话：前者不能拿来做拒绝依据（会把所有人的判断全打回去），后者可以。
    """
    try:
        from plobi.agents.registry import AgentRegistry

        agents = AgentRegistry.load().agents
    except Exception:  # noqa: BLE001 - 名册读不动 ≠ 账本有错
        return None
    if isinstance(agents, dict):
        return {str(name) for name in agents}
    names: set[str] = set()
    for item in agents or ():
        name = str(getattr(item, "name", "") or "").strip()
        if name:
            names.add(name)

    return names


def normalize_owners(raw: Any) -> list[str]:
    """把参数／记录里那一格读成**名单**（用户 11-22：一条会话可以多归属）。

    * 数组 ⇒ 原样（去掉空串与重复，保序）；
    * 字符串 ⇒ 当**一个人**（兼容早期的单值形 `owner="某首席"`），空串 ⇒ `[]`；
    * 什么都没有 ⇒ `[]`。
    """
    if isinstance(raw, str):
        raw = [raw]
    if not isinstance(raw, (list, tuple, set)):
        return []
    out: list[str] = []
    for item in raw:
        name = str(item or "").strip()
        if name and name not in out:
            out.append(name)

    return out


def record_owners(record: Any) -> list[str]:
    """一条 `_owners` 记录里的名单：**先读 `owners`**；老账本只有单值 `owner` ⇒ 当 `[owner]` 用、
    `owner=""` ⇒ 当 `[]` 用（不迁移、不报错）。"""
    if not isinstance(record, dict):
        return []
    if "owners" in record:
        return normalize_owners(record.get("owners"))

    return normalize_owners(record.get("owner"))


def _owner_verdict(
    record: Any, mine: str, roster: Optional[set[str]],
) -> tuple[Optional[bool], str]:
    """把一条 `_owners` 记录读成「这条对 `mine` 而言相关吗」。

    返回值第二格是 `related_source`：`owner`（判过的说了算）／`owner-gone`
    （名单里的人名册里已经查不到 ⇒ 按无主处理，**不许**当 False 把会话藏起来）。

    **名单语义**（§2.1）：我在名单里 ⇒ True；我不在 ⇒ False；名单是空的 ⇒ None。
    名单里查不到的人**逐个剔掉**（那个首席改名／删了），全剔光了按 `[]` 处理并报 `owner-gone`。
    """
    if not isinstance(record, dict):
        return None, "none"
    names = record_owners(record)
    if not names:
        return None, "owner"            # 判过了：无主／待重判
    if roster is not None:
        names = [name for name in names if name in roster]
        if not names:
            return None, "owner-gone"   # 全都不在了 ⇒ 按 [] 处理，但不藏
    if not mine:
        return None, "owner"            # 通览（没有「我」这一行）：只报它归谁

    return (mine in names), "owner"     # 在名单里就相关，不在就不相关（几个人可以都真）


def _gone_note(record: Any) -> str:
    """名单里的人查不到了 ⇒ 一句人话（**绝不**把会话藏起来）。"""
    names = record_owners(record)
    who = "、".join(f"「{name}」" for name in names) or "「（空）」"
    people = "这些人" if len(names) > 1 else "这个人"

    return f"这条原先判给 {who}，名册里已经没有{people} ⇒ 先按无主处理，请重判归属"


def _soft_notes(owners: Sequence[str], title: str, purpose: str) -> list[str]:
    """软约束的提示语（只提示，不拦截、不写 400）。"""
    notes: list[str] = []
    if title:
        if len(title) > TITLE_SOFT_LIMIT:
            notes.append(f"会话名 {len(title)} 字，建议压到 {TITLE_SOFT_LIMIT} 字内：{title[:24]}…")
        if owners and not any(title.startswith(f"[{name}]") for name in owners):
            notes.append(f"会话名建议起成「{TITLE_SHAPE_HINT}」（软约束，不是必须）：现在叫「{title}」")
    if purpose and purpose not in PURPOSE_HINTS:
        notes.append(f"语义标签「{purpose}」不在建议词表里（照收，不用改）")

    return notes


def assign_owner(items: Sequence[dict[str, Any]], *, by: str = "") -> dict[str, Any]:
    """Principal 判归属（§2.4）：批量写 `_owners`，**逐条**回报成没成。

    * `owners=[]` ⇒ 解除归属（回到待判），**不是**「没有这条记录」（两者语义不同）；
    * `owners` 可以传数组（多归属），也兼容直接传字符串（内部包成数组）；
    * `title` / `purpose` 缺键 ⇒ 不动那一格；传空串 ⇒ 清掉那一格；
    * `vendor` / `id` / `owners` 里**每个**非空名字 任一不过 ⇒ 这一条**不写**，
      原因摆在那一条的结果里（不落半条脏数据）。

    整批一次落盘（沿用 `_save_index()` 的 tmp ＋ `os.replace`），不另写一套。
    """
    roster = roster_names()
    payload = _load_index()
    owners = _owners_of(payload)
    payload[OWNERS_KEY] = owners
    written: list[dict[str, Any]] = []
    rejected: list[dict[str, Any]] = []
    notes: list[str] = []
    for raw in items or ():
        item = raw if isinstance(raw, dict) else {}
        vendor = str(item.get("vendor") or "").strip().lower()
        session_id = str(item.get("id") or "").strip()
        names = record_owners({"owners": item["owners"]}) if "owners" in item \
            else normalize_owners(item.get("owner"))
        problem = ""
        if not vendor or vendor not in _known_vendors():
            problem = f"不认识这家软件：{vendor or '（空）'}（认得：{'、'.join(_known_vendors()) or '无'}）"
        elif not SESSION_ID_RE.match(session_id):
            problem = f"会话号不是可执行形状：{session_id[:60] or '（空）'}"
        elif roster is not None:
            # **逐个**校验：有任何一个不在名册就说清是哪一个，整条不写（别落半条脏数据）。
            unknown = [name for name in names if name not in roster]
            if unknown:
                problem = (f"名册里没有这个人：{'、'.join(unknown)}"
                           f"（可判给：{'、'.join(sorted(roster)) or '（名册是空的）'}）")
        if problem:
            rejected.append({"vendor": vendor, "id": session_id, "ok": False, "reason": problem})
            continue

        key = _key(vendor, session_id)
        record = dict(owners.get(key)) if isinstance(owners.get(key), dict) else {}
        record.pop("owner", None)      # 单值形是早期的形状：改成就写名单，不留两份真源
        record["owners"] = list(names)
        for field, limit in (("title", 120), ("purpose", 60)):
            if field not in item:
                continue
            value = str(item.get(field) or "").strip()
            if value:
                record[field] = value[:limit]
            else:
                record.pop(field, None)
        record["by"] = str(by or "").strip()
        record["at"] = datetime.now().strftime("%Y-%m-%dT%H:%M:%S")
        owners[key] = record
        written.append({
            "vendor": vendor,
            "id": session_id,
            "ok": True,
            "owners": list(names),
            "title": str(record.get("title") or ""),
            "purpose": str(record.get("purpose") or ""),
            "note": "已清空归属（回到待判）" if not names else "",
        })
        notes.extend(_soft_notes(names, str(record.get("title") or ""), str(record.get("purpose") or "")))

    if not written:
        # 一条都没写成 ⇒ 账本**一个字节都不动**（不落脏数据），原因逐条摆出来。
        if roster is None:
            notes.append("名册读不出来（工具外面那一层没起来？）⇒ 没法校验 owners，先不写。")
        return {"ok": False, "written": [], "rejected": rejected, "notes": _dedupe(notes)}
    if not _save_index(payload):
        return {"ok": False, "status": 500, "error": "账本写不进去（磁盘只读？）",
                "written": [], "rejected": rejected + [
                    {**item, "ok": False, "reason": "账本写不进去，这一条没落地"} for item in written
                ], "notes": _dedupe(notes)}
    if roster is None:
        notes.append("名册读不出来（工具外面那一层没起来？）⇒ 这一批的 owners 未校验，已照写。")

    return {"ok": not rejected, "written": written, "rejected": rejected,
            "notes": _dedupe(notes), "roster_checked": roster is not None}


def _dedupe(items: Sequence[str]) -> list[str]:
    seen: set[str] = set()
    out: list[str] = []
    for item in items:
        text = str(item or "").strip()
        if text and text not in seen:
            seen.add(text)
            out.append(text)

    return out


def sessions_overview(agent_name: str = "") -> dict[str, Any]:
    """**通览全量候选**（指挥判归属时的那一屏）：不按某个人过滤，每条都带它归谁。

    与 `sessions_for_agent` 的差别只有两点：① 不筛 `related`；② 每条多两格
    `owners`（名单）／`purpose`——要一条条判，看的正是这两格。
    """
    payload = _load_index()
    owners = _owners_of(payload)
    roster = roster_names()
    entry = _entry_for(agent_name) if str(agent_name or "").strip() else None
    mine = str(getattr(entry, "name", "") or "")
    agent_key = mine or str(agent_name or "").strip()
    ledger = _agent_index(payload, agent_key) if agent_key else {}
    marks = load_marks(agent_key) if agent_key else {}
    dispatch = _plobi_dispatch_owners() if entry is not None else {}
    sessions: list[dict[str, Any]] = []
    for session in all_sessions():
        record = _entry_for_session(ledger, session["vendor"], session["id"])
        if isinstance(record.get("deleted"), dict):
            continue
        held = owners.get(_key(session["vendor"], session["id"]))
        if isinstance(held, dict):
            related, source = _owner_verdict(held, mine, roster)
        elif entry is not None:
            related, source = _related(entry, session, marks, dispatch, owners=owners, roster=roster)
        else:
            related, source = None, "unknown"
        row = {
            **session,
            "owners": record_owners(held),
            "purpose": str((held or {}).get("purpose") or "") if isinstance(held, dict) else "",
            "related": related,
            "related_source": source,
        }
        if source == "owner-gone":
            row["owner_note"] = _gone_note(held)
        sessions.append(row)
    sessions.sort(key=lambda item: str(item.get("updated_at") or ""), reverse=True)

    return {
        "scope": "all",
        "reason": "" if sessions else "这台机器上还没发现可读的外部会话",
        "sessions": sessions,
        "sources": session_sources(),
    }


# ── 首席的归属过滤 ─────────────────────────────────────────────────────────

def _marks_file() -> Path:
    from plobi_constants import get_plobi_home

    return get_plobi_home() / "external_sessions" / "relevance.json"


def load_marks(agent: str) -> dict[str, bool]:
    try:
        payload = json.loads(_marks_file().read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return {}
    marks = payload.get(agent) if isinstance(payload, dict) else None
    if not isinstance(marks, dict):
        return {}

    return {str(key): bool(value) for key, value in marks.items()}


def mark_sessions(agent: str, items: Iterable[dict[str, Any]]) -> int:
    """首席自己的判断落进 sidecar（atomic replace）。返回写进几条。"""
    path = _marks_file()
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
        if not isinstance(payload, dict):
            payload = {}
    except (OSError, json.JSONDecodeError):
        payload = {}
    current = payload.get(agent)
    if not isinstance(current, dict):
        current = {}
    written = 0
    for item in items:
        vendor = str(item.get("vendor") or "").strip()
        session_id = str(item.get("id") or "").strip()
        if vendor not in _known_vendors():
            continue
        if not SESSION_ID_RE.match(session_id):
            continue
        if not isinstance(item.get("related"), bool):
            continue
        current[f"{vendor}:{session_id}"] = item["related"]
        written += 1
    payload[agent] = current
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_suffix(".tmp")
        tmp.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
        os.replace(tmp, path)
    except OSError:
        return 0

    return written


def _norm(path: Any) -> str:
    return str(path or "").strip().replace("\\", "/").rstrip("/").lower()


def _entry_for(agent_name: str):
    from plobi.agents.registry import AgentRegistry

    return AgentRegistry.load().agents.get(str(agent_name or "").strip())


def _project_paths(entry) -> list[str]:
    paths = list(getattr(entry, "project_paths", ()) or ())
    primary = str(getattr(entry, "project_path", "") or "").strip()
    if primary and primary not in paths:
        paths.insert(0, primary)

    return [str(path) for path in paths if str(path or "").strip()]


def _identity_words(entry) -> list[str]:
    words = [str(getattr(entry, "name", "") or ""), str(getattr(entry, "display_name", "") or "")]
    for path in _project_paths(entry):
        tail = path.replace("\\", "/").rstrip("/").rsplit("/", 1)[-1]
        if tail:
            words.append(tail)

    return [word.strip().lower() for word in words if len(word.strip()) >= 2]


def _plobi_dispatch_owners() -> dict[str, str]:
    """**Plobi 自己派出去的活**：那家自己的会话号 → 派它的那个 agent（空串＝不知道是谁派的）。

    真源是台账（``offload_rounds.jsonl``）：每一行有 ``external_session``（那家自己的
    会话号）与 ``reply_to``（派活那个 agent 的名字）。台账里没有 ⇒ 不是我们派的。

    **读不出来就当没有**（不猜）：台账读不动时返回空表 ⇒ 判据退回老样子。
    """
    try:
        from plobi.delegation.offload import RoundLedger

        rows = RoundLedger().rows()
    except Exception:  # noqa: BLE001 - 台账读不动 ≠ 「没有这趟活」
        return {}
    out: dict[str, str] = {}
    for row in rows:
        sid = str(row.get("external_session") or "").strip()
        if not sid:
            continue
        out[sid] = str(row.get("reply_to") or "").strip()
    return out


def _related(
    entry,
    session: dict[str, Any],
    marks: dict[str, bool],
    dispatch: Optional[dict[str, str]] = None,
    *,
    owners: Optional[dict[str, Any]] = None,
    roster: Optional[set[str]] = None,
) -> tuple[Optional[bool], str]:
    key = f"{session['vendor']}:{session['id']}"

    # ── **判过的说了算**（`WP-EXTERNAL-THREAD-OWNER` §2.2 第一步）────────────
    # 用户 11-22：「有些会话看标题是看不出来的」⇒ 归属由 Principal 自己给，
    # 给了就按它的判，不再拿标题字串去猜。没判过（没有这条记录）⇒ 落到下面那条老链，
    # 一个字不改。`owners` 由调用方**整轮只读一次盘**传进来（别每条会话读一遍）。
    held = owners.get(key) if isinstance(owners, dict) else None
    if isinstance(held, dict):
        return _owner_verdict(held, str(getattr(entry, "name", "") or ""), roster)

    if key in marks:
        return marks[key], "l2"

    # ── 这一条是 **Plobi 自己派出去的活**（11-17）────────────────────────
    # 判据在**台账**里（那一趟的 external_session ＋ 派它的那个 agent 的名字），
    # 不靠目录猜：会话目录是派活工作区（``<家>/offload/<日期>``），不是任何人的
    # 项目目录 ⇒ 照老规矩会命中 path-miss 判成「无关」，于是它自己的活它自己也接不上。
    if dispatch is None:
        dispatch = _plobi_dispatch_owners()
    owner = dispatch.get(str(session.get("id") or ""))
    if owner is not None:
        mine = str(getattr(entry, "name", "") or "")
        if not owner:
            return None, "plobi"        # 是我们派的，但不知道是谁派的 ⇒ 留给首席判
        if owner == mine:
            return True, "plobi"        # 就是它派的 ⇒ 它自己的活
        return None, "plobi-other"      # 别的 agent 派的 ⇒ 不是「无关」，是待判断

    project = _norm(session.get("project"))
    project_paths = _project_paths(entry)
    for path in project_paths:
        base = _norm(path)
        if project and (project == base or project.startswith(f"{base}/")):
            return True, "path"

    haystack = f"{session.get('title') or ''} {session.get('project') or ''}".lower()
    for word in _identity_words(entry):
        if word in haystack:
            return True, "title"

    # 会话自己写明在哪个目录，而这个 Agent 的目录是另一处 ⇒ 不是它的活，不必留给人再判一遍。
    # 没有目录（Marvis）或 Agent 没登记目录的，仍然留给首席判。
    if project and project_paths:
        return False, "path-miss"

    return None, "unknown"


def sessions_for_agent(agent_name: str) -> dict[str, Any]:
    entry = _entry_for(agent_name)
    if entry is None:
        return {"projects": [], "reason": f"名册里没有 {agent_name}", "sessions": [], "sources": session_sources()}

    marks = load_marks(entry.name if hasattr(entry, "name") else agent_name)
    agent_key = entry.name if hasattr(entry, "name") else agent_name
    payload = _load_index()
    ledger = _agent_index(payload, agent_key)
    #: 台账里那些「Plobi 派出去的活」——**整轮只读一次**（每条会话读一遍太浪费）。
    dispatch = _plobi_dispatch_owners()
    #: 「这条归谁」那一段也**整轮只读一次**；名册同理（只在有人判过时才用得上）。
    owners = _owners_of(payload)
    roster = roster_names() if owners else None
    sessions = []
    for session in all_sessions():
        record = _entry_for_session(ledger, session["vendor"], session["id"])
        if isinstance(record.get("deleted"), dict):
            # 删掉的是**读数**：它还在盘上（或只在账本里藏着），但这一屏不再列。
            continue
        related, source = _related(entry, session, marks, dispatch, owners=owners, roster=roster)
        if isinstance(record.get("title"), str) and record["title"].strip():
            session = {**session, "title": record["title"].strip()}
        held = owners.get(_key(session["vendor"], session["id"]))
        row = {
            **session,
            "archived": bool(record.get("archived")),
            "pinned": bool(record.get("pinned")),
            "related": related,
            "related_source": source,
            # 改名之后它自己那边跟不跟着变（11-22 写回）：这一格给界面用——
            # 让人在按下「改名」之前就知道会发生什么，而不是改完才发现只有 Plobi 变了。
            "title_writable": _title_writable(session["vendor"]),
        }
        # 归属那两格只在这一条**判过**时出现（没判过的会话不长这两格，形状与今天一致）。
        if isinstance(held, dict):
            row["owners"] = record_owners(held)
            row["purpose"] = str(held.get("purpose") or "")
        if source == "owner-gone":
            # 名单里的人查不到 ⇒ 按无主处理，但要说人话：**不许**把它当 False 藏掉。
            row["owner_note"] = _gone_note(held)
        sessions.append(row)
    # 先按时间倒序，再按「置顶 → 档位」稳定排序：同一档里仍然是新的在前。
    sessions.sort(key=lambda item: str(item.get("updated_at") or ""), reverse=True)
    sessions.sort(key=lambda item: (0 if item.get("pinned") else 1, {True: 0, None: 1, False: 2}[item["related"]]))

    return {
        "projects": _project_paths(entry),
        "reason": "" if sessions else "这台机器上还没发现可读的外部会话",
        "sessions": sessions,
        "sources": session_sources(),
    }


# ── 读 ────────────────────────────────────────────────────────────────────

def _title_writable(vendor: str) -> bool:
    """这家的名字改得进它自己那边吗（写回能力表说了算）。

    特意**不在模块顶层** import：``title_writeback`` 反过来要读这张表，
    顶层互相 import 会结成环；这里每次查一次表，代价可以忽略。
    """
    try:
        from plobi.delegation.title_writeback import writable

        return bool(writable(str(vendor)))
    except Exception:  # 写回层出毛病不该拖垮读会话这一屏
        return False


def _locate(vendor: str, session_id: str) -> Optional[dict[str, Any]]:
    if not SESSION_ID_RE.match(str(session_id or "")):
        return None
    for session in all_sessions():
        if session["vendor"] == vendor and session["id"] == session_id:
            return session

    return None


def _in_agent_scope(agent_name: str, vendor: str, session_id: str) -> bool:
    entry = _entry_for(agent_name)
    if entry is None:
        return False
    marks = load_marks(entry.name if hasattr(entry, "name") else agent_name)
    session = _locate(vendor, session_id)
    if session is None:
        return False
    # 与 `sessions_for_agent` 同一张口径：判过的按那份名单走，没判过的走老链。
    payload = _load_index()
    owners = _owners_of(payload)
    related, _source = _related(
        entry, session, marks, _plobi_dispatch_owners(),
        owners=owners, roster=roster_names() if owners else None,
    )

    return related is not False


# ── 通用正文读取器：一个入口，五种形状 ─────────────────────────────────
#
# 正文（transcript）跟会话列表一样：**落点与读法写在真源表里**，
# 这里只有共用实现。五种形状：
#
# * ``jsonl-dialogue`` —— 一行一条，``type``／``role`` 分派（Qoder、CodeBuddy）；
# * ``jsonl-steps`` —— 一行一个 step，类型各映射一种角色（agy）；
# * ``sqlite-dialogue`` —— 一张消息表（Marvis、OpenCode）；
# * ``sqlite-kv-json`` —— 与会话同一个 KV 大块（Cursor）；
# ── 通用正文读取器：一个入口，七种形状 ─────────────────────────────────
#
# 正文（transcript）跟会话列表一样：**落点与读法写在真源表里**，
# 这里只有共用实现。七种形状：
#
# * ``jsonl-dialogue`` —— 一行一条，``type``／``role`` 分派（Qoder、CodeBuddy、kiro、gemini）；
# * ``jsonl-steps`` —— 一行一个 step，类型各映射一种角色（agy）；
# * ``sqlite-dialogue`` —— 一张消息表（Marvis、OpenCode）；
# * ``sqlite-kv-json`` —— 与会话同一个 KV 大块（Cursor）；
# * ``sqlite-turn-pairs`` —— 一行一个 turn，**角色编在列名里**（Copilot）；
# * ``sqlite-parts`` —— **两张表**：消息表 ＋ 块表（Kilo Code）；
# * ``json-messages`` —— 一份 JSON 里的**消息数组**（Cline）。


def _strip_wrapper(text: str, wrapper: str, mode: str = "inside") -> str:
    """用户输入外面裹着几段元数据（``<USER_REQUEST>``／``<user_input mode="act">``…），
    只取人真正说的那一段；没有包裹就整段留用。

    **标签可以带属性**：厂商写成 ``<user_input mode="act">`` 时，按标签名找就行
    （找的是 ``<user_input`` 开头、``>`` 收尾的那一段）。

    **取哪一边由表写**（``mode``）：

    - ``inside`` —— 人话在包裹**里面**（agy 的 ``<USER_REQUEST>``、cline 的 ``<user_input>``）；
    - ``outside`` —— 人话在包裹**后面**（gemini：那一大段是上下文，人话才在它后头）。
    """
    tag = wrapper.strip().strip("<>").split()[0].strip("<>") if wrapper.strip() else ""
    closing = f"</{tag}>"
    if tag:
        match = re.search(rf"<{re.escape(tag)}\b[^>]*>", text)
        if match and closing in text:
            start = match.end()
            end = text.index(closing, start)
            if mode == "outside":
                return text[end + len(closing):].strip()
            return text[start:end].strip()
    if text.startswith("<") and ">" in text:
        return ""
    return text.strip()

def _epoch_seconds_stamp(value: Any) -> str:
    """epoch **秒** → 本地时间串（kiro 的 ``data.meta.timestamp`` 是秒，不是毫秒）。"""
    try:
        seconds = int(value)
    except (TypeError, ValueError):
        return ""
    if seconds <= 0:
        return ""
    try:
        return datetime.fromtimestamp(seconds).strftime("%Y-%m-%dT%H:%M:%S")
    except (OSError, OverflowError, ValueError):
        return ""


def _jsonl_stamp(spec, value: Any) -> str:
    """jsonl 那一族的时间怎么归一（表里写：原样／epoch 秒／epoch 毫秒／ISO→本地串）。"""
    mode = getattr(spec, "ts_mode", "") or "raw"
    if mode == "epoch-s":
        return _epoch_seconds_stamp(value)
    if mode == "epoch-ms":
        return _epoch_stamp(value)
    if mode == "local":
        return _local_stamp(value)
    return str(value or "")


def _transcript_jsonl_dialogue(spec, session_id: str) -> list[dict[str, Any]]:
    """正文形状一：jsonl，一行一句对话。"""
    root = _resolved(spec.root_resolver, spec.root_rule)
    pattern = spec.transcript_glob.format(session_id=session_id,
                                             session_id8=session_id[:8])
    for jsonl in root.glob(pattern):
        messages: list[dict[str, Any]] = []
        for record in _records(jsonl):
            if not _record_matches(record, spec):
                continue
            role = _record_role(record, spec)
            if role not in ("user", "assistant"):
                continue
            text = _record_text(record, spec)
            if spec.strip_wrapper and role in spec.strip_wrapper_roles:
                text = _strip_wrapper(text, spec.strip_wrapper,
                                      getattr(spec, "strip_wrapper_mode", "inside"))
            if text:
                raw_ts = (_dig(record, spec.ts_path) if spec.ts_path
                          else record.get(spec.ts_field))
                messages.append({"role": role, "text": text,
                                 "ts": _jsonl_stamp(spec, raw_ts)})

        return messages

    return []


def _transcript_jsonl_steps(spec, session_id: str) -> list[dict[str, Any]]:
    """正文形状二：jsonl，一行一个 step（类型 → 角色，映射写在表里）。"""
    root = _resolved(spec.transcript_root_resolver, spec.transcript_root_rule)
    path = root / spec.transcript_glob.format(session_id=session_id)
    if not path.is_file():
        return []
    roles = dict(spec.kind_roles)
    messages: list[dict[str, Any]] = []
    for record in _records(path):
        role = roles.get(_record_kind(record, spec))
        if not role:
            continue
        text = str(record.get("content") or "")
        if spec.strip_wrapper and role in spec.strip_wrapper_roles:
            text = _strip_wrapper(text, spec.strip_wrapper,
                                  getattr(spec, "strip_wrapper_mode", "inside"))
        if role in spec.skip_contents_roles and text in spec.skip_contents:
            continue
        if not text:
            continue
        messages.append({"role": role, "text": text, "ts": str(record.get("created_at") or "")})

    return messages


def _transcript_text(spec, role: str, raw: Any) -> str:
    """正文那一格怎么取字（表里写：原样／JSON 里那一格／JSON 里那几块／块列表）。"""
    mode = spec.user_text_mode if role == "user" else spec.assistant_text_mode
    if mode == "json-field":
        data = _json_payload(raw)
        value = data.get(spec.user_text_field) if isinstance(data, dict) else None
        return value.strip() if isinstance(value, str) else ""
    if mode == "json-parts":
        data = _json_payload(raw)
        parts = data.get("content") if isinstance(data, dict) else None
        if isinstance(parts, list):
            chunks = [
                part.get("text").strip()
                for part in parts
                if isinstance(part, dict) and part.get("type") == "text" and isinstance(part.get("text"), str)
            ]
            chunks = [chunk for chunk in chunks if chunk]
            if chunks:
                return "\n".join(chunks)
        value = data.get("text") if isinstance(data, dict) else None
        return value.strip() if isinstance(value, str) else ""
    if mode == "block-list":
        # **块列表**：那一格本身就是 ``[{"type":"text","text":…}, …]``（cline）。
        chunks = [
            str(part.get("text")).strip()
            for part in (raw if isinstance(raw, list) else [])
            if isinstance(part, dict) and isinstance(part.get("text"), str) and part.get("text").strip()
        ]
        return "\n".join(chunks).strip()
    return str(raw or "").strip()

def _transcript_sqlite_dialogue(spec, session_id: str) -> list[dict[str, Any]]:
    """正文形状三：一张消息表（取**最后**几条就够，别把整段历史吞进列表页）。"""
    db = _resolved(spec.db_resolver, spec.db_rule)
    if not db.is_file():
        return []
    sql = (f"select {spec.transcript_role_column}, {spec.transcript_content_column}, "
           f"{spec.transcript_ts_column} from {spec.transcript_table} "
           f"where {spec.transcript_id_column} = ? "
           f"and {spec.transcript_role_column} in ('user','assistant')")
    if spec.require_transcript_content:
        sql += f" and {spec.transcript_content_column} is not null"
    sql += f" order by {spec.transcript_order_column} desc limit ?"
    try:
        con = sqlite3.connect(f"file:{db.as_posix()}?mode=ro", uri=True)
        try:
            rows = con.execute(sql, (session_id, MAX_MESSAGES)).fetchall()
        finally:
            con.close()
    except sqlite3.Error:
        return []

    messages: list[dict[str, Any]] = []
    for role, content, created in reversed(rows):
        text = _transcript_text(spec, str(role), content)
        if not text:
            continue
        stamp = (_local_stamp(created) if spec.transcript_ts_mode == "local" else _epoch_stamp(created))
        messages.append({"role": str(role), "text": _clamp_text(text), "ts": stamp})

    return messages


def _transcript_kv_json(spec, session_id: str) -> list[dict[str, Any]]:
    """正文形状四：与会话同一个 KV 大块（Cursor 的 bubbles）。"""
    db = _resolved(spec.db_resolver, spec.db_rule)
    if not db.is_file():
        return []
    try:
        con = sqlite3.connect(f"file:{db.as_posix()}?mode=ro", uri=True)
        try:
            row = con.execute(
                f"select value from {spec.kv_table} where key = ?",
                (f"{spec.kv_key_prefix}{session_id}",),
            ).fetchone()
        finally:
            con.close()
    except sqlite3.Error:
        return []

    return _kv_messages(json.loads(row[0]), spec) if row else []


def _transcript_sqlite_turn_pairs(spec, session_id: str) -> list[dict[str, Any]]:
    """正文形状五：一行一个 turn，**角色编在列名里**（copilot 的 ``turns`` 表）。

    这一族没有 ``role`` 那一列：人说的那一句与它答的那一句**各占一列**
    （``user_message``／``assistant_response``）⇒ 两列名都写在真源表里。
    """
    db = _resolved(spec.db_resolver, spec.db_rule)
    if not db.is_file():
        return []
    sql = (f"select {spec.turn_user_column}, {spec.turn_assistant_column}, "
           f"{spec.transcript_ts_column} from {spec.transcript_table} "
           f"where {spec.transcript_id_column} = ? "
           f"order by {spec.transcript_order_column}")
    try:
        con = sqlite3.connect(f"file:{db.as_posix()}?mode=ro", uri=True)
        try:
            rows = con.execute(sql, (session_id,)).fetchall()
        finally:
            con.close()
    except sqlite3.Error:
        return []

    messages: list[dict[str, Any]] = []
    for user_text, assistant_text, created in rows:
        stamp = (_local_stamp(created) if spec.transcript_ts_mode == "local"
                 else _epoch_stamp(created))
        for role, raw in (("user", user_text), ("assistant", assistant_text)):
            text = _transcript_text(spec, role, raw)
            if not text:
                continue
            messages.append({"role": role, "text": _clamp_text(text), "ts": stamp})

    return messages[-MAX_MESSAGES:]


def _transcript_sqlite_parts(spec, session_id: str) -> list[dict[str, Any]]:
    """正文形状七：**两张表**——消息表只说**谁说的**，正文在块表里（kilo）。"""
    db = _resolved(spec.db_resolver, spec.db_rule)
    if not db.is_file():
        return []
    sql = (f"select {spec.transcript_message_id_column}, {spec.transcript_data_column}, "
           f"{spec.transcript_ts_column} from {spec.transcript_table} "
           f"where {spec.transcript_id_column} = ? order by {spec.transcript_order_column}")
    part_sql = (f"select {spec.transcript_part_message_column}, "
                f"{spec.transcript_part_content_column} from {spec.transcript_part_table} "
                f"where {spec.transcript_id_column} = ? order by {spec.transcript_part_order_column}")
    try:
        con = sqlite3.connect(f"file:{db.as_posix()}?mode=ro", uri=True)
        try:
            rows = con.execute(sql, (session_id,)).fetchall()
            parts: dict[str, list[Any]] = {}
            for message_id, content in con.execute(part_sql, (session_id,)).fetchall():
                parts.setdefault(str(message_id), []).append(content)
        finally:
            con.close()
    except sqlite3.Error:
        return []

    messages: list[dict[str, Any]] = []
    for message_id, raw, created in rows:
        data = _json_payload(raw)
        role = str(data.get(spec.transcript_role_field) or "") if isinstance(data, dict) else ""
        if role not in ("user", "assistant"):
            continue
        stamp = (_local_stamp(created) if spec.transcript_ts_mode == "local"
                 else _epoch_stamp(created))
        text = ""
        for chunk in parts.get(str(message_id), []):
            piece = _transcript_text(spec, role, chunk)
            if piece:
                text = (text + "\n" + piece).strip() if text else piece
        if not text:
            continue
        messages.append({"role": role, "text": _clamp_text(text), "ts": stamp})

    return messages[-MAX_MESSAGES:]


def _transcript_json_messages(spec, session_id: str) -> list[dict[str, Any]]:
    """正文形状六：一份 JSON 里的**消息数组**（cline 的 ``*.messages.json``）。"""
    root = _resolved(spec.root_resolver, spec.root_rule)
    if not root.is_dir():
        return []
    for directory in sorted(root.iterdir()):
        if not directory.is_dir():
            continue
        for messages_file in sorted(directory.glob(spec.messages_glob)):
            payload = _read_json_file(messages_file)
            if not payload:
                continue
            if str(payload.get("sessionId") or "") != session_id:
                continue
            items = payload.get(spec.messages_field)
            if not isinstance(items, list):
                return []
            messages: list[dict[str, Any]] = []
            for item in items:
                if not isinstance(item, dict):
                    continue
                role = str(item.get(spec.message_role_field) or "")
                if role not in ("user", "assistant"):
                    continue
                text = _transcript_text(spec, role, item.get(spec.message_content_field))
                if spec.strip_wrapper and role in spec.strip_wrapper_roles:
                    text = _strip_wrapper(text, spec.strip_wrapper)
                if not text:
                    continue
                raw_ts = item.get(spec.message_ts_field)
                stamp = (_epoch_stamp(raw_ts) if spec.message_ts_mode == "epoch-ms"
                         else _local_stamp(raw_ts))
                messages.append({"role": role, "text": _clamp_text(text), "ts": stamp})

            return messages

    return []


def _transcript_gui_ax(spec, session_id: str) -> list[dict[str, Any]]:
    """正文形状八：纯 GUI/网页客席，通过 ``cua-driver`` 后台切入该会话并读取可见文本。"""
    from agent import external_offload as channel

    vendor = spec.vendor
    if not channel.gui_driver_ready(vendor):
        return []
    contract = channel.OFFLOAD_CONTRACT.get(vendor)
    app_name = str(getattr(contract, "gui_app", "") or "").strip()
    if not app_name:
        return []
    session = _locate(vendor, session_id)
    title = str((session or {}).get("title") or "").strip()
    try:
        backend = channel._get_gui_backend()
        ok_focus, resolved_app, _ = channel._focus_gui_target(
            backend, app_name, is_web_gui=bool(getattr(contract, "gui_web_fallback", False)),
        )
        if not ok_focus:
            return []
        cap = backend.capture(mode="som", app=resolved_app)
        elements = getattr(cap, "elements", ()) or ()
        if title:
            conv_idx = channel._pick_gui_conversation_element(elements, title)
            if conv_idx is not None:
                backend.click(element=conv_idx)
                time.sleep(0.25)
                cap = backend.capture(mode="som", app=resolved_app)
                elements = getattr(cap, "elements", ()) or ()
        labels = channel._ax_text_labels(elements)
    except Exception:  # noqa: BLE001
        return []

    messages: list[dict[str, Any]] = []
    for line in labels:
        low = line.lower()
        if len(line) < 2 or low in _GUI_AX_CHROME_LABELS:
            continue
        if title and line == title:
            continue
        messages.append({"role": "assistant", "text": _clamp_text(line), "ts": ""})
    return messages[-MAX_MESSAGES:]


def read_transcript_messages(spec, session_id: str) -> list[dict[str, Any]]:
    """**通用正文读取器**：一个入口，八种形状（真源表里写哪一种）。"""
    if str(session_id or "").startswith("gui-"):
        return _transcript_gui_ax(spec, session_id)
    shape = spec.transcript_shape
    if shape == "jsonl-dialogue":
        return _transcript_jsonl_dialogue(spec, session_id)
    if shape == "jsonl-steps":
        return _transcript_jsonl_steps(spec, session_id)
    if shape == "sqlite-dialogue":
        return _transcript_sqlite_dialogue(spec, session_id)
    if shape == "sqlite-kv-json":
        return _transcript_kv_json(spec, session_id)
    if shape == "sqlite-turn-pairs":
        return _transcript_sqlite_turn_pairs(spec, session_id)
    if shape == "sqlite-parts":
        return _transcript_sqlite_parts(spec, session_id)
    if shape == "json-messages":
        return _transcript_json_messages(spec, session_id)
    if shape == "gui-ax":
        return _transcript_gui_ax(spec, session_id)
    return []

def read_transcript(vendor: str, session_id: str) -> dict[str, Any]:
    session = _locate(vendor, session_id)
    if session is None:
        return {"ok": False, "status": 404, "error": "没发现这条会话"}
    spec = SESSION_SPECS.get(vendor)
    if spec is None:
        return {"ok": False, "status": 400, "error": "这家外部软件的会话还读不了"}
    messages = read_transcript_messages(spec, session_id)

    return {
        "ok": True,
        "data": {"id": session_id, "messages": messages[-MAX_MESSAGES:],
                 "project": session.get("project") or "", "vendor": vendor},
    }


# ── 说（Qoder ＋ OpenCode）────────────────────────────────────────────────

def _send_channel_agent(vendor: str) -> str:
    """这一家在**派活通道**里的键（`agent/external_offload.py::EXTERNAL_AGENTS`）。"""
    if vendor == VENDOR_OPENCODE:
        from agent import external_offload as channel

        return channel.AGENT_OPENCODE
    from agent import external_offload as channel

    return channel.AGENT_QODER


def _send_argv(vendor: str, binary: str, session_id: str, body: str) -> list[str]:
    """这一家续接的 argv 排法（各家现读自己的 ``--help``，不互相抄）。

    - Qoder：``qodercli --resume <id> --output-format json -p <text>``（10-23／10-27 真跑过）。
    - OpenCode：``opencode run --session <id> --format json <text>``
      ——``run`` 的消息是**变长位置参数**，旗标必须排在它前面（排在后面会被吞进消息里）。
    """
    if vendor == VENDOR_OPENCODE:
        return [binary, "run", "--session", session_id, "--format", "json", body]
    if vendor == VENDOR_QODER:
        return [binary, "--resume", session_id, "--output-format", "json", "-p", body]
    raise ValueError(f"没登记这家怎么续接：{vendor}")


# ── 纯 ACP 客席：会话面与续接（台账见 ``plobi/delegation/acp_ledger.py``）─────
#
# 那 29 家没有会话库读法，活却是我们派进去的。派那趟落一行，会话面照它出数，
# 接着说就照行里的号走 ACP ``session/load`` —— 不另写 29 套 CLI 垫片。


def _acp_ledger():
    from plobi.delegation import acp_ledger

    return acp_ledger


def _acp_sessions() -> list[dict[str, Any]]:
    """纯 ACP 客席的那几条（读不动库的家，就靠这一格出现在会话面里）。"""
    try:
        return _acp_ledger().as_sessions()
    except Exception:  # noqa: BLE001 - 台账坏了不是整格掀掉的理由，与上面逐家兜住同理
        return []


def _send_via_acp(vendor: str, session: dict[str, Any], body: str, row: dict[str, Any],
                  *, timeout: float = 600.0) -> dict[str, Any]:
    """把这句话接着那条 ACP 会话说下去（``session/load``，失败时支持回退 CLI 续接）。"""
    from agent import external_offload as channel

    project = str(row.get("project") or session.get("project") or "").strip()
    if not project:
        return {"ok": False, "status": 409, "error": "这条会话没记工作目录，不知道去哪儿续"}

    sid = str(session.get("id") or row.get("session_id") or "")
    started = time.time()
    result = channel.run_task(
        body, cwd=project, agent=vendor, session_id=sid, timeout=timeout,
    )
    reply = str(getattr(result, "reply", "") or getattr(result, "text", "") or getattr(result, "answer", "") or "")
    error = str(getattr(result, "error", "") or "")
    resumed = bool(getattr(result, "resumed", False))
    handle = str(getattr(result, "external_session", "") or "") or sid
    source = str(getattr(result, "external_session_source", "") or "")
    via_leg = str(getattr(result, "leg", "") or "acp")

    if row or capabilities_for(vendor) is None:
        ledger = _acp_ledger()
        if resumed and not error:
            ledger.record(vendor, handle, project=project, reply=reply, source=source,
                          resume_state=ledger.RESUME_OK)
        elif not resumed:
            ledger.record(vendor, handle, project=project, source=source,
                          resume_state=ledger.RESUME_NO)

    ok = bool(reply) and not error
    return {
        "ok": ok,
        "data": {
            "reply": reply,
            "resumed": resumed,
            "via": via_leg,
            "duration_seconds": round(time.time() - started, 2),
        },
        "error": "" if ok else (error or "它没有回话"),
    }


def _send_via_gui(vendor: str, session: dict[str, Any], body: str,
                  *, timeout: float = 600.0) -> dict[str, Any]:
    """通过 ``cua-driver`` 后台切入 GUI 客席已有对话并发送消息。"""
    from agent import external_offload as channel

    project = str(session.get("project") or "").strip() or None
    sid = str(session.get("id") or "")
    title = str(session.get("title") or "")
    started = time.time()
    result = channel.run_gui_task(
        body, cwd=project, agent=vendor, timeout=timeout,
        session_id=sid, session_title=title,
    )
    reply = str(getattr(result, "reply", "") or getattr(result, "text", "") or "")
    error = str(getattr(result, "error", "") or "")
    ok = bool(getattr(result, "ok", False)) and bool(reply)
    return {
        "ok": ok,
        "data": {
            "reply": reply,
            "resumed": bool(getattr(result, "resumed", False)),
            "via": "gui",
            "duration_seconds": round(time.time() - started, 2),
        },
        "error": "" if ok else (error or "它没有回话"),
    }


def send_message(vendor: str, session: dict[str, Any], text: str, *,
                 timeout: float = 600.0, queue_timeout: float | None = None,
                 leg: str = "") -> dict[str, Any]:
    """往这条会话里说一句（**同一会话按到达顺序排队**，不打断前面那句）。

    排队语义见 :mod:`agent.session_gate`：一条会话同时在发两句，就是我们替它把
    两个 turn 叠进同一条上下文。所以这里先占闸再发；没占到不是"发送失败"，
    是"前面那句还没完"——那一句要照实说出来，别让人以为消息丢了。
    """
    from agent import session_gate

    try:
        with session_gate.session_turn(vendor, str(session.get("id") or ""),
                                       timeout=queue_timeout) as turn:
            result = _send_now(vendor, session, text, timeout=timeout, leg=leg)
    except session_gate.QueueTimeout as exc:
        return {"ok": False, "status": 409, "error": str(exc),
                "outcome": "waiting", "waiting_on": "turn"}
    result.setdefault("queued_seconds", turn["queued_seconds"])
    return result


def _send_now(vendor: str, session: dict[str, Any], text: str, *,
              timeout: float = 600.0, leg: str = "") -> dict[str, Any]:
    body = (text or "").strip()
    if not body:
        return {"ok": False, "status": 400, "error": "说点什么再发"}
    if len(body) > MAX_MESSAGE_CHARS:
        return {"ok": False, "status": 400, "error": f"一次最多 {MAX_MESSAGE_CHARS} 字"}

    from agent import external_offload as channel

    legs = channel.dispatch_legs(vendor)
    prefer = channel.prefer_leg(vendor)
    explicit_leg = (leg or "").strip().lower()
    sid = str(session.get("id") or "")

    # 1. GUI 腿续聊（显式选 gui、纯 GUI 客席、或 `gui-...` 侧边栏会话）：无需工作目录，直接走 cua-driver。
    if "gui" in legs and (
        explicit_leg == "gui"
        or sid.startswith("gui-")
        or (not explicit_leg and (prefer == "gui" or ("cli" not in legs and "acp" not in legs)))
    ):
        if vendor not in SENDABLE:
            usable = "、".join(sorted(SENDABLE)) or "（本机一家都接不上）"
            return {"ok": False, "status": 400, "error": f"这家还不能从 Plobi 里说话；现在能续接的：{usable}"}
        return _send_via_gui(vendor, session, body, timeout=timeout)

    # 2. 显式指定了其他腿（如 mcp / cli / acp）⇒ 直接按指定腿走通道。
    if explicit_leg:
        project = str(session.get("project") or "").strip() or None
        started = time.time()
        result = channel.run_task(
            body, cwd=project, agent=vendor, leg=explicit_leg,
            session_id=sid, session_title=str(session.get("title") or ""),
            timeout=timeout,
        )
        reply = str(getattr(result, "reply", "") or getattr(result, "text", "") or "")
        error = str(getattr(result, "error", "") or "")
        ok = bool(getattr(result, "ok", False)) and bool(reply)
        return {
            "ok": ok,
            "data": {
                "reply": reply,
                "resumed": bool(getattr(result, "resumed", False)),
                "via": str(getattr(result, "leg", "") or explicit_leg),
                "duration_seconds": round(time.time() - started, 2),
            },
            "error": "" if ok else (error or "它没有回话"),
        }

    # 3. 纯 ACP 客席台账记录 ⇒ 走 ACP `session/load` 接着说。
    acp_row = _acp_ledger().find(vendor, sid)
    if acp_row is not None:
        return _send_via_acp(vendor, session, body, acp_row, timeout=timeout)

    if vendor not in SENDABLE:
        usable = "、".join(sorted(SENDABLE)) or "（本机一家都接不上）"
        return {"ok": False, "status": 400, "error": f"这家还不能从 Plobi 里说话；现在能续接的：{usable}"}

    project = str(session.get("project") or "").strip()
    if not project:
        return {"ok": False, "status": 409, "error": "这条会话没记工作目录，不知道去哪儿续"}

    # 3. 支持 ACP 的本地有库客席（如 Gemini CLI / CodeBuddy）：优先 ACP session/load，
    # 若服务端未宣告 loadSession 则自动回退 CLI `resume_argv`。
    if "acp" in legs and vendor not in (VENDOR_QODER, VENDOR_OPENCODE):
        return _send_via_acp(vendor, session, body, {}, timeout=timeout)

    # 4. Qoder / OpenCode 沿用实测过的直接 CLI 续接命令与信封解析。
    if vendor in (VENDOR_QODER, VENDOR_OPENCODE):
        channel_agent = _send_channel_agent(vendor)
        binary = channel.resolve_command(channel_agent)
        if not binary:
            return {"ok": False, "status": 409, "error": f"找不到 {vendor} 对应的可执行程序"}
        allowed, why = channel.cwd_is_allowed(project)
        if not allowed:
            return {"ok": False, "status": 409, "error": f"记录的项目目录当前不可用：{why}"}

        env = channel.scrub_child_env(channel_agent, dict(os.environ))
        argv = _send_argv(vendor, binary, str(session["id"]), body)
        started = time.time()
        try:
            finished = subprocess.run(  # noqa: S603 — 固定模板 + 校验过的会话号
                argv, cwd=project, env=env, stdin=subprocess.DEVNULL,
                stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
                encoding="utf-8",
                errors="replace", timeout=timeout,
            )
        except subprocess.TimeoutExpired:
            return {"ok": False, "status": 504, "error": f"它 {timeout:.0f}s 内没有答完"}
        except OSError as exc:
            return {"ok": False, "status": 500, "error": f"起不来：{exc}"}

        errors: list[str] = []
        if vendor == VENDOR_OPENCODE:
            answer, usage, errors = _parse_opencode_stream(finished.stdout or "")
        else:
            answer, usage, _session, _source = channel._parse_envelope(finished.stdout or "")
        cost, cost_status = channel._cost(usage)
        ok = finished.returncode == 0 and bool(answer)

        return {
            "ok": ok,
            "data": {
                "cost_usd": cost,
                "cost_status": cost_status,
                "credits": usage.get("total_credits"),
                "duration_seconds": round(time.time() - started, 2),
                "reply": answer,
                "resumed": ok,
                "via": "cli",
            },
            "error": "" if ok else (errors[0] if errors else
                                    ((finished.stderr or "").strip()[:300] or f"exit={finished.returncode}")),
        }

    # 5. 其余登记了 CLI `resume_argv` 的客席：统一走通道 CLI 续接。
    started = time.time()
    result = channel.run_task(
        body, cwd=project, agent=vendor, leg="cli",
        session_id=str(session.get("id") or ""), timeout=timeout,
    )
    reply = str(getattr(result, "reply", "") or getattr(result, "text", "") or "")
    error = str(getattr(result, "error", "") or "")
    ok = bool(getattr(result, "ok", False)) and bool(reply)
    return {
        "ok": ok,
        "data": {
            "cost_usd": getattr(result, "cost", None),
            "cost_status": getattr(result, "cost_status", "unknown"),
            "duration_seconds": round(time.time() - started, 2),
            "reply": reply,
            "resumed": bool(getattr(result, "resumed", False)),
            "via": "cli",
        },
        "error": "" if ok else (error or "它没有回话"),
    }


# ── 路由层用的三个入口 ─────────────────────────────────────────────────────

def transcript_for_agent(agent_name: str, vendor: str, session_id: str) -> dict[str, Any]:
    if not _in_agent_scope(agent_name, vendor, session_id):
        return {"ok": False, "status": 404, "error": "这条会话不在这个 Agent 的名单里"}
    result = read_transcript(vendor, session_id)

    return result


def send_for_agent(agent_name: str, vendor: str, session_id: str, text: str, *, leg: str = "") -> dict[str, Any]:
    if not _in_agent_scope(agent_name, vendor, session_id):
        return {"ok": False, "status": 404, "error": "这条会话不在这个 Agent 的名单里"}
    session = _locate(vendor, session_id)
    if session is None:
        return {"ok": False, "status": 404, "error": "没发现这条会话"}

    return send_message(vendor, session, text, leg=leg)


def mark_for_agent(agent_name: str, items: Iterable[dict[str, Any]]) -> dict[str, Any]:
    entry = _entry_for(agent_name)
    if entry is None:
        return {"ok": False, "status": 404, "error": f"名册里没有 {agent_name}"}
    written = mark_sessions(entry.name if hasattr(entry, "name") else agent_name, items)

    return {"ok": True, "data": {"written": written}}

def update_for_agent(agent_name: str, vendor: str, session_id: str, fields: dict[str, Any]) -> dict[str, Any]:
    """改一条外部会话在 Plobi 侧的记录；**改名另外真写回对方软件**（能写的那些）。

    11-22 起改名不再只是「改自己账本」：真源表 ``title_write`` 那一格有值的家，
    先写它自己的标题位，写成了才记账；写不了的家照样记账，但把「只在 Plobi 里生效」
    一路带进回话里——不许让人以为对方那边也跟着变了。
    """
    if not _in_agent_scope(agent_name, vendor, session_id):
        return {"ok": False, "status": 404, "error": "这条会话不在这个 Agent 的名单里"}

    from plobi.delegation import title_writeback

    title = fields.get("title")
    writeback: Optional[dict[str, Any]] = None
    if title is not None:
        writeback = title_writeback.writeback_title(vendor, session_id, title)
        status = str(writeback.get("status") or "")
        # 软件开着／真写坏了／会话已没了 ⇒ 这笔改名不落地（账本也不改，免得两边对不上）
        if status in {"busy", "failed", "not_found"}:
            code = {"busy": 409, "not_found": 404}.get(status, 500)
            return {
                "ok": False,
                "status": code,
                "error": title_writeback.status_line(writeback, vendor),
                "data": {"writeback": writeback},
            }
    result = update_entry(agent_name, vendor, session_id,
                        title=title, pinned=fields.get("pinned"),
                        archived=fields.get("archived"))
    if writeback is not None and result.get("ok"):
        result["data"]["writeback"] = writeback
        result["data"]["written_back"] = str(writeback.get("status") or "") == "written"
        result["data"]["title_note"] = title_writeback.status_line(writeback, vendor)
    return result


def delete_for_agent(agent_name: str, vendor: str, session_id: str) -> dict[str, Any]:
    if not _in_agent_scope(agent_name, vendor, session_id):
        return {"ok": False, "status": 404, "error": "这条会话不在这个 Agent 的名单里"}

    return delete_entry(agent_name, vendor, session_id)


def restore_for_agent(agent_name: str, vendor: str, session_id: str) -> dict[str, Any]:
    if _entry_for(agent_name) is None:
        return {"ok": False, "status": 404, "error": f"名册里没有 {agent_name}"}

    return restore_entry(agent_name, vendor, session_id)
