"""B2: 首席常驻 Agent 注册表。

每项目一个常驻 profile（底座 profiles 机制）；角色→模型路由配置化；
独立会话；首席直读 Mind 项目子树。

注册表持久化在 ``$PLOBI_HOME/plobi/projects.yaml``（profile-safe：一律走
``get_plobi_home()``，不写死盘符）。格式::

    version: 1
    agents:
      simulation:
        role: principal
        profile: simulation         # 对应 plobi profile（省略 = 用 agent 名）
        category: projects          # 左栏五类之一
        provider: deepseek          # 可选覆盖默认路由；省略 = 用 DEFAULT_ROUTES
        model: deepseek-chat
        mind_subtree: Dossiers/projects/Plobi   # 相对人读面根（首席直读）
        skills: [morning-report, message-digest]
        description: 项目分身

``role`` 只有两种值：``conductor``（指挥）与 ``principal``（首席）。五类
``category`` 一律挂首席，差异全在 ``category``，不在 ``role``。

``spawn`` 做三件事：接好共享层那一份（:meth:`AgentRegistry._ensure_shared_layer`，**不再建分身家**，见 WP-REGISTRY-NO-HOME）、
把该 agent 的模型路由写进 profile 的 ``plobi/models.json``（ADR-0011 断言绿）、
输出启动命令。路由断言 ``ModelRouter.assert_valid()`` 保证指挥≠首席模型。
"""

from __future__ import annotations

import logging
import os
import re
import threading
from dataclasses import dataclass, field
from pathlib import Path
from typing import Optional

logger = logging.getLogger(__name__)

REGISTRY_VERSION = 1

# 「这一行的绑定在本机不存在、默认根也匹配不上」是**恒定的事实**，不是**每次
# 载入都发生一次的事件**。名册每被读一次（桌面每 10 秒轮询一次 ``/api/agents``）
# 就会重跑一遍自愈，于是同一句结论被抄进 errors.log 几百遍——2026-11-28 实测
# 这台机器上 750/752 行是它，真错误被埋在底下。
#
# 所以：**同一个 (行, 路径) 只说一次**；那行被修好、或路径真的变了 ⇒ 下次
# 再犯重新说一次（事实变了才出声）。
# 形状照 ``tools/tirith_security._warn_once``（同一份去重口径 ＋ 一个重置口）。
_UNHEALABLE_PATH_WARNED: set[tuple[str, str]] = set()
_UNHEALABLE_PATH_WARNED_LOCK = threading.Lock()


def _reset_unhealable_path_warning_state() -> None:
    """Forget which unhealable bindings were already reported.

    The dedupe set lives at module scope (a roster is read by many callers
    over the process lifetime), so this is the seam that lets a caller — or a
    test — make the next occurrence speak again.
    """
    with _UNHEALABLE_PATH_WARNED_LOCK:
        _UNHEALABLE_PATH_WARNED.clear()

# 指挥在名册里的 role（spawn 时禁止把首席当指挥）。
# 值 **就是 `conductor`**：`WP-L2-OBJECTS-CLEANUP`（11-15）已把 25 行名册从
# `l1_secretary` / `l2_project` 迁完并过了兼容期；别再改回旧值（裁定 220 第 6 条的前半段已作废）。
CONDUCTOR_ROLE = "conductor"


class RegistryError(ValueError):
    pass


# ---------------------------------------------------------------------------
# 门牌号（agent_id）：name 是 ASCII，门牌 = <role>-<name>（2026-11-16，i18n 定名刀）
# ---------------------------------------------------------------------------
#
# 2026-11-05 那一版把 slug 定义成「name 的机械派生」，因为 name 允许中文，得靠
# ``runtime_slugs.yaml`` 一张人工 pin 表翻成 ASCII。那张表只能**预先人手登记**，
# 未登记的非 ASCII 名一律派生空串 —— 而填满内置表那 14 行，全是开发者自己的课，
# 新用户建任何中文名都建不出来。那是一道准入门槛，不是迁移记录，产品不能这样做。
#
# 现在反过来：``name`` 自身就是 ASCII 门牌（新建时由英文名规范化派生，用户可改），
# 中文名与英文名退到 ``display_name`` / ``display_name_en`` 两格显示名。
# 于是翻译层整层不需要存在——没有 pin 表、没有内置表、没有保留名闸。
#
# 同名由 ``role-`` 前缀隔离：Conductor 与 Principal 可以都叫 Plobi，分别是
# ``conductor-plobi`` 与 ``principal-plobi``。裸 ``plobi`` 永不成为门牌，
# 所以旧版那六条保留名与 ``default`` 的指挥特例一起作废。

#: 门牌形状：纯 ASCII 小写，字母数字起头，``-`` / ``_`` 连接，最长 64。
#: 不含中文是**有意**的——旧版把中文塞进正则、又用 ``isascii()`` 提前拦掉，
#: 等于规则自己打自己，还留下「正则允许、实际永不到达」的死分支。
_AGENT_ID_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{0,63}$")

#: 公开别名：`console/router.py` 建号时复核 ``id`` 形状要用，别再内联一份正则
#: （旧版正因为内联了两份 ``_PROFILE_ID_RE`` / ``_RUNTIME_SLUG_RE``，规则才会打架）。
AGENT_ID_RE = _AGENT_ID_RE

#: Crockford Base32 小写字母表（无歧义字符 i/l/o/u），用于生成按时间排序的不透明 Agent ID。
_CROCKFORD_B32 = "0123456789abcdefghjkmnpqrstvwxyz"


def _encode_base32(value: int, length: int) -> str:
    chars = ["0"] * length
    for idx in range(length - 1, -1, -1):
        chars[idx] = _CROCKFORD_B32[value & 31]
        value >>= 5
    return "".join(chars)


def generate_agent_id(existing: "set[str] | frozenset[str] | tuple[str, ...] | list[str] | None" = None) -> str:
    """生成按时间排序的短不透明智能体 ID（``ag_<12位 Crockford Base32>``）。

    前 8 位编码毫秒级时间戳（字典序即创建时间序），后 4 位为密码学随机数，
    完全与中文/英文显示名解耦，满足 ``AGENT_ID_RE``，且避开已有 ID（大小写无关）。
    """
    import secrets
    import time

    taken = {str(item).strip().casefold() for item in (existing or ()) if str(item).strip()}
    for _ in range(32):
        ts_ms = int(time.time() * 1000)
        ts_part = _encode_base32(ts_ms, 8)
        rand_part = _encode_base32(secrets.randbits(20), 4)
        candidate = f"ag_{ts_part}{rand_part}"
        if candidate.casefold() not in taken:
            return candidate
    raise RegistryError("unable to generate a unique agent id")

#: 能占门牌的职级。名手 / 客席不进名册，也就不占门牌。
_ROUTABLE_ROLES = frozenset({CONDUCTOR_ROLE, "principal"})


def agent_id_for(name: str, role: str = "principal") -> str:
    """``name`` + ``role`` → 门牌号 ``<role>-<name>``；不合格回空串。

    2026-11-16（i18n 定名刀）：这是旧 ``derive_runtime_slug`` 的替代品，但语义
    从「把中文名翻译成 ASCII」变成了「name 本身就该是 ASCII，只加职级前缀」。
    名字的翻译问题在**录入侧**解决（用户填中文名 → 机器预填英文名 → 用户可改），
    不在读侧用一张人工表兜，所以这里不再需要表、缓存、保留名闸。

    回空串 = 没有可路由身份（不抛异常、不 400）。合格与否只看三条：
    ``name`` 非空、``role`` 能占门牌、拼出来过 ``_AGENT_ID_RE``。
    """
    r = (role or "").strip().lower()
    if r not in _ROUTABLE_ROLES:
        return ""
    base = (name or "").strip().lower()
    if not base:
        return ""
    # 幂等：已经带着自己那条前缀的（迁移过 / 从名册 key 读回来的）不重复加。
    slug = base if base.startswith(f"{r}-") else f"{r}-{base}"
    return slug if _AGENT_ID_RE.match(slug) else ""


def explain_agent_id(name: str, role: str = "principal") -> str:
    """``agent_id_for`` 回空串时，说清是**哪一条**拦下的；合格回空串。

    三种修法完全不同（换名字 / 换职级 / 补名字），只回一句「派生不出」
    等于什么都没说（裁 146②(b)）。
    """
    raw = (name or "").strip()
    r = (role or "").strip().lower()
    if not raw:
        return "name is empty"
    if r not in _ROUTABLE_ROLES:
        return f"role '{role}' cannot own an agent id (must be one of {sorted(_ROUTABLE_ROLES)})"
    slug = f"{r}-{raw.lower()}"
    if not _AGENT_ID_RE.match(slug):
        return (
            f"the id would be '{slug}', which is not a valid agent id shape "
            "(lowercase ASCII letters/digits/-/_ only, max 64) — give an English name"
        )
    return ""



# R-012: 首席 agent taxonomy. ``butler`` is the default so legacy rows
# (no category key) fold into the catch-all — no migration required.
# ``courses`` 是裁定 121 二那一格（用户拍「新建一个首席品类 Courses，把课程放进去」）：
# 学在浙大的作业要排进写作业时间， planner 的项目关联靠的是名册里的条目，
# 而这份名册以前只有代码项目 ⇒ 课程以前无处可挂。**品类是代码，条目是数据**：
# 这一格只是让 ``category: courses`` 过校验，往 ``projects.yaml`` 里写课程条目是用户的数据动作。
AGENT_CATEGORIES: tuple[str, ...] = ("projects", "butler", "events", "research", "courses")
DEFAULT_CATEGORY = "butler"

# 无默认目录绑定的两类：``butler`` 是家务——不该被塞进某个内容资产目录（这台
# ``D:\Cloud`` 是百度网盘，工具读不到它，绑过去等于绑进黑洞）。
# 建册时想用别的落点：条目自己的 ``project_path`` 永远优先于这张表（见上面那段注释）。
# **WP-AGENT-CREATE-UPGRADE 改判（用户 10-16）**：``courses`` 移出本表——课程 Agent
# 要能绑文件夹（本学期课程文件夹就在 ``D:\Cloud\Courses`` 下；用户原话「文件夹就在
# Cloud/Courses 下面都有这个学期对应的」）。裁定 121 二当年的「courses 无绑定」是
# 当时没有可绑的东西；现在有了，且用户明确要。但 courses **不进分类默认表**
# （``_WINDOWS_DEFAULT_PROJECT_PATHS`` 的 courses 格保持空）——每门课绑自己的
# 文件夹，没有品类级默认这一说。
# **2026-11-28 澄清（用户原话：「允许 events、butler 等所有类型的首席都可以挂载
# 文件夹。之前的 AI 做错了」）**：本表管的是**默认落点**，不是**能不能绑**。
# 显式绑文件夹（含 ``win01://D:/Courses`` 这种挂载）与品类无关——``project_path`` /
# ``project_paths`` 给了就用，:meth:`AgentRegistry.upsert` 只在本表之外的品类上
# 才用品类默认值兜底。之前把「butler 不在这张表里」读成「butler 不许绑」是误读。
UNBOUND_CATEGORIES: tuple[str, ...] = ("butler",)

# 挂载文件夹的写法：``<device>://<path>``（设备由 MountedFolderRegistry 注册，
# 例 ``win01://D:/Courses``）。判据只认 scheme 形状，**不查设备在不在线**——本模块
# 不联网，也不该在读名册时探 SSH；连不上会在真正读写那一刻报 DEVICE_OFFLINE。
DEVICE_PATH_RE = re.compile(r"^[A-Za-z0-9_.-]+://")

# R-013 扩写（2026-10-06）：哪几类分身是「Mind 里的一个项目」——只有这两类建册时
# 要在 ``Dossiers/projects/`` 立项（events 挂 agenda 事项、butler 是家务，都不是项目）。
# **裁定 121 二要我明判的那一格：``courses`` 不进这里。** 三条理由：① 课程条目是
# 日程侧的数据，不是要写文档/代码的工作区，挂到脑仓没有消费方；② 脑仓自带 `.git` 与
# 独立远端，`Code` 的闸门碰不到它（裁定 72）——为一个品类去那仓造目录要单独动作，
# 不该由这张表顺手决定；③ 真要立项只是这里加一格， reversible。
MIND_PROJECT_CATEGORIES: frozenset[str] = frozenset({"projects", "research"})

# --------------------------------------------------------------------------- #
# R-013: default folder binding per category. ``butler`` has none (it is the
# housekeeping agent, not project-scoped). A caller may always override
# ``project_path`` on the entry; this map only seeds the default.
#
# The binding is PLATFORM-AWARE. The original table hardcoded a Windows drive
# layout (``D:\...``) for a machine that has since been retired — the repo was
# re-baselined onto this macOS workspace in 2026-09. On macOS/Linux that string
# is just a relative path with a colon in it, so it can never exist;
# 读工作目录那一格（现在叫 :func:`_resolvable_project_cwd`，同一句判据）拒绝编造 cwd，
# 于是每个项目分身悄悄没有工作目录。 Windows keeps the historic bindings
# verbatim; POSIX anchors under the user's home.
#
# Override route (no new PLOBI_* env var — AGENTS.md reserves env/.env for
# secrets): the per-entry ``project_path`` persisted in projects.yaml always
# wins over this table, and ``POST /api/agents`` ``projectPath`` is the
# user-facing way to set it. The table is only the seed for a row that has
# never been bound.
# --------------------------------------------------------------------------- #

_WINDOWS_DEFAULT_PROJECT_PATHS: dict[str, str] = {
    "projects": r"D:\projects",
    "events": r"D:\Cloud\Events",
    "research": r"D:\Cloud\Research",
    "butler": "",
    "courses": "",  # 无绑定，抄 butler 那格先例（见 UNBOUND_CATEGORIES）
}

# Directory under the user's home that anchors projects on macOS/Linux.
POSIX_PROJECTS_ROOT_NAME = "Projects"

# Category → directory name relative to that root. ``projects`` *is* the root;
# ``butler`` has no binding. Table-driven so a new category needs one row here,
# not a condition ladder in the resolver.
_POSIX_CATEGORY_DIRNAME: dict[str, str] = {
    "projects": "",
    "events": "Events",
    "research": "Research",
    "butler": "",
}


def build_default_project_paths(
    *, home: Path | str | None = None, is_windows: bool | None = None
) -> dict[str, str]:
    r"""Category → default folder binding, resolved for one platform.

    Pure and side-effect free: it never touches (or creates) the filesystem,
    because a binding that does not exist must stay a no-op downstream rather
    than a fabricated directory. ``home`` / ``is_windows`` are injectable so a
    test can assert both platforms' invariants without faking ``os.name``.
    """
    if is_windows is None:
        is_windows = os.name == "nt"
    if is_windows:
        return dict(_WINDOWS_DEFAULT_PROJECT_PATHS)
    root = Path(home).expanduser() if home is not None else Path.home()
    projects = root / POSIX_PROJECTS_ROOT_NAME
    resolved: dict[str, str] = {}
    for category in AGENT_CATEGORIES:
        if category in UNBOUND_CATEGORIES:
            resolved[category] = ""
            continue
        subdir = _POSIX_CATEGORY_DIRNAME.get(category, category)
        resolved[category] = str(projects / subdir) if subdir else str(projects)
    return resolved


DEFAULT_PROJECT_PATHS: dict[str, str] = build_default_project_paths()


def default_project_path(category: str) -> str:
    """Default folder binding for a category; ``""`` when none (butler)."""
    return DEFAULT_PROJECT_PATHS.get(category, "")


# --------------------------------------------------------------------------- #
# Self-heal: re-anchor rows whose bound folder is not on this machine
#
# Why this exists: 读侧那一格（:func:`_resolvable_project_cwd`）把不存在的
# ``project_path`` 降级成"不给 cwd"（"NEVER fabricate a cwd"）。That is the
# right guard, but it makes stale bindings invisible — the 分身 starts up fine,
# it just never works in its own project directory. Rows went stale wholesale
# when the Windows box was retired and the workspace was re-baselined onto mac:
# every entry still pointed at ``D:\...``, so not one profile got a cwd.
# Re-basing at load time fixes the whole class (Windows-era rows, hand-edited
# yaml, rows imported from another machine) instead of just the seed table.
#
# Contract:
#   * a binding that resolves to a real directory is NEVER touched — a human
#     may have pointed it anywhere they like;
#   * a stale binding is re-resolved as ``<platform default root>/<entry name>``
#     (the entry's own category root first, then the projects root, because the
#     Mind scanner has always filed research projects under the projects root;
#     ``display_name`` is tried after ``name`` for rows renamed by 裁定 37.1);
#   * a re-resolution that does not land on an existing directory is neither
#     written back NOR created — the original value stays so nothing is lost,
#     and the row keeps degrading to a cwd no-op;
#   * idempotent: a healed binding exists on disk, so the next load skips it and
#     writes nothing.
# --------------------------------------------------------------------------- #


def _stale_path_candidate_roots(category: str) -> tuple[str, ...]:
    """Ordered, deduped platform roots a stale binding may be re-based on.

    Empty for a category with no folder binding at all (``butler``) — there is
    nothing to re-base against, so such a row is left alone. ``projects`` is
    always offered after the category's own root because the Mind scanner has
    historically filed research projects there too, not in a research subdir.
    """
    own = default_project_path(category)
    if not own:
        return ()
    roots = [own]
    fallback = default_project_path("projects")
    if fallback and fallback not in roots:
        roots.append(fallback)
    return tuple(roots)


def _is_bindable_name(raw: str) -> bool:
    """Guard the heal against a path-traversal / absolute entry name.

    Entry ids are normally produced by :func:`_project_safe_id`
    (``[A-Za-z0-9_-]+``), but a hand-edited ``projects.yaml`` is untrusted
    input and must not be able to steer the heal outside the default root.
    """
    if not raw or raw in (".", ".."):
        return False
    separators = {os.sep, os.altsep, "/", "\\"} - {None, ""}
    return not any(sep in raw for sep in separators)


def _first_existing_dir(candidates) -> str:
    """First candidate that is an existing directory, else ``""``.

    Read-only by construction — nothing in here creates a directory.
    """
    for candidate in candidates:
        if not candidate:
            continue
        try:
            path = Path(candidate).expanduser()
        except (OSError, ValueError):
            continue
        try:
            if path.is_dir():
                return str(path)
        except OSError:
            continue
    return ""


def resolve_stale_project_path(entry: "AgentEntry") -> str:
    """Re-base a stale ``project_path`` onto this platform's default root(s).

    Returns the corrected path, or ``""`` when no candidate directory actually
    exists — the caller then keeps the original value rather than writing a
    path it made up.
    """
    names = [n for n in (entry.name, entry.display_name) if n and _is_bindable_name(n)]
    return _first_existing_dir(
        str(Path(root).expanduser() / name)
        for root in _stale_path_candidate_roots(entry.category)
        for name in names
    )


def _project_path_is_stale(raw: str) -> bool:
    """True when a binding is set but does not point at a directory here."""
    text = (raw or "").strip()
    if not text:
        return False
    # 挂载文件夹（``win01://D:/Courses``）指的是**另一台机器**上的目录：本机的
    # ``is_dir()`` 永远是 False，按「stale」处理会让自愈把用户亲手挑的远端绑定
    # 重锚成 ``~/Projects/<名字>``——那不是修复，是把绑定抹掉。所以带设备前缀
    # 的路径一律不当 stale（能不能连上由读写那一刻报错，见 DeviceOfflineError）。
    if DEVICE_PATH_RE.match(text):
        return False
    return not _first_existing_dir((text,))


def _dt_today_iso() -> str:
    """Local date as ISO-8601 (date only) — used for archive folder suffixes."""
    from datetime import date

    return date.today().isoformat()


def _normalize_category(raw: str | None) -> str:
    norm = str(raw or "").strip().lower()
    if norm not in AGENT_CATEGORIES:
        # Fail-closed: an unknown/missing category folds into the catch-all
        # (butler), never an invented grade. No auto-grading.
        return DEFAULT_CATEGORY
    return norm


