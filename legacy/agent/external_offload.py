"""Offload one real task to a local external agent (WP-EXTERNAL-AGENT-OFFLOAD).

Two rulings govern this module:

* 裁定 99 一 — the child runs on **the agent's own** most-permissive mode. That is
  the point of the offload: the external agent does the work with its own tools
  and its own subscription quota. It is NOT permission to relax Plobi's own
  gates: nothing here touches ``tools.terminal_tool``'s approval thread-local
  (GHSA-qg5c-hvr5-hjgr) or ``pre_tool_call``. When the external agent calls back
  into a Plobi tool over MCP, our gate still asks and still fails closed.
* 裁定 99 四 — no spend ceiling, but every run must answer four things:
  **who did it / in which directory / which permission flags were passed / what
  it cost**. A cost we cannot price is reported as ``None`` with a
  ``cost_status``, never as ``0`` (R-073).

The permission mode comes from config/env so a channel can be dialled back to a
restricted mode; there is deliberately no hardcoded-unoverridable bypass here.
"""

from __future__ import annotations

import contextlib
import dataclasses
import hashlib
import json
import os
import re
import secrets
import shutil
import signal
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from typing import Any, Optional, Sequence

#: 厂商事实的**真源表**在 ``agent/vendor_registry.py``（加一家只改那一处）。
#: 这里只做一件事：把那边的公共形状**原样 re-export** 出去——
#: ``from agent import external_offload as channel`` 的调用方一个字都不用改。
from agent.vendor_registry import (  # noqa: F401  （re-export：公共形状不许动）
    AGENT_AGY,
    AGENT_CLINE,
    AGENT_CODEBUDDY,
    AGENT_CODEX,
    AGENT_CLAUDE,
    AGENT_COPILOT,
    AGENT_GEMINI,
    AGENT_KILO,
    AGENT_KIRO,
    AGENT_MARVIS,
    AGENT_OPENCODE,
    AGENT_QODER,
    AGENT_QWEN,
    AGY_COMMAND_ENV,
    AGY_EXTRA_ARGS_ENV,
    AGY_SKIP_ENV,
    CLAUDE_COMMAND_ENV,
    CLAUDE_EXTRA_ARGS_ENV,
    CLAUDE_SKIP_ENV,
    CLINE_COMMAND_ENV,
    CLINE_EXTRA_ARGS_ENV,
    CLINE_YOLO_ENV,
    CODEX_AUTO_ENV,
    CODEX_COMMAND_ENV,
    CODEX_EXTRA_ARGS_ENV,
    COMMAND_ENV,
    COPILOT_ALLOW_ALL_ENV,
    COPILOT_COMMAND_ENV,
    COPILOT_EXTRA_ARGS_ENV,
    DEFAULT_PERMISSION_MODE,
    DEFAULT_QODER_PERMISSION_MODE,
    EXTRA_ARGS_ENV,
    GEMINI_COMMAND_ENV,
    GEMINI_EXTRA_ARGS_ENV,
    GEMINI_YOLO_ENV,
    KILO_AUTO_ENV,
    KILO_COMMAND_ENV,
    KILO_EXTRA_ARGS_ENV,
    KIRO_COMMAND_ENV,
    KIRO_EXTRA_ARGS_ENV,
    KIRO_TRUST_ENV,
    LOGIN_PROBE_ARGV,
    OPENCODE_AUTO_ENV,
    OPENCODE_COMMAND_ENV,
    OPENCODE_EXTRA_ARGS_ENV,
    PERMISSION_MODE_ENV,
    PERMISSION_MODES,
    PORTABLES_FALLBACK,
    QODER_COMMAND_ENV,
    QODER_EXTRA_ARGS_ENV,
    QODER_PERMISSION_MODE_ENV,
    QODER_PERMISSION_MODES,
    QODER_SDK_ENV,
    QWEN_COMMAND_ENV,
    QWEN_EXTRA_ARGS_ENV,
    QWEN_YOLO_ENV,
    EXTERNAL_AGENTS,
    ExternalAgentSpec,
    INSTALL_SPECS,
    InstallSpec,
    # 11-16：ACP 派活腿要的两张小表（哪一家走哪条腿／ACP 那一腿的档怎么对）。
    ACP_MODE_MAPS,
    DISPATCH_LEGS,
    OFFLOAD_CONTRACT,
    PREFER_LEGS,
    SESSION_SPECS,
    has_acp_entry,
    has_gui_entry,
    has_mcp_entry,
    resolve_path,
)

SANDBOX_ENV = "PLOBI_OFFLOAD_CODEBUDDY_SANDBOX"


def read_accounts(vendor: str) -> list[dict[str, Any]]:
    """一"族"客席的**账号清单**（多账号体系，11-16）。

    账号在**盘上**、读它的规矩在真源表 ⇒ 这里只做一次**懒导入**
    （底座层不把 ``plobi`` 那棵树拉进来）。
    """
    try:
        from plobi.delegation.external_accounts import read_accounts as _read
    except Exception:  # noqa: BLE001 - 读不到就当这一族没做多账号
        return []
    return _read(vendor)


def _apply_account_env(agent: str, env: dict[str, str]) -> tuple[str, Any]:
    """把主人选的那个身份的凭据交给厂商（**凭据交接**）。

    返回 ``(身份标识, 快照文件路径)``；没交出去就是 ``("", None)``。
    **交不出去不许把整趟派活拖垮**——那只是「这一趟用它自己当前登录的那个」。
    """
    try:
        from plobi.delegation.external_accounts import apply_account_env
    except Exception:  # noqa: BLE001 - 这一层不在就当没选身份
        return "", None
    try:
        return apply_account_env(agent, env)
    except Exception:  # noqa: BLE001 - 交不出去不是错误状态
        return "", None

#: Where an offload child finds the proxy. Deliberately NOT a literal
#: 127.0.0.1:7890 — that is this box's dev-time Clash port and changes with the
#: network. Unset, we fall through to the repo's ONE proxy reader.
PROXY_ENV = "PLOBI_OFFLOAD_PROXY"

#: 代理那几个键（**一份**就够：投影与回退都走它）。
_PROXY_KEYS = (
    "HTTPS_PROXY", "HTTP_PROXY", "ALL_PROXY",
    "https_proxy", "http_proxy", "all_proxy",
)

#: ACP 那一腿：开一条会话给它多少秒（它要起进程、读配置、可能自己弹一次登录提示）。
ACP_SESSION_TIMEOUT = 60.0

#: Optional directory names or paths blocked from offload (empty by default so
#: all user directories — including folders named Plobi-Desktop / Code / Docs —
#: are treated equally). Override via PLOBI_OFFLOAD_FORBIDDEN_CWDS (comma-separated).
FORBIDDEN_CWDS_ENV = "PLOBI_OFFLOAD_FORBIDDEN_CWDS"
FORBIDDEN_CWD_NAMES: tuple[str, ...] = ()


#: 一趟外包的**结局三态**。借的是两处的共识：T3 Code 的退出码（0 干完／2 等输入／1 崩）
#: 与 A2A 的 Task 中断态（``INPUT_REQUIRED``／``AUTH_REQUIRED`` 都算"先停一下"）。
#: 分开的理由很实在：**下一步动作不同** —— ``waiting`` 等着人回一句（或放宽权限），
#: ``failed`` 才是重试或换人。把前者读成失败，那台客席就永远在"办砸了"的名册上。
OUTCOME_DONE = "done"
OUTCOME_WAITING = "waiting"
OUTCOME_FAILED = "failed"

#: 命令行腿卡在等输入时，它自己打在屏幕上的问句形状（小写比对）。
#: 只收那些**一定会出现**的：y/n、yes/no、按回车、要不要继续。
WAITING_PROMPTS = (
    "(y/n)", "[y/n]", "[y/n/", "(yes/no)", "yes/no]", "[y/n/always]",
    "proceed?", "continue?", "press enter", "press any key",
    "would you like", "do you want to", "approve?", "confirm?",
)


def waiting_hint(text: str) -> str:
    """它停在等人的那句话（空串 = 不是等人）。

    只看**最后两行非空输出**：中途打过一句「Do you want to…」随后自己答完跑通的，
    那一句早就被后面的日志顶下去了，不算等人。窗口开大（比如末尾四百字）就会
    把"问过"读成"停在问句上"，一条真失败的路因此被当成等授权挂在那儿没人管。
    """
    lines = [line.strip() for line in (text or "").splitlines() if line.strip()]
    tail = " ".join(lines[-2:]).lower()[-300:]
    for cue in WAITING_PROMPTS:
        if cue in tail:
            return cue
    return ""


def resolve_outcome(*, ok: bool, error: str = "", text: str = "",
                    permission_requests: int = 0, refused: bool = False) -> tuple[str, str]:
    """读成 ``(结局, 在等什么)``。

    - 做成了 ⇒ ``done``：哪怕它中途问过几次授权，都不改变"活儿干完了"这件事；
    - 它自己拒了 ⇒ ``failed``：那是它的态度，不是它在等人，回一句也不会变；
    - 没做成，但卡在等人拍板 ⇒ ``waiting``：问过授权（``permission``），
      或最后停在一句问句上（``answer``）；
    - 其余 ⇒ ``failed``。
    """
    if ok:
        return OUTCOME_DONE, ""
    if refused:
        return OUTCOME_FAILED, ""
    if permission_requests > 0:
        return OUTCOME_WAITING, "permission"
    if waiting_hint(text) or waiting_hint(error):
        return OUTCOME_WAITING, "answer"
    return OUTCOME_FAILED, ""


@dataclasses.dataclass(frozen=True)
class OffloadResult:
    """The four required answers, plus the evidence behind them."""

    agent: str
    cwd: str
    permission_flags: tuple[str, ...]
    sandboxed: bool
    exit_code: Optional[int]
    duration_s: float
    argv: tuple[str, ...]
    usage: dict[str, Any]
    cost: Optional[float]
    cost_status: str
    artifacts: tuple[dict[str, Any], ...]
    text: str
    ok: bool
    error: str
    #: Whether the run actually left a file behind — an offload with no product did not work.
    produced: bool = False
    #: Which proxy (if any) the child was given, and where it came from.
    proxy: str = ""
    proxy_source: str = "none"
    #: The厂商 session id, read out of the envelope — "" when the envelope carried none.
    #: `WP-OFFLOAD-SESSION-HANDLE`: without this the入口面③ third level has nothing to
    #: jump back into, because the id was in the回包 all along and our parser dropped it.
    external_session: str = ""
    #: Which key that id came from (`result.session_id` / `sessionId` / `conversation_id` / "").
    external_session_source: str = ""
    #: 这一趟的**回执身份**。派活时现造，交给那家软件（环境变量 + 任务书里那条落盘路径），
    #: 它写回来的文件必须叫这个名字才算这一趟的（持有即认证，见 :func:`collect_reply`）。
    job: str = ""
    #: 它自己写回来的那段话。空串是**读数**（它没回），不是失败。
    reply: str = ""
    #: `filed` / `not_filed` / `empty` / `raw` / `unreadable` —— 回执这一格怎么来的。
    reply_status: str = ""
    #: 这一趟是谁派的（名册里那一行的名字；空 = 指挥那一轮，名册里没有那一行）。
    #: 回执**不发给它**——回执只进台账；这一格是"该向谁交代"的读数。
    reply_to: str = ""
    #: 这一趟**用的是哪一个身份**（多账号体系，11-16）。空 = 厂商用它自己当前登录的那个
    #: （主人没选，或这一族没做多账号）——**读数不是许诺**：厂商认不认那份凭据是它那边的事。
    account: str = ""
    #: 这一趟**走的是哪条腿**（``cli``／``acp``；11-16 19:0x 主人拍板并存）。
    #: 空 = 压根没走成（连腿都没选上／起不来）。
    leg: str = ""
    #: 这一趟**它问了几次授权**（= 我们答了几次；11-16）。
    #: 不回它，它就卡在那儿等 ⇒ 这一格是「那条分支有没有被走到」的读数。
    permission_requests: int = 0
    #: **这条会话归哪些人**（`WP-EXTERNAL-THREAD-OWNER` §2.3）：派活时点名的名单；
    #: 空＝按「派它的那个 agent」算。一条会话可以多归属（用户 11-22）。
    #: 它只进台账与返回，**不改通道怎么跑**。
    owners: list[str] = dataclasses.field(default_factory=list)
    #: 老读侧认得的那一格：名单用「、」串起来的一个字符串（真正的形状看 ``owners``）。
    owner: str = ""
    #: Principal 给这条会话起的名字（**软约束**，不是受控词表）。
    title: str = ""
    #: Principal 给的语义标签（自由文本，不是闭集）。
    purpose: str = ""
    #: **这一趟真的是续上原来那条会话了吗**：只有 ACP 腿的 ``session/load`` 成功才为真。
    #: 带了 ``session_id`` 却是 False ⇒ 这一趟是新开的，必须照实说（不许静默新建）。
    resumed: bool = False
    #: **这一趟的结局三态**（``done``／``waiting``／``failed``，见 :func:`resolve_outcome`）。
    #: 老读侧只认 ``ok``：空串 = 没算过，按 ``ok`` 兜底，不许把空串读成成功。
    outcome: str = ""
    #: 等的是哪一类拍板（``permission``／``answer``）；空串 = 它没在等人。
    waiting_on: str = ""

    def as_dict(self) -> dict[str, Any]:
        return dataclasses.asdict(self)


def _which_prefer_executable(name: str) -> str:
    """Resolve a launcher CreateProcess can actually start.

    A bare PATH hit may be a ``.ps1`` (PowerShell resolves those; ``Popen`` does
    not — that is what made the ACP client's default command unstartable on
    Windows). Prefer ``.exe``/``.cmd``/``.bat`` over an extensionless or script hit.
    """
    for ext in (".cmd", ".exe", ".bat"):
        found = shutil.which(name + ext)
        if found:
            return found
    return shutil.which(name) or ""


# ── 发现层：PATH 之外「装了就在这儿」的那些地方（P2） ────────────────────────
#
# 11-17 诊断（本机实测）：``EXTERNAL_AGENTS`` 41 家里 ``resolve_command`` **全部**解不出来，
# 可 ``~/.gemini/bin/agy`` 明明在盘上（229MB 可执行文件）。原因是这一层只问
# ``shutil.which``——厂商把 CLI 装进 ``~/.gemini/bin``／npm 全局 bin 这类**不在 PATH 里**
# 的目录时，它就永远算「没装」，客席这条腿于是永远伸不出去（台账 16:0 里的那个 0）。
#
# 口径不变：**只认命令行起得来的东西**。图形版的 ``.app`` 主程序**不算**能派活
# （起起来是界面、argv 语义完全不同）——它是另一格读数（见 :func:`gui_bundle`）。

#: 追加候选目录（``os.pathsep`` 分隔）：给「装在别处」的机器一个不用改 PATH 的口子。
CANDIDATE_DIRS_ENV = "PLOBI_EXTERNAL_BIN_DIRS"

#: 这份目录清单缓存多久（秒）。目录里有没有东西会变，但不必每问一家就重扫一遍。
CANDIDATE_DIRS_TTL = 300.0