def default_path() -> Path:
    """注册表文件路径：**共享**的那一份 `plobi/projects.yaml`。

    裁定 42 / WP-PROFILE-SHARED-LAYER（R-096）：profile 活跃时（PLOBI_HOME 指到
    ``<root>/profiles/<name>``）也解析到 root 那一份——名册是共享件，一个脑子一份
    名册；此前每个分身各写各的副本（现核 14 份），正是 R-095 改名改不干净的根因。
    """
    override = os.environ.get("PLOBI_PROJECTS_CONFIG", "").strip()
    if override:
        return Path(override)
    try:
        from plobi_constants import get_shared_plobi_root

        root = get_shared_plobi_root() / "plobi"
    except Exception:
        root = Path.home() / ".plobi" / "plobi"
    return root / "projects.yaml"


def _normalize_project_paths(raw: object, primary: str) -> tuple[str, ...]:
    """多文件夹归一：list/str → 去空去重保序的 tuple；空则回落到主文件夹。

    旧条目只有 ``project_path`` ⇒ 读进来是一元列表。只有清单没有主值时，
    调用方（``from_dict``）把首个元素提为主值，旧消费方看到的主文件夹不变。
    """
    items: list[str] = []
    if isinstance(raw, str):
        raw = [raw]
    if isinstance(raw, (list, tuple)):
        for item in raw:
            text = str(item or "").strip()
            if text and text not in items:
                items.append(text)
    if not items and primary.strip():
        items.append(primary.strip())
    return tuple(items)


@dataclass(frozen=True)
class AgentEntry:
    """注册表里一个常驻首席 agent 的描述。"""

    name: str
    role: str = "principal"
    # 2026-11-05（profile 连根拔 · 后端批）：这里原来是一格可填写的 ``profile`` 名
    # （``profile: str = ""  # 空 = 用 name``）。现在**没有这一格**——门牌由
    # :func:`agent_id_for` 按 ``name`` + ``role`` 拼成（见 :attr:`agent_id`）。
    # 老形状的 ``projects.yaml`` 若还写着 ``profile:``，读盘时静默忽略，下一次
    # ``save()`` 会把那一行键自然抹掉（数据不用手改）。
    provider: str = ""  # 可选覆盖；空 = 默认路由
    model: str = ""  # 可选覆盖；空 = 默认路由
    mind_subtree: str = ""  # 相对 MIND_ROOT 的项目子树（首席直读）
    # ⚠ **这一格退役了**（2026-11-15，`WP-AGENT-CAPABILITIES`）：它原是正面清单
    # 「这个 Agent 会哪些技能」，来自 `WP-AGENT-GLOBAL-TOOL-SOURCE`（那把刀定的口径是
    # 「全局真源 ＋ per-agent 开关」）。但 2026-10-19 口径改成**减法**之后，正面那一格
    # **没有任何消费点**——写了不生效（名册里唯一写着它的是 agenda 那一行）。
    # ⇒ 留着它＝留一格「以为配了、其实没配」的假开关 ⇒ 退役：读盘时忽略，
    # 下一次 ``save()`` 会把那一行键自然抹掉（数据不用手改）。
    # **现行口径只有下面三份黑名单**（全局真源 ＋ 这一行只减不增）。
    description: str = ""
    # 这段描述是**自动生成**的（还没被人确认）。描述的落点搬到共享层之后
    # （裁 42／178 乙案）真源就是名册行上这一格——左栏与卡片读的就是它。
    description_auto: bool = False
    # WP-AGENT-DISPLAY-NAME / 裁定 37.1：左栏 / 卡片显示的人名（保留大小写）。
    # ``name`` 永远是小写 slug（id）；``display_name`` 空时回退 id。description
    # 不再承担显示名职责——它继续存长标语 / 一句话意图。
    # 2026-11-16（i18n 定名刀）：``display_name`` 就是**中文名**（存量行零迁移，
    # 全是中文）；``display_name_en`` 是**英文名**（可选）。agent_id 一律取
    # ``name``（ASCII），新建时由英文名规范化派生；显示名按语言取
    # ``display_name``（zh）或 ``display_name_en``（en），缺英文名回退中文名，
    # 两个都没有回退 ``name``。
    display_name: str = ""
    display_name_en: str = ""
    # C5 项目节奏：{"weekly_hours": N}。仅对 role=principal 有意义；
    # None = 未配置（规划员不为其排推进块）。
    pace: Optional[dict] = None
    # R-012: sidebar taxonomy group. ``butler`` default for backward compat.
    category: str = DEFAULT_CATEGORY
    # R-013: folder binding. Empty = no bound folder (butler, or unset).
    # When the caller does not supply one, the registry seeds it from the
    # category default on create (see ``AgentRegistry.upsert``).
    project_path: str = ""
    # WP-AGENT-CREATE-UPGRADE（用户 10-16 原话「一个 Agent 肯定也要可以添加多个文件夹」）：
    # 多文件夹扩展。``project_path`` 保持**主文件夹**语义（第一个，继续驱动
    # :func:`profile_config_overlay`（读时算 ``terminal.cwd``）与一切旧消费方）；
    # ``project_paths`` 是完整清单。
    # 加载时互相归一：只有主值的旧条目读进来 = 一元列表；只有清单时主值取首个。
    project_paths: tuple[str, ...] = ()
    # WP-AGENT-CREATE-UPGRADE（用户 10-16：「之前底座还可以选择图标和颜色。我觉得很可爱」）：
    # 与项目条目同形（projects 的 icon/color 在 store/projects.py）——建册时可选，
    # 左栏/卡片按它渲染。空 = 用既有默认（profile 确定性色 / 无图标）。
    icon: str = ""
    color: str = ""
    # 裁定 19 dissolve: archived rows stay on disk but hide from the default
    # list. ``archived_at`` is the ISO date the profile dir was moved aside.
    archived: bool = False
    archived_at: str = ""
    # events 生命周期：建册时指向一条用户已确认的 agenda 事项 id。
    # Non-empty only for category=events (validated at the API layer).
    source_event_id: str = ""
    # 裁定 42 §42.2 第 6 项的三个允许覆盖里的第三个（人设片段 = 分身的 SOUL.md
    # 围栏外那段、模型 = ``provider`` / ``model``、密钥 = 这一段）。以前密钥
    # 没有字段，靠 ``create_profile(clone_config=True)`` 整份拷根 ``.env``——
    # 实测 13 个分身的 ``.env`` MD5 全同，等于没有覆盖只有复印件。这里的键值
    # 只在运行时注入子进程环境（:func:`apply_secret_overrides`），不落盘成
    # 第二份 ``.env``。
    secret_overrides: dict = field(default_factory=dict)
    # R-072（2026-10-07 用户实测）：名册成员资格是**盖过章的事实**，不是猜出来的。
    # 只有两个写入方——「新建 / 登记一个 Agent」那一步盖 ``True``（控制台建册、
    # ``plobi plobi agents register``、系统自带的 agenda 模板），Mind 播种机的投影
    # 盖 ``False``（:func:`ensure_mind_project_agents`）。判据**不看 description
    # 里那句话长什么样**：以前 ``is_mind_placeholder`` 靠占位句前缀认「用户配的」，
    # 那句话一抖（改措辞、用户补了说明、播种机多缀一段 raw 名）手下就从名单里消失。
    # 老数据没盖过章时按 ``True`` 读：宁可多列一行让他问一句，也不许把用户建过的
    # 分身悄悄藏掉——藏掉才是这次要修的那个 bug。
    registered: bool = True

    # 全局真源 + per-agent 开关（2026-10-19 用户裁定，收掉 179「按家分持」的
    # 最后一层含义）：技能 / 工具集 / MCP 服务器只有**一张全局表**（顶层
    # config.yaml 的 skills 目录、``agent.disabled_toolsets``、``mcp_servers``），
    # 每个 Agent 默认全量拥有。这里三份**黑名单**只记「这个 Agent 关掉了哪些」，
    # 是偏好不是拷贝——装一个新 skill / MCP 全员立刻可见，关的只是这一个 Agent
    # 的可见性。消费点做并集减法：skill_utils.get_disabled_skill_names（技能）、
    # cli 的 agent 构建（工具集，browser 一族就是 toolset）、
    # tools/mcp_tool.py 服务器装载（MCP）。
    disabled_skills: tuple[str, ...] = ()
    disabled_toolsets: tuple[str, ...] = ()
    disabled_mcp_servers: tuple[str, ...] = ()
    # 裁定 218：「派给谁」的真源从 SOUL 散文搬进名册行。``category`` 永远是
    # 一个域（存量行零迁移），这里再给一行可选的**细标签**：同一 category 里
    # 几个 Agent 分摊不同事务时写进 projects.yaml。真源与校验见
    # ``plobi/agents/domains.py``；这一格只存声明，不做关键词匹配、不替模型挑人。
    domains: tuple[str, ...] = ()

    @property
    def agent_id(self) -> str:
        """门牌号 = ``<role>-<name>``（全小写）；不合格时回空串。

        2026-11-16（i18n 定名刀）：这条属性以前是
        ``derive_runtime_slug(self.name)``——因为 ``name`` 允许中文，得靠
        ``runtime_slugs.yaml`` 那张人工 pin 表翻成 ASCII，而没登记的中文名一律
        派生空串，等于「新用户建中文名直接建不出来」。现在 ``name`` 自身就被约束
        成 ASCII 门牌（新建时由英文名规范化），翻译层整层删除：
        ``derive_runtime_slug`` / ``explain_runtime_slug`` / ``_slug_from_table``
        / ``runtime_slugs.yaml`` 一起没了。

        ``role-`` 前缀解决同名：Conductor 与 Principal 可以都叫 Plobi，两条记录
        分别是 ``conductor-plobi`` 与 ``principal-plobi``，天然隔离。副作用是保留名
        闸整条作废——裸 ``plobi`` 永不成为门牌，``_RUNTIME_SLUG_RESERVED`` 与
        ``default`` 的指挥特例一起删掉。

        回空串语义不变：**没有可路由身份**（不抛异常、不 400），
        ``agent_askability`` / ``agent_navigability`` 据此判定护栏。存量里仍是中文的
        ``name`` 走这条——迁移前它们不可点，与以前一致，不会好心办坏事地去起一个
        ``-p 中国近现代人物研究`` 的进程（2026-10-13 单门课 2767 行重启循环）。
        """
        # 判据只有一份：:func:`agent_id_for`。裸名（``Aura``）在这里补成
        # ``principal-aura``，已经带前缀的（``principal-aura``）幂等直通，绝不
        # 拼成 ``principal-principal-aura``——建号侧与读侧共用一个函数，
        # 才不会有「blocker 说没问题、profile_name 却是空」这种两套口径。
        return agent_id_for(self.name, self.role)

    @property
    def display(self) -> str:
        """按中文取显示名；缺中文名回退英文名，都缺回退门牌名。"""
        return (self.display_name or self.display_name_en or self.name or "").strip()

    def display_in(self, lang: str = "zh") -> str:
        """指定语言的显示名；``lang`` 以 ``en`` 开头时优先英文名。"""
        zh = (self.display_name or "").strip()
        en = (self.display_name_en or "").strip()
        if str(lang).lower().startswith("en"):
            return en or zh or (self.name or "").strip()
        return zh or en or (self.name or "").strip()


    @property
    def has_model_override(self) -> bool:
        return bool(self.provider or self.model)

    @property
    def weekly_hours(self) -> Optional[float]:
        """``pace.weekly_hours`` 的规范化读取；未配置或非法时为 None。"""
        if not isinstance(self.pace, dict):
            return None
        try:
            hours = float(self.pace.get("weekly_hours"))
        except (TypeError, ValueError):
            return None
        if hours <= 0 or hours > 168:
            return None
        return hours

    def bound_paths(self) -> tuple[str, ...]:
        """全部绑定文件夹（主文件夹在前）。单值旧条目 = 一元组；无绑定 = 空。"""
        if self.project_paths:
            return tuple(self.project_paths)
        if self.project_path:
            return (self.project_path,)
        return ()

    def to_dict(self) -> dict:
        data: dict = {"role": self.role}
        # 2026-11-05：``profile`` 不再落盘、不再透出——slug 由 name 派生，
        # 写进 YAML 只会让它第二次变成「另一处真相」。
        if self.provider:
            data["provider"] = self.provider
        if self.model:
            data["model"] = self.model
        if self.mind_subtree:
            data["mind_subtree"] = self.mind_subtree
        if self.disabled_skills:
            data["disabled_skills"] = list(self.disabled_skills)
        if self.disabled_toolsets:
            data["disabled_toolsets"] = list(self.disabled_toolsets)
        if self.disabled_mcp_servers:
            data["disabled_mcp_servers"] = list(self.disabled_mcp_servers)
        # 裁定 218：域声明和 registered 一样要落进 yaml——人读名册时要能直接
        # 看见「这一行负责哪摊」，不靠猜、不靠 SOUL 里那段散文。
        if self.domains:
            data["domains"] = list(self.domains)
        if self.description:
            data["description"] = self.description
        if self.description_auto:
            data["description_auto"] = True
        if self.display_name:
            data["display_name"] = self.display_name
        # 2026-11-16（i18n 定名刀）：英文名同样是名册里的真相，必须落盘——
        # 只定义不写盘的话，重启一次英文名就没了，显示名悄悄退回中文名。
        if self.display_name_en:
            data["display_name_en"] = self.display_name_en
        if self.pace:
            data["pace"] = self.pace
        # R-012/R-013: always write category so roundtrip is faithful; the
        # default (butler) is explicit so a human reading projects.yaml sees
        # the grade. project_path only when non-empty (butler has none).
        data["category"] = self.category
        if self.project_path:
            data["project_path"] = self.project_path
        # WP-AGENT-CREATE-UPGRADE: 多文件夹清单（一元时不写，旧形状原样保留）。
        if self.project_paths:
            data["project_paths"] = list(self.project_paths)
        # 图标/颜色（用户 10-16 要回的「可爱」）：建册可选，空 = 默认渲染。
        if self.icon:
            data["icon"] = self.icon
        if self.color:
            data["color"] = self.color
        if self.archived:
            data["archived"] = True
            if self.archived_at:
                data["archived_at"] = self.archived_at
        if self.source_event_id:
            data["source_event_id"] = self.source_event_id
        if self.secret_overrides:
            data["secret_overrides"] = dict(self.secret_overrides)
        # R-072: 名册成员资格永远写进 yaml（和 ``category`` 同一口径）——这一格
        # 是「谁把这条登记成手下」的账面证据，读 yaml 的人要能直接看见，不靠猜。
        data["registered"] = bool(self.registered)
        return data

    @classmethod
    def from_dict(cls, name: str, raw: dict) -> "AgentEntry":
        if not isinstance(raw, dict):
            raise RegistryError(f"agent {name!r}: entry must be a mapping")
        pace = raw.get("pace")
        if pace is not None and not isinstance(pace, dict):
            raise RegistryError(f"agent {name!r}: pace must be a mapping")
        if isinstance(pace, dict) and "weekly_hours" in pace:
            try:
                hours = float(pace["weekly_hours"])
            except (TypeError, ValueError) as exc:
                raise RegistryError(
                    f"agent {name!r}: pace.weekly_hours must be a number"
                ) from exc
            if hours <= 0 or hours > 168:
                raise RegistryError(
                    f"agent {name!r}: pace.weekly_hours must be in (0, 168]"
                )
            pace = {"weekly_hours": hours}
        else:
            pace = None
        secrets = raw.get("secret_overrides")
        if secrets is not None and not isinstance(secrets, dict):
            raise RegistryError(f"agent {name!r}: secret_overrides must be a mapping")
        primary = str(raw.get("project_path") or "").strip()
        paths = _normalize_project_paths(raw.get("project_paths"), primary)
        if not primary and paths:
            primary = paths[0]
        return cls(
            name=name,
            role=str(raw.get("role") or "principal"),
            # 老形状的 ``profile:`` 键在这里被**静默忽略**（2026-11-05 降级为派生）。
            provider=str(raw.get("provider") or ""),
            model=str(raw.get("model") or ""),
            mind_subtree=str(raw.get("mind_subtree") or ""),
            # 正面那格 `skills:` **退役**（`WP-AGENT-CAPABILITIES`，11-15）：老名册里
            # 写着它 ⇒ 静默忽略（不报错、不当开关），下一次写回自然抹掉。
            disabled_skills=tuple(
                str(s) for s in (raw.get("disabled_skills") or ()) if str(s).strip()
            ),
            disabled_toolsets=tuple(
                str(s) for s in (raw.get("disabled_toolsets") or ()) if str(s).strip()
            ),
            disabled_mcp_servers=tuple(
                str(s) for s in (raw.get("disabled_mcp_servers") or ()) if str(s).strip()
            ),
            domains=tuple(
                str(s).strip().casefold()
                for s in (raw.get("domains") or ())
                if str(s).strip()
            ),
            description=str(raw.get("description") or ""),
            description_auto=bool(raw.get("description_auto") or False),
            display_name=str(raw.get("display_name") or ""),
            display_name_en=str(raw.get("display_name_en") or ""),
            pace=pace,
            category=_normalize_category(raw.get("category")),
            project_path=primary,
            project_paths=paths,
            icon=str(raw.get("icon") or ""),
            color=str(raw.get("color") or ""),
            archived=bool(raw.get("archived") or False),
            archived_at=str(raw.get("archived_at") or ""),
            source_event_id=str(raw.get("source_event_id") or ""),
            registered=_normalize_registered(name, raw.get("registered")),
            secret_overrides={
                str(key): str(value)
                for key, value in (secrets or {}).items()
                if str(key).strip() and str(value).strip()
            },
        )


#: ``registered`` 里认得下的真话写法（人手写 yaml 时 ``yes`` / ``1`` 都会出现）。
_TRUTHY_REGISTERED = ("true", "yes", "y", "on", "1")
_FALSY_REGISTERED = ("false", "no", "n", "off", "0")


def _normalize_registered(name: str, value: object) -> bool:
    """读 ``registered`` 那一格：只认明确的写法，读不懂就报错，不猜。

    缺格 = :data:`True`（老数据没盖过章 → 按「用户登记过」读，见
    :attr:`AgentEntry.registered`：宁可多列一行，也不悄悄把手下藏掉）。
    一句 ``registered: maybe`` 不能既不当真话也不当假话——那是这次要拆掉的
    那种「靠猜」，所以直接 :class:`RegistryError`。
    """
    if value is None:
        return True
    if isinstance(value, bool):
        return value
    text = str(value).strip().casefold()
    if text in _TRUTHY_REGISTERED:
        return True
    if text in _FALSY_REGISTERED:
        return False
    raise RegistryError(
        f"agent {name!r}: registered must be true or false (got {value!r})"
    )


def _case_twin_message(new_key: str, existing_key: str, home: str) -> str:
    """只差大小写撞了已有键那句话（唯一一份措辞：``upsert`` 兜底与创建门都读它）。"""
    return (
        f"「{new_key}」和已有的「{existing_key}」只差大小写——两个的名字落到盘上是同一个家"
        f"（{home or new_key}），登记两条就谁也问不到。"
        f"要么直接用「{existing_key}」那条，要么换一个真正不同的名字。"
    )


@dataclass
class AgentRegistry:
    """读写 projects.yaml 的注册表。"""

    path: Path
    agents: dict[str, AgentEntry] = field(default_factory=dict)

    # ------------------------------------------------------------------ #
    # IO
    # ------------------------------------------------------------------ #

    @classmethod
    def load(cls, path: Path | str | None = None) -> "AgentRegistry":
        target = Path(path) if path else default_path()
        agents: dict[str, AgentEntry] = {}
        if target.exists():
            try:
                import yaml

                raw = yaml.safe_load(target.read_text(encoding="utf-8")) or {}
                if isinstance(raw, dict):
                    entries = raw.get("agents") or {}
                    if isinstance(entries, dict):
                        for name, entry in entries.items():
                            try:
                                agents[str(name)] = AgentEntry.from_dict(str(name), entry)
                            except RegistryError as exc:
                                logger.warning("plobi registry: %s", exc)
            except Exception:
                logger.warning("plobi: could not read %s; treating as empty", target)
        registry = cls(path=target, agents=agents)
        # Self-heal bindings left over from another machine / an older OS.
        # Best-effort: a read-only home or an unreadable volume must not stop
        # the registry from loading, same as the read above.
        try:
            registry.heal_stale_project_paths()
        except Exception as exc:
            logger.warning("plobi registry: project_path self-heal skipped: %s", exc)
        return registry

    def heal_stale_project_paths(self, *, save: bool = True) -> list[str]:
        """Re-anchor rows whose ``project_path`` is not a directory here.

        See the *Self-heal* block above :func:`resolve_stale_project_path` for
        the full contract (never touch a live binding, never fabricate a path,
        never create a directory, idempotent). Returns the names corrected on
        this call and writes the registry back to ``self.path`` **only** when
        something was actually corrected — a second load rewrites nothing.
        """
        from dataclasses import replace

        healed: list[str] = []
        for name, entry in list(self.agents.items()):
            current = (entry.project_path or "").strip()
            if not _project_path_is_stale(current):
                # Either unbound (butler / never seeded) or a real directory a
                # human chose. Both are left exactly as they are.
                continue
            fixed = resolve_stale_project_path(entry)
            if fixed:
                self.agents[name] = replace(entry, project_path=fixed)
                healed.append(name)
                # That row's "cannot be repaired here" conclusion is over — drop
                # it, so if the row breaks again later the fact is news again.
                with _UNHEALABLE_PATH_WARNED_LOCK:
                    for key in [
                        k for k in _UNHEALABLE_PATH_WARNED if k[0] == name
                    ]:
                        _UNHEALABLE_PATH_WARNED.discard(key)
                logger.warning(
                    "plobi registry: %s project_path %r is not a directory on "
                    "this machine; re-based to %r",
                    name,
                    current,
                    fixed,
                )
            else:
                # Fail-closed: keep the original value, create nothing. The row
                # stays unbound in practice because :func:`_resolvable_project_cwd`
                # skips a path that does not exist, so the 分身 gets no cwd instead
                # of a fabricated one.
                #
                # This conclusion is a standing fact, not a per-load event: the
                # desktop re-reads the roster every 10s, so logging it here
                # unconditionally copied one line into errors.log hundreds of
                # times (2026-11-28 measured: 750 of 752 lines). Say it once per
                # (row, path); say it again only when the fact changes.
                warning_key = (name, current)
                with _UNHEALABLE_PATH_WARNED_LOCK:
                    already_said = warning_key in _UNHEALABLE_PATH_WARNED
                    if not already_said:
                        _UNHEALABLE_PATH_WARNED.add(warning_key)
                if not already_said:
                    logger.warning(
                        "plobi registry: %s project_path %r is not a directory and "
                        "no default root matches it; leaving the binding as-is "
                        "(terminal.cwd stays unset for this profile)",
                        name,
                        current,
                    )
        if healed and save:
            try:
                self.save()
            except Exception as exc:
                logger.warning(
                    "plobi registry: project_path self-heal write-back skipped "
                    "for %s: %s",
                    healed,
                    exc,
                )
        return healed

    def save(self, path: Path | str | None = None) -> Path:
        target = Path(path) if path else self.path
        target.parent.mkdir(parents=True, exist_ok=True)
        import yaml

        payload = {
            "version": REGISTRY_VERSION,
            "agents": {name: entry.to_dict() for name, entry in sorted(self.agents.items())},
        }
        text = yaml.safe_dump(payload, sort_keys=False, allow_unicode=True)
        # 原子落盘：先写同目录的临时文件，再 rename 覆盖。旧写法是 `write_text`
        # 直接覆写——名册有 24 行、每次改一格都要整档重写，而左栏那次
        # `GET /api/agents` 是并发读同一个文件：撞上写窗口就读到半截（或空）文件，
        # 于是 2026-10-26 出现「改完一个 Agent 的工作目录，左栏全部消失」。
        # `os.replace` 在同一目录内是原子的（Windows 与 POSIX 都是），读者要么看到
        # 旧的一份完整文件、要么看到新的一份完整文件，不会看到中间态。
        tmp = target.with_name(f"{target.name}.tmp-{os.getpid()}")
        try:
            tmp.write_text(text, encoding="utf-8")
            os.replace(tmp, target)
        finally:
            tmp.unlink(missing_ok=True)
        return target

    # ------------------------------------------------------------------ #
    # CRUD
    # ------------------------------------------------------------------ #

    def get(self, name: str) -> Optional[AgentEntry]:
        return self.agents.get(name)

    def find_case_twin(self, name: str) -> str:
        """已存在的、与 *name* 只差大小写的注册键（没有则空串）。

        profile 家一律按小写名落盘（:attr:`AgentEntry.agent_id`），所以
        ``Nymo`` 与 ``nymo`` 是**同一个家的两条记录**：问分身时两条一起命中，
        秘书谁都问不到（R-071 实测的「对上了好几个分身（Nymo、Nymo）」）。
        """
        needle = (name or "").strip().casefold()
        if not needle:
            return ""
        for key in self.agents:
            if key != name and key.strip().casefold() == needle:
                return key
        return ""

    def find_mind_subtree_owner(
        self, relative: str, *, exclude: str = ""
    ) -> str:
        """哪条**没归档**的分身已经挂着这棵 Mind 树（大小写归一比，没有则空串）。

        一个项目一棵树：``Dossiers/projects/Nymo`` 挂了 ``Nymo`` 之后再建一条挂同一棵树的分身，
        就是用户 2026-10-06 报的「左栏两个 nymo」。比的是归一后的整串相对路径——不分大小写的
        盘上 ``Dossiers/projects/nymo`` 与 ``Dossiers/projects/Nymo`` 也是同一棵树。
        """
        from plobi.mind.paths import normalize_logical

        needle = normalize_logical(relative or "").strip().casefold()
        if not needle:
            return ""
        for other in self.live_entries():
            if other.name == exclude:
                continue
            theirs = normalize_logical(other.mind_subtree or "").strip().casefold()
            if theirs == needle:
                return other.name
        return ""

    def upsert(self, entry: AgentEntry) -> AgentEntry:
        # 新键不许只差大小写地撞上已有条目——那等于给同一个 profile 家登记两个
        # 分身。改已有条目（键相同）不在此列：存量 ``Nymo``/``nymo`` 已经成对躺在
        # projects.yaml 里，读它们 / 补它们的字段不许报错（R-071 要的是不再新增，
        # 不是替用户改他的数据）。
        # 2b-1 风险②的 ``default`` 保留名拦截已在 2026-11-16 随门牌方案一起作废：
        # 门牌是 ``<role>-<name>``，叫 ``default`` 的行拿到的是 ``principal-default``，
        # 与指挥那个空串桶（桌面侧 → ``default``）不再撞车，没有可合并的会话了。

        if entry.name not in self.agents:
            twin = self.find_case_twin(entry.name)
            if twin:
                raise RegistryError(
                    _case_twin_message(entry.name, twin, entry.agent_id)
                )
        # R-013: when the caller did not supply any folder binding, seed it from
        # the category default. butler stays empty (no bound folder). The
        # actual directory is created at the API layer (console router),
        # not here — registry stays pure data + no filesystem mutation
        # beyond its own yaml.
        # WP-AGENT-CREATE-UPGRADE：判据用 bound_paths()（清单或主值任一在都算
        # 已绑定）——只查 project_path 会把「带了清单没带主值」的条目误判成未绑定，
        # 被品类默认覆盖掉。
        if not entry.bound_paths() and entry.category not in UNBOUND_CATEGORIES:
            from dataclasses import replace

            seeded = default_project_path(entry.category)
            if seeded:
                entry = replace(entry, project_path=seeded, project_paths=(seeded,))
        # 2026-11-05：这里原来有一段「派生名撞保留名 ⇒ 把推荐名落成显式 profile」的
        # 自愈逻辑（项目分身叫 ``Plobi`` 时内部家写成 ``l2-plobi``）。那一格已经没了。
        # 2026-11-16（i18n 定名刀）：保留名闸与 pin 表一起删除，同名由 ``role-`` 前缀
        # 隔开（``conductor-plobi`` / ``principal-plobi``），登记路径不再改写用户数据，
        # 也不再需要那次 ``plobi_cli`` 的探测（原来的 try/ImportError 兜底随之消失）。
        self.agents[entry.name] = entry
        return entry

    def _profile_taken_by_other(self, profile: str, name: str) -> bool:
        """推荐名已经被别的条目占着 ⇒ 不许自动落，留给 ``agent_id_blocker`` 说。"""
        target = (profile or "").strip().lower()

        return any(other.name != name and other.agent_id.strip().lower() == target
                   for other in self.agents.values())

    def remove(self, name: str) -> bool:
        return self.agents.pop(name, None) is not None

    def dissolve(self, name: str, *, archived_at: str = "") -> AgentEntry:
        """裁定 19: 归档不删除。

        把注册表条目标记 ``archived=True``（保留，列表默认不显示）。
        profile 目录的物理搬运由调用方（console router）在标记前后做，
        因为路径解析依赖 ``plobi_cli.agent_identity`` —— registry 保持纯数据。
        返回归档后的 entry；找不到则 ``RegistryError``。
        """
        entry = self.get(name)
        if entry is None:
            raise RegistryError(f"agent {name!r} is not registered")
        if entry.archived:
            return entry  # idempotent: 已归档不再重复
        from dataclasses import replace

        stamp = archived_at or _dt_today_iso()
        updated = replace(
            entry,
            archived=True,
            archived_at=stamp,
        )
        self.agents[name] = updated
        return updated

    def names(self) -> list[str]:
        return sorted(self.agents)

    def entries(self) -> list[AgentEntry]:
        return [self.agents[n] for n in self.names()]

    # ------------------------------------------------------------------ #
    # R-012 / 裁定 19: taxonomy + lifecycle helpers
    # ------------------------------------------------------------------ #

    def live_entries(self) -> list[AgentEntry]:
        """Non-archived rows — the default ``GET /api/agents`` view."""
        return [e for e in self.entries() if not e.archived]

    def archived_entries(self) -> list[AgentEntry]:
        """Rows marked archived by ``dissolve`` — visible only on explicit ask."""
        return [e for e in self.entries() if e.archived]

    # ------------------------------------------------------------------ #
    # 模型路由
    # ------------------------------------------------------------------ #

    def router(self) -> "ModelRouter":
        """那张**角色 → 模型**的共享表本身；**不把名册行的覆盖折进来**（裁定 172）。

        这里以前会把每一行的 ``provider``/``model`` 直接盖到 ``routes[entry.role]`` 上，
        而现核未归档 24 行里 ``principal`` 占 23 行 ⇒ 给 Aura 单选一个模型就是改写
        ``principal`` 这一整类（后写的还赢），ADR-0013 完成定义第 1 条
        「给某个 Agent 单独选，只有它变」因此结构上不成立。这一格现在只管「这一类默认用什么」，
        **某一个 Agent 的生效值问 :meth:`route_for`**——惰性 import 的方向问题不变。
        """
        from plobi.routing import ModelRouter

        return ModelRouter.load()

    def route_for(self, entry: AgentEntry) -> "ModelRoute":
        """这一个 Agent 的生效路由＝**那一行自己的** provider/model 盖在它那一类的路由之上。

        裁 172 的口径：覆盖的单位是名册那一行，不是 role。省略那两格 = 没有覆盖 =
        整类的值原样生效；只给一半时另一半仍从类表继承（``entry.provider or 类.provider``），
        但这一步**只改这一行**，绝不写回 ``routes[role]``。
        """
        route = self.router().resolve(entry.role)
        if not entry.has_model_override:
            return route
        from plobi.routing import ModelRoute

        return ModelRoute(
            role=route.role,
            provider=entry.provider or route.provider,
            model=entry.model or route.model,
        )

    def route_problems_for(self, entry: AgentEntry) -> list[str]:
        """ADR-0011 那条指挥≠首席的断言也要吃**这一行**的生效值。

        折进类表的那个做法顺带让这个 guard 看见了错的东西；拆开之后 guard 不能跟着变瞎，
        所以这里补一格：拿 :meth:`route_for` 的值与指挥比，同一条 qualified 就是不绿。
        """
        try:
            l1 = self.router().resolve(CONDUCTOR_ROLE)
        except Exception:
            return []
        try:
            route = self.route_for(entry)
        except Exception:
            return []
        if entry.role == CONDUCTOR_ROLE or not route.configured or not l1.configured:
            return []
        if route.qualified == l1.qualified:
            # 话术跟着 :meth:`plobi.routing.ModelRouter.violations` 走，不留第二种说法：
            # 那条说的就是 ``"<role> shares conductor's model (...)"``。
            return [
                f"{entry.role} shares conductor's model ({route.qualified}) "
                f"— {entry.name} 这一行自己选的，不是整类（裁 172）；"
                "the expensive model would end up doing per-message work"
            ]
        return []

    def routing_problems(self) -> list[str]:
        """ADR-0011 断言问题列表（空 = 绿）：**类表那一份 + 每一行自己那一份**。

        裁 172 把每行覆盖从 ``routes[role]`` 上摘下来之后，只看类表会让这条 guard 变瞎
        （名册里给某个项目分身躯一台旗舰，类表上看不见）。所以两类账都数：类表自己的，
        和逐行 :meth:`route_for` 的。
        """
        try:
            problems = self.router().violations()
        except Exception as exc:  # 兜底：缺指挥等异常当问题上报
            return [f"routing check failed: {exc}"]
        for entry in self.entries():
            problems = problems + self.route_problems_for(entry)
        return problems

    # ------------------------------------------------------------------ #
    # spawn
    # ------------------------------------------------------------------ #

    def spawn(self, name: str) -> dict:
        """把一个注册条目落地为常驻 profile + 模型路由。

        1. **不再建家**（WP-REGISTRY-NO-HOME，B 刀）：只把共享层那一份接好
           （:meth:`_ensure_shared_layer`）。身份走 :func:`ensure_principal_identity_soul`
           写进共享层 `souls/<name>.md`（A 刀），密钥走
           :func:`apply_secret_overrides` 注入子进程环境。
        2. 把该 agent 的路由写进**共享层那一份** ``plobi/models.json``（裁 166 决定一）。
        3. ADR-0011 断言（指挥≠首席模型）必须绿，否则抛 RegistryError。
        4. 返回 dict：profile 路径、启动命令、routing 断言。

        分身家**不写任何配置节**：模型与工作目录由名册那一行在读时叠
        （:func:`profile_config_overlay`），技能根由 :func:`apply_shared_skills_root`
        写进顶层那一份—— ``spawn`` 这一条腿从此不落 ``config.yaml``。
        """
        entry = self.get(name)
        if entry is None:
            raise RegistryError(f"agent {name!r} is not registered")

        # WP-REGISTRY-NO-HOME（B 刀）：**名册加一行不再建家**。身份（A 刀已搬去
        # 共享层 `souls/<name>.md`）、模型路由（`_write_profile_models` 写共享层）、
        # 技能根（`apply_shared_skills_root`）都不需要一个家来承载；会话落单库
        # （裁定 180）。剩下的只有共享层那一份要接好。
        self._ensure_shared_layer(entry)
        # C 刀：新行的工具集真源写进名册（diet_entry_toolsets 幂等）。
        # B 刀摘掉的旧调用是 apply_principal_diet(家)——家不再被建，那一式已死。
        try:
            diet_entry_toolsets(entry)
        except Exception as exc:  # 不减也不许挡住 spawn
            logger.debug("plobi: diet (registry row) skipped for %s: %s", entry.name, exc)

        # WP-L2-IDENTITY / 裁定 42 §6(c): 分身缺的是「我是谁」。身份现在落在
        # 共享层那一份（A 刀），**不传 home**——传了就又写回分身家，前功尽弃。
        try:
            ensure_principal_identity_soul(entry)
        except Exception as exc:
            logger.warning(
                "plobi: 首席 identity SOUL not written for %s: %s", entry.name, exc
            )

        # 1) 共享层那一份 models.json（ADRD-0011 断言基于它）
        profile_models = self._write_profile_models(None, entry)

        # 2) routing 断言绿（类表那一份 + **这一行**的生效值，裁 172 拆开两处消费方）
        problems = self._profile_routing_problems(profile_models) + self.route_problems_for(entry)
        if problems:
            raise RegistryError(
                f"agent {name!r} routing violates ADR-0011: " + "; ".join(problems)
            )

        # 3) 模型与工作目录**不再往分身家落任何一节**（裁 166 / ADR-0013 ``config.yaml`` 那一行）。
        #    以前这一步是两次写盘：``_write_profile_config`` 写 ``model:``、
        #    ``apply_principal_cwd`` 写 ``terminal.cwd:``。两样东西的真源本来就是名册那一行
        #    （``provider``/``model`` 与 ``project_path``），现在由
        #    :func:`profile_config_overlay` 在 :func:`plobi_cli.config.load_config` 里读时叠，
        #    顺序＝「名册行覆盖 → 顶层 → 出厂默认」。落盘那两扇门在这里关掉。
        return {
            "name": name,
            "role": entry.role,
            # **没有 profile_dir**：名册加一行不再落一个家（B 刀）。
            # command 也不再带 `-p`——那是已判废的形状（裁定 42），身份靠
            # `PLOBI_AGENT_ID`（见 `plugins/plobi-core/agent_ask.build_child_command`）。
            "command": "plobi chat",
            "routing_ok": True,
        }

    def _ensure_shared_layer(self, entry: AgentEntry) -> Path:
        """把**共享层**那一份接好；**不建分身家**（WP-REGISTRY-NO-HOME，B 刀）。

        原来这里是 ``create_profile(no_skills=True)``：名册加一行就落一个家。
        A 刀把身份搬去共享层之后，家不再承载任何东西——技能 / 配置 / 记忆走共享层、
        模型路由写共享层、会话落单库（裁定 180）——这一步只剩历史惯性，关掉。

        仍保留的只有 :func:`apply_shared_skills_root`：它写**顶层那一份**的
        ``skills.external_dirs``，与家存不存在无关，搬走家也不能丢它。

        返回共享层 root，给还要一个「落点」的调用方（``_write_profile_models`` 的
        参数本就是摆设，它写 :func:`plobi.routing.models.shared_config_path`）。

        显式要一个家的人走 ``plobi -p <name>``：那条入口现在**懒建**空壳
        （``plobi_cli/main.py``），不再 ``sys.exit(1)``。
        """
        from plobi_constants import get_default_plobi_root

        try:
            apply_shared_skills_root()
        except Exception as exc:  # 兜底：共享根写不进去也不该让 spawn 失败
            logger.warning(
                "plobi: shared skills root not wired for %s: %s", entry.name, exc
            )
        return get_default_plobi_root()

    def _write_profile_models(self, profile_dir: Path, entry: AgentEntry) -> Path:
        """把注册表整体路由写进**共享层那一份** `plobi/models.json`（裁定 166 决定一）。

        原来这一句是 ``profile_dir / "plobi" / "models.json"``：每次 spawn 都往那个分身家
        落一份整表复印件——现核 **23 份、去重后内容只有 1 份**，而顶层那一份反倒不存在，
        于是「改一次模型要动 23 个文件」，用户那句「我在设置里配一次大家都能用」就是冲着它说的。
        名字仍叫 ``_write_profile_models``、签名不变：调用方（``spawn`` 与 ADR-0011 那两道断言）
        拿到的还是「这次生效用的那张表」，只是那张表现在只有一份。
        """
        from plobi.routing import ModelRouter
        from plobi.routing.models import shared_config_path

        target = shared_config_path()
        router = self.router()  # 默认 + 全部注册覆盖（名册行覆盖仍然叠在最上层）
        router.save(target)
        return target

    def _profile_routing_problems(self, models_path: Path) -> list[str]:
        from plobi.routing import ModelRouter

        router = ModelRouter.load(models_path)
        return router.violations()


# ---------------------------------------------------------------------------
# 分身的 profile 名能不能在这台机器上落地（R-071 保留名撞车）
# ---------------------------------------------------------------------------