#: 厂商把 CLI 放进去的那几个约定俗成的目录（都在用户家里或包管理器的默认落点上）。
_BUILTIN_CANDIDATE_DIRS = (
    "~/.gemini/bin",
    "~/.qoder/bin",
    "~/.codebuddy/bin",
    "~/.local/bin",
    "~/.npm-global/bin",
    "~/Library/pnpm",
    "~/.local/share/pnpm",
    "~/.volta/bin",
    "~/.bun/bin",
    "/opt/homebrew/bin",
    "/usr/local/bin",
)

_CANDIDATE_CACHE: dict[str, Any] = {"at": 0.0, "dirs": ()}


def _expand_path(raw: str) -> str:
    """``~``／``$VAR`` 展开成绝对路径（空串 ⇒ 空串，不拿当前目录充数）。"""
    text = str(raw or "").strip()
    if not text:
        return ""
    return os.path.expanduser(os.path.expandvars(text))


def _versioned_bin_dirs() -> tuple[str, ...]:
    """node 版本管理器下面那一层层 ``.../bin``（``nvm``／``volta``／``fnm``）。

    **不跑 `npm prefix -g`**：那是起一个子进程去问，而这一层每屏要问 41 家。
    这些是它们各自的固定布局，扫目录比问进程快三个数量级。
    """
    out: list[str] = []
    for pattern in ("~/.nvm/versions/node", "~/.volta/tools/image/node", "~/.fnm/node-versions"):
        root = Path(_expand_path(pattern))
        if not root.is_dir():
            continue
        try:
            for child in sorted(root.iterdir()):
                if child.is_dir():
                    out.append(str(child / "bin"))
        except OSError:
            continue
    return tuple(out)


def _path_dirs() -> set[str]:
    """PATH 里已经有的目录（realpath 归一）——有了就不再当作候选目录重复找一遍。"""
    out: set[str] = set()
    for part in (os.environ.get("PATH") or "").split(os.pathsep):
        text = _expand_path(part)
        if text:
            out.add(os.path.realpath(text))
    return out


def candidate_bin_dirs(refresh: bool = False) -> tuple[str, ...]:
    """PATH 之外**还要找**的命令目录（只留真实存在的那些），按优先级排好。

    顺序就是查找顺序：厂商自己的 CLI 目录排在包管理器默认落点前面
    （``~/.gemini/bin`` 里的 ``agy`` 比 homebrew 里同名程序更可能是我们要的那一个）。
    """
    now = time.monotonic()
    if not refresh and _CANDIDATE_CACHE["dirs"]:
        if now - float(_CANDIDATE_CACHE["at"]) < CANDIDATE_DIRS_TTL:
            return tuple(_CANDIDATE_CACHE["dirs"])
    skip = _path_dirs()
    seen: set[str] = set()
    out: list[str] = []
    for raw in (*_BUILTIN_CANDIDATE_DIRS, *_versioned_bin_dirs(),
                *os.environ.get(CANDIDATE_DIRS_ENV, "").split(os.pathsep)):
        text = _expand_path(raw)
        if not text:
            continue
        real = os.path.realpath(text)
        if real in seen or real in skip:
            continue
        if not os.path.isdir(real):
            continue
        seen.add(real)
        out.append(real)
    _CANDIDATE_CACHE.update({"at": now, "dirs": tuple(out)})
    return tuple(out)


def forget_candidate_bin_dirs() -> None:
    """丢掉候选目录缓存（刚装完一家、或测试塞了一个假目录之后用）。"""
    _CANDIDATE_CACHE.update({"at": 0.0, "dirs": ()})


def _which_with_dirs(name: str) -> str:
    """在候选目录里找同名命令：先无后缀（macOS／Linux），再 Windows 那三个扩展名。"""
    if not name:
        return ""
    dirs = candidate_bin_dirs()
    if not dirs:
        return ""
    for ext in ("", ".exe", ".cmd", ".bat"):
        for folder in dirs:
            hit = os.path.join(folder, name + ext)
            if not os.path.isfile(hit):
                continue
            if os.name != "nt" and not os.access(hit, os.X_OK):
                continue
            return hit
    return ""


def resolve_launcher(name: str) -> str:
    """一个命令名的落点：PATH 优先，其次候选目录。找不到 ⇒ 空串（不猜一个）。"""
    found = _which_prefer_executable(name)
    if found:
        return found
    return _which_with_dirs(name)


#: 图形版住在哪儿（macOS 的 App 目录；别的系统上这些目录通常不存在，扫了也是空）。
APP_BUNDLE_ROOTS = ("/Applications", "~/Applications", "/System/Applications")

#: App 目录这一层缓存多久（秒）。
APP_BUNDLE_TTL = 300.0

_APP_BUNDLE_CACHE: dict[str, Any] = {"at": 0.0, "by_name": {}}


def _app_bundles() -> dict[str, str]:
    """``{小写名字: .app 路径}``：bundle 名与 ``Contents/MacOS`` 下每个可执行名各登记一份。"""
    now = time.monotonic()
    if _APP_BUNDLE_CACHE["by_name"]:
        if now - float(_APP_BUNDLE_CACHE["at"]) < APP_BUNDLE_TTL:
            return dict(_APP_BUNDLE_CACHE["by_name"])
    index: dict[str, str] = {}
    for raw in APP_BUNDLE_ROOTS:
        root = _expand_path(raw)
        if not root or not os.path.isdir(root):
            continue
        try:
            entries = sorted(os.listdir(root))
        except OSError:
            continue
        for entry in entries:
            if not entry.endswith(".app"):
                continue
            app = os.path.join(root, entry)
            index.setdefault(entry[: -len(".app")].lower(), app)
            try:
                inner = sorted(os.listdir(os.path.join(app, "Contents", "MacOS")))
            except OSError:
                continue
            for bin_name in inner:
                index.setdefault(bin_name.lower(), app)
    _APP_BUNDLE_CACHE.update({"at": now, "by_name": index})
    return dict(index)


def forget_app_bundles() -> None:
    """丢掉 App 目录缓存（测试塞了假 App、或主人刚装完图形版之后用）。"""
    _APP_BUNDLE_CACHE.update({"at": 0.0, "by_name": {}})


def _gui_base_name(binary_name: str) -> str:
    """``qodercli`` → ``qoder``：图形版的名字通常就是去掉 ``cli`` 那一段的那个词。"""
    base = (binary_name or "").lower()
    for suffix in ("-cli", "cli"):
        if base.endswith(suffix) and len(base) > len(suffix):
            return base[: -len(suffix)]
    return base


def gui_bundle(agent: str) -> str:
    """本机装了它的**图形版**吗：装了就回那个 ``.app`` 的路径，没有就空串。

    普通 CLI 客席的图形版不参与 CLI/ACP 派活判定；声明了 ``gui_app`` 且启用了
    ``gui`` 派活腿的纯 GUI 客席（如 Marvis），会由 :func:`gui_driver_ready` 读取这一格。
    """
    index = _app_bundles()
    contract = OFFLOAD_CONTRACT.get(agent)
    candidates: list[str] = []
    if contract is not None and getattr(contract, "gui_app", ""):
        candidates.append(str(contract.gui_app).strip().lower())
    spec = agent_spec(agent)
    if spec is not None and spec.binary_name:
        candidates.append(spec.binary_name.lower())
        candidates.append(_gui_base_name(spec.binary_name))
    for key in candidates:
        if key and key in index:
            return index[key]
    return ""


def gui_installed(agent: str) -> bool:
    """本机有没有它的图形版（只有界面、派不了活的那一档）。"""
    return bool(gui_bundle(agent))


def agent_spec(agent: str) -> Optional[ExternalAgentSpec]:
    """认不出的一家 ⇒ ``None``，由调用方决定怎么报——不猜一个默认的。"""
    return EXTERNAL_AGENTS.get(agent)


def scrub_child_env(agent: str, env: dict[str, str]) -> dict[str, str]:
    """就地洗掉这家不该看到的变量（同一份 dict，不另造一份"真源"）。"""
    spec = agent_spec(agent)
    for key in (spec.scrub_env if spec else ()):
        env.pop(key, None)
    return env


#: npm 垫片里那段 `node_modules` 相对路径（`%dp0%` 是垫片所在目录）。
_SHIM_ENTRY_RE = re.compile(r'"%dp0%\\([^"]+)"\s*%\*', re.IGNORECASE)


def resolve_node_entry(shim_path: str) -> Optional[tuple[str, str]]:
    """一个 npm 垫片（`.cmd`/`.bat`）背后真正的 Node 入口。认不出来就 ``None``。

    **为什么要有这一格**：npm 生成的垫片最后一行形状是固定的——

        "%_prog%" "%dp0%\\node_modules\\...\\<entry>" %*

    `cmd /c` 展开 `%*` 时**会剥掉长提示词外面那层引号** ⇒ 厂商收到的提示词被拆成一串散词
    （11-08 21:5x 实测：cline 回 `Unknown command or unquoted prompt`）。绕开的办法是
    **不经 cmd.exe**：读垫片、把 `%dp0` 换成垫片所在目录，得到真实入口脚本，
    再直接起 `node.exe <entry>`。

    **这不是按家硬编码**：解析的是垫片自己的内容，谁的垫片长什么样就怎么走。
    11-08 21:5x 本机实测五家全部解析成功（cline／gemini／qodercli／copilot／kilo）。

    认不出来（不是 npm 垫片／入口不在盘上／找不到 node）⇒ 返回 ``None``，
    调用方**照旧走 `cmd /c`**（不许因为绕行失败就不派活）。
    """
    if not shim_path:
        return None
    lowered = shim_path.lower()
    if not lowered.endswith((".cmd", ".bat")):
        return None
    try:
        with open(shim_path, encoding="utf-8", errors="replace") as handle:
            body = handle.read()
    except OSError:
        return None
    match = _SHIM_ENTRY_RE.search(body)
    if not match:
        return None
    base = os.path.dirname(os.path.abspath(shim_path))
    script = os.path.join(base, match.group(1).replace("\\", os.sep))
    if not os.path.isfile(script):
        return None
    # 垫片自己的规矩：同目录有 node.exe 就用它，否则用 PATH 上的那个。
    node = os.path.join(base, "node.exe")
    if not os.path.isfile(node):
        node = shutil.which("node.exe") or shutil.which("node") or ""
    if not node:
        return None
    return node, script


def spawn_argv(argv: tuple[str, ...] | list[str]) -> list[str]:
    """argv as the OS can actually start it.

    Windows' CreateProcess only appends ``.exe``; an npm shim (`cline.cmd`, `gemini.cmd`)
    fails there with "not a valid Win32 application". Wrap those in `cmd /c` — measured
    2026-10-28 while moving these CLIs into the offload column, where their only
    installed form *is* the shim.

    **但 `cmd /c` 会剥掉长提示词的引号**（11-08 21:5x 实测：cline 回
    `Unknown command or unquoted prompt`）⇒ 垫片**能解析出真实 Node 入口时**，
    直接起 `node.exe <entry>`，中间不经过 cmd.exe；解析不出来才回退到 `cmd /c`。
    """
    parts = list(argv)
    if not parts:
        return parts
    if os.name == "nt" and parts[0].lower().endswith((".cmd", ".bat")):
        entry = resolve_node_entry(parts[0])
        if entry is not None:
            node, script = entry
            return [node, script, *parts[1:]]
        return [os.environ.get("COMSPEC") or "cmd.exe", "/c", *parts]
    return parts


#: 子进程**自己成组**（POSIX）——不跟父进程同组，超时时才杀得干净。
def _child_session_kwargs() -> dict[str, Any]:
    if os.name == "nt":
        # Windows 没有组；靠 `taskkill /T` 按进程树杀（见 :func:`_kill_descendants`）。
        return {}
    return {"start_new_session": True}


def _kill_descendants(proc: Any) -> str:
    """杀掉一个子进程的**整棵树**。回一句人能读的读数。

    - Windows：`taskkill /T /F /PID <pid>`（`/T`＝连它的子孙一起杀）；
    - POSIX：先 `os.killpg`（我们自己给它开的那个组），再 `os.killpg` 里的直接孩子。

    **杀不掉就照实说**：11-08 21:2x 实测 qoder 报 180s 超时、实际跑了 499s——
    那正是「只杀了外壳、没杀孙进程」的样子。
    """
    if proc is None:
        return ""
    pid = getattr(proc, "pid", None)
    if not pid:
        return ""
    if os.name == "nt":
        try:
            finished = subprocess.run(  # noqa: S603 — 固定命令，没有用户输入
                ["taskkill", "/T", "/F", "/PID", str(pid)],
                capture_output=True, timeout=30,
            )
        except (OSError, subprocess.SubprocessError) as exc:
            return f"进程树没杀掉：{exc}"
        body = ((finished.stdout or b"") + (finished.stderr or b"")).decode(
            "utf-8", "replace").strip()
        if finished.returncode == 0:
            return "进程树已杀掉"
        return f"进程树没杀掉：{body[:120] or f'exit={finished.returncode}'}"
    try:
        pgid = os.getpgid(pid)
    except (OSError, ProcessLookupError) as exc:
        return f"进程树没杀掉：{exc}"
    if pgid <= 0 or pgid == os.getpgrp():
        # Never killpg our own process group — a child spawned without
        # start_new_session shares our PGID, so killpg would SIGKILL Plobi itself.
        try:
            os.kill(pid, signal.SIGKILL)
        except (OSError, ProcessLookupError) as exc:
            return f"进程树没杀掉：{exc}"
        return "已只杀子进程（与主进程同组，跳过 killpg 避免误杀）"
    try:
        os.killpg(pgid, signal.SIGKILL)
    except (OSError, ProcessLookupError) as exc:
        return f"进程树没杀掉：{exc}"
    return "进程树已杀掉"


def _run_child(argv: list[str], **kwargs) -> subprocess.CompletedProcess:
    """**起进程那一格（seam）**：跑一个子进程；超时时**连它的整棵树**一起杀。

    为什么不用 `subprocess.run(timeout=…)`：它超时只杀直接那个孩子，
    孙进程攥着管道继续跑（11-08 21:2x 实测 qoder 报 180s、实际跑 499s）。

    签名与 `subprocess.run` 兼容 ⇒ 测试可以替换这一格（既有测试的 fake 逻辑不用改）。

    超时抛的是 `subprocess.TimeoutExpired`（与原来同一个异常类型），
    带上 `process` 与 `tree_note` 两个属性，好让调用方能如实读出「杀掉了没有」。
    """
    cwd = kwargs.pop("cwd", None)
    env = kwargs.pop("env", None)
    timeout = kwargs.pop("timeout", None)
    child_kwargs = _child_session_kwargs()
    if os.name == "nt":
        child_kwargs["creationflags"] = subprocess.CREATE_NEW_PROCESS_GROUP
    proc = subprocess.Popen(  # noqa: S603 — argv is built above from config
        argv, cwd=cwd, env=env, **kwargs, **child_kwargs,
    )
    try:
        stdout, stderr = proc.communicate(timeout=timeout)
    except subprocess.TimeoutExpired:
        # **先杀整棵树，再回收**：反过来做的话，`proc.kill()` 已经把直接那个孩子杀了，
        # 之后的 `taskkill /T /F /PID` 只会回 "The process ... not found."——
        # 读数说「没杀掉」，可其实该杀的已经杀掉了（11-08 21:5x 实测：qoder 45.8s 返回，
        # 修前是 499s）。
        note = _kill_descendants(proc)
        try:
            proc.kill()
        except OSError:
            pass
        try:
            stdout, stderr = proc.communicate(timeout=15)
        except subprocess.TimeoutExpired:
            stdout, stderr = "", ""
        expired = subprocess.TimeoutExpired(cmd=argv, timeout=timeout,
                                           output=stdout, stderr=stderr)
        setattr(expired, "process", proc)
        setattr(expired, "tree_note", note)
        raise expired from None
    return subprocess.CompletedProcess(argv, proc.returncode, stdout, stderr)


def build_argv(agent: str, binary: str, task: str, flags: tuple[str, ...],
               extra: tuple[str, ...]) -> tuple[str, ...]:
    """按这一家登记的排法拼 argv（`{task}` / `{flags}` / `{extra}` 是模板位）。

    排法不是风格问题：Qoder 的提示词是变长位置参数，选项排在它后面就等于没传。
    """
    spec = agent_spec(agent)
    if spec is None:
        # 认不出的家 ⇒ 说清，不**静默落到别家**（`WP-GUEST-CALL-ATOMIC`，11-15）。
        # 早先这里 `or EXTERNAL_AGENTS[AGENT_CODEBUDDY]`：认不出就悄悄按另一家拼 argv，
        # 与 `agent_spec` 的 docstring（「不猜一个默认的」）对着干。
        raise ValueError(
            f"不认得的外部 Agent：{agent!r}"
            f"（认得：{'、'.join(sorted(EXTERNAL_AGENTS)) or '一个都没有'}）"
        )
    slots = {"{task}": (task,), "{flags}": tuple(flags), "{extra}": tuple(extra)}
    argv: list[str] = [binary]
    for token in spec.argv_template:
        argv.extend(slots.get(token, (token,)))
    return tuple(argv)


def resolve_command(agent: str = AGENT_CODEBUDDY) -> str:
    """这一家**在本机怎么起**：主人手写的覆盖 → PATH → 候选目录 → 便携落点。

    候选目录那一层是 P2 加的：厂商把 CLI 装进了 ``~/.gemini/bin``／npm 全局 bin
    这种不在 PATH 里的地方时，老口径一律算「没装」（本机 agy 就是这么被漏掉的）。
    """
    spec = agent_spec(agent)
    if spec is None:
        return ""
    override = os.environ.get(spec.command_env, "").strip()
    if override:
        return override
    found = resolve_launcher(spec.binary_name)
    if found:
        return found
    portable = PORTABLES_FALLBACK.get(spec.binary_name, "")
    if portable and os.path.isfile(portable):
        return portable
    return ""


_BROWSER_HOST_APPS = ("Google Chrome", "Arc", "Safari", "Microsoft Edge", "Dia", "Brave Browser", "Firefox")


def _has_browser_host() -> bool:
    index = _app_bundles()
    return any(name.lower() in index for name in _BROWSER_HOST_APPS)


def gui_driver_ready(agent: str) -> bool:
    """这一家声明了 ``gui`` 派活腿、本机装了对应图形软件（或允许浏览器宿主回退）、且 ``cua-driver`` 插件可用。"""
    contract = OFFLOAD_CONTRACT.get(agent)
    if not has_gui_entry(contract):
        return False
    is_web_gui = bool(getattr(contract, "gui_web_fallback", False))
    if not gui_bundle(agent) and not (is_web_gui and _has_browser_host()):
        return False
    try:
        from tools.computer_use.tool import check_computer_use_requirements

        return bool(check_computer_use_requirements())
    except Exception:  # noqa: BLE001 - 驱动不可用不连累整张名单
        return False


def _resolve_mcp_tool(agent: str) -> str:
    """解析这一家 MCP 派活腿在工具注册表中的实际工具名；未就绪返回空串。"""
    contract = OFFLOAD_CONTRACT.get(agent)
    if not has_mcp_entry(contract):
        return ""
    try:
        from tools.registry import registry

        registered = getattr(registry, "_tools", None) or {}
    except Exception:  # noqa: BLE001
        return ""
    explicit_tool = str(getattr(contract, "mcp_tool", "") or "").strip()
    server = str(getattr(contract, "mcp_server", "") or "").strip()
    if explicit_tool and explicit_tool in registered:
        return explicit_tool
    if server and explicit_tool:
        prefixed = f"mcp_{server}_{explicit_tool}"
        if prefixed in registered:
            return prefixed
    if server:
        prefix = f"mcp_{server}_"
        for name in sorted(registered):
            if name.startswith(prefix):
                return name
    return ""


def mcp_driver_ready(agent: str) -> bool:
    """这一家声明了 ``mcp`` 派活腿，且对应 MCP 工具已在当前运行时注册就绪。"""
    return bool(_resolve_mcp_tool(agent))


def leg_readiness(agent: str) -> dict[str, bool]:
    """返回这一家客席声明的每一条腿（acp / cli / mcp / gui）此刻是否就绪。"""
    legs = dispatch_legs(agent)
    status: dict[str, bool] = {}
    for leg in legs:
        try:
            if leg == "cli":
                status[leg] = bool(resolve_command(agent))
            elif leg == "acp":
                status[leg] = bool(acp_argv(agent))
            elif leg == "gui":
                status[leg] = bool(gui_driver_ready(agent))
            elif leg == "mcp":
                status[leg] = bool(mcp_driver_ready(agent))
            else:
                status[leg] = False
        except Exception:  # noqa: BLE001
            status[leg] = False
    return status


def ready_legs(agent: str) -> tuple[str, ...]:
    """按插件声明顺序返回此刻就绪的所有腿。"""
    status = leg_readiness(agent)
    return tuple(leg for leg in dispatch_legs(agent) if status.get(leg))


def can_drive(agent: str) -> bool:
    """这一家**此刻能不能被驱动**——四条腿（cli / acp / mcp / gui）任一就绪即可。"""
    try:
        if any(leg_readiness(agent).values()):
            return True
    except Exception:  # noqa: BLE001 - 一家算不出来就是不能驱动，不连累整张名单
        return False
    return False


def drivable_agents() -> tuple[str, ...]:
    """现在**真能驱动**的那几家（命令行或 ACP 入口解得出来就算）。按名字排序。

    这是「客席这条腿伸不伸得出去」的判据：一家都解不出来，客席就派不出去，
    提示面不该再推它（见 ``plobi.delegation.availability``）。
    单家解析抛异常不影响其余的判定——一家坏不能代表全都没接上。
    """
    out: list[str] = []
    for name in sorted(EXTERNAL_AGENTS):
        try:
            if can_drive(name):
                out.append(name)
        except Exception:  # noqa: BLE001 - 一家坏了不该连累整张名单
            continue
    return tuple(out)


def has_drivable_agent() -> bool:
    """本机有没有任意一家外部 AI 软件能被驱动。"""
    return bool(drivable_agents())



def acp_argv(agent: str) -> tuple[str, ...]:
    """ACP 那一腿**在这台机器上怎么起它**——**只有一份答案**（裁定 94 族）。

    两种形态，**表里声明、代码不按厂商分叉**：

    * ``acp_command`` 非空 ⇒ 它就是完整 argv（入口是**另一个可执行文件**时用：
      官方 ACP 注册表里 agy 那一家是 ``agy_acp_server.exe``，不是 ``agy acp``）；
    * 空 ⇒ 沿用「本机那个二进制 ＋ 旗标」：``[resolve_command(agent), *acp_args]``
      （**现有一切行为一个字不变**）。

    起不来（没装／解析不出）⇒ 返回**空元组**——调用方照实说「这台机器上没有它」，
    **不编一个假命令**。
    """
    contract = OFFLOAD_CONTRACT.get(agent)
    if contract is None:
        return ()
    if contract.acp_command:
        head = contract.acp_command[0]
        if not head:
            return ()
        if os.path.isabs(head) or os.sep in head:
            found = head if os.path.isfile(head) else ""
        else:
            found = _which_prefer_executable(head)
        if not found:
            return ()
        return tuple(spawn_argv([found, *contract.acp_command[1:]]))
    binary = resolve_command(agent)
    if not binary:
        return ()
    return tuple(spawn_argv([binary, *contract.acp_args]))


def acp_env(agent: str) -> dict[str, str]:
    """ACP 那一腿**要带的环境变量**（官方注册表在分发项里写明的那几个）。

    两家要：Muse 要 ``MUSE_EXPERIMENTAL_ACP=on``、VTCode 要 ``VT_ACP_ENABLED=1``／
    ``VT_ACP_ZED_ENABLED=1``——**不带它，它们根本不开 ACP 那一腿**（旗标对了也不开）。

    那一格写在真源表里（``VendorRow.acp_env``）⇒ **代码不按厂商分叉**。
    **只有一份答案**（裁定 94 族）：派活腿与登录探针都读它。
    """
    contract = OFFLOAD_CONTRACT.get(agent)
    if contract is None:
        return {}
    return dict(contract.acp_env)


def uses_direct_egress(agent: str) -> bool:
    """这一家**直连**吗（不走出口代理）。

    那一格写在真源表里（``VendorRow.direct_egress``）⇒ **代码不按厂商分叉**。
    **只有一份答案**（裁定 94 族）：派活腿与登录探针都读它。

    为什么有这一格（11-17 实测）：``network.egress`` 的 catch-all 会把出口代理投影给
    客席子进程，而走云服务的那几家**走那个出口连不上自己的服务**——``session/new``
    当场被拒（-32603「… service failure」）。直连就通。
    """
    contract = OFFLOAD_CONTRACT.get(agent)
    if contract is None:
        return False
    return bool(contract.direct_egress)


def apply_direct_egress(env: dict[str, str]) -> str:
    """把「直连」写进子进程那一包环境（口径与出口表的 direct 那一支一致）。

    清掉代理键 ＋ ``NO_PROXY=*``（全部直连）⇒ **不靠「父进程恰好没有代理变量」这种碰巧**。
    返回空串＝没有代理（调用方据此不去验出口可达性）。
    """
    for key in ("HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY",
                "http_proxy", "https_proxy", "all_proxy", "no_proxy"):
        env.pop(key, None)
    env["NO_PROXY"] = "*"
    env["no_proxy"] = "*"
    return ""


LOGIN_PROBE_TIMEOUT_S = 45.0

#: 厂商自己承认"没登录"的原话（小写匹配）。认不出来的输出一律记 ``None``，**不判成不能**。
_LOGIN_ABSENT_MARKERS = (
    "not logged in", "please run /login", "please log in", "login required",
    "not authenticated", "no api key", "sign in to",
    # 11-08：kilo 的 `kilo auth list` 在一个凭据都没有时打的是「— 0 credentials」，
    # 不是厂商那句「not logged in」⇒ 不认这句就会把它判成「能用」（真跑会 PAID_MODEL_AUTH_REQUIRED）。
    "0 credentials",
)

#: "测法不对"的标记：带着会话的 SDK 变量直接敲，子进程会回这个而不是"没登录"。
_PROBE_BROKEN_MARKERS = ("sdk_invalid_args", "agent sdk entrypoint env")


def probe_login(agent: str, *, timeout: float = LOGIN_PROBE_TIMEOUT_S) -> tuple[Optional[bool], str, str]:
    """Run the vendor's own login probe. Returns ``(verdict, source, detail)``.

    ``verdict`` is ``True`` (logged in) / ``False`` (the vendor says it is not) /
    ``None`` (could not tell — never read that as "cannot"). ``source`` says how we
    know: ``probe`` / ``no-probe`` / ``timeout`` / ``probe-broken``.

    Two measured traps on this box (2026-10-22):

    * **Never probe from this process's own environment.** ``qodercli --list-models``
      run with the session's SDK variables answers ``sdk_invalid_args`` and an exit
      code of 0 — that is "we probed wrong", not "it is logged out". The spec's
      ``scrub_env`` is dropped for the child, same as a real offload run does.
    * The output alone decides; the exit code alone does not (the same run exits 0
      while failing).
    """
    spec = agent_spec(agent)
    probe = LOGIN_PROBE_ARGV.get(agent)
    binary = resolve_command(agent)
    if spec is None or not probe or not binary:
        return None, "no-probe", "本机没有这一家，或它没有登记登录探针"
    env = dict(os.environ)
    for key in spec.scrub_env or ():
        env.pop(key, None)
    try:
        finished = subprocess.run(  # noqa: S603 — argv is a fixed table above
            spawn_argv([binary, *probe]), cwd=tempfile.gettempdir(), env=env,
            stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
            text=True, errors="replace", timeout=timeout,
        )
    except subprocess.TimeoutExpired:
        return None, "timeout", f"探针 {timeout:.0f}s 没回话"
    except OSError as exc:
        return None, "probe-broken", f"起不来：{exc}"
    output = ((finished.stdout or "") + (finished.stderr or "")).strip()
    low = output.lower()
    if any(marker in low for marker in _PROBE_BROKEN_MARKERS):
        return None, "probe-broken", output[:200]
    if any(marker in low for marker in _LOGIN_ABSENT_MARKERS):
        return False, "probe", output[:200]
    if finished.returncode == 0 and output:
        return True, "probe", ""
    return None, "probe", output[:200]


def permission_flags(agent: str = AGENT_CODEBUDDY, mode: Optional[str] = None) -> tuple[str, ...]:
    """The permissive flags for one run, taken from config — never hardcoded on.

    CodeBuddy's ``-y`` alone does not satisfy "zero human approval": its own help
    says HIGH/CRITICAL still prompt. The mode is the lever, and it stays
    dial-downable. agy has no ladder — one switch, also config-gated.
    """
    spec = agent_spec(agent)
    if spec is None:
        return ()
    if spec.skip_permissions_env:
        skip = os.environ.get(spec.skip_permissions_env, "1").strip().lower()
        return spec.skip_flag if skip in {"1", "true", "yes"} else ()
    if not spec.permission_modes:
        return ()
    requested = (mode or os.environ.get(spec.permission_mode_env, "").strip())
    if not requested:
        requested = spec.default_permission_mode
    if requested not in spec.permission_modes:
        # Never fall back to a default here: the default is now the most open
        # mode, so silently substituting it would turn a typo'd env value into a
        # full bypass.
        raise ValueError(
            f"unknown {agent} permission mode {requested!r}; "
            f"refusing to guess (advertised: {', '.join(spec.permission_modes)})"
        )
    flag = (f"--permission-mode={requested}" if spec.permission_shape == "eq"
            else f"--permission-mode {requested}")
    return (*spec.permission_prefix, *flag.split())


def extra_args(agent: str = AGENT_CODEBUDDY) -> tuple[str, ...]:
    spec = agent_spec(agent)
    env = spec.extra_args_env if spec else EXTRA_ARGS_ENV
    raw = os.environ.get(env, "").strip()
    return tuple(part for part in raw.split() if part) if raw else ()