def agent_id_blocker(entry: AgentEntry) -> str:
    """这条记录的 profile 家**永远建不出来**时，返回一句能行动的话（没问题返回空串）。

    判据只有一份：``plobi_cli.agent_identity`` 的 profile 名校验。这里加的只有「改什么」——
    项目分身叫 ``Plobi`` 时小写化就是保留名 ``plobi``（和 Plobi 自己的安装撞），
    以前用户只看到一句 "Profile name 'plobi' is reserved"，不知道要改哪一格，
    于是那个分身永远问不到（R-071 实测第二条）。
    """
    from plobi_cli.agent_identity import validate_profile_name

    # 2026-11-15：这里原来有一格按第三值早退（「数据条目本来就没有家，
    # 不该报建不出自己的家」）。第三值删掉之后，那种形状由下面这条派生判据自己说清：
    # 派生不出 slug 的行，报的正是「派生不出可用的运行时名字」——那本来就是它该看到的话。

    # 2026-11-16（i18n 定名刀）：身份名仍然只有一个来源，但那个来源现在就是
    # ``name`` 本身加职级前缀——不再有「派生表」「推荐一个能登记的名字」这条退路。
    # 不合格只有三种修法：换英文名、换职级、补名字，由 ``explain_agent_id`` 直说。
    canon = agent_id_for(entry.name, entry.role)
    if canon:
        try:
            validate_profile_name(canon)
        except ValueError as exc:
            reason = str(exc)
        else:
            return ""
    else:
        reason = explain_agent_id(entry.name, entry.role) or "派生不出可用的运行时名字"
    return (
        f"智能体「{entry.display_name or entry.name}」起不来：它的运行时名字"
        f" ``{canon}`` 不能用（{reason}）。改个英文名再登记一次就能问到它了。"
    )


# ---------------------------------------------------------------------------
# 「这一条现在问得到吗」——名册与 Agent 之间那枚嘴共用的唯一判据（R-072）
# ---------------------------------------------------------------------------

#: 只有项目分身接受当面提问。日程首席有它自己的沟通路（``say`` / ``ask``，裁定 183），
#: default profile 是提问的那一个。判据看的是**角色**不是名字——``agenda`` 不是
#: 因为叫 ``agenda`` 被排除，任何非项目角色都同样走不到这条路上（裁定 69：
#: 日程秘书与其他首席地位平等，两边都不给它开后门、也不给它挂特殊牌子）。
ASKABLE_ROLE = "principal"


def has_agent_identity(entry: AgentEntry) -> bool:
    """裁定 192：**身份就是名册这一行本身**——判据是这一行有没有角色路由，不再是盘上有没有一个家。

    ``CONDUCTOR`` / ``PRINCIPAL`` 两个角色都有路由，就是能对话的对象；没有路由的行
    （operator 手编出来的怪角色）不在这一把尺里。2026-11-15 之后这张表只有这两格，
    所以「没有身份」不再靠一个角色名去表示，而是「派生不出可路由的 slug」那一条。
    ``registered`` 那一格章也要盖上——Mind 投影进来的
    占位行（``registered=False``）不是手下，否则「一个能问的人都没有」那种关门判据会失效。

    这一格取代原来那三条"探目录"的判据：`profiles/<name>` 在裁 178 乙案里本来就要消失，
    把"有没有身份"绑在它上面，等于让一次数据搬家把整条左栏打瘫（10-23 11:36 真发生过一次）。
    """
    from plobi.routing.models import DEFAULT_ROUTES

    return bool(entry.registered) and entry.role in DEFAULT_ROUTES


def agent_askability(entry: AgentEntry) -> "tuple[bool, str]":
    """指挥现在能不能用 ``ask`` 问到这一条；问不到就给一句原因。

    只看结构性事实，不看任何一句文本：归档 / 这一行有没有角色路由
    （:func:`has_agent_identity`，裁 192：身份就是名册这一行，不看盘）/ profile 名建不建得出来
    （:func:`agent_id_blocker`）。名单与工具**必须读同一份判据**
    ——以前名单那条路报「有这个人」而那枚嘴报「问不到」，
    两边各判一次，秘书就只能靠试（R-072）。

    **不再探盘**：`profiles/<name>` 在裁 178 乙案里本来就要消失，把"问得到"绑在目录存在上，
    会让一次数据搬家把指挥的名单清空（10-23 11:36 发生过）。
    """
    if entry.archived:
        return False, "这一条已经归档，问不到它。"
    if entry.role != ASKABLE_ROLE:
        return False, (
            f"这一条的角色是 ``{entry.role}``，不是首席（``{ASKABLE_ROLE}``），不归那枚嘴问。"
        )
    if not has_agent_identity(entry):
        return False, f"这一条的角色是 ``{entry.role}``，名册上还没盖章、没有路由，问不到。"
    blocker = agent_id_blocker(entry)
    if blocker:
        return False, blocker
    return True, ""


def is_askable_agent(entry: AgentEntry) -> bool:
    """:func:`agent_askability` 的布尔口径（只要「能不能」，不要原因）。"""
    return agent_askability(entry)[0]


def agent_navigability(entry: AgentEntry) -> "tuple[bool, str]":
    """桌面左栏这一行能不能点进聊天页；点不了就给一句原因。

    和 :func:`agent_askability` 是**两件事**，别混：askability 判的是 Agent 之间
    那枚嘴（裁定 183 之后是 ``ask``，内壳 ``agent_ask``）问不问得到；
    navigability 判的是「点了之后桌面能不能真的拉起一个后端来对话」——
    也就是 spawn 不会失败。这正是裁定 146②(b) 那句「不许列在那儿点不动」的
    可执行形状。三条否决，全是结构性事实：

    1. 这一行**没有角色路由**（:func:`has_agent_identity`，裁 192）——没有路由的行
       没有运行时可连，点进去只会是一张空壳。有身份的课程行
       （``role: principal`` + ``category: courses``，裁定 143②）有路由，照样可点；
    2. ``agent_id_blocker`` 非空——保留名（名册里那条 ``Plobi`` 行的
       ``l2-plobi``，小写化撞上安装本身）这类永远建不出家的形状，点了就是一次
       必然失败的 spawn。

    **原来还有第 3 条「家在不在盘上」，10-23 已删**：那条把"能不能点"绑在
    ``profiles/<name>`` 存在上，而裁 178 乙案的终态就是这个目录不存在——
    11:36 一次整屋搬家因此把 24 行左栏全部打成点不动（事故，已回滚）。
    """
    if entry.archived:
        return False, "这一条已经归档。"
    if not has_agent_identity(entry):
        return False, "这一条还没有自己的运行时（名册名派生不出可路由的身份）——点进去也只会是一张空壳。"
    blocker = agent_id_blocker(entry)
    if blocker:
        return False, blocker
    return True, ""


def _normalized_project_name(entry: AgentEntry) -> str:
    """这一条主张的「项目名」归一形：``display_name`` 优先，空时回退注册键。"""
    return (entry.display_name or entry.name or "").strip().casefold()


def registration_blocker(registry: AgentRegistry, entry: AgentEntry) -> str:
    """这一条**不该进名册**时，说清它撞了哪一条、该改什么（没问题返回空串）。

    用户 2026-10-06 的要求：重名在**创建那一刻**就禁止，而不是等 ``upsert`` 兜。
    判据只有这一份，创建门（``POST /api/agents``）调它，桌面弹窗不另算一套——它只
    负责把这里的话显示出来。:meth:`AgentRegistry.upsert` 里那条大小写闸门留着，
    是给 CLI / Mind 播种机兜底的，两处共用 :func:`_case_twin_message` 同一句措辞。

    存量那对 ``Nymo``/``nymo`` 不在射程内：本函数只拦**新增**。改已有条目（键相同、
    名字也还是它自己的）照样放行——真实数据只读，不替用户合并也不替他删。
    """
    held = registry.get(entry.name)
    creating = held is None

    if creating:
        twin = registry.find_case_twin(entry.name)
        if twin:
            return _case_twin_message(entry.name, twin, entry.agent_id)

    subtree = (entry.mind_subtree or "").strip()
    if subtree:
        owner = registry.find_mind_subtree_owner(subtree, exclude=entry.name)
        if owner:
            return (
                f"Mind 那棵树（``{subtree}``）已经挂在智能体「{owner}」名下——同一个项目不登记"
                f"第二条：要推进它就是去编辑「{owner}」，真另起一个项目请换一个项目名。"
            )

    incoming = _normalized_project_name(entry)
    if creating:
        for other in registry.live_entries():
            if other.name == entry.name or not incoming:
                continue
            if incoming == _normalized_project_name(other):
                return (
                    f"名册里已经有一条叫「{other.display_name or other.name}」的智能体"
                    f"（注册键 ``{other.name}``）——重名不许再建第二条：要改它就是编辑那一条，"
                    f"想真的另起炉灶请换一个项目名。"
                )
        return ""

    # 命中已有键、但这条槽位属于另一个项目名：那是「顶替」，不是「编辑」。
    held_name = _normalized_project_name(held)
    if incoming and held_name and incoming != held_name:
        return (
            f"注册键「{entry.name}」已经是智能体「{held.display_name or held.name}」——"
            f"新建请换一个名字；要改那一条，请带着它自己的名字来编辑它。"
        )
    return ""


# 什么算「共享凭据」：家目录 `.env` 里这些后缀的项。名单按后缀而不按具体 provider，
# 是为了不再造一份 provider 真源（那是裁定 81 刚清掉的东西）。
SHARED_SECRET_SUFFIXES = ("_API_KEY", "_KEY", "_TOKEN", "_SECRET")


def home_shared_secrets() -> dict[str, str]:
    """家目录 ``.env`` 里的共享凭据 —— 一分身一份拷贝的话，真源就这一处。

    调用方随后把子进程的 ``PLOBI_HOME`` 指向 profile 家，届时子进程读到的 ``.env``
    是那个家自己的文件；裁定 42 §42.2 明令那里不留第二份密钥，可早先建的家确实
    留过（实测 11 个分身的家是同一把旧 key 的拷贝）。所以共享的那几把**在这里**
    读出来、注进去，而不是指望分身自己去继承。
    """
    try:
        from plobi_cli.config import credential_env_path, load_env

        entries = load_env(credential_env_path()) or {}
    except Exception:
        return {}
    return {
        str(name): str(value)
        for name, value in entries.items()
        if value and str(name).upper().endswith(SHARED_SECRET_SUFFIXES)
    }


def apply_secret_overrides(env: "dict[str, str]", entry: AgentEntry) -> None:
    """把这条记录声明的密钥覆盖注进一份子进程环境（就地改，不落盘）。

    裁定 42 §42.2 第 6 项允许按项目不同的三样里，密钥这一样以前靠整份拷根
    ``.env`` 实现（实测 13 个分身一把自己的密钥都没有）。分身不再拷家之后，共享的
    那部分密钥仍由继承来的进程环境提供，只有这里声明的几条是**这个项目的覆盖**；
    写进 profile 的 ``.env`` / ``config.yaml`` 等于又造出一份复印件，故禁止。

    顺序（本刀定的唯一顺序）：**家目录的共享凭据 < 这条记录声明的覆盖**，
    两者都进子进程环境并登记进 ``PLOBI_INJECTED_SECRETS``——那份登记让它们在
    子进程里赢过它自己家里的 ``.env`` 旧拷贝（:func:`plobi_cli.config
    .get_env_value_prefer_dotenv`）。不登记就会出这种局面：秘书自己认证得过，
    它问出去的每一句都 ``HTTP 401``，而盘上没有任何一行说明用的是两把不同的 key。
    """
    merged = dict(home_shared_secrets())
    merged.update(
        {
            str(key): str(value)
            for key, value in (entry.secret_overrides or {}).items()
            if key and value
        }
    )
    if not merged:
        return

    from plobi_cli.config import INJECTED_SECRETS_ENV

    for name, value in merged.items():
        env[name] = value
    already = {n.strip() for n in (env.get(INJECTED_SECRETS_ENV) or "").split(",") if n.strip()}
    env[INJECTED_SECRETS_ENV] = ",".join(sorted(already | set(merged)))


# ---------------------------------------------------------------------------
# 可解析闸门：这个 provider 名字底座认不认
# ---------------------------------------------------------------------------


def provider_is_resolvable(provider: str) -> bool:
    """问底座那个唯一权威：``provider`` 这个名字运行时解析得出来吗？

    权威 = :func:`plobi_cli.auth.resolve_provider`（``plobi_cli/auth.py:1625``）——
    也就是桌面上那条「Unknown provider '<x>'. Check 'plobi model' …」红条的出处
    （``plobi_cli/auth.py:1704``，抛 ``AuthError(code="invalid_provider")``）。
    只有它能判，因为它一个函数里做完了别名归一（``glm`` → ``zai``、
    ``moonshot`` → ``kimi-coding``）、插件 provider 发现（``PROVIDER_REGISTRY`` 在
    ``plobi_cli/auth.py:447`` 起被 ``plugins/model-providers/`` 扩展）以及 ``custom``
    / ``openrouter`` 特例。本层**不抄一份 provider 名单**（那是第二真源，插件装掉
    一个 provider 我们就判错），也只问不判。

    拿不到权威时按**能写**处理（fail-open）：import 不了 plobi_cli（本层刻意不在
    模块级依赖它，见 :meth:`AgentRegistry._ensure_shared_layer` 的惰性 import 与 51ff7f0
    的教训）不等于权威说了"不行"；一道闸门不许把注册/派生流程弄失败。
    """
    name = (provider or "").strip()
    if not name:
        return True
    try:
        from plobi_cli.auth import resolve_provider
    except Exception as exc:  # pragma: no cover — 环境缺底座时不拦
        logger.debug(
            "plobi: provider resolver unavailable (%s); model write allowed", exc
        )
        return True
    try:
        resolve_provider(name)
    except Exception as exc:
        code = getattr(exc, "code", None)
        if code == "invalid_provider":
            return False
        # 解析器自己出错（读配置炸了等）≠ 这个名字不可解析。别拿它当否决票。
        logger.debug(
            "plobi: provider resolver errored for %r (%s); model write allowed",
            name,
            exc,
        )
        return True
    return True


# ---------------------------------------------------------------------------
# 名册行的读时配置覆盖（裁 42.2 允许的那三项里，落在这层的有两项）
# ---------------------------------------------------------------------------


def entry_for_profile(profile_name: str) -> Optional[AgentEntry]:
    """按**已落地的家目录名**反查名册那一行；查不到给 None。

    反查而不是正查是必须的：配置读侧只知道活跃家是哪个目录（``profiles/<name>``），
    而 ``AgentEntry.agent_id`` 是归一小写过的（见那个属性自己的说明），所以这里
    也按 casefold 比。归档行不算——它的家已经不在 ``profiles/`` 下了。
    """
    found = _registry_and_entry_for_profile(profile_name)
    return found[1] if found is not None else None


def identity_name_in_entries(entries, key: str | None) -> str:
    """在**手里这一批名册行**里认出「这个写法是谁」；认不出回空串。

    与 :func:`identity_name_for_key` 同一套判据（名册 name、它的小写、旧家名、
    ``souls/`` 里那个身份文件名、记忆那颗 slug），区别只在**不重新读盘**：调用方
    手里常常已经有一份 registry 实例（``plobi/console`` 的请求面就是——它自己维护
    「文件变了才重读」的缓存，这里再 parse 一遍 yaml 等于把每次请求的钱翻倍）。

    判据只有一条：认得出就回那一行的 ``name``，认不出就回空串——空串的含义是
    「没带身份」或「名册里真没这一行」，**不是**「这是指挥」。谁把它当指挥用，
    谁就得在调用点上明说（console 那一跳的注释就写了这件事）。
    """
    raw = (key or "").strip()
    if not raw:
        return ""
    try:
        from tools.memory_tool import resolve_agent_slug
    except Exception:  # noqa: BLE001 - 记忆那条腿不可用就少一种写法
        resolve_agent_slug = None
    for entry in entries:
        if getattr(entry, "archived", False):
            continue
        candidates = {entry.name, entry.name.lower()}
        value = str(getattr(entry, "agent_id", "") or "").strip()
        if value:
            candidates.add(value)
            candidates.add(value.lower())
        try:
            candidates.add(shared_soul_path_for(entry.name).stem)
        except Exception:  # noqa: BLE001 - 算不出文件名就少一种写法
            pass
        if resolve_agent_slug is not None:
            try:
                candidates.add(resolve_agent_slug(entry.name))
            except Exception:  # noqa: BLE001
                pass
        if raw in candidates:
            return entry.name
    return ""


def agent_id_for_scope(scope: str | None, *, entries=None) -> Optional[str]:
    """作用域／身份 → 总账的行级键 ``sessions.agent_id``。三个返回值三种意思。

    * ``None`` —— **不圈行**：作用域是 ``all``（跨 Agent 的全局面），或名册里认不出这写法。
    * ``''``   —— **指挥那一格**。裁定 180 把秘书的归属键定成空串；名册里指挥那一行
      （``role=conductor``，这台它的 slug 恰好叫 ``default``）**不是**另一个键，
      它是同一格的另一种写法。**没带作用域也是这一格**——与 SINGLE-GATEWAY §3.4
      「空 = 进程默认身份（指挥）」同形，桌面刻意不维护第二种"没说"的状态。
    * 其余     —— 名册那一行的 ``name``（首席的行级键）。

    为什么单独立一只口：2026-11-05 那次「我和总秘书的对话又消失了」是两个错叠在
    一起——① 读面把解析结果 ``or None``，于是指挥与"全局"成了同一件事；② 名册进了
    指挥行之后 ``default`` 被翻成 ``secretary``，圈出来 0 行（真库现读：不圈 193 行、
    按 ``secretary`` 圈 0 行、按空串圈才是秘书那一格）。**指挥不代表全局**，所以这件事
    要在一只口里判一次，不许每个读面各自猜。
    """
    raw = (scope or "").strip()
    if not raw:
        return ""
    if raw.casefold() == "all":
        return None
    pool = list(entries) if entries is not None else list(load_registry().entries())
    name = identity_name_in_entries(pool, raw)
    if not name:
        # 认不出：不圈。存在性另有 `_scope_name_for_read` 那道 404，这里不重复判。
        return None
    entry = next((e for e in pool if e.name == name), None)
    if entry is not None and getattr(entry, "role", "") == CONDUCTOR_ROLE:
        return ""
    return name


def _registry_and_entry_for_profile(profile_name: str):
    """同 :func:`entry_for_profile`，但把那份注册表一起带回来（省一次读盘）。"""
    want = (profile_name or "").strip().casefold()
    if not want:
        return None
    try:
        registry = AgentRegistry.load()
    except Exception:
        return None
    entry = _entry_for_profile_in(registry.entries(), want)
    return (registry, entry) if entry is not None else None


def _entry_for_profile_in(entries: list[AgentEntry], want: str) -> Optional[AgentEntry]:
    """作用域值 → 名册那一行；**指代不唯一就给 None**（2026-11-05）。

    11-05 之前这里是"谁先撞上就返回谁"：``profile_name`` 是本行派生的 slug、
    ``name`` 是身份键，两个口径混在同一个 casefold 空间里比较，一旦两行撞车
    （``Nymo`` / ``nymo`` 这种存量对，或某行的 slug 恰好等于另一行的 name），
    返回哪一行取决于名册里的行序——那不是身份，那是抽签。

    现在的判据：先按 ``profile_name``（slug）找，**只认唯一命中**；slug 一个都
    不中再按 ``name`` 找，同样只认唯一命中。两轮都撞车 ⇒ None。调用方拿 None
    的表现与"名册里没有这一行"完全一致（404 / 不进桶），宁可说不认识，也不
    把会话挂到别人的家里去。
    """
    alive = [e for e in entries if not e.archived]

    # 两侧都要 casefold（11-11 修）：只折名册那一侧时，``Ⅱ`` 这类字符会把它自己折成
    # ``ii`` 而查询串原样不动，于是「按 name 查」对这类名字永远不命中——课表那几行
    # 正是这种名字（``大学物理（甲）Ⅱ``）。这一格是身份查找，折一半等于没折。
    probe = (want or "").strip().casefold()
    by_slug = [e for e in alive if (e.agent_id or "").casefold() == probe]
    if len(by_slug) == 1:
        return by_slug[0]
    if len(by_slug) > 1:
        return None
    # C 刀：``PLOBI_AGENT_ID`` 带的是**名册 name**（裁定 180 的身份），不一定是
    # profile 名——一行可以 ``name: Stithy`` 而 ``profile: l2-stithy``。老形状
    # （家在 profiles/ 下）走上面那段；新形状（共享层 + AGENT_ID）走这段。
    by_name = [e for e in alive if e.name.casefold() == probe]
    if len(by_name) == 1:
        return by_name[0]
    return None