def resolve_proxy() -> tuple[str, str]:
    """Return ``(proxy_url, source_label)`` for an offload child.

    Reads the explicit knob first, then the repo's ONE proxy resolver
    (``agent.process_bootstrap._get_proxy_for_base_url`` — it already honours
    HTTPS_PROXY/HTTP_PROXY/ALL_PROXY, their lowercase forms and NO_PROXY).
    Nothing here re-implements that order: a second narrow reader is how a
    proxy fix silently stops applying to one caller (裁定 94).
    """
    explicit = os.environ.get(PROXY_ENV, "").strip()
    if explicit:
        return explicit, PROXY_ENV
    try:
        from agent.process_bootstrap import _get_proxy_for_base_url

        found = _get_proxy_for_base_url(None)
        if found:
            return found, "process env (shared resolver)"
    except Exception:  # noqa: BLE001 - no resolver means "no proxy", not "no run"
        pass
    return "", "none"


def is_sandboxed() -> bool:
    """Whether the child really runs isolated. Without a container runtime this
    must stay False, and the report must say "非沙箱放开"."""
    return os.environ.get(SANDBOX_ENV, "").strip().lower() in {"1", "true", "yes"}


#: 回执落点。**在它那趟的工作目录里**，不在我们家目录里——10-22 实测：它肯在自己的
#: 项目目录里读写，却拒绝往 `$PLOBI_HOME` 下写（权限层当场拒），于是回执永远是
#: `not_filed`。放它脚边还有一层好处：`_collect_artifacts` 本来就跳过 `.offload-` 前缀，
#: 回执不会被误当成"它交付的产物"。
REPLY_PREFIX = ".offload-reply-"

#: 同一个值也交给子进程：它不必从任务书文本里认路径，读环境变量更稳。
REPLY_FILE_ENV = "PLOBI_OFFLOAD_REPLY_FILE"

#: job token 只允许这一族字符：它同时是**文件名**，所以必须先于任何拼路径被校一遍。
_JOB_SAFE = re.compile(r"^[A-Za-z0-9_-]{8,80}$")


def new_job_token() -> str:
    """现造一枚回执身份。不取自增、不取自时间——它同时是能力凭证。"""
    return secrets.token_urlsafe(16)


def reply_file_for(workdir: Path, job: str) -> Optional[Path]:
    """这一趟的回执文件路径。token 不合法 ⇒ ``None``（**不猜、不洗白**，它同时是文件名）。"""
    if not _JOB_SAFE.match(job or ""):
        return None
    return Path(workdir) / f"{REPLY_PREFIX}{job}.json"


def collect_reply(path: Optional[Path]) -> tuple[str, str]:
    """把那家软件写回来的回执读掉并**收走**（读一次就没了，免得下一轮重复计数）。

    返回 ``(文本, 状态)``。状态是读数不是异常：

    - ``filed``   —— 按我们给的形状写的 JSON，`text` 非空；
    - ``raw``     —— 它写了文件但形状不对，整份内容当文本收下（照实标出来）；
    - ``empty``   —— 文件在但没内容；
    - ``not_filed`` —— 它没写（这一趟它没回话）；
    - ``unreadable`` —— 读不动（权限/坏盘），与"没回"是两句不同的话。
    """
    if path is None or not path.exists():
        return "", "not_filed"
    try:
        raw = path.read_text(encoding="utf-8", errors="replace").strip()
    except OSError:
        return "", "unreadable"
    finally:
        with contextlib.suppress(OSError):
            path.unlink(missing_ok=True)
    if not raw:
        return "", "empty"
    try:
        payload = json.loads(raw)
    except json.JSONDecodeError:
        return raw, "raw"
    if isinstance(payload, dict):
        text = str(payload.get("text") or payload.get("result") or "").strip()
        return (text, "filed") if text else ("", "empty")
    return raw, "raw"


def reply_instructions(job: str, reply_file: Path) -> str:
    """拼进任务书末尾那一格：你是谁、把结果写成哪个文件、什么形状。

    为什么是**写文件**而不是敲我们一条命令（用户 10-22 定：外包要有区分的工具，不许长在
    `say` 上）：外部软件各有各的 shell 与解释器，唯一每家都做得到的动作是写一个文件；
    而文件名就是这一趟的 job token ⇒ 持有即认证，它冒充不了别的趟，也不需要开本机网络口。
    """
    target = str(reply_file).replace("\\", "/")
    body = chr(10).join([
        "——",
        f"【回执】这一趟你的身份是 job `{job}`"
        f"（派活方把同一个值也放进了环境变量 `{REPLY_FILE_ENV}`）。",
        "干完之后，把结果写成一个 JSON 文件。**只能用下面这一条路径，一字不改**——"
        "不要自己另起文件名、不要改扩展名（它可能就在你当前目录里，那是对的；"
        "同一个值也在环境变量里）：",
        f"  {target}",
        '文件内容形状：{"text": "你要报告的那一段话", "status": "ok 或 blocked"}',
        "只写结论和对方该看的文件路径；整篇内容不要贴进去，对方会自己去读。",
        "写不了这个文件就什么都不要写——不回话是一种读数，我们不拿它当失败。",
    ])
    return chr(10) * 2 + body + chr(10)


#: 任务书落盘名。Windows 上的 `qodercli` 是一个批处理壳（`.cmd`），而 cmd.exe
#: **在第一个换行处把参数截断**——10-23 实测：两行提示只到得了第一行，于是拼在末尾
#: 的【回执】整段从没进过它的上下文，跑多少趟都是 `not_filed`。凡是批处理入口且任务书
#: 带换行的，就改成交给它读一个文件；同一份文本、同一条路径，只是换了投递方式。
TASK_PREFIX = ".offload-task-"


def task_file_for(workdir: Path, job: str) -> Optional[Path]:
    if not _JOB_SAFE.match(job or ""):
        return None
    return Path(workdir) / f"{TASK_PREFIX}{job}.md"


def needs_task_file(binary: str, prompt: str) -> bool:
    """这段提示词要不要**写成文件**、命令行上只留一句 ASCII 指令？

    两个理由（11-08 21:5x 实测）：

    1. **批处理壳吃不下换行**（`.cmd` 会把带换行的任务书截到第一行）；
    2. **Windows 命令行按 ASCII 空白切词**：Python 的 `subprocess.list2cmdline`
       只在参数含 **ASCII 空格/制表符**时才加引号 ⇒ 一段纯中文提示词
       （中文用全角冒号与逗号，**没有 ASCII 空白**）**一个引号都不加**
       ⇒ 整段提示词被切成多个 argv 元素 ⇒ cline 把第一段当命令名，
       自己回 `Unknown command or unquoted prompt`。

    ⇒ 判据：**提示词里没有 ASCII 空白**（或含换行）**且**这一家是批处理壳
    ⇒ 走文件。（含 ASCII 空白的提示词，argv 不会被切开，原样内联即可。）
    """
    if not binary.lower().endswith((".cmd", ".bat")):
        return False
    if "\n" in prompt or "\r" in prompt:
        return True
    # 没有 ASCII 空白 ⇒ 命令行上它会被切开 ⇒ 走文件。
    return not any(ch in prompt for ch in " \t")


def task_file_prompt(path: Path) -> str:
    """任务书正文在文件里，命令行上只留**这一句 ASCII 指令**。

    **为什么必须是 ASCII 且含空格**（11-08 21:5x 实测）：Python 的
    `subprocess.list2cmdline` **只按 ASCII 空白**决定要不要给参数加引号——
    一段纯中文里没有 ASCII 空白（中文用全角冒号与逗号）⇒ 一个引号都不加
    ⇒ 整段提示词在 Windows 命令行上被切成多个 argv 元素 ⇒ cline 把第一段
    当**命令名**，自己回 `Unknown command or unquoted prompt`。
    实测对照：ASCII 提示词（含 ASCII 空格）**收下并开跑**；中文提示词末尾
    补一个 ASCII 空格也收下；正文进文件、命令行只留 ASCII 指令 ⇒ **exit=0 且写出了产物**。

    这一句是**给厂商看的话**，不是给用户看的文案（不进任何界面）。
    """
    return (
        "Read the task file at "
        f"{str(path).replace(chr(92), '/')} and follow it exactly. "
        "It is the only source of the task."
    )


def default_workdir() -> Path:
    """Where an offload lands when the caller names no cwd.

    NOT ``tempfile.gettempdir()``: on this box that is ``C:\\Users\\...\\Temp``,
    and ``D:\\_POLICY`` forbids letting run data land on C.  ``PLOBI_HOME`` is the
    policy-compliant scratch root and is already profile-aware, so an offload's
    product lands next to the rest of its data.  Temp is only the fallback for a
    machine where that root cannot be created.
    """
    day = time.strftime("%Y%m%d")
    try:
        from plobi_constants import get_plobi_home

        base = get_plobi_home() / "offload" / day
        base.mkdir(parents=True, exist_ok=True)
        return base
    except Exception:  # noqa: BLE001 - unreadable home must not kill the run
        base = Path(tempfile.gettempdir()) / "plobi-offload" / day
        base.mkdir(parents=True, exist_ok=True)
        return base


def egress_is_reachable(proxy_url: str, timeout: float = 3.0) -> tuple[bool, str]:
    """Can we actually open a socket to the exit we are about to hand the child?

    This is checked BEFORE the child spawns because the child cannot be trusted to
    report it honestly: with a dead proxy, ``agy`` exits 1 saying "Please sign in to
    view available models" — a credential-sounding message that would send a reader
    to re-login instead of to the engine that is not listening.  A TCP connect is
    enough: it separates "nothing is listening there" from "the task failed later",
    and it costs nothing.
    """
    import socket
    from urllib.parse import urlparse

    parsed = urlparse(proxy_url)
    host = parsed.hostname
    port = parsed.port or (443 if parsed.scheme in ("https",) else 1080)
    if not host:
        return False, f"egress {proxy_url!r} has no host to connect to"
    try:
        with socket.create_connection((host, port), timeout=timeout):
            return True, ""
    except OSError as exc:
        return False, f"egress {proxy_url!r} is not reachable ({type(exc).__name__}: {exc})"


def project_egress_onto(env: dict[str, str]) -> str:
    """Let the ONE routing table own the child's network keys.

    Returns a source label, or ``""`` when the caller declared no table (then the
    inherited environment stands and nothing here pretends to have decided).
    This matters because the table can say "these hosts go direct, everything
    else via the proxy", and hand-writing three proxy keys both drops that bypass
    list and leaves a stale inherited ``NO_PROXY`` in front of it — which is a
    routing answer the child cannot audit after the fact.
    """
    try:
        from agent.egress.env_projection import apply_egress_env
        from agent.egress.rules import load_table
    except Exception:  # noqa: BLE001 - no egress module means no table to honour
        return ""
    try:
        table = load_table()
    except Exception as exc:  # a malformed table must not become "no routing"
        raise ValueError(f"network.egress table is unreadable, refusing to guess routing: {exc}") from exc
    # Two different states, and only one of them means "no opinion":
    # `Table.unreadable` is set when the config could not be READ at all (the
    # spawn path deliberately stays inert there — a broken config pipe must not
    # take the terminal down), while an empty table list means the user declared
    # nothing.  An offload that spends real quota refuses in both unreadable
    # cases; the inherited environment is not a routing decision anyone made.
    unreadable = getattr(table, "unreadable", "")
    if unreadable:
        raise ValueError(
            f"network.egress could not be read ({unreadable}) — refusing to run an external "
            "agent with no routing decided; fix the config (or set "
            f"{PROXY_ENV}) and run again"
        )
    if not getattr(table, "active", False):
        return ""
    apply_egress_env(env, table)
    return "network.egress"


def _configured_forbidden_cwds() -> tuple[str, ...]:
    raw = os.environ.get(FORBIDDEN_CWDS_ENV, "").strip()
    extra = tuple(part.strip() for part in raw.split(",") if part.strip()) if raw else ()
    return (*FORBIDDEN_CWD_NAMES, *extra)


def cwd_is_allowed(path: Path | str) -> tuple[bool, str]:
    """Validate offload cwd: must exist as a directory and not match user-configured blocks."""
    resolved = Path(path).resolve()
    if not resolved.is_dir():
        return False, f"cwd does not exist: {resolved}"
    blocked = _configured_forbidden_cwds()
    if blocked:
        for parent in (resolved, *resolved.parents):
            if parent.name in blocked or str(parent) in blocked:
                return False, f"refusing to offload inside blocked directory: {parent}"
    return True, ""


def _digest(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(65536), b""):
            digest.update(chunk)
    return digest.hexdigest()[:12]


def _collect_artifacts(root: Path, before: dict[str, float]) -> tuple[dict[str, Any], ...]:
    out = []
    for path in sorted(root.rglob("*")):
        if not path.is_file() or path.name.startswith(".offload-"):
            # Our own audit files are evidence about the run, not products of it.
            continue
        mtime = path.stat().st_mtime
        rel = str(path.relative_to(root))
        if rel not in before or mtime > before[rel]:
            with contextlib.suppress(OSError):
                out.append({"path": str(path), "bytes": path.stat().st_size, "sha256_12": _digest(path)})
    return tuple(out)


def _keep_evidence(root: Path, completed: "subprocess.CompletedProcess[str]") -> None:
    """Persist the raw envelope so a finished run can be re-read without paying again."""
    with contextlib.suppress(OSError):
        (root / ".offload-envelope.json").write_text(completed.stdout or "", encoding="utf-8")
        (root / ".offload-stderr.txt").write_text(completed.stderr or "", encoding="utf-8")


def _opencode_events(stdout: str) -> list[dict[str, Any]]:
    """把回包拆成事件。

    官方形状是**逐行一个 JSON 对象**；但**不假设它一定逐行**——整段能当一个对象解析时
    也认（``{"type": "text", …}``），实在认不出就交回空列表（**不编**）。

    **这一份住在通道层**（11-17）：「厂商的回包长什么样」是通道的事——派活腿与
    会话面共用同一份读法（裁定 94 族）。
    """
    text = (stdout or "").strip()
    if not text:
        return []
    try:
        payload = json.loads(text)
    except json.JSONDecodeError:
        payload = None
    if isinstance(payload, dict):
        return [payload]
    if isinstance(payload, list):
        return [item for item in payload if isinstance(item, dict)]
    events: list[dict[str, Any]] = []
    for line in text.splitlines():
        line = line.strip()
        if not line.startswith("{"):
            continue
        try:
            event = json.loads(line)
        except json.JSONDecodeError:
            continue
        if isinstance(event, dict):
            events.append(event)

    return events


def _parse_opencode_stream(stdout: str) -> tuple[str, dict[str, Any], list[str]]:
    """``opencode run --format json`` 的回包是**逐行 JSON 事件**（不是一整个对象）。

    认得三种：``text``（正文在 ``part.text``）／``step_finish``（``part.cost`` 是美元、
    ``part.tokens`` 是用量）／``error``（``error.data.message`` 是它自己的原话）。
    **认不出的行跳过**——回包形状变了最多回一句「没读懂」，不许编一段出来。
    """
    parts: list[str] = []
    usage: dict[str, Any] = {}
    errors: list[str] = []
    for event in _opencode_events(stdout):
        part = event.get("part") if isinstance(event.get("part"), dict) else {}
        kind = event.get("type")
        if kind == "text":
            text = part.get("text")
            if isinstance(text, str) and text.strip():
                parts.append(text.strip())
        elif kind == "step_finish":
            cost = part.get("cost")
            if isinstance(cost, (int, float)):
                usage["total_cost_usd"] = float(cost)
            tokens = part.get("tokens")
            if isinstance(tokens, dict):
                usage["tokens"] = tokens
        elif kind == "error":
            error = event.get("error")
            if isinstance(error, dict):
                data = error.get("data")
                message = data.get("message") if isinstance(data, dict) else None
                text = str(message or error.get("name") or "").strip()
                if text:
                    errors.append(text)

    return "\n".join(parts).strip(), usage, errors


def _session_handle(records: list[dict[str, Any]]) -> tuple[str, str]:
    """The external session id plus **which key it was read from**.

    Contract from ``Docs/tasks/offload-session-handle-task.md``: CodeBuddy answers a
    record array where the process records carry ``sessionId`` and only the final
    ``type == "result"`` record carries ``session_id``; agy answers one object with
    ``conversation_id``. The ``result`` record wins because it is the厂商 closing the
    turn, and when the two disagree we say so in the source cell
    (``result.session_id!=sessionId``) instead of quietly picking one — a frontend that
    has to build a resume command needs to know the ids did not agree.

    Reading nothing is a reading: ``("", "")``. Never a placeholder.
    """
    def _str(record: dict[str, Any], key: str) -> str:
        value = record.get(key)
        return value.strip() if isinstance(value, str) and value.strip() else ""

    result_id = ""
    for record in reversed(records):
        if record.get("type") == "result" and (found := _str(record, "session_id")):
            result_id = found
            break

    process_id = ""
    process_key = ""
    for record in records:
        # ``sessionID``（大写 D）是 opencode 事件流那个键名（11-17 实测）；
        # ``sessionId`` 是 CodeBuddy 那一族。两个都认，**认出哪个就说哪个**。
        for key in ("sessionID", "sessionId"):
            if (found := _str(record, key)):
                process_id = found
                process_key = key
                break
        if process_id:
            break

    if result_id:
        if process_id and process_id != result_id:
            return result_id, "result.session_id!=sessionId"
        return result_id, "result.session_id"
    if process_id:
        return process_id, process_key

    for record in records:
        if (found := _str(record, "conversation_id")):
            return found, "conversation_id"

    return "", ""


def _parse_envelope(stdout: str) -> tuple[str, dict[str, Any], str, str]:
    """Return (answer text, usage dict, external session id, source key).

    The two agents do not share an envelope: agy answers one object, CodeBuddy
    answers a **list** of turn records. Both shapes are handled, and an
    unrecognised one yields empty readings rather than a crash — a channel that
    dies while parsing a finished run loses the evidence for nothing.
    """
    text_out = (stdout or "").strip()
    try:
        payload = json.loads(text_out)
    except json.JSONDecodeError:
        payload = None

    if isinstance(payload, dict):
        records = [payload]
    elif isinstance(payload, list):
        records = [r for r in payload if isinstance(r, dict)]
    else:
        # **逐行 JSON 事件**（11-17 实测：opencode 的 ``run --format json`` 就是这个
        # 形状）——整体解析失败**不是**「没回话」，是**另一种信封** ⇒ 逐行再试一次。
        events = _opencode_events(text_out)
        if not events:
            return text_out, {}, "", ""
        answer, usage, _errors = _parse_opencode_stream(text_out)
        return answer, usage, *_session_handle(events)

    records = [r for r in records if isinstance(r, dict)]

    usage: dict[str, Any] = {}
    parts: list[str] = []
    for record in records:
        if isinstance(record.get("usage"), dict):
            usage = dict(record["usage"])
        # Qoder 把金额与积分放在**记录顶层**，不在 `usage` 里（10-23 实测）。
        # 不捞上来的话，一趟真花了 3.78 积分的活会显示成"花费未知"。
        for key in ("total_cost_usd", "total_credits"):
            if isinstance(record.get(key), (int, float)):
                usage[key] = record[key]
        for key in ("result", "text", "response"):
            value = record.get(key)
            if isinstance(value, str) and value.strip():
                parts.append(value)
        error = record.get("error")
        if isinstance(error, dict) and isinstance(error.get("message"), str):
            parts.append(f"[agent error] {error['message']}")

    return ("\n".join(parts) or text_out), usage, *_session_handle(records)


def _cost(usage: dict[str, Any]) -> tuple[Optional[float], str]:
    """Money, or an honest "cannot price". Never 0 for unknown (R-073).

    Qoder reports ``total_cost_usd: 0`` **and** ``total_credits: 3.78`` — billing is in
    credits there. Reading that 0 as the price would print "$0" for a run that did
    cost something, so credits win when the dollar figure is zero.
    """
    total = usage.get("total_cost_usd")
    credits = usage.get("total_credits")
    if isinstance(total, (int, float)) and total > 0:
        return float(total), "reported_by_agent"
    if isinstance(credits, (int, float)) and credits > 0:
        return None, "credits_only"
    if isinstance(total, (int, float)):
        return float(total), "reported_by_agent"
    if not usage:
        return None, "no_usage_reported"
    return None, "usage_reported_without_price"


_UNREACHABLE_MARKERS = (
    "dial tcp", "connectex", "connection attempt failed", "timed out",
    "timeout", "no such host", "unreachable", "econnrefused", "connection refused",
)


def _looks_unreachable(text: str) -> bool:
    low = (text or "").lower()
    return any(marker in low for marker in _UNREACHABLE_MARKERS)


def main(argv: Optional[list[str]] = None) -> int:
    """``python -m agent.external_offload --task "..." [--agent agy] [--cwd DIR]``

    The product-side entry the principal offload call site uses. A scratch script under
    the temp dir is not a product path: it can pass while the real call site is
    broken, which is exactly how the proxy gap stayed invisible.
    """
    import argparse

    parser = argparse.ArgumentParser(description="Offload one task to a local external agent")
    parser.add_argument("--task", required=True)
    # 默认那家＝**本机真正可用的那一家**（`WP-GUEST-CALL-ATOMIC`）：原先写死一家，
    # 本机装的不是它就必然失败。留空＝让本模块去问那份清单（与工具面同一处真源）。
    parser.add_argument("--agent", default="", choices=("",) + tuple(EXTERNAL_AGENTS))
    parser.add_argument("--cwd", default="")
    parser.add_argument("--permission-mode", default="")
    parser.add_argument("--timeout", type=float, default=900.0)
    args = parser.parse_args(argv)

    agent = args.agent.strip()
    if not agent:
        from tools.offload_tools import default_guest

        agent, why_not = default_guest()
        if not agent:
            print(json.dumps({"ok": False, "error": why_not}, ensure_ascii=False))
            return 2

    result = run_task(
        args.task,
        cwd=args.cwd or None,
        agent=agent,
        permission_mode=args.permission_mode or None,
        timeout=args.timeout,
    )
    print(json.dumps(result.as_dict(), ensure_ascii=False, indent=2))
    return 0 if result.ok else 1


# ── 两条腿（11-16）：命令行 ／ ACP ─────────────────────────────────────────
#
# **纯 ACP 客席**（ACP 官方注册表收录、本机没有一条跑通的命令行腿的那一批）
# 走协议那一腿：``initialize`` → ``session/new`` → ``session/set_mode`` → ``session/prompt``。
# 哪一家走哪条腿，**真源表那一行说了算**（``VendorRow.dispatch_leg``），不按厂商分叉。


def dispatch_legs(agent: str) -> tuple[str, ...]:
    """这一家**有哪几条腿**（``cli``／``acp``，可以有多条）。真源表那一行说了算。

    认不出的家 ⇒ **只有命令行那一条**（不猜一个别家的腿）。
    """
    return DISPATCH_LEGS.get((agent or "").strip().lower(), ("cli",))


def prefer_leg(agent: str) -> str:
    """**不点名时**走哪一条腿（默认＝真源表声明的那条，实测跑通过的那条）。"""
    return PREFER_LEGS.get((agent or "").strip().lower(), "cli")


@dataclasses.dataclass(frozen=True)
class OffloadPreparation:
    """一趟派活**开台**以后的那一包（两条腿共用）。

    开台的活儿：工作目录守卫、job token、回执文件、子进程那一包环境
    （洗过的／交过凭据的／投影过出口的）、产物基线。
    """

    workdir: Path
    job: str
    reply_file: Optional[Path]
    env: dict[str, str]
    account: str
    snapshot_path: Optional[str]
    proxy: str
    proxy_source: str
    before: dict[str, float]


def _project_proxy(env: dict[str, str]) -> tuple[str, str]:
    """把出口投影到子进程那一包环境里。返回 ``(代理, 来源)``。

    **一份**就够：命令行腿与 ACP 腿共用它——出口怎么投影只有一份答案，
    两处各写一份就是「改了一处、另一处悄悄不生效」（裁定 94 族）。
    """
    proxy, proxy_source = resolve_proxy()
    knob = bool(os.environ.get(PROXY_ENV, "").strip())
    if proxy and knob:
        # An explicit per-channel override wins outright — including over a
        # declared table, because "I named this exit for this channel" is the
        # user speaking louder than the routing config.
        for key in _PROXY_KEYS:
            env[key] = proxy
    elif not knob:
        projected = project_egress_onto(env)
        if projected:
            proxy = env.get("HTTPS_PROXY", "") or env.get("https_proxy", "")
            proxy_source = projected
        elif proxy:
            for key in _PROXY_KEYS:
                env[key] = proxy
    return proxy, proxy_source


def prepare_offload(
    task: str,
    *,
    agent: str,
    cwd: Path | str,
) -> tuple[OffloadPreparation, str]:
    """把一趟派活**开好台**。返回 ``(开好的台, 拼上回执说明的提示词)``。

    **这一格不许失败**：目录落在那四个仓里、出口连不上、路由表读不出来
    ⇒ 抛 :class:`ValueError`（调用方把它当成一次失败的结果，不当异常崩掉）。

    这一格做的是**两腿都要做的事**：回执身份（job token）、回执文件路径、
    子进程那一包环境（洗 SDK 变量／交凭据／投影出口）、产物基线。
    """
    workdir = Path(cwd).resolve()
    allowed, why = cwd_is_allowed(workdir)
    if not allowed:
        raise ValueError(why)

    # 回执身份：每次派活现造一枚 token，任务书里那条落盘路径与子进程环境里那个值
    # 都指向同一趟。它写不写、写了是不是这一趟的，都是**可核的读数**。
    job = new_job_token()
    reply_file = reply_file_for(workdir, job)
    if reply_file is not None:
        task = task + reply_instructions(job, reply_file)

    env = dict(os.environ)
    # 从 Qoder Desktop 里派活时，子进程会继承那三个 SDK 变量，CLI 一看就拒普通调用
    # （`sdk_invalid_args`）。洗掉它的条件是**结构性事实**，写在表里，不是 if 分支。
    scrub_child_env(agent, env)
    # 多账号：主人选的那个身份 ⇒ 把它的凭据交给厂商（厂商认哪个入口写在真源表那一行）。
    # 没选 ⇒ 什么都不交，厂商用它自己当前登录的那个（行为一个字不变）。
    account_id, snapshot_path = _apply_account_env(agent, env)
    if reply_file is not None:
        env[REPLY_FILE_ENV] = str(reply_file)
    try:
        if uses_direct_egress(agent):
            # 这一家在真源表里写着「直连」：走出口连不上它自己的服务（11-17 实测 -32603）。
            proxy, proxy_source = apply_direct_egress(env), "vendor.direct"
        else:
            proxy, proxy_source = _project_proxy(env)
        # Ask before spending: a dead exit must not turn into a child that reports
        # something else (agy says "Please sign in") and a task that burns tokens.
        if proxy:
            reachable, why_not = egress_is_reachable(proxy)
            if not reachable:
                raise ValueError(why_not)
        if is_sandboxed():
            env["CODEBUDDY_IS_SANDBOX"] = "1"
        before = {str(p.relative_to(workdir)): p.stat().st_mtime
                  for p in workdir.rglob("*") if p.is_file()}
    except Exception:
        # 半路失败 ⇒ 别把凭据快照留在盘上（那是一次性的交接物）。
        if snapshot_path is not None:
            with contextlib.suppress(OSError):
                Path(str(snapshot_path)).unlink(missing_ok=True)
        raise
    return OffloadPreparation(
        workdir=workdir,
        job=job,
        reply_file=reply_file,
        env=env,
        account=account_id,
        snapshot_path=snapshot_path,
        proxy=proxy,
        proxy_source=proxy_source,
        before=before,
    ), task


def _pick_acp_mode(
    mode_map: Any,
    requested: str,
    available: list[str],
) -> tuple[str, str]:
    """选它那一档。返回 ``(要切的那一档, 出错时的那句话)``。

    * 请求的是**归一化档**（``read_only``／``edit``／``full_auto``）⇒ 按真源表那一行
      声明的映射换算（``AcpModeMap.mapping``）；
    * 请求的是**它自己的档 id** ⇒ 直接用（它报出来的档我们自己也能点名）；
    * 没请求 ⇒ 用真源表声明的默认档；没有默认档 ⇒ 不切（用它当前那档）。

    **它没有那一档就说没有**（不猜、不替它编一档）。
    它的档是 **agent 模式**而不是权限档时（DevEco 的 build／ask／goal／plan），
    我们的 read_only／edit／full_auto 对不上它 ⇒ 照实说，不硬套。
    """
    mapping = dict(mode_map.mapping) if mode_map else {}
    if requested:
        if requested in mapping:
            target = mapping[requested]
            if target not in available:
                # 主人明说「要这一档」，而它**没有那一档** ⇒ 照实说没有。
                # 静默换一档 = 拿另一档的权限干主人没点过的那件事。
                return "", (f"这一家没有「{requested}」那一档"
                           f"（它有：{'、'.join(available) or '（它没报档）'}）")
            return target, ""
        if requested in available:
            return requested, ""
        if mode_map and mode_map.kind == "agent":
            return "", f"这一家的档是 agent 模式，不是权限档（{mode_map.note}）"
        return "", (f"这一家没有「{requested}」那一档"
                   f"（它有：{'、'.join(available) or '（它没报档）'}）")
    return (mode_map.default if mode_map else ""), ""


_ACP_AUTH_ERROR_MARKERS = (
    "auth",
    "authenticate",
    "authentication",
    "unauthorized",
    "unauthenticated",
    "login",
    "sign in",
    "credential",
    "api key",
    "api_key",
)