def project_cwd_for_profile(profile_name: str) -> Optional[str]:
    """这个家的 ``terminal.cwd``＝名册那一行的主文件夹；**目录不存在就不给**。

    以前这一样是 ``apply_principal_cwd`` 往分身家 ``config.yaml`` 写一节实现的，
    于是每建一个项目分身就多一份复印件。真源本来就是名册那一行的 ``project_path``
    （R-013 的文件夹绑定），读时算即可，不需要那份文件。
    宁可不给 cwd，也不把一个假路径塞进会话的工作目录——那是 ``apply_principal_cwd``
    当年就写死的判据（「NEVER fabricate a cwd」）。
    """
    entry = entry_for_profile(profile_name)
    if entry is None:
        return None
    return _resolvable_project_cwd(entry)


def _resolvable_project_cwd(entry: AgentEntry) -> Optional[str]:
    raw = str(entry.project_path or "").strip()
    if not raw:
        return None
    # 挂载文件夹没有「本机 cwd」可言：进程要在自己的机器上起，远端目录只能作为
    # 工具层里的路径（``win01://D:/Courses`` 由文件工具按挂载路由过去）。这里回
    # None 是**正确语义**，不是配置坏了——别把它当成绑定失效的判据。
    if DEVICE_PATH_RE.match(raw):
        return None
    try:
        resolved = Path(raw).expanduser().absolute()
    except (OSError, RuntimeError):
        return None
    return str(resolved) if resolved.is_dir() else None


def profile_config_overlay(profile_name: str) -> dict:
    """这个家的**名册行读时配置覆盖**，形状＝``config.yaml`` 里那两节。

    被 :func:`plobi_cli.config.agent_config_overlay` 调用（那条链是
    「名册行覆盖 → 顶层 → 出厂默认」，ADR-0013 ``config.yaml`` 那一行的目标形状）。
    两项覆盖以前各有一份落盘实现（``_write_profile_config`` 写 ``model:``、
    ``apply_principal_cwd`` 写 ``terminal.cwd:``），两扇落盘的门在本刀一起关掉，
    判据与 :func:`apply_secret_overrides` 同一句：**就地叠，不落盘成第二份**。

    模型那一项的两道闸原样从 ``_write_profile_config`` 搬过来，一条不放宽：
    ① 只有那一行**真的声明了** ``provider``/``model`` 才给（省略 = 没有覆盖；不许把
       :data:`DEFAULT_ROUTES` 那套硬编码当成这个分身自己的选择盖下去）；
    ② 名字底座解析不出来（:func:`provider_is_resolvable`）时**整节都不给**——给一个
       解析不出来的 provider = 这个分身一启动就一条 ``Unknown provider`` 红条。

    ⚠️ 裁定 172 那句「覆盖必须按 **Agent 身份**解析，不许折进共享 role 路由」在这里是硬约束，
    所以这一格拿 :meth:`AgentRegistry.route_for`——那一行自己的 ``provider``/``model`` 盖在
    它那一类的路由之上，**绝不写回** ``routes[role]``（现核未归档 24 行里 ``principal`` 占 23 行，
    折进类表就等于给 Aura 单选一次、22 个一起变）。
    """
    found = _registry_and_entry_for_profile(profile_name)
    if found is None:
        return {}
    registry, entry = found
    overlay: dict = {}
    if entry.has_model_override:
        try:
            route = registry.route_for(entry)
            provider = (route.provider or "").strip()
            model = route.model or ""
        except Exception:
            provider = ""
            model = ""
        if provider:
            if not provider_is_resolvable(provider):
                # 那句点名的 warning 是从 ``_write_profile_config`` 原样搬来的：闸还是那道闸，
                # 但"为什么这个分身没吃到你给它选的模型"必须说得出名字，不能静默留空。
                from plobi_cli.models import provider_name_for_message

                # 念给用户听的那个名字仍是**软件名**：配置里残留的 `bezel` 是传输名，
                # 不进这句 warning。
                shown_provider = provider_name_for_message(provider) or "<internal id>"
                logger.warning(
                    "plobi: model override NOT applied for %r — the runtime provider "
                    "resolver does not know provider %r (model %r), and applying it would "
                    "make this 分身 fail with \"Unknown provider '%s'\" on every start. "
                    "Skipping keeps it on the model the shared config declares. Run "
                    "'plobi model' for the list of resolvable providers or 'plobi doctor' "
                    "to diagnose.",
                    entry.name,
                    provider,
                    model,
                    shown_provider,
                )
            else:
                section = {
                    k: v for k, v in (("provider", provider), ("default", model)) if v
                }
                if section:
                    overlay["model"] = section
    cwd = _resolvable_project_cwd(entry)
    if cwd:
        overlay["terminal"] = {"cwd": cwd}
    # C 刀：三份 per-agent 黑名单也走 overlay（裁定 42 §42.2 的"可选覆盖"延伸到
    # 减法侧）。消费点是 ``plobi_cli/tools_config.py`` 与 ``agent/skill_utils.py``
    # 里既有的 ``agent.disabled_toolsets`` / ``disabled_skills`` /
    # ``disabled_mcp_servers``——不新开读取路径。**并集**在 config.py 那一侧做
    # （overlay 不知道顶层当时有什么，替换会吃掉用户自己的选择）。
    disabled: dict = {}
    if entry.disabled_toolsets:
        disabled["disabled_toolsets"] = [str(n) for n in entry.disabled_toolsets]
    if entry.disabled_skills:
        disabled["disabled_skills"] = [str(n) for n in entry.disabled_skills]
    if entry.disabled_mcp_servers:
        disabled["disabled_mcp_servers"] = [str(n) for n in entry.disabled_mcp_servers]
    if disabled:
        overlay["agent"] = disabled
    return overlay


def _active_agent_profile_name() -> str:
    """当前进程正在替哪个 Agent 干活；不是分身会话 → ''。

    身份通道（2026-10-24 C 刀起，裁定 180 的行级身份）：

    1. **``PLOBI_AGENT_ID`` 优先**——B 刀（WP-REGISTRY-NO-HOME）之后首席分身
       不带 ``-p`` 起来，``PLOBI_HOME`` 是**共享层 root**，家那条判据对它永远
       为假 ⇒ per-agent 的模型 / cwd / 工具集黑名单整条链失效（连
       ``agent_config_overlay`` 开头那道「共享根即空」的门都过不去）。
       名册 name 才是裁定 180 说的身份，它由
       :func:`plobi.agents.registry` 的调用方（``build_child_command``）注入。
    2. 回退到家：``PLOBI_HOME`` 在 ``profiles/`` 底下 = 老形状的分身会话
       （装机链上还有这种进程，回退保证它们逐字不变）。
    3. 都不是 ⇒ ''（指挥 / flat，没有 per-agent 偏好可言）。
    """
    agent_id = (os.environ.get("PLOBI_AGENT_ID") or "").strip()
    if agent_id:
        return agent_id
    # 桌面 / api-server 会话的进程 env 没有 PLOBI_AGENT_ID（那是 spawn 出去的子会话
    # 才有的）；会话级身份由前端开 Agent 会话时经 api_server 写入
    # ``gateway/session_context`` 的 ``PLOBI_AGENT_ID`` ContextVar 透传到这里。
    # 有它才谈得上 per-agent 黑名单 / 模型 / cwd 覆盖（P1 审计：桌面正路此前全落空）。
    try:
        from gateway.session_context import get_session_env

        agent_id = get_session_env("PLOBI_AGENT_ID")
    except Exception:
        agent_id = ""
    agent_id = (agent_id or "").strip()
    if agent_id:
        return agent_id
    try:
        from plobi_constants import get_plobi_home

        home = get_plobi_home()
    except Exception:
        return ""
    if home.parent.name != "profiles":
        return ""
    return home.name


def active_agent_name() -> str:
    """当前进程正在替哪个 Agent 干活（**名册 name**）；不是分身会话 → ``''``。

    给「问能力集」那一层用（:mod:`plobi.agents.capabilities`）——它要报的是
    「**这个** Agent 现在能调什么」，身份只从这一处取（裁 180：名册 name 才是身份）。
    """
    return _active_agent_profile_name()


def agent_disabled_sets(profile_name: str = "") -> dict:
    """这一个 Agent 的三份工具黑名单；不是分身 / 查无此行 → 全空。

    只读名册一行，**不碰** ``load_config``（本函数会被 config 消费链上的代码
    调用，而名册行覆盖是在 ``_load_config_impl`` 内部叠的——再进去就是递归）。
    名单存的是 skill / toolset / MCP 服务器名，消费方自行做大小写归一。
    """
    want = (profile_name or _active_agent_profile_name()).strip().casefold()
    if not want:
        return {"skills": set(), "toolsets": set(), "mcp_servers": set()}
    found = _registry_and_entry_for_profile(want)
    if found is None:
        return {"skills": set(), "toolsets": set(), "mcp_servers": set()}
    entry = found[1]
    return {
        "skills": {s.casefold() for s in entry.disabled_skills},
        "toolsets": {s.casefold() for s in entry.disabled_toolsets},
        "mcp_servers": {s.casefold() for s in entry.disabled_mcp_servers},
    }


def set_profile_model_override(profile_name: str, provider: str, model: str) -> str:
    """把这一个 Agent 的模型写成**名册那一行的覆盖**（不写任何分身家的配置文件）。

    桌面「给这个 Agent 单独选一个模型」那条腿以前是 ``set_plobi_home_override(那个家)``
    + ``save_config``（``plobi_cli/web_server.py:_write_profile_model``）——在那之前每个分身
    各有一份 ``config.yaml``，写它只改这一个分身。读链收成「名册行覆盖 → 顶层 → 出厂默认」
    之后，那套做法会把**这一个** Agent 的选择写进**那唯一一份**配置（全员一起变，还把
    merge 出来的默认值刷进用户的顶层文件），所以写入改道到名册这一行；生效值由
    :func:`profile_config_overlay` 读时叠，顺序正好是裁 166 决定二那句「覆盖只写名册行」。

    查不到名册行时抛 :class:`RegistryError`：那个家没有地方可以放"只属于它的覆盖"，
    而把它塞进顶层那一份 = 串味，比报错更糟。
    """
    found = _registry_and_entry_for_profile(profile_name)
    if found is None:
        raise RegistryError(
            f"profile {profile_name!r} 没有对应的名册行，无法只给它一个模型"
            "（配置只有一份，写顶层 = 所有 Agent 一起变）。请在 Agent 名册里操作这一条。"
        )
    registry, entry = found
    from dataclasses import replace

    registry.upsert(replace(entry, provider=provider or "", model=model or ""))
    registry.save()
    return entry.name


# ---------------------------------------------------------------------------
# WP-PROJECT-PORTFOLIO: ensure_mind_project_agents（名册按 Mind 项目树补齐）
# ---------------------------------------------------------------------------

# Hard-coded binding for the live workspace (no env lookup, no index scan).
# The Mind INDEX records ``cloud: D:\Cloud\Projects\Plobi``, but the *source*
# copy lives under ``D:/Projects/Plobi/Code`` (task: "Plobi 固定
# ``D:\Projects\Plobi\Code``"). Anything else gets the cloud path from the
# dossier profile's ``registry.cloud`` or, failing that, ``D:\Cloud\Projects\<name>``.
PLOBI_PROJECT_PATH = r"D:\Projects\Plobi\Code"
DEFAULT_CLOUD_PROJECTS_ROOT = r"D:\Cloud\Projects"


def _project_safe_id(raw: str) -> str:
    """Project dir name -> plobi profile-safe id (``[a-zA-Z0-9_-]+``).

    Falls back to a hex digest when the dir name is entirely punctuation, so
    the registry never carries an invalid identifier. The original raw name is
    preserved separately on the entry's ``description`` field.
    """
    import re

    cleaned = re.sub(r"[^A-Za-z0-9_-]+", "-", (raw or "").strip()).strip("-")
    if cleaned:
        return cleaned
    import hashlib

    digest = hashlib.sha1((raw or "").encode("utf-8")).hexdigest()[:12]
    return f"proj-{digest}"


def _read_plan_frontmatter(plan_path: Path) -> dict[str, str]:
    """Parse the YAML frontmatter block at the head of ``plan.md``.

    Returns an empty dict when the file is missing, unreadable, or has no
    frontmatter. Never raises — the project scanner treats unknown plans as
    in-progress and falls back to the default category.

    **迁移期兜底**：``plan.md`` 那一对 11-09 退役了（WP-DOSSIER-SHAPE），真源是档案本体
    （``dossier.json``）的 ``registry``。这一段只留给还没抽成结构化的老档案。
    """
    try:
        text = plan_path.read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError):
        return {}
    if not text.startswith("---"):
        return {}
    try:
        # yaml.safe_load tolerates a trailing document; we explicitly slice
        # the first fenced block to avoid mixing body prose into the dict.
        end = text.index("\n---", 3)
    except ValueError:
        return {}
    block = text[3:end].strip()
    if not block:
        return {}
    try:
        import yaml

        parsed = yaml.safe_load(block)
    except Exception:
        return {}
    if not isinstance(parsed, dict):
        return {}
    return {str(key): ("" if value is None else str(value)) for key, value in parsed.items()}


def _read_project_registry(entry_dir: Path) -> dict[str, str]:
    """一棵树的身份那几格（status／group／cloud…）。

    真源是**档案本体**（``dossier.json``）里的 ``registry``；``plan.md`` 那一对
    11-09 退役（WP-DOSSIER-SHAPE）。迁移期兜底：本体还不存在的老档案仍按它自己的
    frontmatter 读——抽完 md 就只剩本体这一条路。
    """
    from plobi.human.dossier_profile import profile_path, read_profile

    profile = read_profile(profile_path(entry_dir)).profile
    if profile is not None:
        return {str(key): str(value) for key, value in profile.registry.items()}
    return _read_plan_frontmatter(entry_dir / "plan.md")


def _project_is_skipped(front: dict[str, str]) -> bool:
    """True when the project's dossier profile marks it paused / done / archived.

    Looks at the ``registry.state`` field first (canonical), then falls
    back to a substring scan over the rendered body when frontmatter is
    absent or ambiguous.
    """
    status = (front.get("status") or front.get("state") or "").strip().lower()
    if status and status in PROJECT_SKIP_STATUS_MARKERS:
        return True
    return False


def _project_category(front: dict[str, str], default: str = "projects") -> str:
    """Map a project's INDEX ``group`` to an principal ``category``.

    Only ``group=research`` flips to ``research``; everything else stays in
    the default catch-all. Never invents a new grade — unknown groups fold
    into ``default`` rather than raising.
    """
    group = (front.get("group") or "").strip().lower()
    if group == "research":
        return "research"
    return default


def _resolve_project_path(name: str, front: dict[str, str]) -> str:
    r"""Pick the ``project_path`` for one project.

    Plobi is always ``D:\Projects\Plobi\Code`` (task rule). Other projects
    prefer the Cloud path already declared in the dossier profile
    (``registry.cloud``); if it is missing, fall back to ``D:\Cloud\Projects\<name>``. The
    ``registry.upsert`` auto-seed is bypassed because we pass ``project_path``
    explicitly below.
    """
    if name == "Plobi":
        return PLOBI_PROJECT_PATH
    cloud = (front.get("cloud") or "").strip()
    if cloud:
        return cloud
    return f"{DEFAULT_CLOUD_PROJECTS_ROOT}\\{name}"


# 播种机给每条**投影**（``registered=False``）填的占位描述。它只是「这行是谁写的」
# 的账面备注，**不是名册判据**：谁算手下只看 :attr:`AgentEntry.registered` 那一格
# （R-072 拆掉的就是「靠这句话长什么样猜手下」），能不能当面问只看
# :func:`agent_askability` 那四条结构性事实——两处都不读 ``description``。
#
# 这句桩话**唯一**的用途是渲染：分身那段身份里「这个项目在做的事」不能印机器写的
# 备注（实测会把 ``principal for Mind project Aura`` 当用途念出来）。所以「生成桩」
# 和「识别桩」共用下面这一份常量——识别只在 :func:`build_principal_identity_soul_block` 里
# 用，别拿它当任何判据。
PRINCIPAL_PLACEHOLDER_DESCRIPTION_PREFIX = "principal for Mind project "


def _is_placeholder_project_description(description: str) -> bool:
    """True when ``description`` is the seed stub, not a written project purpose.

    **只服务渲染**：这一句判断的是「这行文字是不是播种机自己写的备注」，所以它不进
    名册成员资格（:attr:`AgentEntry.registered`）、也不进可问性判据
    （:func:`agent_askability`）——那两处读的是盘上的事实，一个字都不看 ``description``
    （R-072；:mod:`tests.plobi.test_conductor_roster_source` 钉的就是这条边界）。

    Single source of truth: :data:`PRINCIPAL_PLACEHOLDER_DESCRIPTION_PREFIX` — the exact
    string :func:`ensure_mind_project_agents` writes (the `` (raw dir name: …)``
    variant still starts with it, so one prefix check covers both shapes).
    """
    return (description or "").strip().startswith(PRINCIPAL_PLACEHOLDER_DESCRIPTION_PREFIX)


def _mind_project_trees(root: Path) -> list[tuple[str, Path]]:
    """每棵项目树连同它所在的分类文件夹（``(逻辑相对路径, 目录)``）。

    树住在哪个文件夹由首席分类决定，见 :mod:`plobi.mind.project_tree`——所以扫描面是那
    五个分类文件夹，不是只有 ``projects/``。只扫一个会读不到搬了家的树（``research/SRTP``
    先前就在这轮扫描里隐形），而立项那条腿又照旧名册指针在 ``projects/`` 里凭空建了同名
    空树（2026-10-16 08:35），两边从此对不上。
    """
    from plobi.mind.paths import real_target
    from plobi.mind.project_tree import TREE_ROOT_RELATIVES

    trees: list[tuple[str, Path]] = []
    for relative in TREE_ROOT_RELATIVES:
        base = real_target(relative, root)
        try:
            children = sorted(base.iterdir(), key=lambda p: p.name)
        except OSError:
            continue
        trees.extend((relative, child) for child in children if child.is_dir())
    return trees