def _is_acp_auth_error(err: Any) -> bool:
    """判断 ACP JSON-RPC 错误是否表示需要 ``authenticate`` 握手。"""
    if isinstance(err, dict):
        code = err.get("code")
        if code == -32000:
            return True
        msg = f"{err.get('message') or ''} {err.get('data') or ''}".lower()
    else:
        msg = str(err or "").lower()
    return any(marker in msg for marker in _ACP_AUTH_ERROR_MARKERS)


def _read_gemini_selected_auth() -> str:
    """读取 ``~/.gemini/settings.json`` 中用户当前选中的认证方式（若有）。"""
    settings_path = Path.home() / ".gemini" / "settings.json"
    if not settings_path.is_file():
        return ""
    try:
        data = json.loads(settings_path.read_text(encoding="utf-8", errors="replace"))
    except (OSError, json.JSONDecodeError):
        return ""
    if not isinstance(data, dict):
        return ""
    sec = data.get("security")
    if isinstance(sec, dict):
        auth = sec.get("auth")
        if isinstance(auth, dict) and isinstance(auth.get("selectedType"), str):
            return auth["selectedType"].strip()
    selected = data.get("selectedAuthType")
    return selected.strip() if isinstance(selected, str) else ""


def _acp_auth_candidates(
    agent: str,
    auth_methods: list[dict[str, Any]],
    env: dict[str, str],
) -> tuple[list[tuple[str, dict[str, Any]]], bool]:
    """根据服务器宣告的 ``authMethods`` 与本机凭据，排好 ``authenticate`` 候选列表。

    返回 ``(candidates, should_proactively_auth)``。每项为 ``(method_id, params)``。
    """
    method_ids: list[str] = []
    for item in auth_methods:
        if isinstance(item, dict) and isinstance(item.get("id"), str) and item["id"].strip():
            method_ids.append(item["id"].strip())
    if not method_ids:
        return [], False

    api_key = (env.get("GEMINI_API_KEY") or env.get("GOOGLE_API_KEY") or "").strip()
    has_oauth_file = (Path.home() / ".gemini" / "oauth_creds.json").is_file()
    has_vertex = bool(
        (env.get("GOOGLE_CLOUD_PROJECT") or "").strip()
        or (env.get("GOOGLE_APPLICATION_CREDENTIALS") or "").strip()
    )
    selected_gemini = _read_gemini_selected_auth() if agent == AGENT_GEMINI else ""
    explicit = (
        env.get(f"PLOBI_ACP_AUTH_METHOD_{agent.upper()}")
        or env.get("PLOBI_ACP_AUTH_METHOD")
        or ""
    ).strip()

    def _payload_for(mid: str) -> dict[str, Any]:
        payload: dict[str, Any] = {"methodId": mid}
        if mid == "gemini-api-key" and api_key:
            payload["_meta"] = {"api-key": api_key}
        return payload

    ordered: list[str] = []
    proactive = False

    if explicit and explicit in method_ids:
        ordered.append(explicit)
        proactive = True
    if selected_gemini and selected_gemini in method_ids and selected_gemini not in ordered:
        ordered.append(selected_gemini)
        proactive = True
    if "oauth-personal" in method_ids and has_oauth_file and "oauth-personal" not in ordered:
        ordered.append("oauth-personal")
        proactive = True
    if "gemini-api-key" in method_ids and api_key and "gemini-api-key" not in ordered:
        ordered.append("gemini-api-key")
        proactive = True
    if "vertex-ai" in method_ids and has_vertex and "vertex-ai" not in ordered:
        ordered.append("vertex-ai")
        proactive = True
    for mid in method_ids:
        if mid not in ordered:
            ordered.append(mid)

    return [(mid, _payload_for(mid)) for mid in ordered], proactive


def _try_acp_authenticate(
    client: Any,
    agent: str,
    init_result: dict[str, Any],
    env: dict[str, str],
    *,
    only_if_proactive: bool = False,
) -> tuple[bool, str, str]:
    """按服务器宣告的 ``authMethods`` 执行 ACP ``authenticate`` 握手。

    返回 ``(authenticated, method_id, last_error)``。
    """
    from agent.acp_client import error_text

    raw_methods = init_result.get("authMethods")
    if not isinstance(raw_methods, list) or not raw_methods:
        return False, "", ""
    candidates, proactive = _acp_auth_candidates(agent, raw_methods, env)
    if not candidates or (only_if_proactive and not proactive):
        return False, "", ""
    last_err = ""
    for method_id, params in candidates:
        resp = client.request("authenticate", params, ACP_SESSION_TIMEOUT)
        if "error" not in resp:
            return True, method_id, ""
        last_err = error_text(resp["error"])
    return False, "", last_err


def run_acp_task(
    task: str,
    *,
    cwd: Optional[Path | str] = None,
    agent: str,
    permission_mode: Optional[str] = None,
    timeout: float = 900.0,
    reply_to: str = "",
    session_id: str = "",
) -> OffloadResult:
    """**ACP 派活腿**：把一段活交给那台 ACP server。

    五步（协议次序，见 ``agent/acp_client.py``）：``initialize`` →（按需）``authenticate``
    → ``session/new``（或 ``session/load``）→ ``session/set_mode`` → ``session/prompt``。

    **档从哪儿来**：真源表那一行声明的映射（``AcpModeMap``）——
    归一化档（``read_only``／``edit``／``full_auto``）→ 它自己那一档的 id。
    它没有那一档就不切；**要的是只读 ⇒ 它问权限一律不准**，其余准
    （与命令行腿同一个判据：子进程跑在它自己那档上，Plobi 自己的闸门一道都不松）。

    **它自己说的话原样带出去**：拒了、没登录、没 API key —— 那些都是它的原话，
    我们不替它翻译成「失败了」。

    **续接（11-17）**：给了 ``session_id`` ⇒ **不新建会话**，改走 ACP 的 ``session/load``
    （协议级的，不按厂商分叉）；能不能续**由服务器自己说**——握手回的
    ``agentCapabilities.loadSession`` 没有这一格就如实报错，不假装能续。
    台账那格 ``external_session_source`` 也跟着分：``acp.sessionId``＝新建、
    ``acp.load``＝续接。
    """
    from agent.acp_client import (
        CLIENT_CAPABILITIES,
        CLIENT_INFO,
        PROTOCOL_VERSION,
        AcpClient,
        AcpError,
        error_text,
    )

    workdir = Path(cwd).resolve() if cwd else default_workdir()
    sandboxed = is_sandboxed()
    reply_to = (reply_to or "").strip()
    #: 这一趟是**续接**（给了会话号）还是**新建**（没给）。
    resumed = bool(str(session_id or "").strip())
    #: 它问了几次授权（读数；闭包读的是**当前值** ⇒ 跑完之后那一格才是真数）。
    questions = 0

    def fail(
        message: str,
        *,
        argv: tuple[str, ...] = (),
        flags: tuple[str, ...] = (),
        session: str = "",
        usage: Optional[dict[str, Any]] = None,
        cost: Optional[float] = None,
        cost_status: str = "not_started",
    ) -> OffloadResult:
        return OffloadResult(
            agent=agent, cwd=str(workdir), permission_flags=flags, sandboxed=sandboxed,
            exit_code=None, duration_s=0.0, argv=argv, usage=usage or {}, cost=cost,
            cost_status=cost_status, artifacts=(), text="", ok=False, error=message,
            external_session=session,
            external_session_source=("acp.load" if resumed else "acp.sessionId") if session else "",
            leg="acp", permission_requests=questions,
        )

    contract = OFFLOAD_CONTRACT.get(agent)
    if not has_acp_entry(contract):
        return fail(f"这一家没有 ACP 那一腿：{agent}。")

    try:
        prep, task = prepare_offload(task, agent=agent, cwd=workdir)
    except ValueError as exc:
        return fail(str(exc))

    argv = acp_argv(agent)
    if not argv:
        return fail(f"external agent {agent!r} has no drivable command on this machine")
    # 官方注册表写明要带的环境变量（Muse／VTCode 那两家）——不带就开不了 ACP 腿。
    env = {**prep.env, **acp_env(agent)}
    client = AcpClient(argv, cwd=str(prep.workdir), env=env)
    # 「要的是只读 ⇒ 它问权限一律不准」：判据只有这一条，别的档照旧准
    # （裁定 99 一：子进程跑在它自己那档上，Plobi 自己的闸门一道都不松）。
    client.allow_permissions = (permission_mode or "").strip() != "read_only"

    #: 这一趟**真正在跑**的那条会话号（新建出来的，或续接上去的那条）。
    active_session = ""
    flags: tuple[str, ...] = ()
    usage: dict[str, Any] = {}
    stop_reason = ""
    started = time.time()
    try:
        client.start()
        init = client.request("initialize", {
            "protocolVersion": PROTOCOL_VERSION,
            "clientCapabilities": CLIENT_CAPABILITIES,
            "clientInfo": CLIENT_INFO,
        }, ACP_SESSION_TIMEOUT)
        if "error" in init:
            return fail(f"initialize 被拒：{error_text(init['error'])}", argv=argv)

        init_result = init.get("result") or {}
        authenticated, _auth_method, _auth_err = _try_acp_authenticate(
            client, agent, init_result, env, only_if_proactive=True,
        )

        if resumed:
            # 续接：**服务器自己宣告**有没有 ``session/load``（11-17 实测 opencode／
            # deveco／kilo 都宣告了）—— 没宣告就如实报错，不假装能续。
            caps = init_result.get("agentCapabilities") or {}
            if not caps.get("loadSession"):
                return fail("这一家不能续接那条会话：它的 ACP server 没宣告 session/load。",
                            argv=argv)
            loaded = client.request("session/load", {
                "sessionId": str(session_id).strip(),
                "cwd": str(prep.workdir),
                "mcpServers": [],
            }, ACP_SESSION_TIMEOUT)
            if "error" in loaded and not authenticated and _is_acp_auth_error(loaded["error"]):
                authenticated, _auth_method, _auth_err = _try_acp_authenticate(
                    client, agent, init_result, env, only_if_proactive=False,
                )
                if authenticated:
                    loaded = client.request("session/load", {
                        "sessionId": str(session_id).strip(),
                        "cwd": str(prep.workdir),
                        "mcpServers": [],
                    }, ACP_SESSION_TIMEOUT)
            if "error" in loaded:
                return fail(f"续接被拒：{error_text(loaded['error'])}", argv=argv,
                            session=str(session_id).strip())
            created = loaded.get("result") or {}
            active_session = str(created.get("sessionId") or str(session_id).strip())
        else:
            new = client.request("session/new", {
                "cwd": str(prep.workdir),
                "mcpServers": [],
            }, ACP_SESSION_TIMEOUT)
            if "error" in new and not authenticated and _is_acp_auth_error(new["error"]):
                authenticated, _auth_method, _auth_err = _try_acp_authenticate(
                    client, agent, init_result, env, only_if_proactive=False,
                )
                if authenticated:
                    new = client.request("session/new", {
                        "cwd": str(prep.workdir),
                        "mcpServers": [],
                    }, ACP_SESSION_TIMEOUT)
            if "error" in new:
                return fail(f"session/new 被拒：{error_text(new['error'])}", argv=argv)
            created = new.get("result") or {}
            active_session = str(created.get("sessionId") or "")
        state = created.get("modes") or {}
        available = [
            str(mode.get("id"))
            for mode in (state.get("availableModes") or [])
            if isinstance(mode, dict) and mode.get("id")
        ]
        current = str(state.get("currentModeId") or "")

        # 档：真源表那一行声明的映射（不按厂商分叉）。
        target, complaint = _pick_acp_mode(
            ACP_MODE_MAPS.get(agent), (permission_mode or "").strip(), available)
        if complaint:
            return fail(complaint, argv=argv, session=active_session)
        if target and target in available and target != current:
            switched = client.request("session/set_mode", {
                "sessionId": active_session,
                "modeId": target,
            }, ACP_SESSION_TIMEOUT)
            if "error" in switched:
                return fail(f"切档被拒：{error_text(switched['error'])}",
                            argv=argv, session=active_session)
        # 生效的那一档：**切了就是切的那一档，没切就是它自己当前那档**
        # （台账里那一格写的就是它真在跑的那一档）。
        effective = target if (target and target in available) else current
        flags = (f"acp-mode:{effective}",) if effective else ()

        prompt = client.request("session/prompt", {
            "sessionId": active_session,
            "prompt": [{"type": "text", "text": task}],
        }, timeout)
        if "error" in prompt:
            return fail(f"它自己拒了这一趟：{error_text(prompt['error'])}",
                        argv=argv, flags=flags, session=active_session)
        answered = prompt.get("result") or {}
        stop_reason = str(answered.get("stopReason") or "")
        reported = answered.get("usage")
        usage = dict(reported) if isinstance(reported, dict) else {}
    except AcpError as exc:
        questions = client.permission_requests
        return fail(str(exc), argv=argv, flags=flags, session=active_session)
    finally:
        questions = client.permission_requests
        client.close()
        if prep.snapshot_path is not None:
            with contextlib.suppress(OSError):
                Path(str(prep.snapshot_path)).unlink(missing_ok=True)

    duration = time.time() - started
    text = client.agent_text()
    artifacts = _collect_artifacts(prep.workdir, prep.before)
    cost, cost_status = _cost(usage)
    produced = bool(artifacts)
    reply, reply_status = collect_reply(prep.reply_file)

    error = ""
    if stop_reason == "refusal":
        error = "它自己拒了这一趟（stopReason=refusal）。"
    elif stop_reason and stop_reason != "end_turn":
        error = f"它没做完就停了（stopReason={stop_reason}）。"
    elif not (text or produced):
        error = "它没回话也没落盘。"
    ok = not error
    outcome, waiting_on = resolve_outcome(
        ok=ok, error=error, text=text, permission_requests=questions,
        refused=stop_reason == "refusal",
    )

    return OffloadResult(
        outcome=outcome, waiting_on=waiting_on,
        agent=agent, cwd=str(prep.workdir), permission_flags=flags, sandboxed=sandboxed,
        exit_code=None, duration_s=round(duration, 2), argv=argv,
        usage=usage, cost=cost, cost_status=cost_status, artifacts=artifacts,
        text=text, ok=ok, error=error, produced=produced,
        proxy=prep.proxy, proxy_source=prep.proxy_source,
        external_session=active_session,
        external_session_source=("acp.load" if resumed else "acp.sessionId") if active_session else "",
        job=prep.job, reply=reply, reply_status=reply_status, reply_to=reply_to,
        account=prep.account, leg="acp", permission_requests=questions,
        # **照实**：只有 `session/load` 走通才算续上（`WP-EXTERNAL-THREAD-OWNER` §2.3）。
        resumed=bool(resumed),
    )


def _owners_param(owners: Sequence[str] | str) -> list[str]:
    """把 ``owners`` 参数读成名单：数组原样（去空、去重、保序）；字符串当**一个人**；空 ⇒ ``[]``。

    与 ``plobi.delegation.external_sessions.normalize_owners`` 同一个口径；这里不 import
    那一层——agent 层不该为了一格字符串把 delegation 的账本实现拖进来。
    """
    if isinstance(owners, str):
        owners = [owners]
    if not isinstance(owners, (list, tuple, set)):
        return []
    out: list[str] = []
    for item in owners:
        name = str(item or "").strip()
        if name and name not in out:
            out.append(name)

    return out


def run_task(
    task: str,
    *,
    cwd: Optional[Path | str] = None,
    agent: str = AGENT_CODEBUDDY,
    permission_mode: Optional[str] = None,
    timeout: float = 900.0,
    reply_to: str = "",
    leg: str = "",
    session_id: str = "",
    session_title: str = "",
    owners: Sequence[str] | str = (),
    title: str = "",
    purpose: str = "",
) -> OffloadResult:
    """Hand one real task to a local external agent and report the four answers.

    ``session_id`` 是**要续接的那条会话号**（空＝新建会话）：
    - 有 ACP 腿 ⇒ 优先走 ACP ``session/load``；若服务端未宣告 ``loadSession`` 且登记了
      CLI ``resume_argv``，自动回退 CLI 腿续接；
    - 有 GUI 腿 ⇒ 走 ``cua-driver`` 后台切换侧边栏已有对话并续聊；
    - 仅 CLI 腿 ⇒ 按 ``VendorContract.resume_argv`` 注入续接参数。
    """
    result = _run_task_legs(
        task, cwd=cwd, agent=agent, permission_mode=permission_mode,
        timeout=timeout, reply_to=reply_to, leg=(leg or "").strip().lower(),
        session_id=session_id, session_title=session_title or title,
    )

    wanted_owners = _owners_param(owners)

    return dataclasses.replace(result, owners=wanted_owners,
                               owner="、".join(wanted_owners),
                               title=title, purpose=purpose)


_GUI_POLL_INTERVAL_S = 1.0
_GUI_STABLE_POLLS = 2
_GUI_SWITCH_SETTLE_S = 0.35


def _get_gui_backend() -> Any:
    """获取 ``cua-driver`` 桌面控制后端（测试可 monkeypatch 这一格）。"""
    from tools.computer_use.cua_backend import CuaDriverBackend

    return CuaDriverBackend()


def _gui_sqlite_db_path(agent: str) -> Optional[Path]:
    """若该客席在真源表登记了 SQLite 会话库且文件存在，返回其路径。"""
    spec = SESSION_SPECS.get(agent)
    if spec is None or not str(getattr(spec, "shape", "") or "").startswith("sqlite"):
        return None
    rule = getattr(spec, "db_rule", None)
    if rule is None:
        return None
    try:
        path = resolve_path(rule)
    except Exception:  # noqa: BLE001
        return None
    return path if path.is_file() else None


def _sqlite_conversation_title(db_path: Path, conversation_id: str) -> str:
    """按 ``conversation_id`` 从本地只读 SQLite 会话表查出标题（供 GUI 侧边栏切换定位）。"""
    if not conversation_id:
        return ""
    import sqlite3

    uri = f"file:{db_path.as_posix()}?mode=ro"
    try:
        conn = sqlite3.connect(uri, uri=True, timeout=2.0)
    except sqlite3.Error:
        return ""
    try:
        cur = conn.cursor()
        cur.execute(
            "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('conversations', 'sessions', 'chats')"
        )
        tables = [row[0] for row in cur.fetchall()]
        if not tables:
            return ""
        table = tables[0]
        cur.execute(f"PRAGMA table_info({table})")
        cols = {row[1] for row in cur.fetchall()}
        id_col = next((c for c in ("conversation_id", "session_id", "id") if c in cols), "")
        title_col = next((c for c in ("title", "name", "subject") if c in cols), "")
        if not id_col or not title_col:
            return ""
        cur.execute(f"SELECT {title_col} FROM {table} WHERE {id_col} = ? LIMIT 1", (conversation_id,))
        row = cur.fetchone()
        return str(row[0] or "").strip() if row else ""
    except sqlite3.Error:
        return ""
    finally:
        conn.close()


def _sqlite_latest_assistant(
    db_path: Path,
    *,
    after_rowid: int = 0,
    conversation_id: str = "",
) -> tuple[int, str, str]:
    """只读查询客席 SQLite 会话库中最新一条 assistant 回复。

    返回 ``(rowid, content, conversation_id)``；无新消息返回 ``(after_rowid, "", "")``。
    """
    import sqlite3

    uri = f"file:{db_path.as_posix()}?mode=ro"
    try:
        conn = sqlite3.connect(uri, uri=True, timeout=2.0)
    except sqlite3.Error:
        return after_rowid, "", ""
    try:
        cur = conn.cursor()
        cur.execute(
            "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('messages', 'chat_messages')"
        )
        tables = [row[0] for row in cur.fetchall()]
        table = "messages" if "messages" in tables else (tables[0] if tables else "")
        if not table:
            return after_rowid, "", ""
        cur.execute(f"PRAGMA table_info({table})")
        cols = {row[1] for row in cur.fetchall()}
        content_col = next((c for c in ("content", "text", "body", "message") if c in cols), "")
        role_col = next((c for c in ("role", "sender", "author") if c in cols), "")
        conv_col = next((c for c in ("conversation_id", "session_id", "chat_id", "thread_id") if c in cols), "")
        if not content_col:
            return after_rowid, "", ""
        select_conv = conv_col if conv_col else "''"
        where_parts = ["rowid > ?"]
        params: list[Any] = [after_rowid]
        if role_col:
            where_parts.append(f"lower({role_col}) IN ('assistant', 'ai', 'model', 'bot')")
        if conversation_id and conv_col:
            where_parts.append(f"{conv_col} = ?")
            params.append(conversation_id)
        sql = (
            f"SELECT rowid, {content_col}, {select_conv} FROM {table} "
            f"WHERE {' AND '.join(where_parts)} ORDER BY rowid DESC LIMIT 1"
        )
        cur.execute(sql, tuple(params))
        row = cur.fetchone()
        if not row:
            return after_rowid, "", ""
        return int(row[0]), str(row[1] or "").strip(), str(row[2] or "").strip()
    except sqlite3.Error:
        return after_rowid, "", ""
    finally:
        conn.close()


def _pick_gui_input_element(elements: Sequence[Any]) -> Optional[int]:
    """从 SOM/AX 元素列表里选出聊天输入框（优先屏幕靠下的多行/单行输入控件）。"""
    input_roles = ("textarea", "textfield", "textbox", "text", "input", "combobox")
    candidates: list[tuple[int, int, int]] = []
    for elem in elements:
        role = str(getattr(elem, "role", "") or "").lower()
        idx = getattr(elem, "index", None)
        if idx is None:
            continue
        if any(token in role for token in input_roles):
            bounds = getattr(elem, "bounds", None) or (0, 0, 0, 0)
            y_pos = int(bounds[1]) if len(bounds) >= 2 else 0
            priority = 2 if ("textarea" in role or "textbox" in role) else 1
            candidates.append((priority, y_pos, int(idx)))
    if not candidates:
        return None
    candidates.sort(reverse=True)
    return candidates[0][2]


def _pick_gui_conversation_element(
    elements: Sequence[Any],
    target_title: str,
) -> Optional[int]:
    """在 GUI 窗口侧边栏/会话列表中匹配已有对话项，返回可点击的 element index。"""
    needle = (target_title or "").strip().lower()
    if not needle:
        return None
    skip_roles = ("textarea", "textfield", "textbox", "input")
    scored: list[tuple[int, int, int]] = []
    for elem in elements:
        idx = getattr(elem, "index", None)
        if idx is None:
            continue
        role = str(getattr(elem, "role", "") or "").lower()
        if any(r in role for r in skip_roles):
            continue
        label = str(getattr(elem, "label", "") or "").strip()
        if not label:
            continue
        low = label.lower()
        if low == needle:
            score = 3
        elif needle in low or (len(low) >= 4 and low in needle):
            score = 2
        else:
            continue
        bounds = getattr(elem, "bounds", None) or (0, 0, 0, 0)
        x_pos = int(bounds[0]) if len(bounds) >= 1 else 9999
        scored.append((score, -x_pos, int(idx)))
    if not scored:
        return None
    scored.sort(reverse=True)
    return scored[0][2]


def _focus_gui_target(
    backend: Any,
    app_name: str,
    *,
    is_web_gui: bool = False,
) -> tuple[bool, str, str]:
    """后台锁定 GUI 客席窗口（``raise_window=False``）。

    返回 ``(ok, resolved_app_name, error_text)``。对于 ``*-web`` 客席（如 Gemini 网页版），
    若独立桌面 App 未打开，自动探测已运行的浏览器宿主窗口。
    """
    focused = backend.focus_app(app_name, raise_window=False)
    if getattr(focused, "success", False):
        return True, app_name, ""
    if is_web_gui:
        for browser in _BROWSER_HOST_APPS:
            trial = backend.focus_app(browser, raise_window=False)
            if getattr(trial, "success", False):
                return True, browser, ""
    backend.launch_app(name=app_name)
    time.sleep(0.5)
    focused = backend.focus_app(app_name, raise_window=False)
    if getattr(focused, "success", False):
        return True, app_name, ""
    return False, app_name, str(getattr(focused, "error", "") or "")


def _ax_text_labels(elements: Sequence[Any]) -> list[str]:
    out: list[str] = []
    for elem in elements:
        label = str(getattr(elem, "label", "") or "").strip()
        if label:
            out.append(label)
    return out


def run_gui_task(
    task: str,
    *,
    cwd: Optional[Path | str] = None,
    agent: str,
    permission_mode: Optional[str] = None,
    timeout: float = 900.0,
    reply_to: str = "",
    session_id: str = "",
    session_title: str = "",
) -> OffloadResult:
    """**GUI 派活腿**（由官方插件 ``cua-driver`` 驱动）：

    针对没有 CLI/ACP 入口的纯 GUI AI 软件（如 Marvis、Gemini 桌面/网页端），通过
    ``cua-driver`` 后台窗口定位与无障碍树（SOM/AX）投放任务（``raise_window=False``，
    不抢前台焦点）。传入 ``session_id`` / ``session_title`` 时，会先在侧边栏定位并切入
    该已有对话再发消息；优先从本地只读 SQLite 会话库按 ``conversation_id`` 回读完整回复，
    无库时回读窗口 AX 新增文本差分。
    """
    del permission_mode  # GUI 腿沿用软件自身权限设置
    workdir = Path(cwd).resolve() if cwd else default_workdir()
    sandboxed = is_sandboxed()
    reply_to = (reply_to or "").strip()
    want_session_id = str(session_id or "").strip()
    want_title = str(session_title or "").strip()

    def fail(message: str, *, session: str = "", resumed_flag: bool = False) -> OffloadResult:
        return OffloadResult(
            agent=agent, cwd=str(workdir), permission_flags=("gui-background",),
            sandboxed=sandboxed, exit_code=None, duration_s=0.0, argv=(),
            usage={}, cost=None, cost_status="not_started", artifacts=(),
            text="", ok=False, error=message, external_session=session,
            external_session_source=("gui.switch" if resumed_flag else ("gui.sqlite" if session else "")),
            leg="gui", resumed=resumed_flag,
        )

    contract = OFFLOAD_CONTRACT.get(agent)
    if not has_gui_entry(contract):
        return fail(f"这一家没有 GUI 派活腿：{agent}。")
    app_name = str(contract.gui_app).strip()
    is_web_gui = bool(getattr(contract, "gui_web_fallback", False))

    try:
        from tools.computer_use.tool import check_computer_use_requirements

        cua_ok = bool(check_computer_use_requirements())
    except Exception as exc:  # noqa: BLE001
        return fail(f"cua-driver 插件不可用：{exc}")
    if not cua_ok:
        return fail("cua-driver 未就绪或已被禁用（请检查 cua-driver 插件状态与本机安装）。")

    try:
        prep, full_task = prepare_offload(task, agent=agent, cwd=workdir)
    except ValueError as exc:
        return fail(str(exc))

    db_path = _gui_sqlite_db_path(agent)
    if want_session_id and not want_title and db_path is not None:
        want_title = _sqlite_conversation_title(db_path, want_session_id)

    baseline_rowid = 0
    if db_path is not None:
        baseline_rowid, _, _ = _sqlite_latest_assistant(
            db_path, after_rowid=0, conversation_id=want_session_id,
        )

    started = time.time()
    backend = _get_gui_backend()
    resumed = False
    resolved_app = app_name
    try:
        ok_focus, resolved_app, focus_err = _focus_gui_target(
            backend, app_name, is_web_gui=is_web_gui,
        )
        if not ok_focus:
            return fail(f"无法锁定 GUI 客席窗口 {app_name}：{focus_err}")

        cap = backend.capture(mode="som", app=resolved_app)
        elements = getattr(cap, "elements", ()) or ()

        # 续接已有对话：在侧边栏/会话列表定位并切换进去
        switch_target = want_title or want_session_id
        if switch_target:
            conv_idx = _pick_gui_conversation_element(elements, switch_target)
            if conv_idx is not None:
                sw_res = backend.click(element=conv_idx)
                if not getattr(sw_res, "success", True):
                    return fail(
                        f"切换到已有对话「{switch_target}」失败：{getattr(sw_res, 'error', '')}",
                        session=want_session_id,
                    )
                resumed = True
                time.sleep(_GUI_SWITCH_SETTLE_S)
                cap = backend.capture(mode="som", app=resolved_app)
                elements = getattr(cap, "elements", ()) or ()

        before_labels = set(_ax_text_labels(elements))
        input_idx = _pick_gui_input_element(elements)
        if input_idx is not None:
            click_res = backend.click(element=input_idx)
            if not getattr(click_res, "success", True):
                return fail(f"点击 {resolved_app} 输入框失败：{getattr(click_res, 'error', '')}",
                            session=want_session_id, resumed_flag=resumed)

        type_res = backend.type_text(full_task)
        if not getattr(type_res, "success", True):
            return fail(f"向 {resolved_app} 输入任务失败：{getattr(type_res, 'error', '')}",
                        session=want_session_id, resumed_flag=resumed)
        key_res = backend.key("enter")
        if not getattr(key_res, "success", True):
            return fail(f"向 {resolved_app} 发送回车失败：{getattr(key_res, 'error', '')}",
                        session=want_session_id, resumed_flag=resumed)

        text = ""
        conv_id = want_session_id if resumed else ""
        deadline = time.time() + max(float(timeout), 1.0)
        if db_path is not None:
            last_text = ""
            stable_hits = 0
            while time.time() < deadline:
                new_rowid, candidate, cid = _sqlite_latest_assistant(
                    db_path,
                    after_rowid=baseline_rowid,
                    conversation_id=want_session_id if resumed else "",
                )
                if new_rowid > baseline_rowid and candidate:
                    conv_id = cid or conv_id
                    if candidate == last_text:
                        stable_hits += 1
                    else:
                        last_text = candidate
                        stable_hits = 1
                    if stable_hits >= _GUI_STABLE_POLLS:
                        text = last_text
                        break
                time.sleep(min(_GUI_POLL_INTERVAL_S, max(0.01, deadline - time.time())))
            if not text and last_text:
                text = last_text
        else:
            # 无 SQLite 会话库的纯 GUI 客席（如 Gemini 桌面/网页端）：轮询并提取新增 AX 文本差分
            last_diff = ""
            stable_hits = 0
            while time.time() < deadline:
                time.sleep(min(_GUI_POLL_INTERVAL_S, max(0.01, deadline - time.time())))
                after_cap = backend.capture(mode="som", app=resolved_app)
                after_labels = _ax_text_labels(getattr(after_cap, "elements", ()) or ())
                new_lines = [
                    line for line in after_labels
                    if line not in before_labels and line != full_task and line != task
                ]
                candidate = "\n".join(new_lines).strip()
                if candidate:
                    if candidate == last_diff:
                        stable_hits += 1
                    else:
                        last_diff = candidate
                        stable_hits = 1
                    if stable_hits >= _GUI_STABLE_POLLS:
                        text = last_diff
                        break
            if not text and last_diff:
                text = last_diff
    except Exception as exc:  # noqa: BLE001
        return fail(f"GUI 派活失败：{exc}", session=want_session_id, resumed_flag=resumed)
    finally:
        if prep.snapshot_path is not None:
            with contextlib.suppress(OSError):
                Path(str(prep.snapshot_path)).unlink(missing_ok=True)

    duration = time.time() - started
    artifacts = _collect_artifacts(prep.workdir, prep.before)
    produced = bool(artifacts)
    reply, reply_status = collect_reply(prep.reply_file)
    error = "" if (text or produced or reply) else f"{resolved_app} 在 {timeout:.0f}s 内未产生可读取的回复。"
    ok = not error
    outcome, waiting_on = resolve_outcome(ok=ok, error=error, text=text)
    session_src = "gui.switch" if resumed else ("gui.sqlite" if (db_path is not None and conv_id) else ("gui.ax" if conv_id else ""))
    return OffloadResult(
        outcome=outcome, waiting_on=waiting_on,
        agent=agent, cwd=str(prep.workdir), permission_flags=("gui-background",),
        sandboxed=sandboxed, exit_code=None, duration_s=round(duration, 2),
        argv=(f"cua-driver:{resolved_app}",), usage={}, cost=None,
        cost_status="no_usage_reported", artifacts=artifacts, text=text,
        ok=ok, error=error, produced=produced,
        proxy=prep.proxy, proxy_source=prep.proxy_source,
        external_session=conv_id,
        external_session_source=session_src,
        job=prep.job, reply=reply, reply_status=reply_status, reply_to=reply_to,
        account=prep.account, leg="gui", resumed=resumed,
    )