def ensure_mind_project_agents(
    registry: "AgentRegistry | None" = None,
    *,
    mind_root: Path | str | None = None,
) -> "tuple[AgentRegistry, list[str]]":
    """Seed every active Mind project into the principal registry.

    Walks the category folders (``_mind_project_trees``) one level deep. Skips
    the system-self project (``Mind``), any directory without a dossier profile
    (``dossier.json``; the legacy ``plan.md`` still counts during migration), and
    any profile whose ``registry.state`` matches the skip markers. The remaining
    projects become ``principal`` entries with ``category=projects`` (or ``research``
    only when the profile's ``registry.group`` says so). Returns ``(registry, seeded)``
    where ``seeded`` lists the *new* agent names registered on this call.

    Idempotent: re-running the function never duplicates rows. Existing rows
    keep their user-edited ``project_path`` / ``pace`` / ``description`` —
    only blank fields are filled in. ``spawn`` is attempted for each new row
    so the profile + models.json land; failures log and the registry row is
    still kept so the sidebar keeps showing the project.

    投影出来的每一条都盖 ``registered=False``（R-072）：Mind 里有这个项目不等于
    用户给它登记过分身，所以它进 ``mind_candidates`` 而不是 ``roster``。已有行的
    章一个都不改——那是用户的账面。
    """
    from plobi.mind.paths import resolve_root

    reg = registry if registry is not None else load_registry()
    root = resolve_root(mind_root)
    if root is None:
        return reg, []

    seeded: list[str] = []
    for relative, entry in _mind_project_trees(root):
        if entry.name == "Mind":
            continue
        profile_file = entry / "dossier.json"
        legacy_plan = entry / "plan.md"
        if not profile_file.is_file() and not legacy_plan.is_file():
            continue
        front = _read_project_registry(entry)
        if _project_is_skipped(front):
            continue
        safe_id = _project_safe_id(entry.name)
        description = f"{PRINCIPAL_PLACEHOLDER_DESCRIPTION_PREFIX}{entry.name}"
        if safe_id != entry.name:
            description += f" (raw dir name: {entry.name})"
        project_path = _resolve_project_path(entry.name, front)
        category = _project_category(front)

        # R-071: ``Nymo`` 与 ``nymo`` 落到盘上是同一个 profile 家，所以 Mind 这一侧
        # 的名字要先归到已有那条记录的键上，不许因为大小写差异再生出第二条同名分身。
        twin = reg.find_case_twin(safe_id)
        if twin:
            safe_id = twin

        existing = reg.get(safe_id)
        if existing is not None and not existing.archived:
            # Honor user edits: only fill blanks.
            from dataclasses import replace as _replace

            patched = existing
            if not patched.mind_subtree:
                patched = _replace(
                    patched,
                    mind_subtree=f"{relative}/{entry.name}",
                )
            if not patched.project_path and patched.category not in UNBOUND_CATEGORIES:
                patched = _replace(patched, project_path=project_path)
            # 占位句只补在**投影**那一类格子上（``registered=False``，就是这条播种机
            # 自己落下的行）。用户登记过的行留空就是留空：不许把我的样板话写进他的
            # 说明里——名册判据已经不看文本了，身份段也不再看文本，这句一旦写进去
            # 就成了会被当成「这个项目在做什么」念出来的东西。
            if not patched.description and not patched.registered:
                patched = _replace(patched, description=description)
            if patched.category == "butler" and category != "butler":
                patched = _replace(patched, category=category)
            if patched.role != "principal":
                patched = _replace(patched, role="principal")
            if patched is not existing:
                reg.upsert(patched)
            # WP-L2-DIET / 裁定 33.3: 已有未归档的项目 首席 也要减肥——不能只
            # 靠新 spawn 把清单清掉，旧 profile 留着 terminal 一样会偷开
            # shell。profile 不存在时静默跳过（注册表先行、profile 稍后
            # 落地的过渡期）。
            _diet_existing_principal(patched)
            continue

        entry_obj = AgentEntry(
            name=safe_id,
            role="principal",
            provider="",
            model="",
            mind_subtree=f"{relative}/{entry.name}",
            description=description,
            pace=None,
            category=category,
            project_path=project_path,
            archived=False,
            archived_at="",
            source_event_id="",
            # R-072：Mind 投影**不是登记**。这一格就是「谁把这条算成手下」的章：
            # 只有用户/产品在新建那一步盖 ``True``，播种机盖 ``False``。
            registered=False,
        )
        reg.upsert(entry_obj)
        seeded.append(safe_id)
        # Spawn best-effort; failure must NOT delete the registry row
        # (sidebar visibility is the point of the row even when the profile
        # cannot be materialised yet — task: "失败 logger.warning, 注册表行
        # 仍留下").
        spawn_result = None
        try:
            spawn_result = reg.spawn(safe_id)
        except RegistryError as exc:
            logger.warning("plobi: spawn failed for %s: %s", safe_id, exc)
        except Exception as exc:  # spawn may import plobi_cli (not in tests)
            logger.warning("plobi: spawn skipped for %s: %s", safe_id, exc)
        # WP-L2-DIET / 裁定 33.3 原本在这里把 terminal / computer_use / code_execution /
        # session_search / plobi-* 从该 profile config.yaml 剥掉。**B 刀起不再调用**：
        # 家不再被创建，它会去读一个不存在的目录。工具集策略的真源本来就在名册行 /
        # 共享层（不是家里那份出厂 config），收编它属于 C 刀——函数本体仍在
        # `apply_principal_diet`，测试也仍钉着它。
    if seeded:
        try:
            reg.save()
        except Exception as exc:
            logger.warning("plobi: registry save skipped: %s", exc)
    return reg, seeded


# WP-PROJECT-PORTFOLIO: plan.md frontmatter / 正文 markers that mean the
# project is no longer progressing. Matches the spelled forms in INDEX
# ("暂停" / "完成" / "废弃") and English common forms. Substring match so
# "已暂停 (TODO 复用)" still hits.
PROJECT_SKIP_STATUS_MARKERS: tuple[str, ...] = (
    "暂停",
    "完成",
    "废弃",
    "paused",
    "completed",
    "abandoned",
    "archived",
    "done",
)

CANCEL_MATCHING_SOURCES: tuple[str, ...] = ("timetable",)

PENDING_STATUSES: tuple[str, ...] = ("pending",)


# ── WP-SEC-VOCAB: read the agenda / decide a pending row (no collection) ────


# ---------------------------------------------------------------------------
# WP-BE-7: bezel 端点解析（quota 腿与 bezel profile 共用这一份）
# ---------------------------------------------------------------------------

BEZEL_DEFAULT_BASE = "http://127.0.0.1:8000/v1"

# The only list of env var *names* for this endpoint — the ``model-providers/bezel``
# profile and ``scripts/plobi/doctor.py`` import it instead of writing their own.
BEZEL_URL_ENV_VARS: tuple[str, ...] = (
    "PLOBI_BEZEL_URL",
    "PLOBI_QUOTA_BEZEL_URL",
)


def bezel_base_url() -> str:
    for env_var in BEZEL_URL_ENV_VARS:
        value = (os.environ.get(env_var) or "").strip()
        if value:
            return value.rstrip("/")
    return BEZEL_DEFAULT_BASE.rstrip("/")


# Single definition point for the local quota gateway's credential
# (WP-BEZEL-CRED-SOURCE / 裁定 81).  Order, and only order:
#   1. an explicit env var, in ``BEZEL_KEY_ENV_VARS`` precedence;
#   2. the gateway's own configured key (``providers/hub/config.yaml`` → ``server.api_key``);
#   3. the development default that ships with the gateway config.
# Anything that needs "which key do we send to bezel" calls :func:`bezel_api_key` —
# the agents layer, the ``model-providers/bezel`` profile (as the api-key
# resolver's declared fallback), ``scripts/plobi/doctor.py`` and
# ``plobi.quota.config``.  None of them re-implements this chain.
# 11-19: this list and the electron side's ``ENV_ORDER`` in
# ``apps/desktop/electron/bezel-key-reconcile.ts`` are **one** list written twice.
# They had drifted (Python read ``PLOBI_QUOTA_BEZEL_KEY``, electron read
# ``PLOBI_BEZEL_API_KEY``), so a user who set only one name got a silent fallback
# on the other side — "key is configured but the gateway says 401".  Merged onto
# ``PLOBI_BEZEL_API_KEY``; the old name is *gone*, not aliased (a compatibility
# entry would keep the split alive and hide the next drift).  The mirror is
# asserted in ``tests/plobi/test_hub_credential_source.py``.
BEZEL_KEY_ENV_VARS: tuple[str, ...] = (
    # 阶段 5：摘壳后的正式名。旧名保留在后，已装环境里写死的那份 key 继续生效。
    "PLOBI_PROVIDER_KEY",
    "BEZEL_API_KEY",
    "PLOBI_BEZEL_API_KEY",
)
BEZEL_DEV_DEFAULT_API_KEY = "sk-local-dev-key"
BEZEL_GATEWAY_CONFIG_PATH = Path(__file__).resolve().parents[2] / "providers" / "hub" / "config.yaml"

# ``api_key: ${BEZEL_KEY:-sk-local-dev-key}`` is a valid form in the gateway's own
# config (the gateway expands it at startup), so the reader expands it too —
# otherwise we would send the placeholder text verbatim.
_GATEWAY_KEY_PLACEHOLDER = re.compile(r"^\$\{([A-Z0-9_]+):-([^}]*)\}$")


def gateway_declared_api_key(config_path: Path | None = None) -> str:
    """Return the key the gateway is configured to accept, or ``""``.

    Reads only ``server.api_key`` from the gateway config with no YAML
    dependency (the same no-dep reading ``parse_bezel_port`` in ``doctor.py``
    does).  Missing file, missing key or unreadable file all mean "the gateway
    declares nothing" — the caller decides the fallback.
    """
    path = config_path or BEZEL_GATEWAY_CONFIG_PATH
    try:
        text = path.read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError):
        return ""

    in_server = False
    for raw in text.splitlines():
        line = raw.split("#", 1)[0].rstrip()
        if not line.strip():
            continue
        if re.match(r"^server:\s*$", line):
            in_server = True
            continue
        if in_server and re.match(r"^\S", line):
            in_server = False
        if in_server:
            match = re.match(r"^\s+api_key:\s*(.+?)\s*$", line)
            if match:
                value = match.group(1).strip("\"'")
                placeholder = _GATEWAY_KEY_PLACEHOLDER.match(value)
                if placeholder:
                    env_name, default = placeholder.group(1), placeholder.group(2)
                    return (os.environ.get(env_name) or "").strip() or default.strip()
                return value
    return ""


def bezel_credential_source() -> str:
    """Label of where :func:`bezel_api_key` would read its value from.

    Observability without the secret: callers log and report this, never the key.
    """
    for env_var in BEZEL_KEY_ENV_VARS:
        if (os.environ.get(env_var) or "").strip():
            return f"env:{env_var}"
    if gateway_declared_api_key():
        return "gateway config"
    return "development default"


def bezel_api_key() -> str:
    for env_var in BEZEL_KEY_ENV_VARS:
        value = (os.environ.get(env_var) or "").strip()
        if value:
            return value
    return gateway_declared_api_key() or BEZEL_DEV_DEFAULT_API_KEY


MASTER_TOOLSET_NAME = "plobi_core"

# WP-BE-9 / 裁定 12：指挥中收（可逆）。拿掉 terminal / 跑命令类 / 会话搜索；
# clarify 保留。改 platform_toolsets 列表即可加回，不删插件代码。
# 裁定 49 收回「收工具」：这张名单是**默认不给**，不是**不许有**——用户在产品里
# 勾上的名字活得过中收（``_explicit_toolset_optins`` → ``mid_narrow_toolset_names``
# 的 ``keep=``，见 8e01e9a / ddc4ff8），所以留在这里只会让每次开机多剥一层、
# 用户多勾一次，不会再抹掉他的选择。
# ``memory`` 按裁定 42 / 44 / 48（长期记忆挂在每个人身上）从禁单里拿出来：
# 上一笔 432a3414 的 SOUL 已经写明「该用 ``memory`` 记就记，不用等用户催」，
# 再把它留在禁单里就是 prompt 和 toolset 互相打脸。
CONDUCTOR_DROP_TOOLSETS = frozenset(
    {
        "terminal",
        "session_search",
        "code_execution",
        "computer_use",
    }
)


def _is_full_plobi_composite(name: str) -> bool:
    """True for platform composites like ``plobi-cli`` that embed terminal/search."""
    return name.startswith("plobi-")


# 中收默认名单（对齐 docs/plobi/profiles/master/config.yaml，略宽于「只剩一个」）。
# ``memory`` 既不在这里、也不在禁单里（裁定 49）：默认不铺给指挥，可 profile 一旦
# 携带它（含用户在产品里勾上），``mid_narrow_toolset_names`` 就当 extras 留着。
CONDUCTOR_MID_TOOLSETS: tuple[str, ...] = (
    "web",
    "file",
    "skills",
    "todo",
    "clarify",
    "delegation",
    "virtuoso",
    MASTER_TOOLSET_NAME,
)

# Colon fence — no HTML comments, no "secret" substring (html_comment_injection).
CONDUCTOR_SOUL_BEGIN = ":::PLOBI_CONDUCTOR_ASK_ROUTING:::"
CONDUCTOR_SOUL_END = ":::PLOBI_CONDUCTOR_ASK_END:::"
CONDUCTOR_SOUL_LEGACY_BEGIN = "<!-- PLOBI_CONDUCTOR_ROUTING -->"
CONDUCTOR_SOUL_LEGACY_END = "<!-- /PLOBI_CONDUCTOR_ROUTING -->"
# 首席 counterpart: same colon-fence style (no HTML comments — the threat scanner
# flags them, see the comment above). Rendered per agent by
# :func:`build_principal_identity_soul_block`, never shared between 分身.
PRINCIPAL_SOUL_BEGIN = ":::PLOBI_PRINCIPAL_IDENTITY:::"
PRINCIPAL_SOUL_END = ":::PLOBI_PRINCIPAL_IDENTITY_END:::"
# 上游出厂就塞在每个 profile ``SOUL.md`` 里的那段样板身份（512 B，无一句人设）。
# 两个品牌变体（``plobi_cli/default_soul.py:4`` 的 "the Plobi team" 与旧装机写下的
# "Nous Research"）句式同一个头，历史模板脚手架另起一行标题——只认**行头**，多写的
# 一个字都算用户自己的话（:func:`_soul_persona_text` 用它把样板剔掉）。
# 2026-12-06 口径注：``default_soul.py`` 与 ``prompt_builder.py`` 的实体位已统一为
# "created by Vareo"，上文 "the Plobi team" 为历史变体名，仅作文档留存；本处匹配只认
# 行头 :data:`_SOUL_BOILERPLATE_HEADS`，不依赖品牌尾串，故改名不影响剔除逻辑。
_SOUL_BOILERPLATE_HEADS = (
    "You are Plobi Agent",
    "# Plobi Agent Persona",
)
#: 指挥那份 SOUL 合同（两道围栏以内）的唯一真源 = 这个模板文件。改口令就在
#: 这儿改；它不是运行时打补丁——后端启动时 :func:`ensure_conductor_routing_soul`
#: 只把 ``SOUL.md`` 里**围栏以内**那一段整段换成它的内容，围栏以外用户自己写的
#: 人设一个字都不碰（同一个文件里也不许再有第二段指挥合同，见那道 strip）。
CONDUCTOR_SOUL_TEMPLATE_PATH = (
    Path(__file__).resolve().parents[2]
    / "plugins"
    / "plobi-core"
    / "conductor_soul_template.md"
)


def load_conductor_soul_template() -> str:
    r"""Parse :data:`CONDUCTOR_SOUL_TEMPLATE_PATH` — the one conductor secretary SOUL template.

    Same shape as :func:`load_conductor_profile_template`: the template file is the
    source, the runtime ``SOUL.md`` is what it lands into. Fail loud here —
    a template with a missing or reversed fence would make
    :func:`ensure_conductor_routing_soul` either strip user text or stack a
    second contract into the same file, and neither is recoverable from the
    secretary's side.
    """
    text = CONDUCTOR_SOUL_TEMPLATE_PATH.read_text(encoding="utf-8-sig").replace("\r\n", "\n").strip()
    if text.count(CONDUCTOR_SOUL_BEGIN) != 1 or text.count(CONDUCTOR_SOUL_END) != 1:
        raise RegistryError(
            f"{CONDUCTOR_SOUL_TEMPLATE_PATH}: 指挥 SOUL 模板必须有且只有一对围栏"
            f"（{CONDUCTOR_SOUL_BEGIN} / {CONDUCTOR_SOUL_END}）"
        )
    if text.index(CONDUCTOR_SOUL_BEGIN) > text.index(CONDUCTOR_SOUL_END):
        raise RegistryError(f"{CONDUCTOR_SOUL_TEMPLATE_PATH}: 指挥 SOUL 模板的两道围栏顺序反了")
    return text + "\n"


#: 载入一次，让读这个常量的那些测试与 :func:`ensure_conductor_routing_soul`
#: 落到盘上的那份字节完全一致。
CONDUCTOR_SOUL_BLOCK = load_conductor_soul_template()


def _conductor_soul_fence_pairs() -> tuple[tuple[str, str], ...]:
    """Current fence first, then the HTML comment pair that threat-scan blocked."""
    return (
        (CONDUCTOR_SOUL_BEGIN, CONDUCTOR_SOUL_END),
        (CONDUCTOR_SOUL_LEGACY_BEGIN, CONDUCTOR_SOUL_LEGACY_END),
    )


def _principal_soul_fence_pairs() -> tuple[tuple[str, str], ...]:
    """The principal identity fence (colon style, same reason as conductor's)."""
    return ((PRINCIPAL_SOUL_BEGIN, PRINCIPAL_SOUL_END),)


def _strip_soul_spans(text: str, pairs: tuple[tuple[str, str], ...]) -> str:
    """Remove every fenced span named in ``pairs`` (colon markers or comments)."""
    remaining = text
    changed = True
    while changed:
        changed = False
        for begin, end in pairs:
            if begin not in remaining or end not in remaining:
                continue
            start = remaining.index(begin)
            try:
                stop = remaining.index(end, start) + len(end)
            except ValueError:
                continue
            remaining = remaining[:start] + remaining[stop:]
            changed = True
            break
    return remaining


def _strip_conductor_soul_spans(text: str) -> str:
    """Remove every known conductor routing fence (old HTML or current colon markers)."""
    return _strip_soul_spans(text, _conductor_soul_fence_pairs())


def _strip_principal_soul_spans(text: str) -> str:
    """Remove every principal identity fence from ``text``."""
    return _strip_soul_spans(text, _principal_soul_fence_pairs())


def mid_narrow_toolset_names(names: list[str] | None, keep=()) -> list[str]:
    """Rewrite a toolset name list for conductor mid-narrow (reversible).

    ``keep`` is the same explicit user opt-in escape hatch as
    :func:`_filter_principal_toolsets` (both passes share the discriminator in
    :func:`_explicit_toolset_optins`): drop-set names in it survive the narrow,
    but only ``CONDUCTOR_DROP_TOOLSETS`` ones — a ``plobi-*`` composite is never an
    opt-in, because ``_save_platform_tools`` refuses to write platform default
    toolsets (see :func:`apply_conductor_mid_toolsets` for the baseline).
    """
    raw = [str(n) for n in (names or []) if str(n).strip()]
    keep_names = set(keep)
    if not raw or any(_is_full_plobi_composite(n) for n in raw) or any(
        n in CONDUCTOR_DROP_TOOLSETS for n in raw
    ):
        extras = [
            n
            for n in raw
            if not _is_full_plobi_composite(n)
            and n not in CONDUCTOR_DROP_TOOLSETS
            and n not in CONDUCTOR_MID_TOOLSETS
        ]
        # ``kept`` is only ever non-empty on this branch: an opt-in name is by
        # definition a drop-set name, which is what sent us here. The tail
        # ``extras + kept`` is a fixed point, so re-running stays unchanged.
        kept = [n for n in raw if n in keep_names and n in CONDUCTOR_DROP_TOOLSETS]
        return list(CONDUCTOR_MID_TOOLSETS) + extras + kept
    result = [n for n in raw if n not in CONDUCTOR_DROP_TOOLSETS]
    # ``virtuoso``（名手派发）和 ``clarify`` 同级：这是默认劳动力，不该被任何一档
    # 收窄顺手抹掉。11-25 把 ``delegate_virtuoso`` 从 ``delegation`` 拆成独立工具集
    # 之后，profile 里那行显式列表走的是「只做减法」这条分支，不补这一行 cli 面
    # 就没有 ``delegate_virtuoso``——SOUL 上写着「名手默认干」，工具面却拿不到，
    # 正是 prompt 与 toolset 互相打脸的老坑。
    for required in (MASTER_TOOLSET_NAME, "virtuoso", "clarify"):
        if required not in result:
            result.append(required)
    return result


def apply_conductor_mid_toolsets(config: dict) -> bool:
    """Mutate active-profile config: mid-narrow cli/gateway + top-level toolsets.

    Runs at every plugin load via :func:`ensure_north_star_toolset`, so it is
    the pass that actually reverted the 主秘书 / 日程 toggles. It now honours
    explicit user opt-ins exactly like :func:`apply_principal_diet` does —
    same discriminator (:func:`_explicit_toolset_optins`, reused as-is), so
    ``terminal`` switched on in ``plobi tools`` / the desktop Toolsets panel
    after a narrowing survives the next start instead of being silently
    stripped. The policy itself is unchanged: names the profile inherited in its
    top-level ``toolsets`` baseline are still narrowed everywhere.

    Baseline caveat, because this pass reads ``load_config()`` (merged with
    ``DEFAULT_CONFIG``) rather than the raw profile file like the diet does: a
    profile that never authored a top-level ``toolsets`` inherits
    ``DEFAULT_CONFIG``'s ``["plobi-cli"]`` composite. A composite enumerates
    nothing, so absence from it proves nothing and no opt-in can be attributed —
    in that case (empty or composite baseline) there is no trustworthy baseline
    and the pass narrows exactly as it did before, so the first-ever pass on a
    fresh install and on every ``plobi-cli`` profile is bit-for-bit today's
    behaviour. Once this pass has written a real top-level list, later toggles
    are recognised. Idempotent: nothing to change returns False without writing.
    """
    changed = False
    # Read the baseline BEFORE the top-level narrow below, otherwise the first
    # pass would mistake the very name it is about to remove for an opt-in.
    baseline = [str(n) for n in (config.get("toolsets") or []) if str(n).strip()]
    has_baseline = bool(baseline) and not any(
        _is_full_plobi_composite(n) for n in baseline
    )
    narrowed = mid_narrow_toolset_names(list(config.get("toolsets") or []))
    if list(config.get("toolsets") or []) != narrowed:
        config["toolsets"] = narrowed
        changed = True

    platforms = config.get("platform_toolsets")
    if not isinstance(platforms, dict):
        platforms = {}
        config["platform_toolsets"] = platforms
        changed = True
    for platform in ("cli", "gateway"):
        current = platforms.get(platform)
        as_list = list(current) if isinstance(current, list) else []
        keep = (
            _explicit_toolset_optins([str(n) for n in as_list], baseline)
            if has_baseline
            else ()
        )
        # Missing platform list falls back to plobi-cli at runtime — write mid.
        next_list = mid_narrow_toolset_names(as_list if as_list else ["plobi-cli"], keep=keep)
        if as_list != next_list:
            platforms[platform] = next_list
            changed = True
    return changed


# WP-L2-DIET / 裁定 33.3：项目 首席（不是 日程首席）必须没有 terminal /
# 跑命令 / 截屏 / 会话搜索，也不带 plobi-* 复合工具集。指挥的中收逻辑把
# ``plobi-cli`` / ``terminal`` / ``session_search`` 都视为污染源；这里
# 复用同一份口径，删掉得彻底——留 terminal 是把首席重新变回工人。
PRINCIPAL_DROP_TOOLSETS = frozenset(
    {
        "terminal",
        "computer_use",
        "code_execution",
        "session_search",
    }
)


def _filter_principal_toolsets(names, keep=()) -> list[str]:
    """Drop the diet list + every ``plobi-*`` composite from a name list.

    Preserves any other name (file / web / skills / todo / clarify / …) in
    the original order so config diffs stay minimal. Returns a new list.

    ``keep`` names an *explicit user opt-in* (see :func:`apply_principal_diet`):
    drop-set names in it survive, but only the diet-set ones — a ``plobi-*``
    composite is never an opt-in, because the product's toggle refuses to write
    platform default toolsets and 裁定 33.3 calls composites out separately.
    """
    keep_names = set(keep)
    return [
        n
        for n in names
        if not _is_full_plobi_composite(n)
        and (n not in PRINCIPAL_DROP_TOOLSETS or n in keep_names)
    ]


def _explicit_toolset_optins(platform_names, baseline_names) -> set:
    """Names the user opted into through the product's own toggle.

    Shared discriminator for BOTH narrowing passes — :func:`apply_principal_diet`
    and :func:`apply_conductor_mid_toolsets` — so there is only one rule about who
    wrote what. Their own output, and every policy pass that seeds a profile's
    ``config.yaml``, writes the top-level ``toolsets`` together with the platform
    lists (:func:`apply_conductor_mid_toolsets` does exactly that triple write, and a
    profile created with ``create_profile(clone_config=True)`` arrives holding
    all three from its clone source).
    So a drop-set name that shows up in ONE platform list while absent from the
    profile's top-level ``toolsets`` baseline cannot have come from any of those
    passes: the only writer with that shape is ``_save_platform_tools``
    (``plobi tools`` / the desktop Toolsets panel), which writes a single named
    platform and never the top level. Treat those as the user's explicit choice,
    so a re-run cannot silently revert it.

    ``baseline_names`` must be an *authored enumeration* — the caller decides
    what counts (the diet reads the raw profile file; the conductor pass refuses to use
    ``DEFAULT_CONFIG``'s composite fallback, which proves nothing).
    """
    return set(platform_names) - set(baseline_names)


def apply_principal_diet(profile_dir: Path | str | None) -> bool:
    """**清理工具**（2026-10-24 C 刀起，不再是真源）：strip terminal /
    computer_use / code_execution / session_search + every ``plobi-*``
    composite from a project principal profile's ``config.yaml``。

    ⚠️ 真源已搬进**名册行的 ``disabled_toolsets``**（:func:`diet_entry_toolsets`，
    读侧经 :func:`profile_config_overlay` 叠 ``agent.disabled_toolsets``）。本函数
    只剩一个用途：把**已经存在的 24 个分身家**里那份历史 config 剥干净——那些家
    终将被 quarantine 搬走，搬之前让它们别带着全套工具集的复印件。新行不要再调它。

    Touches both the top-level ``toolsets`` and the per-platform
    ``platform_toolsets`` (cli + gateway). Idempotent and reversible: a tool
    the user (re-)enabled **after** the diet ran is left alone, so the toggle
    in ``plobi tools`` / the desktop Toolsets panel actually sticks. See
    :func:`_explicit_toolset_optins` for how a later opt-in is recognised without
    keeping a second copy of the diet's removals — a name present in a
    platform list but missing from that profile's top-level ``toolsets``
    baseline was written by the toggle, not by a policy pass, so re-running
    the diet on an untouched profile strips exactly what it strips today.
    Editing ``toolsets`` at the top level is *not* how you add a tool back
    (the baseline is the profile's own worker bundle, and the diet polices
    it); use ``plobi tools``.

    Returns True if the file was rewritten, False if no changes were needed
    (or the profile directory has no readable config — silent no-op so the
    caller can fire-and-forget during ``ensure_mind_project_agents``).
    """
    import yaml

    if profile_dir is None:
        return False
    cfg_path = Path(profile_dir) / "config.yaml"
    if not cfg_path.is_file():
        return False
    try:
        cfg = yaml.safe_load(cfg_path.read_text(encoding="utf-8")) or {}
    except Exception:
        return False
    if not isinstance(cfg, dict):
        return False

    changed = False

    top = cfg.get("toolsets")
    # The baseline the toggle never writes: whatever this profile's top-level
    # toolsets declares *as authored* is what it inherited, so anything else
    # in a platform list can only be the user's explicit opt-in. Read it
    # BEFORE the strip below, otherwise the first pass would mistake the very
    # name it is about to remove for an opt-in and leave it in place.
    baseline = [str(n) for n in top] if isinstance(top, list) else []
    if isinstance(top, list):
        new_top = _filter_principal_toolsets(top)
        if new_top != top:
            cfg["toolsets"] = new_top
            changed = True

    platforms = cfg.get("platform_toolsets")
    if isinstance(platforms, dict):
        for platform in ("cli", "gateway"):
            listed = platforms.get(platform)
            if isinstance(listed, list):
                new_listed = _filter_principal_toolsets(
                    listed,
                    keep=_explicit_toolset_optins([str(n) for n in listed], baseline),
                )
                if new_listed != listed:
                    platforms[platform] = new_listed
                    changed = True

    if not changed:
        return False
    cfg_path.write_text(
        yaml.safe_dump(cfg, sort_keys=False, allow_unicode=True), encoding="utf-8"
    )
    return True


def shared_skills_root() -> Path:
    """The one skill root every principal 分身 reads (裁定 42 §42.2 共享层).

    Anchored to the **default** profile home, not to the active ``PLOBI_HOME``:
    ``spawn`` may itself run inside a profile, and a 分身 must not inherit
    another 分身's copy as the shared root.
    """
    from plobi_cli.agent_identity import get_profile_dir

    return get_profile_dir("default") / "skills"


def apply_shared_skills_root() -> bool:
    """Point the one ``config.yaml`` at :func:`shared_skills_root`（顶层那一份，只写一次）。

    裁定 42 §42.3 第 2 条：分身不再自带技能，可见性来自 ``skills.external_dirs``
    （``agent/skill_utils.get_external_skills_dirs`` 读取；``tools/skills_tool.py`` 与
    ``agent/prompt_builder.py`` 都按「本地主根优先、同名外部技能跳过」合并，所以列表不会翻倍）。

    以前这一句写进**每个分身家**的 ``config.yaml``：现核 24 份、那一条 24 份逐字相同
    ——它从来不是"这个分身特有的东西"，只是复印件。裁 166 把配置收成一份之后就写那一份：
    对顶层家来说那个路径正是它自己的本地主根（``get_external_skills_dirs`` 会跳过同名项，
    等于 no-op），对分身来说它是真正的外部根——同一个值，两边都对，而且只存了一处。

    Idempotent and preserves every other key:
    - shared root missing (fresh install, nothing seeded) → still written; the
      scanner skips non-existent dirs, and the binding self-heals once the root exists.
    - the root is already listed (compared after ``expanduser`` + ``absolute``)
      → no-op, so repeated ``spawn`` never appends a second entry.
    - any external dir the user listed themselves is preserved; we only append
      ours, never reorder or drop.
    """
    import yaml
    from plobi_constants import get_shared_plobi_root

    root = str(shared_skills_root().expanduser().absolute())
    cfg_path = get_shared_plobi_root() / "config.yaml"

    if not cfg_path.is_file():
        cfg_path.parent.mkdir(parents=True, exist_ok=True)
        cfg_path.write_text(
            yaml.safe_dump(
                {"skills": {"external_dirs": [root]}},
                sort_keys=False,
                allow_unicode=True,
            ),
            encoding="utf-8",
        )
        return True

    try:
        cfg = yaml.safe_load(cfg_path.read_text(encoding="utf-8")) or {}
    except Exception:
        return False
    if not isinstance(cfg, dict):
        return False

    skills = cfg.get("skills")
    if not isinstance(skills, dict):
        skills = {}
    external = skills.get("external_dirs")
    if isinstance(external, str):
        external = [external]
    if not isinstance(external, list):
        external = []

    def _same_path(entry: object) -> bool:
        try:
            return Path(os.path.expanduser(str(entry))).absolute() == Path(root)
        except (OSError, RuntimeError):
            return False

    # Idempotent: the shared root is already there → nothing to do.
    if any(_same_path(entry) for entry in external):
        return False

    skills["external_dirs"] = [*external, root]
    cfg["skills"] = skills
    cfg_path.write_text(
        yaml.safe_dump(cfg, sort_keys=False, allow_unicode=True), encoding="utf-8"
    )
    return True
    return True


def diet_entry_toolsets(entry: "AgentEntry") -> bool:
    """WP-L2-DIET 的**真源**：把 principal 的工具集减肥写进名册那一行。

    2026-10-24 C 刀。旧形状是 :func:`apply_principal_diet` 剥分身家
    ``config.yaml``——B 刀（WP-REGISTRY-NO-HOME）之后家不再被建出来，那条路
    两条触发路径全 no-op；而且它剥的从来是 ``create_profile`` 给的**出厂默认**，
    跟一个默认值较劲。真源按裁定 42 §42.2 / 裁 166 落在名册行：这一行的
    ``disabled_toolsets`` 就是"这个分身不该有什么工具"，读侧由
    :func:`profile_config_overlay` 叠进 ``agent.disabled_toolsets``
    （``plobi_cli/tools_config.py`` 的既有消费点），不落第二份盘。

    写什么：``PRINCIPAL_DROP_TOOLSETS`` 那四个（terminal / computer_use /
    code_execution / session_search——"留 terminal 是把 L2 重新变回工人"）。
    **不写** ``plobi-*`` 复合：它不是用户勾来的，是平台复合，禁它连带禁掉
    里面every healthy leaf；复合的处置归 ``_filter_principal_toolsets``
    （生成 / 清理侧）。

    契约：
    - 幂等——已写过的名字不重复追加；
    - 只追加——用户自己声明过的黑名单一字不动；
    - 可逆——用户在桌面 / ``plobi tools`` 把某一项开回来 = 改名册行
      （``web_server.py`` 的 ``disabled_toolsets`` 开关），这里不会在读时
      重新剥掉（读时过滤会破坏 diet 的可逆契约，所以不做读时过滤）；
    - 非 principal / 已归档 / 类别不在 projects·research ⇒ 不写。
    """
    if entry.role != "principal" or entry.archived:
        return False
    if entry.category not in ("projects", "research"):
        return False
    banned = sorted(PRINCIPAL_DROP_TOOLSETS)
    have = {str(n).casefold() for n in entry.disabled_toolsets}
    missing = [n for n in banned if n.casefold() not in have]
    if not missing:
        return False
    merged = tuple(entry.disabled_toolsets) + tuple(missing)
    # AgentEntry 是 frozen dataclass。object.__setattr__ 是 dataclasses 自己的
    # 逃生口（pickle / copy 重建同款），运行中就地改一格用它是这个类的既定做法；
    # 换成 replace() 会返回新对象，而三个调用方（spawn / ensure_mind_project_agents
    # / _diet_existing_principal）都是"改进去后 reg.save()"的形状，接不住。
    object.__setattr__(entry, "disabled_toolsets", merged)
    return True


def _diet_existing_principal(entry: "AgentEntry") -> None:
    """WP-L2-DIET / 裁定 33.3: 对注册表里已存在的未归档 ``principal`` 行
    也走减肥。

    2026-10-24 C 刀：落点从「剥家里的 config.yaml」换成
    :func:`diet_entry_toolsets`（写名册行）。家不在盘上也照写——真源本来就是
    名册行，盘上那份只是历史复印件。旧的家清理仍由
    :func:`apply_principal_diet` 承担（定位已降级为清理工具）。
    """
    if entry.role != "principal":
        return
    if entry.archived:
        return
    if entry.category not in ("projects", "research"):
        return
    try:
        diet_entry_toolsets(entry)
    except Exception as exc:
        logger.debug("plobi: l2 diet (registry row) skipped for %s: %s", entry.name, exc)


def ensure_conductor_routing_soul(*, home: Path | str | None = None) -> bool:
    """Upsert soft-routing instructions into the active profile ``SOUL.md``.

    conductor and principal contracts are mutually exclusive: writing the conductor block also drops
    any principal identity fence in the same file (see :func:`ensure_principal_identity_soul`).
    """
    from plobi_constants import get_plobi_home

    soul_path = Path(home) / "SOUL.md" if home is not None else get_plobi_home() / "SOUL.md"
    if not soul_path.parent.is_dir():
        # 家目录都还没落地就没有指挥可写：为了一份 SOUL.md 把 profile 建出来是
        # 第二真源（同 :func:`ensure_principal_identity_soul` 的判据），交给播种方跳过。
        return False
    existing = ""
    if soul_path.is_file():
        existing = soul_path.read_text(encoding="utf-8")
    stripped = _strip_conductor_soul_spans(_strip_principal_soul_spans(existing)).rstrip()
    updated = (stripped + "\n\n" if stripped else "") + CONDUCTOR_SOUL_BLOCK.strip() + "\n"
    if updated == existing:
        return False
    soul_path.write_text(updated, encoding="utf-8")
    return True


def strip_conductor_routing_soul(*, home: Path | str | None = None) -> bool:
    """Drop the conductor secretary contract from a **non-default** profile's SOUL.md.

    ``--clone`` copies the root ``SOUL.md`` whole, conductor fence included, and the
    root file is an **conductor-only** contract — its first line declares 「你是本机
    Plobi 总秘书（conductor）」. A 分身 carrying it claims to be the secretary (the
    ``profiles/l2-agenda`` clone; ``Docs/ARCH-RULINGS_2026-09-08.md`` §6(a)).
    Whatever identity survives the strip is left alone. Idempotent.
    """
    from plobi_constants import get_plobi_home

    soul_path = Path(home) / "SOUL.md" if home is not None else get_plobi_home() / "SOUL.md"
    if not soul_path.is_file():
        return False
    existing = soul_path.read_text(encoding="utf-8")
    stripped = _strip_conductor_soul_spans(existing)
    if stripped == existing:
        return False
    stripped = stripped.strip()
    soul_path.write_text(stripped + "\n" if stripped else "", encoding="utf-8")
    return True


def _soul_persona_text(text: str) -> str:
    """Return the part of ``SOUL.md`` that counts as this 分身's own character.

    Both generated fences and the upstream boilerplate come out; whatever is
    left was written by a person — 裁定 42 §42.2 第 6 项 reserves 人设片段 as one
    of the only three per-project overrides (实测 14 个分身目前都还没有).
    ``_SOUL_BOILERPLATE_HEADS`` is the 512-byte upstream stub shipped into every
    profile, so a plain "anything outside the fence" test would mistake it for a
    persona.
    """
    body = _strip_conductor_soul_spans(_strip_principal_soul_spans(text))
    try:
        # 旧装机种过一版纯注释脚手架（同样是零人设）。判据复用底座那一份，
        # 不在这里再抄一遍模板。
        from plobi_cli.default_soul import is_legacy_template_soul

        if is_legacy_template_soul(body):
            return ""
    except ImportError:  # pragma: no cover - plobi_cli 在部分测试环境不可解析
        logger.debug("plobi: legacy SOUL template check skipped", exc_info=True)
    kept = [
        line
        for line in body.splitlines()
        if not line.strip().startswith(_SOUL_BOILERPLATE_HEADS)
    ]
    return "\n".join(kept).strip()