def _cli_resume_args(agent: str, session_id: str) -> tuple[str, ...]:
    """根据真源表声明的 ``resume_argv`` 展开 CLI 续接参数（过滤仅打开界面的 ``--open``）。"""
    sid = str(session_id or "").strip()
    if not sid:
        return ()
    contract = OFFLOAD_CONTRACT.get(agent)
    raw = tuple(getattr(contract, "resume_argv", ()) or ()) if contract is not None else ()
    if not raw:
        return ()
    out: list[str] = []
    for token in raw:
        if token == "--open":
            continue
        out.append(token.replace("{session_id}", sid))
    return tuple(out)


def run_mcp_task(
    task: str,
    *,
    cwd: Optional[Path | str] = None,
    agent: str,
    permission_mode: Optional[str] = None,
    timeout: float = 900.0,
    reply_to: str = "",
    session_id: str = "",
) -> OffloadResult:
    """**MCP 派活腿**：调用客席插件声明的 MCP 工具。"""
    del permission_mode, timeout
    workdir = Path(cwd).resolve() if cwd else default_workdir()
    sandboxed = is_sandboxed()
    reply_to = (reply_to or "").strip()
    sid = str(session_id or "").strip()

    def fail(message: str) -> OffloadResult:
        return OffloadResult(
            agent=agent, cwd=str(workdir), permission_flags=("mcp",),
            sandboxed=sandboxed, exit_code=None, duration_s=0.0, argv=(),
            usage={}, cost=None, cost_status="not_started", artifacts=(),
            text="", ok=False, error=message, external_session=sid,
            external_session_source="mcp" if sid else "", leg="mcp",
        )

    tool_name = _resolve_mcp_tool(agent)
    if not tool_name:
        return fail(f"这一家没有就绪的 MCP 派活腿：{agent}。")
    try:
        prep, full_task = prepare_offload(task, agent=agent, cwd=workdir)
    except ValueError as exc:
        return fail(str(exc))

    started = time.time()
    try:
        from tools.registry import registry

        call_args: dict[str, Any] = {"task": full_task, "prompt": full_task, "cwd": str(prep.workdir)}
        if sid:
            call_args["session_id"] = sid
        raw = registry.dispatch(tool_name, call_args)
    except Exception as exc:  # noqa: BLE001
        return fail(f"MCP 派活失败：{exc}")
    finally:
        if prep.snapshot_path is not None:
            with contextlib.suppress(OSError):
                Path(str(prep.snapshot_path)).unlink(missing_ok=True)

    duration = time.time() - started
    text = str(raw or "").strip()
    artifacts = _collect_artifacts(prep.workdir, prep.before)
    produced = bool(artifacts)
    reply, reply_status = collect_reply(prep.reply_file)
    ok = bool(text or produced or reply)
    error = "" if ok else f"MCP 工具 {tool_name} 未返回有效结果。"
    outcome, waiting_on = resolve_outcome(ok=ok, error=error, text=text)
    return OffloadResult(
        outcome=outcome, waiting_on=waiting_on,
        agent=agent, cwd=str(prep.workdir), permission_flags=("mcp",),
        sandboxed=sandboxed, exit_code=None, duration_s=round(duration, 2),
        argv=(f"mcp:{tool_name}",), usage={}, cost=None,
        cost_status="no_usage_reported", artifacts=artifacts, text=text,
        ok=ok, error=error, produced=produced,
        proxy=prep.proxy, proxy_source=prep.proxy_source,
        external_session=sid, external_session_source="mcp" if sid else "",
        job=prep.job, reply=reply, reply_status=reply_status, reply_to=reply_to,
        account=prep.account, leg="mcp", resumed=bool(sid),
    )


def _ordered_candidate_legs(agent: str, legs: tuple[str, ...], *, session_id: str = "") -> list[str]:
    """首席未指定 leg 时，按优先腿 + 插件声明顺序排好候选腿列表（优先跳过未就绪腿）。"""
    sid = str(session_id or "").strip()
    preferred = prefer_leg(agent)
    ordered: list[str] = []
    if sid.startswith("gui-") and "gui" in legs:
        ordered.append("gui")
    if preferred in legs and preferred not in ordered:
        ordered.append(preferred)
    for item in legs:
        if item not in ordered:
            ordered.append(item)
    status = leg_readiness(agent)
    ready = [item for item in ordered if status.get(item)]
    return ready if ready else ordered[:1]


def _run_task_legs(
    task: str,
    *,
    cwd: Optional[Path | str] = None,
    agent: str = AGENT_CODEBUDDY,
    permission_mode: Optional[str] = None,
    timeout: float = 900.0,
    reply_to: str = "",
    leg: str = "",
    session_id: str = "",
    session_title: str = "",
) -> OffloadResult:
    """四腿分派（acp / cli / mcp / gui），首席未指定 leg 时按默认腿执行并自动回退到下一条就绪腿。"""
    legs = dispatch_legs(agent)
    explicit_leg = (leg or "").strip().lower()
    if explicit_leg:
        if explicit_leg not in legs:
            return OffloadResult(
                agent=agent, cwd=str(Path(cwd).resolve() if cwd else default_workdir()),
                permission_flags=(), sandboxed=is_sandboxed(),
                exit_code=None, duration_s=0.0, argv=(), usage={}, cost=None,
                cost_status="not_started", artifacts=(), text="", ok=False,
                error=(f"这一家没有「{explicit_leg}」那条腿"
                       f"（它有：{'、'.join(legs) or '（一条都没有）'}）"),
            )
        candidates = [explicit_leg]
    else:
        candidates = _ordered_candidate_legs(agent, legs, session_id=session_id)

    from agent import session_gate

    last_result: Optional[OffloadResult] = None
    for idx, wanted in enumerate(candidates):
        if wanted == "acp":
            with session_gate.session_turn(agent, str(session_id or "")):
                res = run_acp_task(
                    task, cwd=cwd, agent=agent, permission_mode=permission_mode,
                    timeout=timeout, reply_to=reply_to, session_id=session_id,
                )
        elif wanted == "gui":
            with session_gate.session_turn(agent, str(session_id or "")):
                res = run_gui_task(
                    task, cwd=cwd, agent=agent, permission_mode=permission_mode,
                    timeout=timeout, reply_to=reply_to,
                    session_id=session_id, session_title=session_title,
                )
        elif wanted == "mcp":
            with session_gate.session_turn(agent, str(session_id or "")):
                res = run_mcp_task(
                    task, cwd=cwd, agent=agent, permission_mode=permission_mode,
                    timeout=timeout, reply_to=reply_to, session_id=session_id,
                )
        else:
            res = _run_cli_task(
                task, cwd=cwd, agent=agent, permission_mode=permission_mode,
                timeout=timeout, reply_to=reply_to, session_id=session_id,
            )
        if res.ok or explicit_leg or idx == len(candidates) - 1:
            return res
        # 工作目录被显式拦截或权限档名非法属于调用参数错误，不盲目换腿重试
        err_low = (res.error or "").lower()
        if "refusing to offload" in err_low or "cwd does not exist" in err_low or "permission mode" in err_low:
            return res
        last_result = res
    assert last_result is not None
    return last_result


def _run_cli_task(
    task: str,
    *,
    cwd: Optional[Path | str] = None,
    agent: str = AGENT_CODEBUDDY,
    permission_mode: Optional[str] = None,
    timeout: float = 900.0,
    reply_to: str = "",
    session_id: str = "",
) -> OffloadResult:
    """命令行派活腿（含 CLI `resume_argv` 续接）。"""

    workdir = Path(cwd).resolve() if cwd else default_workdir()
    allowed, why = cwd_is_allowed(workdir)
    try:
        flags = permission_flags(agent, permission_mode)
    except ValueError as exc:
        return OffloadResult(
            agent=agent, cwd=str(workdir), permission_flags=(), sandboxed=is_sandboxed(),
            exit_code=None, duration_s=0.0, argv=(), usage={}, cost=None,
            cost_status="not_started", artifacts=(), text="", ok=False, error=str(exc),
            leg="cli",
        )
    sandboxed = is_sandboxed()

    def fail(message: str) -> OffloadResult:
        return OffloadResult(
            agent=agent, cwd=str(workdir), permission_flags=flags, sandboxed=sandboxed,
            exit_code=None, duration_s=0.0, argv=(), usage={}, cost=None,
            cost_status="not_started", artifacts=(), text="", ok=False, error=message,
            leg="cli",
        )

    if not allowed:
        return fail(why)
    binary = resolve_command(agent)
    if not binary:
        return fail(f"external agent {agent!r} has no drivable command on this machine")

    reply_to = (reply_to or "").strip()
    try:
        prep, task = prepare_offload(task, agent=agent, cwd=workdir)
    except ValueError as exc:
        return fail(str(exc))
    job, reply_file = prep.job, prep.reply_file
    env = prep.env
    account_id, snapshot_path = prep.account, prep.snapshot_path
    proxy, proxy_source = prep.proxy, prep.proxy_source
    before = prep.before

    prompt = task
    task_file: Optional[Path] = None
    if needs_task_file(binary, task):
        task_file = task_file_for(workdir, job)
        if task_file is not None:
            with contextlib.suppress(OSError):
                task_file.write_text(task, encoding="utf-8")
                prompt = task_file_prompt(task_file)
    resume_extra = _cli_resume_args(agent, session_id)
    cli_resumed = bool(resume_extra)
    argv = build_argv(agent, binary, prompt, flags, (*resume_extra, *extra_args(agent)))

    started = time.time()
    try:
        completed = _run_child(
            spawn_argv(argv), cwd=str(workdir), env=env, stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
            errors="replace", timeout=timeout,
        )
    except subprocess.TimeoutExpired as expired:
        tree_note = str(getattr(expired, "tree_note", "") or "")
        if not tree_note:
            tree_note = _kill_descendants(getattr(expired, "process", None))
        late_reply, late_status = collect_reply(reply_file)
        return OffloadResult(
            agent=agent, cwd=str(workdir), permission_flags=flags, sandboxed=sandboxed,
            exit_code=None, duration_s=time.time() - started, argv=argv, usage={},
            cost=None, cost_status="unknown", artifacts=(), text="", ok=False,
            error=f"external agent did not finish within {timeout:.0f}s"
                   + (f"（{tree_note}）" if tree_note else ""),
            job=job, reply=late_reply, reply_status=late_status or "not_filed",
            reply_to=reply_to, account=account_id, leg="cli", resumed=cli_resumed,
        )
    except OSError as exc:
        return fail(f"cannot start {binary}: {exc}")
    finally:
        if task_file is not None:
            with contextlib.suppress(OSError):
                task_file.unlink(missing_ok=True)
        if snapshot_path is not None:
            with contextlib.suppress(OSError):
                Path(str(snapshot_path)).unlink(missing_ok=True)
    duration = time.time() - started

    text, usage, external_session, external_session_source = _parse_envelope(completed.stdout or "")
    if cli_resumed and not external_session:
        external_session = str(session_id).strip()
        external_session_source = "cli.resume"
    cost, cost_status = _cost(usage)
    artifacts = _collect_artifacts(workdir, before)
    _keep_evidence(workdir, completed)
    produced = bool(artifacts)
    ok = completed.returncode == 0 and bool(text or produced)
    error = ""
    spec = agent_spec(agent)
    must_produce = bool(spec and spec.artifact_required)
    if completed.returncode != 0:
        error = ((completed.stderr or "").strip()[:400] or f"exit={completed.returncode}")
    elif must_produce and not produced:
        error = "exit 0 but no artifact was written — the agent did not actually do the work"
        ok = False

    reply, reply_status = collect_reply(reply_file)

    if _looks_unreachable(error):
        hint = (
            "network unreachable from the offload child"
            + ("" if proxy else f" — no proxy resolved; set {PROXY_ENV} or export HTTPS_PROXY")
            + f" ({error[:160]})"
        )
        error = hint
        ok = False

    outcome, waiting_on = resolve_outcome(ok=ok, error=error, text=text)

    return OffloadResult(
        outcome=outcome, waiting_on=waiting_on,
        agent=agent, cwd=str(workdir), permission_flags=flags, sandboxed=sandboxed,
        exit_code=completed.returncode, duration_s=round(duration, 2), argv=argv,
        usage=usage, cost=cost, cost_status=cost_status, artifacts=artifacts,
        text=text, ok=ok, error=error, produced=produced,
        proxy=proxy, proxy_source=proxy_source,
        external_session=external_session, external_session_source=external_session_source,
        job=job, reply=reply, reply_status=reply_status, reply_to=reply_to,
        account=account_id, leg="cli", resumed=cli_resumed,
    )


if __name__ == "__main__":
    raise SystemExit(main())