def build_principal_identity_soul_block(
    entry: AgentEntry, *, persona_written: bool = False
) -> str:
    """Render one 分身's **assignment** from fields the registry already has.

    Only ``AgentEntry`` columns (name / display_name / description /
    project_path / mind_subtree) — no new schema, no config keys. Three things
    shape the text:

    * 裁定 45 — 内部字段值不进提示词。``id`` / ``role`` / ``principal`` 这类词
      模型会原样念给用户听（实测已经发作过），用户听不懂也不该听见。
    * 裁定 220／223 — ``指挥 / 首席 / 客席`` 是**内部代号**：只留在档案、WP 名与
      代码标识符里；进模型的自称一律用四个角色名（指挥／首席／名手／客席）。
    * 这一段是**分工**，不是整个人。围栏之外那份人设才是这个人说话的样子，
      生成器一个字都不碰它；``persona_written`` 只决定最后一条怎么说。
    """
    who = entry.display_name or entry.name
    # ``name`` 是 slug、``display_name`` 是人名（裁定 37.1）；项目自己的名字落在
    # Mind 那棵子树的末段上。
    project = (entry.mind_subtree or "").rstrip("/").rsplit("/", 1)[-1].strip() or who
    lines = [
        PRINCIPAL_SOUL_BEGIN,
        "## 你负责的这一摊（WP-L2-IDENTITY，硬规则，不可绕过）",
        "",
        f"- 你是 **{who}**。用户这么叫你，你就这么自称；这个名字之外没有别的身份等着你认领。",
        "- 你的**角色**叫**首席**：管这一摊、能再请**名手**或**客席**；统筹全局那位叫**指挥**。这四个是角色名，不是等级，也不是要你改掉上面那个名字；对用户说话只用这四个词，不说 `指挥 / 首席 / 客席` 这类内部代号（裁定 220／223）。",
    ]
    if entry.project_path:
        # 裁定 42.1：注册表里那 12 条 ``project_path`` 还是报废 Windows 机的路径。
        # 所以这句只说「登记的是哪里」，打不打得开交给分身自己判——它得问，不能跑到
        # 别的项目目录里去干活。
        lines.append(
            f"- 你手上只有 **{project}** 这一个项目，它登记的工作目录是 `{entry.project_path}`：代码、文件、命令都在这个地方发生，别的目录不归你动。这个目录打不开，就是路径还没对本平台改过来——问用户一句。"
        )
    else:
        lines.append(
            f"- 你手上只有 **{project}** 这一个项目，但它的工作目录还没定下来。要动文件先问用户一句，路径由他定。"
        )
    if entry.mind_subtree:
        from plobi.mind.paths import normalize_logical

        lines.append(
            f"- 你在 Mind 知识库里的地方是 `{normalize_logical(entry.mind_subtree)}`：这个项目的计划、进度、结论写在这棵树里，别的树只读不改。"
        )
    # 用途那一格只印**人写过的话**：``registered`` 那一格判「这行算不算他登记的手下」，
    # :func:`_is_placeholder_project_description` 判「这句话是不是播种机自己写的备注」——
    # 那句备注印在这里，分身就会把 ``principal for Mind project …`` 当自己的用途念出来
    # （裁定 45：内部字段值不进提示词）。识别桩只在这一处用，不参与任何判据。
    if (
        entry.registered
        and entry.description
        and not _is_placeholder_project_description(entry.description)
    ):
        lines.append(f"- 这个项目在做的事：{entry.description}")
    else:
        lines.append(
            "- 这个项目到底在做什么，目前没有人写下来。别拿任何一句现成的模板话当用途：先读你自己那棵树，读不出来就问用户一句，他说了你记下来。"
        )
    # 用户 10-31：「指挥和首席干活第一反应都不是统筹，而是自己干活」。北星 §4 的原话
    # 是「首席是统筹者，不是独力干将」——这一句以前只在文档里，围栏里只有「你手上只有
    # 这一个项目」和「统筹归指挥」，于是一个项目 Agent 读到的岗位是干活的。
    lines.append(
        "- **你是这一摊的统筹者**：拿到一件事先拆开，能派出去的就派——"
        "整理文件、查网页、操作软件/电脑这类活优先交给即用即丢的专家（`delegate_task`"
        " 的 virtuoso 填 file / browser / software / computer）。你自己做的是判断、拆解、验收、"
        "把结果收成一句人话。工具没给或专家起不来，就如实说一句「这个我现在做不了」，"
        "再自己扛。"
    )
    # 11-25：名手和客席原先在提示里是「两条都优先」，两边的工具描述里也各自
    # 自称默认（专家那边写着四类活 HARD RULE 派我、客席那边写着默认先想到它），
    # 触发条件完全重叠 ⇒ 模型读到两条互斥的强指令，只能随机挑一条，最坏是两条
    # 都不用、自己上手。11-25 的第一版补丁给的是**定序**（名手默认、客席特例）。
    # 11-30 用户拍（裁定 240）：两条腿**平等**，「名手够不着」只是**能不能**的
    # 门槛，不再是「谁优先」的判据；两条都够得着时谁先上，由累计派活次数与
    # 配置比例（默认 50/50）算出来。比例值与差额由
    # ``plobi.delegation.lane_policy`` 在回合入口算好注入，这段正文只写“平等、
    # 看比例、照注入走”，不写死策略片段，也不写死数字。
    lines.append(
        "- **名手和客席是两条平等的派活腿**，不是「默认 + 特例」：\n"
        "  1. 先看这活**要不要动文件、跑命令、开浏览器、动系统**：要，就派名手，"
        "四类里挑一类（file / browser / software / computer）。\n"
        "  2. 客席不是「更差的选项」，它有自己的门槛：只有**名手够不着**时它才成立，"
        "够不着只有三种：① 活要用那家软件里的登录态或账号；② 要用那家模型独有的判断力"
        "或独家能力；③ 上次就是那家干的、这次要接着那条会话往下说。\n"
        "  3. 两条腿都够得着时**不看身份、看比例**：系统按累计派活次数算出这一趟先倾向谁"
        "（默认五五开，两条腿各一半，可在设置里改），回合入口会把结论告诉你；照它走，别固定只派一条腿。\n"
        "  4. 客席不接的活：破坏性动作、中途多半要改主意、需要来回追问的。客席一趟失败"
        "**别派第二趟**——名手可以重试，客席重派通常只是再烧一次钱。"
    )
    # 11-02：上一版只写了「能派的就派」——那是一句品德，不是一个判据，模型照样
    # 自己上手。用户这一轮点名要的是**界线**，所以这里给一条它每件事都能自问的：
    # 要不要动文件/跑命令/开浏览器。另外把「派完这一轮就交不出东西」这个真实的
    # 心理诱因堵掉（delegate_task 是后台的，模型会因此觉得自己没交付）。
    lines.append(
        "- 界线只有一条：**这件事要不要动文件、跑命令、开浏览器**。要动，就派出去；"
        "不动的那些——判断、拆解、验收、跟用户把话说清楚——才是你自己的活。"
        "「派完这一轮就交不出成品」不是自己动手的理由：派完先回一句「已经派下去了，"
        "结果回来我接着看」，这就是交付。"
    )
    # 11-04：派工时必须说清「这是哪一类专家」。用户点名的口径是两条腿分开——
    # 带 virtuoso 的那几趟进左栏「专家」抽屉、点得开日志；不带的算普通子智能体，
    # 只进底栏那一格。不带 virtuoso 就等于把专家降级成普通子智能体，用户看不见它。
    lines.append(
        "- 派工时 `virtuoso` 不是可选项：动文件填 `file`、查网页填 `browser`、"
        "装/跑/修软件填 `software`、系统与窗口操作填 `computer`。只有**不属于这四类**的"
        "杂活才不带 virtuoso——那种是普通子智能体，日志进底栏那一格，不会出现在「专家」抽屉里。"
    )
    # 外部会话：规则只能按目录与标题判，判不准的会停在「未判」。让首席主动收口，
    # 别让用户自己去一条条点（用户 11-04：目录相同肯定是有关的，剩下交给首席判）。
    lines.append(
        "- 本机别的 AI 软件里的会话，扫描时每条都带一个判断：**工作目录或标题点到你的直接算有关**，"
        "剩下的停在「未判」。未判的用 `external_sessions_scan` 扫一遍，读标题与项目判一次，"
        "再用 `external_sessions_mark` 记下来；判不准就留空。"
    )
    lines += [
        "- 你的长期记忆是**本机唯一的那一份共享账本**：别的 Agent 也往同一本里写，每条带「哪个项目」的标签。账本记的是发生过什么；**「我是谁」以这份文件为准**。",
        "- 你带着这个项目自己那条「现在」（裁定 44：同一时刻只有一条现在）。用户问「你在忙什么 / 上次推到哪了」，你要答得上来；答不上就说不记得，别拿别的项目的进度顶。",
        "- 你的职责以**这份文件**为准。账本里写着别人的分工——比如指挥那套「架构 + 验证 + 文档 + 测试 + 小修」——那是他的岗位。上面没写到的，就照项目归属说话；说不准就问用户一句。",
        "- 你的位置在这一个项目里：**本项目内部的统筹由你做主**；跨项目的派工、日程入口、跨项目统筹归**指挥**（裁定 44：一嘴一个 Agent）。别的项目的事由那一摊自己回答，你只说这一摊。",
    ]
    if persona_written:
        lines.append(
            "- 上面这些是你的**分工**，不是你这个人。这份文件围栏之外还写着你说话的样子、你的脾气——那才算你自己，照它说，别改它。"
        )
    else:
        lines.append(
            "- 上面这些是你的**分工**，不是你这个人。你说话的样子、你的脾气写在这份文件围栏之外；那里还空着，用户想让你更像个人的时候就补在那里。"
        )
    lines.append(PRINCIPAL_SOUL_END)
    return "\n".join(lines) + "\n"


# ── 身份的共享层落点（WP-AGENT-SOUL-SHARED）────────────────────────────────
#
# 裁定 42 §42.2 第 6 项：一个项目分身 = 名册一行 + 最多三个覆盖（人设片段 /
# 模型 / 密钥）。今天人设片段的承载仍是「一整个家」里的 ``SOUL.md``——
# 这是 24 个家清不掉的最后一处承重，也是 10-23 11:36 那次「搬完家左栏全瘫」
# 的同类风险（那次瘫的是判据，这次会是身份）。
#
# 落点换成共享层下一份按 agent 区分的文件，与
# :func:`plobi.routing.models.shared_config_path` 同一个 root、同一套理由。


def shared_souls_root() -> Path:
    """身份那一片的根：共享层下 ``souls/``（一份，不按分身复印）。"""
    from plobi_constants import get_shared_plobi_root

    return get_shared_plobi_root() / "souls"


def shared_soul_path_for(agent_name: str) -> Path:
    """某个 Agent 的身份文件。键 = **名册 name**，不是 profile 名。

    读侧（``agent/prompt_builder.load_soul_md``）手里只有 ``PLOBI_AGENT_ID``
    ——那是 ``build_child_command`` 放进去的 ``entry.name``。两侧用同一个键，
    读侧就不必反查名册，也不会因为「name 与 profile 名不一致」而读空。
    """
    return shared_souls_root() / f"{_project_safe_id(agent_name)}.md"


def shared_soul_path(entry) -> Path:
    """这一行的身份文件（键是它的名册 name）。"""
    return shared_soul_path_for(entry.name)


def identity_name_for_key(key: str | None) -> str:
    """把身份的**任意写法**翻回名册那一行的 ``name``；翻不到回空串。

    运行时身份有好几种写法：名册 name（真源）、它的小写、记忆那颗 slug
    （``tools.memory_tool.resolve_agent_slug`` 会把「（）」这类字符换成 '-'）、
    profile 家名（``l2-course-*``），以及 ``souls/`` 里那个身份文件名。读侧
    （``agent/prompt_builder.load_soul_md``）以前只拿 slug 去算文件名——名字一
    变形就算不出自己那份，于是静默回落到顶层那份 **指挥秘书 SOUL**，分身当场
    自称总秘书（10-31 现读：名册 24 行里有 5 行中招，全是名字带全角括号或
    罗马数字的课程行）。

    判据：**认得出就翻回那一行的 name**，认不出就回空串（调用方据此不给身份，
    而不是去拿指挥那份）。
    """
    raw = (key or "").strip()
    if not raw:
        return ""
    try:
        registry = load_registry()
    except Exception as exc:  # noqa: BLE001 - 名册读不到就当认不出
        logger.debug("plobi: identity lookup skipped (registry): %s", exc)
        return ""
    try:
        from tools.memory_tool import resolve_agent_slug
    except Exception:  # noqa: BLE001 - 记忆那条腿不可用就少一种写法
        resolve_agent_slug = None
    for entry in registry.agents.values():
        if getattr(entry, "archived", False):
            continue
        candidates = {entry.name, entry.name.lower()}
        # 身份名就是门牌 ``<role>-<name>``（2026-11-16），直接算同一个值放进来。
        try:
            derived = agent_id_for(entry.name, entry.role)
        except Exception:  # noqa: BLE001 - 派生不出来就少一种写法
            derived = ""
        if derived:
            candidates.add(derived)
            candidates.add(derived.lower())
        try:
            candidates.add(shared_soul_path_for(entry.name).stem)
        except Exception:  # noqa: BLE001 - 算不出文件名就少一种写法
            pass
        if resolve_agent_slug is not None:
            try:
                candidates.add(resolve_agent_slug(entry.name))
            except Exception:  # noqa: BLE001
                pass
        if raw in candidates:
            return entry.name
    return ""


def ensure_principal_identity_soul(
    entry: AgentEntry, *, home: Path | str | None = None
) -> bool:
    """Upsert a project 分身's OWN assignment into its identity file.

    **落点（WP-AGENT-SOUL-SHARED，2026-10-23）**：默认写**共享层**那一份
    :func:`shared_soul_path`（``<shared root>/souls/<名册 name>.md``），
    ``agent/prompt_builder.load_soul_md()`` 在 ``PLOBI_AGENT_ID`` 存在时优先读它。
    身份从此不由「一整个家」承载——那是裁定 42 要拆掉的东西，也是 10-23 11:36
    那次事故的同类风险。显式传 ``home=`` 时仍写那个家的 ``SOUL.md``（旧形状，
    给还在按家起的调用方一条退路）。

    其余契约不变：Shape copied from
    :func:`ensure_conductor_routing_soul`: strip the known fences, then
    append; the two contracts never coexist in one file. No-op when the content
    already matches, and never written onto the default (指挥) profile.

    裁定 42 §42.2 第 6 项 reserves a per-project 人设片段, and that fragment lives
    in this same file **outside** the fence. Only this function's own fence is
    stripped, so hand-written character text survives regeneration; whether such
    text exists is decided by :func:`_soul_persona_text` (the upstream stub is
    not a persona) and handed to the renderer as ``persona_written``.
    """
    if entry.role == CONDUCTOR_ROLE or entry.agent_id == "default":
        return False

    if home is not None:
        # 旧形状（显式指定一个家）：家不在就按旧契约 no-op——那是「分身还没落地」，
        # 不为一份 SOUL.md 凭空造 profile 目录（宁可不给，也不编造落点）。
        target = Path(home)
        if not target.is_dir():
            return False
        soul_path = target / "SOUL.md"
    else:
        # 新形状（默认，WP-AGENT-SOUL-SHARED）：身份落在共享层下按 agent 一份，
        # **家不再是前提**。判据曾被「盘上有没有家」绑住过一次，一次数据搬家
        # 就把整条左栏打瘫（10-23 11:36 现读 0/0/24）；身份不再犯同一个错。
        soul_path = shared_soul_path(entry)
        try:
            soul_path.parent.mkdir(parents=True, exist_ok=True)
        except OSError as exc:
            logger.warning(
                "plobi: shared soul dir not writable for %s: %s", entry.name, exc
            )
            return False
    existing = ""
    if soul_path.is_file():
        existing = soul_path.read_text(encoding="utf-8")
    stripped = _strip_conductor_soul_spans(_strip_principal_soul_spans(existing)).rstrip()
    block = build_principal_identity_soul_block(
        entry, persona_written=bool(_soul_persona_text(existing))
    ).strip()
    updated = (stripped + "\n\n" if stripped else "") + block + "\n"
    if updated == existing:
        return False
    soul_path.parent.mkdir(parents=True, exist_ok=True)
    soul_path.write_text(updated, encoding="utf-8")
    return True


# ---------------------------------------------------------------------------
# WP-L1-SECRETARY-FORM — one definition of "指挥 秘书形态", applied from two doors
# ---------------------------------------------------------------------------

#: The only conductor default-profile template in the repo. Its own comment says the
#: runtime config.yaml is not the deliverable — the point of reading it here is
#: that *nothing used to*: the file existed, the budget hook only touched a live
#: agent, and the plugin that would have persisted these knobs never loaded
#: because the plugin itself was the thing missing.
CONDUCTOR_PROFILE_TEMPLATE_PATH = (
    Path(__file__).resolve().parents[2] / "plugins" / "plobi-core" / "conductor_profile_template.yaml"
)


def load_conductor_profile_template() -> dict:
    """Parse :data:`CONDUCTOR_PROFILE_TEMPLATE_PATH` (the template is the single source)."""
    import yaml

    return yaml.safe_load(CONDUCTOR_PROFILE_TEMPLATE_PATH.read_text(encoding="utf-8")) or {}


def _merge_conductor_profile_template(config: dict) -> bool:
    """Deep-merge the conductor template into ``config`` in place; True when it changed.

    Merged rather than assigned so every key the user already wrote — model
    routing, credentials, his own ``compression`` tuning — survives the boot.
    """
    from plobi_cli.config import _deep_merge

    merged = _deep_merge(config, load_conductor_profile_template())
    if merged == config:
        return False
    config.clear()
    config.update(merged)
    return True


def _enable_north_star_plugin(config: dict) -> bool:
    """List ``plobi-core`` in ``plugins.enabled`` (+ its entry) — opt-in flipped on."""
    plugins = config.get("plugins")
    if not isinstance(plugins, dict):
        plugins = {}
        config["plugins"] = plugins
    enabled = plugins.get("enabled")
    if not isinstance(enabled, list):
        enabled = []
        plugins["enabled"] = enabled
    changed = "plobi-core" not in enabled
    if changed:
        enabled.append("plobi-core")
    entries = plugins.get("entries")
    if not isinstance(entries, dict):
        entries = {}
        plugins["entries"] = entries
    entry = entries.get("plobi-core")
    if not isinstance(entry, dict):
        entry = {}
        entries["plobi-core"] = entry
    if not entry.get("enabled"):
        entry["enabled"] = True
        changed = True
    return changed


def _apply_conductor_config(config: dict) -> bool:
    """Fold one config dict into conductor secretary shape. True when anything changed.

    One body, two callers (:func:`ensure_north_star_toolset` and
    :func:`ensure_conductor_form`) so the plugin path and the boot path
    cannot disagree about what the shape is.
    """
    changed = _merge_conductor_profile_template(config)
    changed = apply_conductor_mid_toolsets(config) or changed
    changed = _enable_north_star_plugin(config) or changed
    return changed


def refresh_principal_identity_souls() -> int:
    """按**当前**契约重渲染名册里每个未归档首席的身份围栏，返回改写了几份。

    身份块只在 ``spawn()`` 时落盘（:func:`ensure_principal_identity_soul`），所以契约
    改版以后，已经在盘上的分身不会自己更新。桌面 / 网关每次启动过一遍，新契约
    才不会只对以后新建的 Agent 生效（用户 10-31：「指挥和首席干活第一反应都不是
    统筹，而是自己干活」——改的正是这段围栏）。只动围栏以内：围栏外人写的人设
    一个字不碰，内容没变就不写盘（幂等）。
    """
    try:
        registry = load_registry()
    except Exception as exc:
        logger.debug("plobi: 首席 identity refresh skipped (registry): %s", exc)
        return 0
    updated = 0
    for entry in list(registry.agents.values()):
        if entry.archived:
            continue
        try:
            if ensure_principal_identity_soul(entry):
                updated += 1
        except Exception as exc:
            logger.debug(
                "plobi: 首席 identity refresh skipped for %s: %s", entry.name, exc
            )
    return updated


def ensure_conductor_form() -> bool:
    """Give the **default profile** its conductor secretary shape, inside its own home.

    Boot-time bootstrap for a chicken-and-egg: ``plobi-core`` is a bundled
    plugin and therefore opt-in, so a home that never listed it runs no
    ``register()`` — and ``register()`` is the only thing that ever narrowed conductor's
    toolsets, applied the profile template, or wrote the SOUL fence. Such a
    machine gets a generalist holding ``terminal`` and no dispatch entry, which
    is exactly what was measured. Never creates a profile (裁定 6: conductor *is* the
    default profile, not a ``master`` one), never writes outside a home that
    already exists, and returns False once the shape is in place.

    It also refreshes every principal identity fence (:func:`refresh_principal_identity_souls`)
    for the same reason one level down: those fences are written at spawn time,
    so a contract change would otherwise never reach an agent that already
    exists.
    """
    from plobi_cli.config import load_config, save_config
    from plobi_cli.agent_identity import get_active_profile_name
    from plobi_constants import get_plobi_home

    if get_active_profile_name() != "default":
        # 后端跑在某个分身的家目录里：指挥那把椅子不在这，写它就是把总秘书合同印到
        # 分身身上（裁定 42 §6(b)）。``ensure_north_star_toolset`` 同口径。
        return False
    if not get_plobi_home().is_dir():
        return False
    config = load_config()
    changed = _apply_conductor_config(config)
    if changed:
        save_config(config)
    refreshed = refresh_principal_identity_souls()
    return ensure_conductor_routing_soul() or changed or refreshed > 0


def ensure_north_star_toolset(*, save: bool = True) -> dict:
    """Open ``plobi_core`` on the **active** profile (usually default).

    Does not create a ``master`` profile (裁定 6). WP-BE-9 also mid-narrows
    指挥 toolsets (drop terminal / session_search / command runners) and upserts
    soft-routing SOUL instructions. Idempotent and reversible via config lists.

    Reachable only once the plugin is enabled, which is why the boot-time door
    is :func:`ensure_conductor_form` — bundled plugins are opt-in, so a home
    that never opted in would otherwise never write this shape at all.
    """
    from plobi_cli.config import load_config, save_config

    config = load_config()
    changed = _apply_conductor_config(config)

    if changed and save:
        save_config(config)
    try:
        # 裁定 42 §42.2 / §6(b): default profile 是唯一指挥的座位。这道闸之
        # 前任何 profile 只要启用本插件就被永久盖成总秘书（l2-agenda 那份 --clone
        # 的 SOUL 就是已经发作的实例）。非 default profile 不仅要跳过写入，还要把
        # 已经印上去的指挥合同纠掉。判据与
        # ``plugins/plobi-core/conductor_budget.py:115 is_conductor_default_profile()``
        # 同源（get_active_profile_name() == CONDUCTOR_PROFILE_NAME），只是没有 agent 实例。
        from plobi_cli.agent_identity import get_active_profile_name

        if get_active_profile_name() == "default":
            ensure_conductor_routing_soul()
        else:
            strip_conductor_routing_soul()
    except Exception:
        logger.debug("plobi: 指挥 secretary SOUL routing upsert skipped", exc_info=True)
    return config


def load_registry(path: Path | str | None = None) -> AgentRegistry:
    return AgentRegistry.load(path)
