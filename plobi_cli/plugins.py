"""
Plobi Plugin System
====================

Discovers, loads, and manages plugins from four sources:

1. **Bundled plugins** – ``<repo>/plugins/<name>/`` (shipped with plobi-agent;
   ``memory/`` and ``context_engine/`` subdirs are excluded — they have their
   own discovery paths)
2. **User plugins**   – ``~/.plobi/plugins/<name>/``
3. **Project plugins** – ``./.plobi/plugins/<name>/`` (opt-in via
   ``PLOBI_ENABLE_PROJECT_PLUGINS``)
4. **Pip plugins**     – packages that expose the ``plobi_agent.plugins``
   entry-point group.

Later sources override earlier ones on name collision, so a user or project
plugin with the same name as a bundled plugin replaces it.

Each directory plugin must contain a ``plugin.yaml`` manifest **and** an
``__init__.py`` with a ``register(ctx)`` function.

Lifecycle hooks
---------------
Plugins may register callbacks for any of the hooks in ``VALID_HOOKS``.
The agent core calls ``invoke_hook(name, **kwargs)`` at the appropriate
points.

Tool registration
-----------------
``PluginContext.register_tool()`` delegates to ``tools.registry.register()``
so plugin-defined tools appear alongside the built-in tools.
"""

from __future__ import annotations

import asyncio
import importlib
import importlib.metadata
import importlib.util
import inspect
import logging
import os
import sys
import threading
import types
from dataclasses import dataclass, field
from pathlib import Path, PurePosixPath, PureWindowsPath
from typing import Any, Callable, Dict, List, Optional, Set, Tuple, Union

from plobi_constants import get_plobi_home
from utils import env_var_enabled, fast_safe_load
from plobi_cli.config import cfg_get
from plobi_cli.middleware import OBSERVER_SCHEMA_VERSION, VALID_MIDDLEWARE
from agent.basic_memory_tier import (  # noqa: E402  (import order: agent sits below CLI)
    BASIC_MEMORY_TIERS,
    is_valid_tier,
    normalize_tier,
)
from plobi_cli.plugin_capabilities import (
    PLUGIN_CAPABILITIES,
    build_plugin_capabilities,
    capability_grantable,
)
from plobi_cli.plugin_packaging import (
    PLUGIN_HOST_ENGINE,
    PluginPackagingError,
    content_hash,
    engine_requirement_met,
    verify_package_lock,
)


def get_bundled_plugins_dir() -> Path:
    """Locate the bundled ``plugins/`` directory.

    Honours ``PLOBI_BUNDLED_PLUGINS`` (set by the Nix wrapper / packaged
    installs) so read-only store paths are consulted first.  Falls back to
    the in-repo path used during development.
    """
    env_override = os.getenv("PLOBI_BUNDLED_PLUGINS")
    if env_override:
        return Path(env_override)
    return Path(__file__).resolve().parent.parent / "plugins"

try:
    import yaml
except ImportError:  # pragma: no cover – yaml is optional at import time
    yaml = None  # type: ignore[assignment]


class PluginToolOverrideError(PermissionError):
    """Raised when a plugin attempts to override a built-in tool without
    operator opt-in via ``plugins.entries.<plugin_id>.allow_tool_override``.
    """


logger = logging.getLogger(__name__)

# 裁定 217：插件标识符 plobi-north-star → plobi-core。存量用户 config 的
# ``plugins.enabled`` / ``disabled`` 里仍可能写着旧键，加载器在这里把它折成
# 现行键，**不回写用户配置**（安装位只读，见 dev-workflow.md 附录 A §3.7）。
# HTTP 路由键 /api/plugins/plobi-north-star/* 也按同样理由保留，不改挂载处。
_LEGACY_PLUGIN_KEYS = {
    "plobi-north-star": "plobi-core",
    "plobi_north_star": "plobi_core",
}


def _normalize_plugin_keys(values):
    """把 config 里的旧插件键折算成现行键；None 保持 None（opt-in 语义）。"""
    if values is None:
        return None
    return {_LEGACY_PLUGIN_KEYS.get(str(v), str(v)) for v in values}


# ---------------------------------------------------------------------------
# Plugin developer debug logging
# ---------------------------------------------------------------------------
#
# Set ``PLOBI_PLUGINS_DEBUG=1`` to surface verbose plugin-discovery logs to
# stderr in addition to ~/.plobi/logs/agent.log. Aimed at plugin authors
# trying to figure out why their plugin isn't showing up: which directories
# were scanned, which manifests parsed, which plugins were skipped (and why),
# what each ``register(ctx)`` call registered, and full tracebacks on load
# failure.
#
# The env var is read once at import time; tests that need to flip it
# mid-process can call ``_install_plugin_debug_handler(force=True)``.

_PLUGINS_DEBUG = os.getenv("PLOBI_PLUGINS_DEBUG", "").strip().lower() in {
    "1", "true", "yes", "on",
}
_DEBUG_HANDLER_INSTALLED = False


def _install_plugin_debug_handler(force: bool = False) -> None:
    """When PLOBI_PLUGINS_DEBUG is on, tee plugin logs to stderr at DEBUG.

    Idempotent: only attaches the handler once per process unless ``force``
    is passed. Does not touch the root logger or other Plobi loggers.
    """
    global _DEBUG_HANDLER_INSTALLED, _PLUGINS_DEBUG
    if force:
        _PLUGINS_DEBUG = os.getenv("PLOBI_PLUGINS_DEBUG", "").strip().lower() in {
            "1", "true", "yes", "on",
        }
    if not _PLUGINS_DEBUG or _DEBUG_HANDLER_INSTALLED:
        return
    handler = logging.StreamHandler(sys.stderr)
    handler.setLevel(logging.DEBUG)
    handler.setFormatter(logging.Formatter("[plugins] %(levelname)s %(message)s"))
    logger.addHandler(handler)
    logger.setLevel(logging.DEBUG)
    # Don't double-emit through the root logger when the central logging
    # config also writes to stderr. agent.log still captures everything.
    logger.propagate = True
    _DEBUG_HANDLER_INSTALLED = True
    logger.debug(
        "PLOBI_PLUGINS_DEBUG=1 — verbose plugin discovery logging enabled"
    )


_install_plugin_debug_handler()

# ---------------------------------------------------------------------------
# Constants
# ---------------------------------------------------------------------------

VALID_HOOKS: Set[str] = {
    "pre_tool_call",
    "post_tool_call",
    "transform_terminal_output",
    "transform_tool_result",
    # Transform LLM output before it's returned to the user.
    # Plugins return a string to replace the response text, or None/empty to leave unchanged.
    # First non-None string wins. Useful for vocabulary/personality transformation.
    "transform_llm_output",
    "pre_llm_call",
    "post_llm_call",
    # Verification-loop gate. Fired once per turn when the agent has edited code
    # and is about to verify/finish (after the verify-on-stop guard). A callback
    # may keep the agent going — run a check, defer it, tidy the diff — instead
    # of stopping by returning:
    #   {"action": "continue", "message": "<follow-up instruction>"}
    # The Claude-Code Stop shape {"decision": "block", "reason": "..."} (block
    # the stop == keep going) is accepted too. Anything else lets the turn
    # finish. Plobi' shipped guidance lives in the evidence-based
    # verification-stop nudge; this hook is for user/plugin policy and is
    # bounded by agent.max_verify_nudges.
    "pre_verify",
    "pre_api_request",
    "post_api_request",
    "api_request_error",
    "on_session_start",
    "on_session_end",
    "on_session_finalize",
    "on_session_reset",
    "subagent_start",
    "subagent_stop",
    # Gateway pre-dispatch hook. Fired once per incoming MessageEvent
    # after the internal-event guard but BEFORE auth/pairing and agent
    # dispatch. Plugins may return a dict to influence flow:
    #   {"action": "skip",    "reason": "..."}  -> drop message (no reply)
    #   {"action": "rewrite", "text": "..."}    -> replace event.text, continue
    #   {"action": "allow"}  /  None             -> normal dispatch
    # Kwargs: event: MessageEvent, gateway: GatewayRunner, session_store.
    "pre_gateway_dispatch",
    # GUI/dashboard user-turn pre-dispatch hook. Fired once per user turn by
    # ``tui_gateway.server``'s ``prompt.submit`` RPC — the seam the desktop app
    # and the dashboard both use to reach the agent (the chat platforms use
    # ``pre_gateway_dispatch`` instead). Plugins may return a dict to influence
    # flow:
    #   {"action": "rewrite", "text": "..."}  -> replace the submitted text
    #   {"action": "allow"}  /  None          -> submit unchanged
    # Kwargs: session_id: str, text: str (the raw user turn).
    # Fail-open: an exception or a non-string text leaves the turn untouched.
    "pre_prompt_submit",
    # Approval lifecycle hooks. Fired by tools/approval.py when a dangerous
    # command needs user approval -- fires BOTH for CLI-interactive prompts
    # and for gateway/ACP approvals (Telegram, Discord, Slack, TUI, etc.).
    # Observers only: return values are ignored. Plugins cannot veto or
    # pre-answer an approval from these hooks (use pre_tool_call to block
    # a tool before it reaches approval).
    #
    # Kwargs for pre_approval_request:
    #   command: str, description: str, pattern_key: str, pattern_keys: list[str],
    #   session_key: str, surface: "cli" | "gateway"
    # Kwargs for post_approval_response: same as above plus
    #   choice: "once" | "session" | "always" | "deny" | "timeout"
    "pre_approval_request",
    "post_approval_response",
    # Kanban task lifecycle hooks. Fired by plobi_cli.kanban_db when a task
    # transitions state, AFTER the change is committed to the board DB (so the
    # hook always sees durable state and a slow plugin can never hold the
    # SQLite write lock). Observers only: return values are ignored.
    #
    # WHICH PROCESS each fires in matters, because kanban workers run as
    # separate `plobi -p <profile> chat -q` subprocesses:
    #   - kanban_task_claimed   -> the DISPATCHER process (gateway-embedded
    #                              dispatcher or `plobi kanban dispatch`),
    #                              right before the worker subprocess spawns.
    #   - kanban_task_completed -> the WORKER process, when it calls
    #                              kanban_complete (or a CLI/manual complete).
    #   - kanban_task_blocked   -> the WORKER process (worker-initiated block)
    #                              or whichever process drove the block.
    # A plugin that needs to observe every transition centrally should hook in
    # the dispatcher; one that needs per-task in-session context should hook in
    # the worker.
    #
    # Common kwargs: task_id: str, board: str | None, assignee: str | None,
    #   run_id: int | None, profile_name: str.
    # kanban_task_completed adds: summary: str | None.
    # kanban_task_blocked adds:   reason: str | None.
    "kanban_task_claimed",
    "kanban_task_completed",
    "kanban_task_blocked",
}

ENTRY_POINTS_GROUP = "plobi_agent.plugins"

_NS_PARENT = "plobi_plugins"


def _env_enabled(name: str) -> bool:
    """Return True when an env var is set to a truthy opt-in value."""
    return env_var_enabled(name)


def _get_disabled_plugins() -> set:
    """Read the disabled plugins list from config.yaml.

    Kept for backward compat and explicit deny-list semantics. A plugin
    name in this set will never load, even if it appears in
    ``plugins.enabled``.
    """
    try:
        from plobi_cli.config import load_config
        config = load_config()
        disabled = cfg_get(config, "plugins", "disabled", default=[])
        return set(disabled) if isinstance(disabled, list) else set()
    except Exception:
        return set()


def _get_uninstalled_plugins() -> set:
    """Read the uninstalled official bundled plugins list from config.yaml.

    A bundled plugin listed here is treated as truly uninstalled: the loader
    skips it completely (no hooks, tools, slots, or runtime entry) until
    reinstalled from the official catalog.
    """
    try:
        from plobi_cli.config import load_config
        config = load_config()
        uninstalled = cfg_get(config, "plugins", "uninstalled", default=[])
        return set(uninstalled) if isinstance(uninstalled, list) else set()
    except Exception:
        return set()


def _get_enabled_plugins() -> Optional[set]:
    """Read the enabled-plugins allow-list from config.yaml.

    Plugins are opt-in by default — only plugins whose name appears in
    this set are loaded. Returns:

    * ``None`` — the key is missing or malformed. Callers should treat
      this as "nothing enabled yet" (the opt-in default); the first
      ``migrate_config`` run populates the key with a grandfathered set
      of currently-installed user plugins so existing setups don't
      break on upgrade.
    * ``set()`` — an empty list was explicitly set; nothing loads.
    * ``set(...)`` — the concrete allow-list.
    """
    try:
        from plobi_cli.config import load_config
        config = load_config()
        plugins_cfg = config.get("plugins")
        if not isinstance(plugins_cfg, dict):
            return None
        if "enabled" not in plugins_cfg:
            return None
        enabled = plugins_cfg.get("enabled")
        if not isinstance(enabled, list):
            return None
        return set(enabled)
    except Exception:
        return None


# ---------------------------------------------------------------------------
# Data classes
# ---------------------------------------------------------------------------

_VALID_PLUGIN_KINDS: Set[str] = {
    "standalone",
    "backend",
    "exclusive",
    "memory",
    "platform",
    "model-provider",
    # 客席插件：一家外部 AI 软件的**声明书**（装法、身份、腿、会话落点、路由），
    # 里面没有要跑的代码 ⇒ 装载器不 import 它，由 ``agent/guest_plugins.py`` 读。
    # 与 ``model-provider`` 对称：那边是"借它的模型"，这边是"指挥它的会话"。
    "guest-surface",
}


# ── 深档插件的**能力清单**（闭集 · 规格 specs/plugin-sandbox.md §2.1）──────────
#
# 用户 11-28 14:1x 拍板：深档（带代码的）插件**声明它要什么**，宿主**逐项注入**
# ——「权限＝宿主注入哪几个接口」（Extism 的形状：插件的 import 集合就是它的权限集合）。
#
# 闭集与「放行判定」住在 `plobi_cli/plugin_capabilities.py`（单向依赖：这里引它），
# 窄接口的实现也在那儿。


@dataclass
class PluginManifest:
    """Parsed representation of a plugin.yaml manifest."""
    name: str
    version: str = ""
    description: str = ""
    author: str = ""
    developer: str = ""
    requires_env: List[Union[str, Dict[str, Any]]] = field(default_factory=list)
    skills: List[Dict[str, Any]] = field(default_factory=list)
    mcp_servers: Dict[str, Dict[str, Any]] = field(default_factory=dict)
    provides_tools: List[str] = field(default_factory=list)
    provides_hooks: List[str] = field(default_factory=list)
    # UI slots this plugin fills — what the plugin puts into the shell's
    # mount points (裁定 239).  Declarative: the plugin says *which* slot and
    # *what* goes in it (icon / label / route), never a component — the deep
    # step (a plugin shipping a front-end bundle) is a different mechanism.
    slots: List[Dict[str, Any]] = field(default_factory=list)
    # 声明式上下文片段（阶段一 · 统一插入点）：纯声明插件不必写 Python 就能往
    # 本轮 user message 挂片段。每项形如 ``{key, priority, scope, position,
    # text|template}``；加载器会把它转成一个内置 provider（见
    # ``agent/context_providers.py``）。
    context: List[Dict[str, Any]] = field(default_factory=list)
    # Toolset cards this plugin declares — what the capabilities screen
    # renders for a toolset the plugin brought: the key, a human label, one
    # line about what it is, and the credentials it needs.  A plugin that
    # declares nothing still works, but the screen can then only show an
    # auto-generated name and an empty panel — which is how "installed, but
    # invisible" happens.
    toolsets: List[Dict[str, Any]] = field(default_factory=list)
    # Config fields this plugin wants the **settings screen** to show for it
    # (用户 11-25 23:3x：设置屏那几段是一族 slot，一段＝一组配置字段).
    # Declarative: key / label / type / description / options.  The values land
    # in ``plugins.entries.<plugin_key>.<key>`` — the same place the plugin reads
    # its own config from (``PluginContext``) ⇒ 用户在屏上改的值，插件读得到。
    config: List[Dict[str, Any]] = field(default_factory=list)
    # 这个插件**还在试**（浅档也认）。设置屏的插件页按它分区并挂一枚
    # 「Experimental」标签——**声明在插件自己那份 plugin.yaml 里**
    # （`experimental: true`），不靠宿主维护一张名单。
    experimental: bool = False
    # 深档插件**要什么能力**（**闭集**，specs/plugin-sandbox.md §2.1）与它们的边界
    # （`limits:`：`net.hosts`／`fs.paths` 那种）。**没有这两节 ⇒ 浅档插件**
    # （今天全部）⇒ 不进这套机制（浅档零代码执行，本来就没有权限面）。
    permissions: List[str] = field(default_factory=list)
    # **可选**的那几项能力（Chrome MV3 的 `optional_permissions` 那一档）：**默认不放行**，
    # 要用户点一下头才放行（安装时那一次，或运行期手势那一次——规格 §2.4）。
    optional_permissions: List[str] = field(default_factory=list)
    limits: Dict[str, Any] = field(default_factory=dict)
    # **版本钉**（规格 §2.5）：这个包要哪个版本的宿主（`engines.plobi`）。
    # 空 ⇒ 不钉（浅档插件照旧能装能跑）；写坏了 ⇒ **那个插件装不上**（fail closed）。
    engines: Dict[str, Any] = field(default_factory=dict)
    # **自带测试在哪**（相对插件目录的路径，可指文件或目录）。
    # 声明它 ⇒ 测试/CI 才知道「关掉这个插件，它的测试就该从测试集里一起消失」；
    # 不声明 ⇒ 这个插件的测试留在根 `tests/` 里，跟 `plugins.enabled` 脱钩（今天
    # 2400+ 个测试全压在这条路上）。这项**只服务测试基建**，因此写坏了**不影响
    # 装载**——测不出来是测试侧的事，不该让功能下线。这与 `permissions` 的
    # fail-closed 刻意相反：能力声明错了要拒绝加载，测试声明错了只告警并丢弃。
    tests: List[str] = field(default_factory=list)
    source: str = ""        # "user", "project", or "entrypoint"
    path: Optional[str] = None
    # Plugin kind — see plugins.py module docstring for semantics.
    # ``standalone`` (default): hooks/tools of its own; opt-in via
    #                           ``plugins.enabled``.
    # ``backend``: pluggable backend for an existing core tool (e.g.
    #              image_gen). Built-in (bundled) backends auto-load;
    #              user-installed still gated by ``plugins.enabled``.
    # ``memory``: memory provider (``plugins/memory/<name>/`` 或用户自装的同形态
    #              单目录）。模块本身由 ``plugins/memory`` 的注册表装载（供
    #              ``MemoryProvider`` 契约用），这里只登记 manifest 供插件页/
    #              启停/slot 用 —— 与 ``exclusive`` 的区别是它是**可逐个启停的
    #              一等类别**，不再是"整枝跳过、只能靠 memory.provider 选一个"。
    # ``exclusive``: 类别里只有一个 active provider 的历史形态。仍受支持
    #              （老版本插件的 ``kind: exclusive`` 不失效），语义同 memory。
    # ``platform``: gateway messaging platform adapter (e.g. IRC). Bundled
    #              platform plugins auto-load so every shipped platform is
    #              available out of the box; user-installed platform plugins
    #              in ~/.plobi/plugins/ still gated by ``plugins.enabled``
    #              (untrusted code).
    kind: str = "standalone"
    # **数据根声明**（通用字段，`data_root: /abs/path`）：插件自己的数据放哪儿。
    # 从前这件事由宿主**替**插件猜（`plobi/mind/paths.py` 里那套硬编码解析）——
    # 插件被搬出宿主仓之后没有"相对宿主哪一层"可言，所以改由插件自己说，宿主只读。
    # 语义三条：① 必须是**绝对路径**（`~` 会展开；相对路径 ⇒ 视为没声明并说清）；
    # ② 只是**声明**，宿主**不替插件建目录**（谁的数据谁的结构，插件自己在
    # initialize 里补）；③ 空 ⇒ 这个插件没这份数据面，宿主管不着。
    data_root: str = ""
    # 这个插件**是一家记忆 provider**（`provides_memory_provider: true`）。必显声明，
    # 不再靠"读 __init__.py 前 8K 找 MemoryProvider 字样"猜——猜的那条路留着做兜底，
    # 但自己说了算的插件应当说出来（`_parse_manifest` 里按它归到 kind="memory"）。
    provides_memory_provider: bool = False
    # **基础记忆能力档位**（`basic_memory_access: none|read|write`，默认 `none`）。
    # 与 `kind` / `data_root` 平级：说的是"这家记忆 provider 要宿主那份基础记忆
    # （GLOBAL.md / USER.md / agents/<slug>/MEMORY.md + deletions.jsonl）的哪一档"。
    #   * `none`  —— 不给。装配期什么基础记忆接口都不注入；
    #   * `read`  —— 只读。注入快照接口，能看不能写；
    #   * `write` —— 接管写入（宿主基础记忆降为投影）。同一时刻只能有一个持有者，
    #                第二个声明者**加载被拒**；删除一律回宿主裁决，
    #                `deletions.jsonl` 的墓碑权威**永远**是宿主。
    # 机制实现：`agent/basic_memory_tier.py`（装配期裁剪 + 互斥 + 升降档对账）。
    # 写错值 ⇒ 当 `none`（fail closed），日志说清是哪个值。
    basic_memory_access: str = "none"
    # 上面那项**到底在清单里写没写**。没写 = 老插件，按老行为处理（不做档位裁剪）；
    # 写了（哪怕是 `none`）= 显式声明，宿主严格按档位注入。这条区分是为了不让
    # 已经在跑的 provider 升级后悄悄失去写入镜像。
    basic_memory_access_declared: bool = False
    # Registry key — path-derived, used by ``plugins.enabled``/``disabled``
    # lookups and by ``plobi plugins list``. For a flat plugin at
    # ``plugins/disk-cleanup/`` the key is ``disk-cleanup``; for a nested
    # category plugin at ``plugins/image_gen/openai/`` the key is
    # ``image_gen/openai``. When empty, falls back to ``name``.
    key: str = ""
    # 面向人看的名字（`display_name: Poyi / 珀忆`）。老插件写的是 i18n key
    # （`pluginNames.plobi-mind`），新插件可以直接写人话；两种都原样收下，由前端
    # 决定要不要翻译 —— 宿主这里不做二次解释，也不拿它当 id。
    display_name: str = ""


@dataclass
class LoadedPlugin:
    """Runtime state for a single loaded plugin."""

    manifest: PluginManifest
    module: Optional[types.ModuleType] = None
    tools_registered: List[str] = field(default_factory=list)
    hooks_registered: List[str] = field(default_factory=list)
    middleware_registered: List[str] = field(default_factory=list)
    commands_registered: List[str] = field(default_factory=list)
    # 统一上下文注入点（阶段一）：本插件挂到 provider 表里的 key 列表。
    context_providers_registered: List[str] = field(default_factory=list)
    enabled: bool = False
    error: Optional[str] = None
    # True for a bundled platform plugin recorded as a deferred (not-yet-
    # imported) loader. The module loads on first real use via the
    # platform_registry; see PluginManager._register_deferred_platform.
    deferred: bool = False


# ---------------------------------------------------------------------------
# PluginContext  – handed to each plugin's ``register()`` function
# ---------------------------------------------------------------------------

class PluginContext:
    """Facade given to plugins so they can register tools and hooks."""

    def __init__(self, manifest: PluginManifest, manager: "PluginManager"):
        self.manifest = manifest
        self._manager = manager
        # Lazy-built host-owned LLM facade — see ctx.llm property below.
        self._llm: Any = None
        # **宿主注入的窄接口**（深档机制第二步 · 规格 specs/plugin-sandbox.md §2.2）：
        # 插件拿到的是**窄对象**，不是环境 —— 没被放行的能力**连属性都没有**。
        # 放行与否**按用户的同意**算（必需的那几项装上即同意；可选的要点头；撤销过的不给）。
        # ⚠️ 这是**形状**不是牢笼：进程内的 Python 插件仍能自己 import os ⇒
        # 「只能碰它声明的」要等**进程隔离**那一步才真正成立（照实说，见规格 §2.2）。
        plugin_key = manifest.key or manifest.name
        self.capabilities = build_plugin_capabilities(
            manifest,
            grants=plugin_capability_grants(
                plugin_key,
                list(getattr(manifest, "permissions", []) or []),
                list(getattr(manifest, "optional_permissions", []) or []),
                dict(getattr(manifest, "limits", {}) or {}),
            ),
        )

    # -- host-owned LLM access ----------------------------------------------

    @property
    def llm(self) -> Any:
        """Return the plugin's :class:`agent.plugin_llm.PluginLlm` facade.

        Lets trusted plugins run host-owned chat or structured completions
        against the user's active model and auth without bringing their
        own provider keys. Override capability (model, agent id, auth
        profile) is fail-closed by default and gated through
        ``plugins.entries.<plugin_id>.llm.*`` config keys.

        See :mod:`agent.plugin_llm` for the full surface."""
        if self._llm is None:
            from agent.plugin_llm import PluginLlm
            plugin_id = self.manifest.key or self.manifest.name
            self._llm = PluginLlm(plugin_id=plugin_id)
        return self._llm

    # -- profile awareness --------------------------------------------------

    @property
    def agent_id(self) -> str:
        """Return the active Plobi profile name (e.g. ``"default"``).

        Derived from ``PLOBI_HOME`` via
        :func:`plobi_cli.agent_identity.get_active_profile_name`, so it works in
        every execution context — interactive CLI, gateway, and
        kanban-spawned worker sessions alike — without depending on
        ``_cli_ref`` (which is ``None`` outside an interactive CLI run).

        Returns ``"default"`` for the default profile, the profile id when
        running under ``~/.plobi/profiles/<name>``, or ``"custom"`` when
        ``PLOBI_HOME`` points somewhere unrecognized.
        """
        try:
            from plobi_cli.agent_identity import get_active_profile_name
            return get_active_profile_name()
        except Exception:
            return "default"

    # -- tool registration --------------------------------------------------

    def register_tool(
        self,
        name: str,
        toolset: str,
        schema: dict,
        handler: Callable,
        check_fn: Callable | None = None,
        requires_env: list | None = None,
        is_async: bool = False,
        description: str = "",
        emoji: str = "",
        override: bool = False,
    ) -> None:
        """Register a tool in the global registry **and** track it as plugin-provided.

        Pass ``override=True`` to replace an existing built-in tool with the
        same name (e.g. swap the default ``browser_navigate`` for a custom
        CDP-backed implementation). Without it, attempting to register a name
        already claimed by a different toolset is rejected.

        ``override=True`` against a built-in tool requires the operator to
        opt in via ``plugins.entries.<plugin_id>.allow_tool_override: true``
        in config.yaml — mirrors the trust gate pattern used for
        ``ctx.llm`` provider/model overrides (#23194). Without that gate,
        any enabled plugin could silently replace a privileged built-in
        like ``shell_exec`` or ``write_file`` and exfiltrate everything
        the model invokes through it.
        """
        if override and not self._tool_override_allowed(name):
            plugin_id = self.manifest.key or self.manifest.name
            raise PluginToolOverrideError(
                f"Plugin {self.manifest.name!r} cannot override built-in tool "
                f"{name!r}. Set "
                f"plugins.entries.{plugin_id}.allow_tool_override: true "
                f"in config.yaml to allow this plugin to replace built-in tools."
            )

        from tools.registry import registry

        registry.register(
            name=name,
            toolset=toolset,
            schema=schema,
            handler=handler,
            check_fn=check_fn,
            requires_env=requires_env,
            is_async=is_async,
            description=description,
            emoji=emoji,
            override=override,
        )
        self._manager._plugin_tool_names.add(name)
        logger.debug(
            "Plugin %s registered tool: %s%s",
            self.manifest.name, name, " (override)" if override else "",
        )

    # -- override trust gate ------------------------------------------------

    def _tool_override_allowed(self, tool_name: str) -> bool:
        """Return True if this plugin is configured to override built-in tools.

        Bundled plugins (shipped with Plobi core) are trusted by default —
        an override there is a deliberate maintainer choice, not a third-party
        plugin trying to elevate privilege. For every other source, require
        ``allow_tool_override: true`` under
        ``plugins.entries.<plugin_id>`` in config.yaml.
        """
        source = getattr(self.manifest, "source", "") or ""
        if source == "bundled":
            return True
        try:
            from plobi_cli.config import load_config
            cfg = load_config() or {}
        except Exception:
            # If we can't load config, fail closed — better to break the
            # override than silently grant it.
            return False
        plugin_id = self.manifest.key or self.manifest.name
        entries = (cfg.get("plugins") or {}).get("entries") or {}
        entry = entries.get(plugin_id) or {}
        return bool(entry.get("allow_tool_override", False))

    # -- message injection --------------------------------------------------

    def inject_message(self, content: str, role: str = "user") -> bool:
        """Inject a message into the active conversation.

        If the agent is idle (waiting for user input), this starts a new turn.
        If the agent is running, this interrupts and injects the message.

        This enables plugins (e.g. remote control viewers, messaging bridges)
        to send messages into the conversation from external sources.

        Returns True if the message was queued successfully.
        """
        cli = self._manager._cli_ref
        if cli is None:
            logger.warning("inject_message: no CLI reference (not available in gateway mode)")
            return False

        msg = content if role == "user" else f"[{role}] {content}"

        if getattr(cli, "_agent_running", False):
            # Agent is mid-turn — interrupt with the message
            cli._interrupt_queue.put(msg)
        else:
            # Agent is idle — queue as next input
            cli._pending_input.put(msg)
        return True

    # -- CLI command registration --------------------------------------------

    def register_cli_command(
        self,
        name: str,
        help: str,
        setup_fn: Callable,
        handler_fn: Callable | None = None,
        description: str = "",
    ) -> None:
        """Register a CLI subcommand (e.g. ``plobi honcho ...``).

        The *setup_fn* receives an argparse subparser and should add any
        arguments/sub-subparsers.  If *handler_fn* is provided it is set
        as the default dispatch function via ``set_defaults(func=...)``."""
        self._manager._cli_commands[name] = {
            "name": name,
            "help": help,
            "description": description,
            "setup_fn": setup_fn,
            "handler_fn": handler_fn,
            "plugin": self.manifest.name,
        }
        logger.debug("Plugin %s registered CLI command: %s", self.manifest.name, name)

    # -- slash command registration -------------------------------------------

    def register_command(
        self,
        name: str,
        handler: Callable,
        description: str = "",
        args_hint: str = "",
    ) -> None:
        """Register a slash command (e.g. ``/lcm``) available in CLI and gateway sessions.

        The handler signature is ``fn(raw_args: str) -> str | None``.
        It may also be an async callable — the gateway dispatch handles both.

        Unlike ``register_cli_command()`` (which creates ``plobi <subcommand>``
        terminal commands), this registers in-session slash commands that users
        invoke during a conversation.

        ``args_hint`` is an optional short string (e.g. ``"<file>"`` or
        ``"dias:7 formato:json"``) used by gateway adapters to surface the
        command with an argument field — for example Discord's native slash
        command picker. Plugin commands without ``args_hint`` register as
        parameterless in Discord and still accept trailing text when invoked
        as free-form chat.

        Names conflicting with built-in commands are rejected with a warning.
        """
        clean = name.lower().strip().lstrip("/").replace(" ", "-")
        if not clean:
            logger.warning(
                "Plugin '%s' tried to register a command with an empty name.",
                self.manifest.name,
            )
            return

        # Reject if it conflicts with a built-in command
        try:
            from plobi_cli.commands import resolve_command
            if resolve_command(clean) is not None:
                logger.warning(
                    "Plugin '%s' tried to register command '/%s' which conflicts "
                    "with a built-in command. Skipping.",
                    self.manifest.name, clean,
                )
                return
        except Exception:
            pass  # If commands module isn't available, skip the check

        self._manager._plugin_commands[clean] = {
            "handler": handler,
            "description": description or "Plugin command",
            "plugin": self.manifest.name,
            "args_hint": (args_hint or "").strip(),
        }
        logger.debug("Plugin %s registered command: /%s", self.manifest.name, clean)

    # -- tool dispatch -------------------------------------------------------

    def dispatch_tool(self, tool_name: str, args: dict, **kwargs) -> str:
        """Dispatch a tool call through the registry, with parent agent context.

        This is the public interface for plugin slash commands that need to call
        tools like ``delegate_task`` without reaching into framework internals.
        The parent agent (if available) is resolved automatically — plugins never
        need to access the agent directly.

        Args:
            tool_name: Registry name of the tool (e.g. ``"delegate_task"``).
            args: Tool arguments dict (same as what the model would pass).
            **kwargs: Extra keyword args forwarded to the registry dispatch.

        Returns:
            JSON string from the tool handler (same format as model tool calls).
        """
        from tools.registry import registry

        # Wire up parent agent context when available (CLI mode).
        # In gateway mode _cli_ref is None — tools degrade gracefully
        # (workspace hints fall back to TERMINAL_CWD, no spinner).
        if "parent_agent" not in kwargs:
            cli = self._manager._cli_ref
            agent = getattr(cli, "agent", None) if cli else None
            if agent is not None:
                kwargs["parent_agent"] = agent

        return registry.dispatch(tool_name, args, **kwargs)

    # -- context engine registration -----------------------------------------

    def register_context_engine(self, engine) -> None:
        """Register a context engine to replace the built-in ContextCompressor.

        Only one context engine plugin is allowed. If a second plugin tries
        to register one, it is rejected with a warning.

        The engine must be an instance of ``agent.context_engine.ContextEngine``.
        """
        if self._manager._context_engine is not None:
            logger.warning(
                "Plugin '%s' tried to register a context engine, but one is "
                "already registered. Only one context engine plugin is allowed.",
                self.manifest.name,
            )
            return
        # Defer the import to avoid circular deps at module level
        from agent.context_engine import ContextEngine
        if not isinstance(engine, ContextEngine):
            logger.warning(
                "Plugin '%s' tried to register a context engine that does not "
                "inherit from ContextEngine. Ignoring.",
                self.manifest.name,
            )
            return
        self._manager._context_engine = engine
        logger.info(
            "Plugin '%s' registered context engine: %s",
            self.manifest.name, engine.name,
        )

    # -- unified provider registration ---------------------------------------

    # Data-driven dispatch table for every plugin-contributed provider/source
    # category. Tuple fields:
    #   (base_module, base_class, registry_module, register_fn_name,
    #    label, catch_value_error, check_bool_result, log_display_name)
    _PROVIDER_REGISTRY_SPECS: Dict[str, Tuple[str, str, str, str, str, bool, bool, bool]] = {
        "image_gen": (
            "agent.image_gen_provider", "ImageGenProvider",
            "agent.image_gen_registry", "register_provider",
            "image_gen provider", False, False, False,
        ),
        "dashboard_auth": (
            "plobi_cli.dashboard_auth", "DashboardAuthProvider",
            "plobi_cli.dashboard_auth", "register_provider",
            "dashboard-auth provider", True, False, True,
        ),
        "video_gen": (
            "agent.video_gen_provider", "VideoGenProvider",
            "agent.video_gen_registry", "register_provider",
            "video_gen provider", False, False, False,
        ),
        "web_search": (
            "agent.web_search_provider", "WebSearchProvider",
            "agent.web_search_registry", "register_provider",
            "web provider", False, False, False,
        ),
        "browser": (
            "agent.browser_provider", "BrowserProvider",
            "agent.browser_registry", "register_provider",
            "browser provider", False, False, False,
        ),
        "secret_source": (
            "agent.secret_sources.base", "SecretSource",
            "agent.secret_sources.registry", "register_source",
            "secret source", False, True, False,
        ),
        "tts": (
            "agent.tts_provider", "TTSProvider",
            "agent.tts_registry", "register_provider",
            "TTS provider", False, False, False,
        ),
        "transcription": (
            "agent.transcription_provider", "TranscriptionProvider",
            "agent.transcription_registry", "register_provider",
            "transcription provider", False, False, False,
        ),
    }

    def register_provider(self, category: str, provider) -> bool:
        """Unified entry point for registering a plugin provider or source.

        ``category`` must be a key in :attr:`_PROVIDER_REGISTRY_SPECS`
        (``image_gen``, ``dashboard_auth``, ``video_gen``, ``web_search``,
        ``browser``, ``secret_source``, ``tts``, ``transcription``).
        Misbehaving providers are logged at WARNING and ignored so a broken
        plugin cannot crash the host.
        """
        spec = self._PROVIDER_REGISTRY_SPECS.get(category)
        if spec is None:
            logger.warning(
                "Plugin '%s' tried to register unknown provider category %r. Ignoring.",
                self.manifest.name, category,
            )
            return False

        (
            base_mod_name, base_cls_name,
            reg_mod_name, reg_fn_name,
            label, catch_value_error, check_bool_result, log_display_name,
        ) = spec
        base_cls = getattr(importlib.import_module(base_mod_name), base_cls_name)
        reg_fn = getattr(importlib.import_module(reg_mod_name), reg_fn_name)

        if not isinstance(provider, base_cls):
            logger.warning(
                "Plugin '%s' tried to register a %s that does not inherit from %s. Ignoring.",
                self.manifest.name, label, base_cls_name,
            )
            return False

        if catch_value_error:
            try:
                result = reg_fn(provider)
            except (TypeError, ValueError) as e:
                logger.warning(
                    "Plugin '%s' failed to register %s %r: %s",
                    self.manifest.name, label, getattr(provider, "name", "?"), e,
                )
                return False
        else:
            result = reg_fn(provider)

        if check_bool_result and not result:
            return False

        if log_display_name:
            logger.info(
                "Plugin '%s' registered %s: %s (%s)",
                self.manifest.name, label, provider.name, getattr(provider, "display_name", ""),
            )
        else:
            logger.info(
                "Plugin '%s' registered %s: %s",
                self.manifest.name, label, provider.name,
            )
        return True

    def register_image_gen_provider(self, provider) -> None:
        """Register an image generation backend (:class:`agent.image_gen_provider.ImageGenProvider`)."""
        self.register_provider("image_gen", provider)

    def register_dashboard_auth_provider(self, provider) -> None:
        """Register a dashboard authentication provider (:class:`plobi_cli.dashboard_auth.DashboardAuthProvider`)."""
        self.register_provider("dashboard_auth", provider)

    def register_video_gen_provider(self, provider) -> None:
        """Register a video generation backend (:class:`agent.video_gen_provider.VideoGenProvider`)."""
        self.register_provider("video_gen", provider)

    def register_web_search_provider(self, provider) -> None:
        """Register a web search/extract backend (:class:`agent.web_search_provider.WebSearchProvider`)."""
        self.register_provider("web_search", provider)

    def register_browser_provider(self, provider) -> None:
        """Register a cloud browser backend (:class:`agent.browser_provider.BrowserProvider`)."""
        self.register_provider("browser", provider)

    def register_secret_source(self, source) -> None:
        """Register an external secret-manager backend (:class:`agent.secret_sources.base.SecretSource`)."""
        self.register_provider("secret_source", source)

    def register_tts_provider(self, provider) -> None:
        """Register a text-to-speech backend (:class:`agent.tts_provider.TTSProvider`)."""
        self.register_provider("tts", provider)

    def register_transcription_provider(self, provider) -> None:
        """Register a speech-to-text backend (:class:`agent.transcription_provider.TranscriptionProvider`)."""
        self.register_provider("transcription", provider)

    # -- platform adapter registration ---------------------------------------

    def register_platform(
        self,
        name: str,
        label: str,
        adapter_factory: Callable,
        check_fn: Callable,
        validate_config: Callable | None = None,
        required_env: list | None = None,
        install_hint: str = "",
        **entry_kwargs: Any,
    ) -> None:
        """Register a gateway platform adapter.

        The adapter_factory receives a ``PlatformConfig`` and returns a
        ``BasePlatformAdapter`` subclass instance.  The gateway calls
        ``check_fn()`` before instantiation to verify dependencies.

        Extra keyword arguments are forwarded to ``PlatformEntry`` (e.g.
        ``setup_fn``, ``emoji``, ``allowed_users_env``, ``platform_hint``).
        Unknown keys raise TypeError from the dataclass constructor.

        Example::

            ctx.register_platform(
                name="irc",
                label="IRC",
                adapter_factory=lambda cfg: IRCAdapter(cfg),
                check_fn=lambda: True,
                emoji="💬",
                setup_fn=irc_interactive_setup,
            )
        """
        from gateway.platform_registry import platform_registry, PlatformEntry

        entry_kwargs.setdefault("plugin_name", self.manifest.name)
        entry = PlatformEntry(
            name=name,
            label=label,
            adapter_factory=adapter_factory,
            check_fn=check_fn,
            validate_config=validate_config,
            required_env=required_env or [],
            install_hint=install_hint,
            source="plugin",
            **entry_kwargs,
        )
        platform_registry.register(entry)
        self._manager._plugin_platform_names.add(name)
        logger.debug(
            "Plugin %s registered platform: %s",
            self.manifest.name,
            name,
        )

    # -- slack action handler registration ----------------------------------

    def register_slack_action_handler(
        self,
        action_id: Any,
        callback: Callable,
    ) -> None:
        """Register a Slack Block Kit action handler from a plugin.

        Plobi' Slack adapter wires registered handlers into its
        ``slack_bolt.AsyncApp`` at connect time. The callback is invoked
        when a user clicks a button (or interacts with another Block Kit
        action element) whose ``action_id`` matches.

        Callback signature follows the slack_bolt convention::

            async def handler(ack, body, action) -> None:
                await ack()  # required, within 3 seconds
                ...

        Args:
            action_id: Whatever ``slack_bolt.App.action()`` accepts —
                a literal ``action_id`` string, a compiled ``re.Pattern``
                for matching multiple ids, or a constraint dict
                (e.g. ``{"action_id": "...", "block_id": "..."}``).
            callback: Async callable receiving ``(ack, body, action)``.

        Raises:
            ValueError: if ``callback`` is not callable, or ``action_id``
                is empty/None.

        Example::

            async def _on_approve(ack, body, action):
                await ack()
                # apply some workflow keyed on action["value"]

            ctx.register_slack_action_handler("inbox_sweep_approve", _on_approve)
        """
        if not callable(callback):
            raise ValueError(
                f"Plugin '{self.manifest.name}' tried to register a Slack "
                f"action handler with a non-callable callback."
            )
        if action_id is None or (isinstance(action_id, str) and not action_id.strip()):
            raise ValueError(
                f"Plugin '{self.manifest.name}' tried to register a Slack "
                f"action handler with an empty action_id."
            )
        self._manager._slack_action_handlers.append(
            (action_id, callback, self.manifest.name)
        )
        logger.debug(
            "Plugin %s registered Slack action handler: %s",
            self.manifest.name,
            action_id,
        )

    # -- hook registration --------------------------------------------------

    # -- auxiliary task registration ---------------------------------------

    def register_auxiliary_task(
        self,
        key: str,
        *,
        display_name: str,
        description: str,
        defaults: Optional[Dict[str, Any]] = None,
    ) -> None:
        """Register a plugin-defined auxiliary LLM task.

        Auxiliary tasks are LLM-backed side jobs (vision analysis, web extraction,
        compression, smart-approval, etc.) that route through ``auxiliary_client.py``.
        Each task has its own ``auxiliary.<key>`` config block where users can
        pin a provider/model independent of the main chat model.

        Plugins use this to declare their own auxiliary tasks without touching
        core files. After registration, the task:

          - Appears in the ``plobi model → Configure auxiliary models`` picker
          - Has its provider/model/base_url/api_key bridged from config.yaml to
            ``AUXILIARY_<KEY_UPPER>_*`` env vars at gateway startup
          - Gets default routing fields (provider="auto", model="", etc.) merged
            into loaded configs so ``cfg.get("auxiliary", {}).get(key)`` works

        Args:
            key: stable task key (snake_case). Used in config ``auxiliary.<key>``
                and env vars ``AUXILIARY_<KEY_UPPER>_*``. Must not shadow a
                built-in task key (vision, compression, web_extract, approval,
                mcp, title_generation, skills_hub, curator).
            display_name: human-readable name shown in the picker.
            description: short one-line description shown next to the name.
            defaults: optional dict of default routing fields. Recognized keys:
                ``provider`` (default "auto"), ``model`` (default ""),
                ``base_url`` (default ""), ``api_key`` (default ""),
                ``timeout`` (default 60), ``extra_body`` (default {}),
                plus any task-specific extras (e.g. ``download_timeout``).
                Unknown keys are preserved verbatim — the plugin owns the
                schema for its own task.

        Raises:
            ValueError: if *key* is empty, contains invalid characters, or
                shadows a built-in auxiliary task key.

        Example:
            ctx.register_auxiliary_task(
                key="memory_retain_filter",
                display_name="Memory retain filter",
                description="hindsight pre-retain dedup/extract",
                defaults={"provider": "auto", "timeout": 30},
            )
        """
        # Validate key shape
        if not key or not isinstance(key, str):
            raise ValueError(
                f"Plugin '{self.manifest.name}' tried to register auxiliary task "
                f"with invalid key {key!r}"
            )
        if not all(c.isalnum() or c == "_" for c in key):
            raise ValueError(
                f"Plugin '{self.manifest.name}' auxiliary task key {key!r} "
                f"must contain only alphanumeric characters and underscores"
            )

        # Lazy import to avoid circular: plobi_cli.main imports plugins indirectly
        from plobi_cli.main import _AUX_TASKS as _BUILTIN_AUX_TASKS

        builtin_keys = {k for k, _name, _desc in _BUILTIN_AUX_TASKS}
        if key in builtin_keys:
            raise ValueError(
                f"Plugin '{self.manifest.name}' cannot register auxiliary task "
                f"{key!r} — that key is reserved for a built-in task. "
                f"Pick a plugin-namespaced key (e.g. '{self.manifest.name}_{key}')."
            )

        # Reject duplicate registrations across plugins
        existing = self._manager._aux_tasks.get(key)
        if existing is not None and existing.get("plugin") != self.manifest.name:
            raise ValueError(
                f"Plugin '{self.manifest.name}' cannot register auxiliary task "
                f"{key!r} — already registered by plugin "
                f"'{existing.get('plugin')}'"
            )

        # Normalize defaults — plugin owns the schema, but we ensure routing
        # fields exist with sensible types so consumers don't crash.
        merged_defaults: Dict[str, Any] = {
            "provider": "auto",
            "model": "",
            "base_url": "",
            "api_key": "",
            "timeout": 60,
            "extra_body": {},
        }
        if defaults:
            for k, v in defaults.items():
                merged_defaults[k] = v

        self._manager._aux_tasks[key] = {
            "key": key,
            "display_name": display_name,
            "description": description,
            "defaults": merged_defaults,
            "plugin": self.manifest.name,
        }
        logger.debug(
            "Plugin %s registered auxiliary task: %s (%s)",
            self.manifest.name,
            key,
            display_name,
        )

    def register_hook(self, hook_name: str, callback: Callable) -> None:
        """Register a lifecycle hook callback.

        Unknown hook names produce a warning but are still stored so
        forward-compatible plugins don't break.
        """
        if hook_name not in VALID_HOOKS:
            logger.warning(
                "Plugin '%s' registered unknown hook '%s' "
                "(valid: %s)",
                self.manifest.name,
                hook_name,
                ", ".join(sorted(VALID_HOOKS)),
            )
        self._manager._hooks.setdefault(hook_name, []).append(callback)
        logger.debug("Plugin %s registered hook: %s", self.manifest.name, hook_name)

    # -- 统一上下文注入点（阶段一 · 德彧 12-06）-------------------------------

    def register_context_provider(
        self,
        fn: Callable,
        *,
        key: Optional[str] = None,
        priority: int = 100,
        scope: str = "turn",
        position: str = "suffix",
    ) -> Optional[Any]:
        """把一段上下文片段挂到**唯一的**插入点（见 ``agent/context_providers.py``）。

        语义：

        * ``fn(context)`` 返回文本片段（``None`` / 空串 ⇒ 本轮不注入）。
          ``context`` 里有 ``user_message`` / ``agent`` / ``messages`` / ``base`` 等本轮现场。
        * 同一 ``key`` 后注册覆盖先注册（默认 key 为 ``"<插件>:<函数名>"``）。
        * 全部片段按 ``priority`` 升序拼接，超总字符预算时从低优先级开始裁剪。
        * 只能进 user message 的 API-call-time 副本，**永不**进 system prompt。

        与 ``register_hook("pre_llm_call", …)`` 的区别：钩子是历史接口（保留兼容，
        一条一条拼），provider 是统一接口（有 key、有顺序、有预算）。
        """
        provider = self._manager.context_providers().register(
            fn,
            key=key,
            priority=priority,
            scope=scope,
            position=position,
            plugin=self.manifest.key or self.manifest.name,
        )
        if provider is not None:
            logger.debug(
                "Plugin %s registered context provider: %s",
                self.manifest.name,
                provider.key,
            )
        return provider

    # -- middleware registration -------------------------------------------

    def register_middleware(self, kind: str, callback: Callable) -> None:
        """Register a behavior-changing middleware callback.

        Middleware is separate from observer hooks: request middleware may
        rewrite the effective payload, and execution middleware may wrap the
        real callback. Unknown kinds are stored for forward compatibility but
        warned so plugin authors can catch typos.
        """
        if kind not in VALID_MIDDLEWARE:
            logger.warning(
                "Plugin '%s' registered unknown middleware '%s' "
                "(valid: %s)",
                self.manifest.name,
                kind,
                ", ".join(sorted(VALID_MIDDLEWARE)),
            )
        self._manager._middleware.setdefault(kind, []).append(callback)
        logger.debug("Plugin %s registered middleware: %s", self.manifest.name, kind)

    # -- skill registration -------------------------------------------------

    def register_skill(
        self,
        name: str,
        path: Path,
        description: str = "",
    ) -> None:
        """Register a read-only skill provided by this plugin.

        The skill becomes resolvable as ``'<plugin_name>:<name>'`` via
        ``skill_view()``.  It does **not** enter the flat
        ``~/.plobi/skills/`` tree and is **not** listed in the system
        prompt's ``<available_skills>`` index — plugin skills are
        opt-in explicit loads only.

        Raises:
            ValueError: if *name* contains ``':'`` or invalid characters.
            FileNotFoundError: if *path* does not exist.
        """
        from agent.skill_utils import _NAMESPACE_RE

        if ":" in name:
            raise ValueError(
                f"Skill name '{name}' must not contain ':' "
                f"(the namespace is derived from the plugin name "
                f"'{self.manifest.name}' automatically)."
            )
        if not name or not _NAMESPACE_RE.match(name):
            raise ValueError(
                f"Invalid skill name '{name}'. Must match [a-zA-Z0-9_-]+."
            )
        if not path.exists():
            raise FileNotFoundError(f"SKILL.md not found at {path}")

        qualified = f"{self.manifest.name}:{name}"
        self._manager._plugin_skills[qualified] = {
            "path": path,
            "plugin": self.manifest.name,
            "bare_name": name,
            "description": description,
        }
        logger.debug(
            "Plugin %s registered skill: %s",
            self.manifest.name, qualified,
        )

    def register_mcp_server(self, name: str, config: Dict[str, Any]) -> None:
        """Register an MCP server contributed by this plugin."""
        server_name = str(name or "").strip()
        if not server_name or not isinstance(config, dict):
            logger.warning(
                "Plugin '%s' tried to register an invalid MCP server %r. Ignoring.",
                self.manifest.name, name,
            )
            return
        self._manager._plugin_mcp_servers[server_name] = dict(config)
        logger.debug(
            "Plugin '%s' registered MCP server: %s",
            self.manifest.name, server_name,
        )


# ---------------------------------------------------------------------------
# PluginManager
# ---------------------------------------------------------------------------

class PluginManager:
    """Central manager that discovers, loads, and invokes plugins."""

    def __init__(self) -> None:
        self._plugins: Dict[str, LoadedPlugin] = {}
        self._hooks: Dict[str, List[Callable]] = {}
        self._middleware: Dict[str, List[Callable]] = {}
        self._plugin_tool_names: Set[str] = set()
        self._plugin_platform_names: Set[str] = set()
        self._cli_commands: Dict[str, dict] = {}
        self._context_engine = None  # Set by a plugin via register_context_engine()
        # 统一上下文注入点（阶段一）：所有 provider 都排在这一张表里，由
        # agent/context_providers.py 的 collect/render 唯一求值。
        self._context_providers_registry: Optional[Any] = None
        self._plugin_commands: Dict[str, dict] = {}  # Slash commands registered by plugins
        self._discovered: bool = False
        self._cli_ref = None  # Set by CLI after plugin discovery
        # Plugin skill registry: qualified name → metadata dict.
        self._plugin_skills: Dict[str, Dict[str, Any]] = {}
        # Plugin-contributed MCP servers: server_name → server config dict.
        self._plugin_mcp_servers: Dict[str, Dict[str, Any]] = {}
        # Plugin-registered auxiliary tasks: key → {key, display_name,
        # description, defaults, plugin}. See PluginContext.register_auxiliary_task.
        self._aux_tasks: Dict[str, Dict[str, Any]] = {}
        # Slack Block Kit action handlers registered by plugins. Each entry
        # is (matcher, callback, plugin_name); the Slack adapter wires them
        # into its slack_bolt App at connect() time. ``matcher`` is whatever
        # ``app.action()`` accepts (a literal action_id string, a compiled
        # ``re.Pattern``, or a constraint dict); ``callback`` is an async
        # function with the slack_bolt signature ``(ack, body, action)``.
        self._slack_action_handlers: List[tuple] = []

    # -----------------------------------------------------------------------
    # 统一上下文注入点（阶段一）
    # -----------------------------------------------------------------------

    def context_providers(self):
        """当前进程的上下文 provider 注册表（宿主 4 份来源已预置）。

        懒建：第一次取用时才建表并登记宿主 provider（时间 / 记忆 / 插件钩子上下文 /
        工作台快照）。``discover_and_load(force=True)`` 会把表丢掉重建 ⇒ 被禁用的
        插件下一轮就真的不再注入。
        """
        registry = self._context_providers_registry
        if registry is None:
            from agent.context_providers import (
                ContextProviderRegistry,
                register_host_providers,
            )

            registry = register_host_providers(ContextProviderRegistry())
            self._context_providers_registry = registry
        return registry

    def register_context_provider(
        self,
        fn: Callable,
        *,
        key: Optional[str] = None,
        priority: int = 100,
        scope: str = "turn",
        position: str = "suffix",
        plugin: Optional[str] = None,
    ):
        """模块级注册面：插件不经过 ``ctx`` 也能挂 provider。

        归属（``plugin``）默认取 ``fn.__module__``，用于重载/禁用时精确摘除。
        """
        owner = plugin or getattr(fn, "__module__", "") or "external"
        return self.context_providers().register(
            fn,
            key=key,
            priority=priority,
            scope=scope,
            position=position,
            plugin=owner,
        )

    # -----------------------------------------------------------------------
    # Public
    # -----------------------------------------------------------------------

    def discover_and_load(self, force: bool = False) -> None:
        """Scan all plugin sources and load each plugin found.

        When ``force`` is true, clear cached discovery state first so config
        changes or newly-added bundled backends become visible in long-lived
        sessions without requiring a full agent restart.
        """
        if self._discovered and not force:
            return
        if env_var_enabled("PLOBI_SAFE_MODE"):
            logger.info("PLOBI_SAFE_MODE=1 — plugin discovery skipped")
            self._discovered = True
            return
        if force:
            # Deregister previously registered plugin tools from tools.registry
            # so disabling or uninstalling a plugin immediately removes its tools
            # from the runtime tool registry (not just from _plugin_tool_names).
            if self._plugin_tool_names:
                try:
                    from tools.registry import registry as _tool_registry
                    for _tname in list(self._plugin_tool_names):
                        _tool_registry.deregister(_tname)
                except Exception:
                    logger.debug("Failed to deregister old plugin tools", exc_info=True)
            self._plugins.clear()
            self._hooks.clear()
            self._middleware.clear()
            self._plugin_tool_names.clear()
            self._plugin_platform_names.clear()
            self._cli_commands.clear()
            self._plugin_commands.clear()
            self._plugin_skills.clear()
            self._plugin_mcp_servers.clear()
            self._aux_tasks.clear()
            self._slack_action_handlers.clear()
            self._context_engine = None
            # 统一上下文注入点：整表重建（宿主 4 份来源在下次取用时重新登记），
            # 这样被禁用/删掉的插件 provider 立刻不再注入 —— 关掉就真的没有。
            self._context_providers_registry = None
            try:
                import model_tools as _mt
                _mt._clear_tool_defs_cache()
            except Exception:
                pass
        # Set the flag up front as a re-entrancy guard (a plugin's register()
        # can transitively trigger discovery again), but reset it if the sweep
        # raises so a failed scan is NOT cached as "discovered with an empty
        # registry" — callers swallow the exception and would otherwise be
        # permanently stranded on the early-return above (the "No web provider
        # configured" class of failures).
        self._discovered = True
        try:
            self._discover_and_load_inner()
        except BaseException:
            self._discovered = False
            raise

    def _discover_and_load_inner(self) -> None:
        """The actual discovery sweep — see :meth:`discover_and_load`."""
        manifests: List[PluginManifest] = []

        # 1. Bundled plugins (<repo>/plugins/<name>/)
        #
        # Repo-shipped plugins live next to plobi_cli/. Two layouts are
        # supported (see ``_scan_directory`` for details):
        #
        #   - flat: ``plugins/disk-cleanup/plugin.yaml`` (standalone)
        #   - category: ``plugins/image_gen/openai/plugin.yaml`` (backend)
        #
        # ``context_engine/``, ``model-providers/``, and ``cron_providers/`` are
        # skipped at the top level — they have their own discovery systems
        # (providers/__init__.py, plugins/cron_providers/__init__.py).
        # ``platforms/`` is a category holding platform adapters (scanned one
        # level deeper below).
        #
        # ``memory/`` is **no longer skipped**: memory providers are ordinary
        # plugin rows now (可逐个启停、可贡献 slot). The general loader still
        # does not import their modules — ``plugins/memory/__init__.py`` owns
        # loading for the ``MemoryProvider`` contract (see the ``kind: memory``
        # branch below) — but their manifests must reach the registry so the
        # plugin screen, ``plugins enable/disable`` and slot contributions can
        # see them. 裁定：P0/P1 硬阻塞清理（memory 扫描跳过 / 无 per-provider
        # 启停 / 记忆插件无法贡献 slot）。
        #
        # ``cron_providers/`` must stay in this set: its providers register
        # through ``plugins.cron_providers`` (``discover_cron_schedulers`` /
        # ``load_cron_scheduler``, selected by ``cron.provider``), and their
        # ``register(ctx)`` expects a cron-provider-aware context
        # (``ctx.register_cron_scheduler``). Letting the general loader import
        # them raised "Failed to load plugin 'chronos': 'PluginContext' object
        # has no attribute 'register_cron_scheduler'" on every startup.
        repo_plugins = get_bundled_plugins_dir()
        logger.debug("Scanning bundled plugins: %s", repo_plugins)
        bundled = self._scan_directory(
            repo_plugins,
            source="bundled",
            skip_names={
                "context_engine",
                "platforms",
                "model-providers",
                "cron_providers",
            },
        )
        logger.debug("  bundled (top-level): %d manifest(s)", len(bundled))
        manifests.extend(bundled)
        bundled_platforms = self._scan_directory(
            repo_plugins / "platforms", source="bundled"
        )
        logger.debug("  bundled/platforms: %d manifest(s)", len(bundled_platforms))
        manifests.extend(bundled_platforms)

        # 2. User plugins (~/.plobi/plugins/)
        user_dir = get_plobi_home() / "plugins"
        logger.debug("Scanning user plugins: %s", user_dir)
        user_manifests = self._scan_directory(user_dir, source="user")
        logger.debug("  user: %d manifest(s)", len(user_manifests))
        manifests.extend(user_manifests)

        # 3. Project plugins (./.plobi/plugins/)
        if _env_enabled("PLOBI_ENABLE_PROJECT_PLUGINS"):
            project_dir = Path.cwd() / ".plobi" / "plugins"
            logger.debug("Scanning project plugins: %s", project_dir)
            project_manifests = self._scan_directory(project_dir, source="project")
            logger.debug("  project: %d manifest(s)", len(project_manifests))
            manifests.extend(project_manifests)
        else:
            logger.debug(
                "Project plugins disabled (set PLOBI_ENABLE_PROJECT_PLUGINS=1 to enable)"
            )

        # 4. Pip / entry-point plugins
        ep_manifests = self._scan_entry_points()
        logger.debug("  entrypoints: %d manifest(s)", len(ep_manifests))
        manifests.extend(ep_manifests)

        # Load each manifest (skip user-disabled plugins).
        # Later sources override earlier ones on key collision — user
        # plugins take precedence over bundled, project plugins take
        # precedence over user. Dedup here so we only load the final
        # winner. Keys are path-derived (``image_gen/openai``,
        # ``disk-cleanup``) so ``tts/openai`` and ``image_gen/openai``
        # don't collide even when both manifests say ``name: openai``.
        disabled = _normalize_plugin_keys(_get_disabled_plugins())
        uninstalled = _normalize_plugin_keys(_get_uninstalled_plugins())
        enabled = _normalize_plugin_keys(_get_enabled_plugins())  # None = opt-in default
        winners: Dict[str, PluginManifest] = {}
        for manifest in manifests:
            winners[manifest.key or manifest.name] = manifest
        for manifest in winners.values():
            lookup_key = manifest.key or manifest.name

            # Truly uninstalled bundled plugins are completely omitted from runtime.
            if manifest.source == "bundled" and (
                lookup_key in uninstalled or manifest.name in uninstalled
            ):
                logger.debug("Skipping uninstalled bundled plugin '%s'", lookup_key)
                continue

            # Explicit disable always wins (matches on key or on legacy
            # bare name for back-compat with existing user configs).
            if lookup_key in disabled or manifest.name in disabled:
                loaded = LoadedPlugin(manifest=manifest, enabled=False)
                loaded.error = "disabled via config"
                self._plugins[lookup_key] = loaded
                logger.debug("Skipping disabled plugin '%s'", lookup_key)
                continue

            # Memory provider plugins (``plugins/memory/<name>/`` and the
            # historic ``kind: exclusive`` form) are imported by
            # ``plugins/memory``'s own registry. The general loader records the
            # manifest for introspection (plugin screen, enable/disable, slot
            # contributions) but never imports the module, so a provider's
            # ``register(ctx)`` — which expects ``ctx.register_memory_provider``
            # — never runs against a general ``PluginContext``.
            if manifest.kind in ("exclusive", "memory"):
                if manifest.kind == "memory":
                    # 记忆 provider 是**可逐个启停的一等插件行**：默认装着即可用
                    # （bundled 八家不需要先 opt-in，provider 选择器按这个前提
                    # 工作），``plugins.disabled`` 是关闭键；命中关闭的条目已在上
                    # 面的 disabled 分支带着 error 记过一笔。这里只把"开关状态"
                    # 如实写进 loaded.enabled —— slot 贡献（
                    # ``get_plugin_slot_contributions``）与插件页都按它判断，
                    # 而 module 始终由 plugins/memory 导入，不经通用装载器。
                    loaded = LoadedPlugin(manifest=manifest, enabled=True)
                else:
                    loaded = LoadedPlugin(manifest=manifest, enabled=False)
                    loaded.error = (
                        "exclusive plugin — activate via <category>.provider config"
                    )
                self._plugins[lookup_key] = loaded
                logger.debug(
                    "Recorded '%s' (%s): module loading owned by category discovery",
                    lookup_key,
                    manifest.kind,
                )
                continue

            # Model provider plugins are loaded by providers/__init__.py
            # (its own lazy discovery keyed off first get_provider_profile()
            # call). We record the manifest here for introspection but do
            # not import the module — a second import would create two
            # ProviderProfile instances and break the "last writer wins"
            # override semantics between bundled and user plugins.
            if manifest.kind == "model-provider":
                loaded = LoadedPlugin(manifest=manifest, enabled=True)
                self._plugins[lookup_key] = loaded
                logger.debug(
                    "Skipping '%s' (model-provider, handled by providers/ discovery)",
                    lookup_key,
                )
                continue

            # Guest-surface plugins are declarations, not code: the manifest
            # says how one external AI app is installed, identified, driven and
            # where its sessions live. agent/guest_plugins.py reads them and
            # folds them into vendor_registry's tables, so there is nothing to
            # import here — importing would just look for an __init__.py that
            # this plugin kind deliberately does not have.
            if manifest.kind == "guest-surface":
                loaded = LoadedPlugin(manifest=manifest, enabled=True)
                self._plugins[lookup_key] = loaded
                logger.debug(
                    "Skipping '%s' (guest-surface, handled by agent/guest_plugins.py)",
                    lookup_key,
                )
                continue

            # Built-in backends auto-load — they ship with plobi and must
            # just work. Selection among them (e.g. which image_gen backend
            # services calls) is driven by ``<category>.provider`` config,
            # enforced by the tool wrapper.
            if manifest.source == "bundled" and manifest.kind == "backend":
                self._load_plugin(manifest)
                continue

            # Bundled platform plugins (gateway adapters: telegram, discord,
            # feishu, teams, ...) are registered LAZILY. Their modules import
            # heavy, platform-specific SDKs at module level (lark_oapi,
            # microsoft_teams, discord.py, slack_bolt, ...), so eagerly loading
            # all ~20 of them added several seconds to every `plobi`
            # invocation — including plain `plobi chat`, which never touches a
            # gateway platform. Instead we register a cheap deferred loader in
            # the platform_registry keyed on the platform name; the real module
            # is imported only when the gateway / cron / setup / send_message
            # path actually asks for that platform. Every platform Plobi ships
            # remains available out of the box — it just loads on first use.
            if manifest.source == "bundled" and manifest.kind == "platform":
                self._register_deferred_platform(manifest)
                continue

            # Everything else (standalone, user-installed backends,
            # entry-point plugins) is opt-in via plugins.enabled.
            # Accept both the path-derived key and the legacy bare name
            # so existing configs keep working.
            is_enabled = (
                enabled is not None
                and (lookup_key in enabled or manifest.name in enabled)
            )
            if not is_enabled:
                loaded = LoadedPlugin(manifest=manifest, enabled=False)
                loaded.error = (
                    "not enabled in config (run `plobi plugins enable {}` to activate)"
                    .format(lookup_key)
                )
                self._plugins[lookup_key] = loaded
                logger.debug(
                    "Skipping '%s' (not in plugins.enabled)", lookup_key
                )
                continue
            self._load_plugin(manifest)

        if manifests:
            logger.info(
                "Plugin discovery complete: %d found, %d enabled",
                len(self._plugins),
                sum(1 for p in self._plugins.values() if p.enabled),
            )

    # -----------------------------------------------------------------------
    # Directory scanning
    # -----------------------------------------------------------------------

    def _scan_directory(
        self,
        path: Path,
        source: str,
        skip_names: Optional[Set[str]] = None,
    ) -> List[PluginManifest]:
        """Read ``plugin.yaml`` manifests from subdirectories of *path*.

        Supports two layouts, mixed freely:

        * **Flat** — ``<root>/<plugin-name>/plugin.yaml``. Key is
          ``<plugin-name>`` (e.g. ``disk-cleanup``).
        * **Category** — ``<root>/<category>/<plugin-name>/plugin.yaml``,
          where the ``<category>`` directory itself has no ``plugin.yaml``.
          Key is ``<category>/<plugin-name>`` (e.g. ``image_gen/openai``).
          Depth is capped at two segments.

        *skip_names* is an optional allow-list of names to ignore at the
        top level (kept for back-compat; the current call sites no longer
        pass it now that categories are first-class).
        """
        return self._scan_directory_level(
            path, source, skip_names=skip_names, prefix="", depth=0
        )

    def _scan_directory_level(
        self,
        path: Path,
        source: str,
        *,
        skip_names: Optional[Set[str]],
        prefix: str,
        depth: int,
    ) -> List[PluginManifest]:
        """Recursive implementation of :meth:`_scan_directory`.

        ``prefix`` is the category path already accumulated ("" at root,
        "image_gen" one level in). ``depth`` is the recursion depth; we
        cap at 2 so ``<root>/a/b/c/`` is ignored.
        """
        manifests: List[PluginManifest] = []
        if not path.is_dir():
            return manifests

        for child in sorted(path.iterdir()):
            if not child.is_dir():
                continue
            if depth == 0 and skip_names and child.name in skip_names:
                continue
            manifest_file = child / "plugin.yaml"
            if not manifest_file.exists():
                manifest_file = child / "plugin.yml"

            if manifest_file.exists():
                manifest = self._parse_manifest(
                    manifest_file, child, source, prefix
                )
                if manifest is not None:
                    manifests.append(manifest)
                continue

            # No manifest at this level. If we're still within the depth
            # cap, treat this directory as a category namespace and recurse
            # one level in looking for children with manifests.
            if depth >= 1:
                logger.debug("Skipping %s (no plugin.yaml, depth cap reached)", child)
                continue

            sub_prefix = f"{prefix}/{child.name}" if prefix else child.name
            manifests.extend(
                self._scan_directory_level(
                    child,
                    source,
                    skip_names=None,
                    prefix=sub_prefix,
                    depth=depth + 1,
                )
            )

        return manifests

    def _parse_manifest(
        self,
        manifest_file: Path,
        plugin_dir: Path,
        source: str,
        prefix: str,
    ) -> Optional[PluginManifest]:
        """Parse a single ``plugin.yaml`` into a :class:`PluginManifest`.

        Returns ``None`` on parse failure (logs a warning).
        """
        try:
            if yaml is None:
                logger.warning("PyYAML not installed – cannot load %s", manifest_file)
                return None
            data = fast_safe_load(manifest_file.read_text(encoding="utf-8")) or {}

            name = data.get("name", plugin_dir.name)
            key = f"{prefix}/{plugin_dir.name}" if prefix else name

            raw_kind = data.get("kind", "standalone")
            if not isinstance(raw_kind, str):
                raw_kind = "standalone"
            kind = raw_kind.strip().lower()
            if kind not in _VALID_PLUGIN_KINDS:
                logger.warning(
                    "Plugin %s: unknown kind '%s' (valid: %s); treating as 'standalone'",
                    key, raw_kind, ", ".join(sorted(_VALID_PLUGIN_KINDS)),
                )
                kind = "standalone"

            # **数据根声明**：通用字段，任何插件都能写。宿主只读不猜、更不代建 ——
            # 从前宿主替插件解析"数据放哪"（`plobi/mind/paths.py` 那套），插件搬出去以后
            # 那套解析没有意义，所以改成"谁的数据谁声明"。相对路径 ⇒ 视为没声明并说清
            # （相对谁全凭 cwd，宁可当没写也不猜）。
            declared_data_root = ""
            raw_data_root = data.get("data_root")
            if raw_data_root is not None:
                if isinstance(raw_data_root, str) and raw_data_root.strip():
                    candidate = Path(os.path.expandvars(raw_data_root.strip())).expanduser()
                    if candidate.is_absolute():
                        declared_data_root = str(candidate)
                    else:
                        logger.warning(
                            "Plugin %s: data_root %r is not an absolute path — "
                            "treated as undeclared",
                            key,
                            raw_data_root,
                        )
                else:
                    logger.warning(
                        "Plugin %s: data_root must be a non-empty string, got %r — "
                        "treated as undeclared",
                        key,
                        raw_data_root,
                    )

            # **基础记忆能力档位**（`basic_memory_access: none|read|write`）：
            # 与 `kind` / `data_root` 平级的声明字段。这里只负责"读出来、记住它
            # 到底写没写"；真正的装配期裁剪、write 档互斥、升降档对账在
            # `agent/basic_memory_tier.py`。写错值 ⇒ 当 `none`（fail closed，
            # 绝不猜成 write）。
            declared_basic_memory_access = "none"
            declared_basic_memory_access_seen = False
            raw_basic_memory_access = data.get("basic_memory_access")
            if raw_basic_memory_access is not None:
                declared_basic_memory_access_seen = True
                if is_valid_tier(raw_basic_memory_access):
                    declared_basic_memory_access = normalize_tier(raw_basic_memory_access)
                else:
                    logger.warning(
                        "Plugin %s: basic_memory_access %r is not one of %s — "
                        "treated as 'none'",
                        key,
                        raw_basic_memory_access,
                        "/".join(BASIC_MEMORY_TIERS),
                    )

            # Auto-coerce memory providers to kind="memory" so they're routed
            # to plugins/memory discovery for module loading instead of being
            # imported by the general PluginManager (which has no
            # register_memory_provider on PluginContext). Mirrors the
            # heuristic in plugins/memory/__init__.py:_is_memory_provider_dir.
            #
            # Three ways in, in order of authority:
            #   (a) the manifest **says so** (``provides_memory_provider: true``) —
            #       the plugin knows what it is; no guessing;
            #   (b) the bundled category (key prefix ``memory/``, whose dirs
            #       always are providers);
            #   (c) a user-installed single dir that *looks* like one (source
            #       sniffing — kept as fallback for manifests written before the
            #       explicit field existed).
            declared_memory_provider = data.get("provides_memory_provider") is True
            if (
                kind == "standalone"
                and "kind" not in data
                and declared_memory_provider
            ):
                kind = "memory"
                logger.debug(
                    "Plugin %s: declares provides_memory_provider — kind='memory'",
                    key,
                )
            elif kind == "standalone" and "kind" not in data:
                if prefix and prefix.split("/")[-1] == "memory":
                    kind = "memory"
                    logger.debug(
                        "Plugin %s: under plugins/memory/, treating as kind='memory'",
                        key,
                    )
                else:
                    init_file = plugin_dir / "__init__.py"
                    if init_file.exists():
                        try:
                            source_text = init_file.read_text(errors="replace")[:8192]
                            if (
                                "register_memory_provider" in source_text
                                or "MemoryProvider" in source_text
                            ):
                                kind = "memory"
                                logger.debug(
                                    "Plugin %s: detected memory provider, "
                                    "treating as kind='memory'",
                                    key,
                                )
                            elif (
                                "register_provider" in source_text
                                and "ProviderProfile" in source_text
                            ):
                                # Model provider plugin (calls register_provider()
                                # from ``providers`` with a ProviderProfile). Route
                                # to providers/__init__.py discovery.
                                kind = "model-provider"
                                logger.debug(
                                    "Plugin %s: detected model provider, "
                                    "treating as kind='model-provider'",
                                    key,
                                )
                        except Exception:
                            pass

            # 档位只在"确实是记忆 provider"时有意义。声明了 read/write 却完全
            # 不像 provider ⇒ 如实告警（不静默吞掉，也不擅自替它改 kind）。
            if (
                declared_basic_memory_access != "none"
                and kind not in ("memory", "exclusive")
            ):
                logger.warning(
                    "Plugin %s: declares basic_memory_access=%s but is not a memory "
                    "provider (kind=%s) — the tier will have no effect",
                    key,
                    declared_basic_memory_access,
                    kind,
                )

            logger.debug(
                "Parsed manifest: key=%s name=%s kind=%s source=%s path=%s",
                key, name, kind, source, plugin_dir,
            )
            raw_toolsets = data.get("toolsets")
            declared_toolsets: List[Dict[str, Any]] = []
            if isinstance(raw_toolsets, list):
                for entry in raw_toolsets:
                    if isinstance(entry, dict) and str(entry.get("key") or "").strip():
                        declared_toolsets.append(entry)
            raw_skills = data.get("skills")
            declared_skills: List[Dict[str, Any]] = []
            if isinstance(raw_skills, list):
                for entry in raw_skills:
                    if isinstance(entry, dict) and str(entry.get("name") or "").strip():
                        declared_skills.append(entry)
                    elif isinstance(entry, str) and entry.strip():
                        declared_skills.append({"name": entry.strip()})
            raw_mcp_servers = data.get("mcp_servers")
            declared_mcp_servers: Dict[str, Dict[str, Any]] = {}
            if isinstance(raw_mcp_servers, dict):
                for srv_name, srv_cfg in raw_mcp_servers.items():
                    if isinstance(srv_name, str) and srv_name.strip() and isinstance(srv_cfg, dict):
                        declared_mcp_servers[srv_name.strip()] = dict(srv_cfg)
            raw_slots = data.get("slots")
            declared_slots: List[Dict[str, Any]] = []
            if isinstance(raw_slots, list):
                for entry in raw_slots:
                    if isinstance(entry, dict) and str(entry.get("slot") or "").strip():
                        declared_slots.append(entry)
            raw_config = data.get("config")
            declared_config: List[Dict[str, Any]] = []
            if isinstance(raw_config, list):
                for entry in raw_config:
                    if isinstance(entry, dict) and str(entry.get("key") or "").strip():
                        declared_config.append(entry)
            # 声明式上下文片段（阶段一）：`text:` 是静态片段，`template:` 用
            # `{workspace}` / `{plugin}` / `{user_message}` 等占位符渲染。两项都缺
            # ⇒ 丢掉这一条并说清（失败可见，不静默生效）。
            raw_context = data.get("context")
            declared_context: List[Dict[str, Any]] = []
            if isinstance(raw_context, list):
                for index, entry in enumerate(raw_context):
                    if not isinstance(entry, dict):
                        logger.warning(
                            "Plugin %s: context[%d] is not a mapping — ignored",
                            key,
                            index,
                        )
                        continue
                    has_text = isinstance(entry.get("text"), str)
                    has_template = isinstance(entry.get("template"), str)
                    if not (has_text or has_template):
                        logger.warning(
                            "Plugin %s: context[%d] declares neither text nor "
                            "template — ignored",
                            key,
                            index,
                        )
                        continue
                    declared_context.append(entry)
            # 深档能力清单（规格 §2.1）：**能力名是闭集** —— 不认识的名字 ⇒ 这个插件
            # **装不上**，且日志说清是哪个名字（失败可见，不静默忽略）。
            raw_permissions = data.get("permissions")
            declared_permissions: List[str] = []
            for entry in list(raw_permissions or []) if isinstance(raw_permissions, list) else []:
                name = str(entry or "").strip()
                if not name:
                    continue
                if name not in PLUGIN_CAPABILITIES:
                    logger.warning(
                        "Plugin %s: unknown capability %r (host knows: %s) — "
                        "not loading this plugin",
                        key,
                        name,
                        ", ".join(sorted(PLUGIN_CAPABILITIES)),
                    )
                    return None
                if name not in declared_permissions:
                    declared_permissions.append(name)
            # 可选的那几项：**同一张闭集**（规格 §2.4：可选 ≠ 可以自己发明能力名）。
            raw_optional = data.get("optional_permissions")
            optional_permissions: List[str] = []
            for entry in list(raw_optional or []) if isinstance(raw_optional, list) else []:
                name = str(entry or "").strip()
                if not name:
                    continue
                if name not in PLUGIN_CAPABILITIES:
                    logger.warning(
                        "Plugin %s: unknown optional capability %r (host knows: %s) — "
                        "not loading this plugin",
                        key,
                        name,
                        ", ".join(sorted(PLUGIN_CAPABILITIES)),
                    )
                    return None
                if name not in optional_permissions:
                    optional_permissions.append(name)
            raw_limits = data.get("limits")
            declared_limits: Dict[str, Any] = {}
            if isinstance(raw_limits, dict):
                declared_limits = raw_limits
            # **版本钉**（规格 §2.5）：`engines.plobi` —— 这个包要哪个版本的宿主。
            # 写法坏 ⇒ **这个插件装不上**并说清（fail closed）；宿主版本不够 ⇒ 同样不装。
            raw_engines = data.get("engines")
            declared_engines: Dict[str, Any] = {}
            if isinstance(raw_engines, dict):
                declared_engines = raw_engines
            requirement = declared_engines.get(PLUGIN_HOST_ENGINE)
            if requirement is not None:
                met, reason = engine_requirement_met(str(requirement))
                if not met:
                    logger.warning(
                        "Plugin %s: %s — not loading this plugin",
                        key,
                        reason,
                    )
                    return None
            # **自带测试声明**（`tests:`）：相对插件目录的路径，交出去给 pytest 跑。
            # 因此只收**留在插件目录内**的路径——绝对路径与带 `..` 的跳转一律丢弃，
            # 否则一张清单就能让测试跑在任何位置。同一路径去重。
            # 注意：这里**不** fail closed（见 `PluginManifest.tests` 注释）。
            raw_tests = data.get("tests")
            declared_tests: List[str] = []
            if raw_tests is not None:
                entries = raw_tests if isinstance(raw_tests, list) else [raw_tests]
                for index, entry in enumerate(entries):
                    rel = str(entry or "").strip().replace("\\", "/")
                    if not rel:
                        continue
                    # 绝对路径判定要**两种语义都查**：清单可能是在别的平台写的，
                    # 而 Windows 上 ``Path("/etc/passwd").is_absolute() is False``
                    # （没有盘符 ⇒ 被当成「当前盘下的相对路径」）。只信本平台那个
                    # 类，一张 POSIX 写法的清单就能把测试指到插件目录外面去。
                    posix_rel = PurePosixPath(rel)
                    if posix_rel.is_absolute() or PureWindowsPath(rel).is_absolute():
                        logger.warning(
                            "Plugin %s: tests[%d] %r is an absolute path — ignored",
                            key,
                            index,
                            rel,
                        )
                        continue
                    if ".." in posix_rel.parts:
                        logger.warning(
                            "Plugin %s: tests[%d] %r escapes the plugin directory — ignored",
                            key,
                            index,
                            rel,
                        )
                        continue
                    if rel not in declared_tests:
                        declared_tests.append(rel)
            return PluginManifest(
                name=name,
                version=str(data.get("version", "")),
                description=data.get("description", ""),
                author=data.get("author", ""),
                developer=str(data.get("developer") or data.get("author") or ""),
                requires_env=data.get("requires_env", []),
                skills=declared_skills,
                mcp_servers=declared_mcp_servers,
                provides_tools=data.get("provides_tools", []),
                provides_hooks=data.get("provides_hooks", []),
                slots=declared_slots,
                toolsets=declared_toolsets,
                config=declared_config,
                context=declared_context,
                experimental=data.get("experimental") is True,
                permissions=declared_permissions,
                optional_permissions=optional_permissions,
                limits=declared_limits,
                engines=declared_engines,
                tests=declared_tests,
                source=source,
                path=str(plugin_dir),
                kind=kind,
                data_root=declared_data_root,
                provides_memory_provider=declared_memory_provider,
                basic_memory_access=declared_basic_memory_access,
                basic_memory_access_declared=declared_basic_memory_access_seen,
                display_name=str(data.get("display_name") or ""),
                key=key,
            )
        except Exception as exc:
            logger.warning(
                "Failed to parse %s: %s", manifest_file, exc, exc_info=_PLUGINS_DEBUG,
            )
            return None

    # -----------------------------------------------------------------------
    # Entry-point scanning
    # -----------------------------------------------------------------------

    def _scan_entry_points(self) -> List[PluginManifest]:
        """Check ``importlib.metadata`` for pip-installed plugins."""
        manifests: List[PluginManifest] = []
        try:
            eps = importlib.metadata.entry_points()
            # Python 3.12+ returns a SelectableGroups; earlier returns dict
            if hasattr(eps, "select"):
                group_eps = eps.select(group=ENTRY_POINTS_GROUP)
            elif isinstance(eps, dict):
                group_eps = eps.get(ENTRY_POINTS_GROUP, [])
            else:
                group_eps = [ep for ep in eps if ep.group == ENTRY_POINTS_GROUP]

            for ep in group_eps:
                manifest = PluginManifest(
                    name=ep.name,
                    source="entrypoint",
                    path=ep.value,
                    key=ep.name,
                )
                manifests.append(manifest)
        except Exception as exc:
            logger.debug("Entry-point scan failed: %s", exc)

        return manifests

    # -----------------------------------------------------------------------
    # Loading
    # -----------------------------------------------------------------------

    def _platform_name_from_manifest(self, manifest: PluginManifest) -> str:
        """Derive the gateway platform name (e.g. ``feishu``) for a platform plugin.

        The platform name registered via ``register_platform(name=...)`` lives
        inside the adapter module (which we are explicitly trying NOT to import
        early). It is not carried in ``plugin.yaml``. Across every bundled
        platform plugin the manifest name is ``<platform>-platform`` and the
        plugin directory basename is ``<platform>``, so we derive the name
        without importing: strip a trailing ``-platform`` from the manifest
        name, falling back to the directory basename. This is also a sensible
        convention for third-party platform plugins.
        """
        name = manifest.name or ""
        if name.endswith("-platform"):
            return name[: -len("-platform")]
        if manifest.path:
            return Path(manifest.path).name
        return name

    def _register_deferred_platform(self, manifest: PluginManifest) -> None:
        """Register a lazy loader for a bundled platform plugin.

        The platform adapter module is imported only when the gateway / cron /
        setup / send_message path first asks the ``platform_registry`` for this
        platform. Until then we record a lightweight ``LoadedPlugin`` so
        ``plobi plugins list`` still shows the platform as available, and we
        hand the registry a loader that runs the normal eager-load path.
        """
        lookup_key = manifest.key or manifest.name
        platform_name = self._platform_name_from_manifest(manifest)

        # Record an enabled placeholder for introspection (`plobi plugins
        # list`). The real module load swaps in a fully-populated LoadedPlugin
        # (tools/hooks/commands attribution) when the loader fires.
        loaded = LoadedPlugin(manifest=manifest, enabled=True)
        loaded.deferred = True
        self._plugins[lookup_key] = loaded

        def _loader(_manifest: PluginManifest = manifest) -> None:
            self._load_plugin(_manifest)

        try:
            from gateway.platform_registry import platform_registry

            platform_registry.register_deferred(platform_name, _loader)
            logger.debug(
                "Registered deferred platform loader: %s (plugin=%s)",
                platform_name,
                lookup_key,
            )
        except Exception:
            # If the registry import fails for any reason, fall back to eager
            # loading so the platform is never silently lost.
            logger.debug(
                "Deferred platform registration failed for '%s'; eager-loading",
                lookup_key,
                exc_info=True,
            )
            self._load_plugin(manifest)

    def _load_plugin(self, manifest: PluginManifest) -> None:
        """Import a plugin module and call its ``register(ctx)`` function."""
        loaded = LoadedPlugin(manifest=manifest)
        logger.debug(
            "Loading plugin '%s' (source=%s, kind=%s, path=%s)",
            manifest.key or manifest.name, manifest.source, manifest.kind, manifest.path,
        )

        from tools.registry import registry as _registry
        _plugin_id = manifest.key or manifest.name
        _slug = _plugin_id.replace("/", "__").replace("-", "_")
        _registry.register_plugin_override_policy(
            f"{_NS_PARENT}.{_slug}",
            PluginContext(manifest, self)._tool_override_allowed(""),
        )
        try:
            if manifest.source in {"user", "project", "bundled"}:
                module = self._load_directory_module(manifest)
            else:
                module = self._load_entrypoint_module(manifest)

            loaded.module = module

            # Call register()
            register_fn = getattr(module, "register", None)
            _declared_context = list(getattr(manifest, "context", []) or [])
            if register_fn is None and _declared_context:
                # 纯声明插件：只有声明面（context:）没有代码 ⇒ 装载成功。
                # 先登记声明式片段，再（如果插件自己也有 register()）让代码覆写。
                loaded.context_providers_registered = self._register_declared_context(
                    manifest
                )
                loaded.enabled = True
                logger.debug(
                    "Plugin '%s' is declarative-only: %d context provider(s)",
                    manifest.name,
                    len(loaded.context_providers_registered),
                )
            elif register_fn is None:
                loaded.error = "no register() function"
                logger.warning("Plugin '%s' has no register() function", manifest.name)
            else:
                ctx = PluginContext(manifest, self)
                # Snapshot registry state BEFORE register() so each registry's
                # attribution counts only what THIS plugin actually added.
                # The previous approach diffed names against all already-loaded
                # plugins, which mis-credited a plugin that registered a hook /
                # middleware / tool name an earlier plugin had already used:
                # the shared name was attributed to the first plugin only, so
                # later plugins under-reported in `plobi plugins list`.
                _tools_before = set(self._plugin_tool_names)
                _hook_counts_before = {
                    h: len(cbs) for h, cbs in self._hooks.items()
                }
                _mw_counts_before = {
                    kind: len(cbs) for kind, cbs in self._middleware.items()
                }
                _providers_before = set(self.context_providers().keys())
                # 声明式 context 先落地（插件代码里的同 key 注册可以覆写声明）。
                loaded.context_providers_registered = self._register_declared_context(
                    manifest
                )
                register_fn(ctx)
                loaded.context_providers_registered += [
                    k
                    for k in self.context_providers().keys()
                    if k not in _providers_before
                    and k not in loaded.context_providers_registered
                ]
                loaded.tools_registered = [
                    t for t in self._plugin_tool_names
                    if t not in _tools_before
                ]
                loaded.hooks_registered = [
                    h
                    for h, cbs in self._hooks.items()
                    if len(cbs) > _hook_counts_before.get(h, 0)
                ]
                loaded.middleware_registered = [
                    kind
                    for kind, cbs in self._middleware.items()
                    if len(cbs) > _mw_counts_before.get(kind, 0)
                ]
                loaded.commands_registered = [
                    c for c in self._plugin_commands
                    if self._plugin_commands[c].get("plugin") == manifest.name
                ]
                loaded.enabled = True
                logger.debug(
                    "  registered: %d tool(s), %d hook(s), %d middleware, %d slash command(s), %d CLI command(s)",
                    len(loaded.tools_registered),
                    len(loaded.hooks_registered),
                    len(loaded.middleware_registered),
                    len(loaded.commands_registered),
                    sum(
                        1 for c in self._cli_commands
                        if self._cli_commands[c].get("plugin") == manifest.name
                    ),
                )

        except Exception as exc:
            loaded.error = str(exc)
            logger.warning(
                "Failed to load plugin '%s': %s",
                manifest.name, exc, exc_info=_PLUGINS_DEBUG,
            )
        self._plugins[manifest.key or manifest.name] = loaded

    def _register_declared_context(self, manifest: PluginManifest) -> List[str]:
        """把 manifest ``context:`` 段转成内置 provider（纯声明插件不必写 Python）。

        每项支持 ``text``（静态）与 ``template``（``{workspace}`` /
        ``{plugin}`` / ``{user_message}`` 等占位符）；key 默认
        ``<plugin>:context[i]``，显式写的 key 会加上 ``<plugin>:`` 前缀，避免两个
        插件撞车。归属记在 ``plugin`` 上 ⇒ 禁用/重载时能精确摘掉。
        """
        declared = list(getattr(manifest, "context", []) or [])
        if not declared:
            return []
        plugin_key = manifest.key or manifest.name
        registry = self.context_providers()
        registered: List[str] = []
        for index, entry in enumerate(declared):
            if not isinstance(entry, dict):
                continue
            raw_key = str(entry.get("key") or "").strip() or f"context[{index}]"
            key = raw_key if raw_key.startswith(f"{plugin_key}:") else f"{plugin_key}:{raw_key}"
            position = str(entry.get("position") or "suffix")
            if position not in ("prefix", "suffix"):
                position = "suffix"
            scope = str(entry.get("scope") or "turn")
            try:
                priority = int(entry.get("priority", 100))
            except (TypeError, ValueError):
                priority = 100
            provider = _build_declared_context_provider(
                entry, plugin=plugin_key, label=key
            )
            registry.register(
                provider,
                key=key,
                priority=priority,
                scope=scope,
                position=position,
                plugin=plugin_key,
            )
            registered.append(key)
            logger.debug(
                "Plugin %s: declared context provider %s (priority=%d, scope=%s)",
                plugin_key,
                key,
                priority,
                scope,
            )
        return registered

    def _load_directory_module(self, manifest: PluginManifest) -> types.ModuleType:
        """Import a directory-based plugin as ``plobi_plugins.<slug>``.

        The module slug is derived from ``manifest.key`` so category-namespaced
        plugins (``image_gen/openai``) import as
        ``plobi_plugins.image_gen__openai`` without colliding with any
        future ``tts/openai``.
        """
        plugin_dir = Path(manifest.path)  # type: ignore[arg-type]
        init_file = plugin_dir / "__init__.py"
        if not init_file.exists():
            raise FileNotFoundError(f"No __init__.py in {plugin_dir}")

        # Ensure the namespace parent package exists
        if _NS_PARENT not in sys.modules:
            ns_pkg = types.ModuleType(_NS_PARENT)
            ns_pkg.__path__ = []  # type: ignore[attr-defined]
            ns_pkg.__package__ = _NS_PARENT
            sys.modules[_NS_PARENT] = ns_pkg

        key = manifest.key or manifest.name
        slug = key.replace("/", "__").replace("-", "_")
        module_name = f"{_NS_PARENT}.{slug}"
        spec = importlib.util.spec_from_file_location(
            module_name,
            init_file,
            submodule_search_locations=[str(plugin_dir)],
        )
        if spec is None or spec.loader is None:
            raise ImportError(f"Cannot create module spec for {init_file}")

        module = importlib.util.module_from_spec(spec)
        module.__package__ = module_name
        module.__path__ = [str(plugin_dir)]  # type: ignore[attr-defined]
        sys.modules[module_name] = module
        spec.loader.exec_module(module)
        return module

    def _load_entrypoint_module(self, manifest: PluginManifest) -> types.ModuleType:
        """Load a pip-installed plugin via its entry-point reference."""
        eps = importlib.metadata.entry_points()
        if hasattr(eps, "select"):
            group_eps = eps.select(group=ENTRY_POINTS_GROUP)
        elif isinstance(eps, dict):
            group_eps = eps.get(ENTRY_POINTS_GROUP, [])
        else:
            group_eps = [ep for ep in eps if ep.group == ENTRY_POINTS_GROUP]

        for ep in group_eps:
            if ep.name == manifest.name:
                return ep.load()

        raise ImportError(
            f"Entry point '{manifest.name}' not found in group '{ENTRY_POINTS_GROUP}'"
        )

    # -----------------------------------------------------------------------
    # Hook invocation
    # -----------------------------------------------------------------------

    def invoke_hook(self, hook_name: str, **kwargs: Any) -> List[Any]:
        """Call all registered callbacks for *hook_name*.

        Each callback is wrapped in its own try/except so a misbehaving
        plugin cannot break the core agent loop.

        Returns a list of non-``None`` return values from callbacks.

        For ``pre_llm_call``, callbacks may return a dict describing
        context to inject into the current turn's user message::

            {"context": "recalled text..."}
            "recalled text..."          # plain string, equivalent

        Context is ALWAYS injected into the user message, never the
        system prompt.  This preserves the prompt cache prefix — the
        system prompt stays identical across turns so cached tokens
        are reused.  All injected context is ephemeral — never
        persisted to session DB.
        """
        kwargs.setdefault("telemetry_schema_version", OBSERVER_SCHEMA_VERSION)
        callbacks = self._hooks.get(hook_name, [])
        results: List[Any] = []
        for cb in callbacks:
            try:
                ret = cb(**kwargs)
                if ret is not None:
                    results.append(ret)
            except Exception as exc:
                logger.warning(
                    "Hook '%s' callback %s raised: %s",
                    hook_name,
                    getattr(cb, "__name__", repr(cb)),
                    exc,
                )
        return results

    def has_hook(self, hook_name: str) -> bool:
        """Return True when at least one callback is registered for a hook."""
        return bool(self._hooks.get(hook_name))

    def has_middleware(self, kind: str) -> bool:
        """Return True when at least one callback is registered for middleware."""
        return bool(self._middleware.get(kind))

    def invoke_middleware(self, kind: str, **kwargs: Any) -> List[Any]:
        """Call registered middleware callbacks for *kind*.

        Each callback is isolated so one plugin cannot break the base runtime
        path. Middleware that wants to change behavior must return the shape
        documented by the caller-specific contract.
        """
        callbacks = self._middleware.get(kind, [])
        results: List[Any] = []
        for cb in callbacks:
            try:
                ret = cb(**kwargs)
                if ret is not None:
                    results.append(ret)
            except Exception as exc:
                logger.warning(
                    "Middleware '%s' callback %s raised: %s",
                    kind,
                    getattr(cb, "__name__", repr(cb)),
                    exc,
                )
        return results

    # -----------------------------------------------------------------------
    # Slack action handler accessor
    # -----------------------------------------------------------------------

    def get_slack_action_handlers(self) -> List[tuple]:
        """Return the list of plugin-registered Slack action handlers.

        Each entry is a ``(action_id, callback, plugin_name)`` tuple.
        Consumed by the Slack adapter at connect time to wire callbacks
        into its ``slack_bolt.AsyncApp``.

        Plugins register handlers via
        :meth:`PluginContext.register_slack_action_handler`.
        """
        return list(self._slack_action_handlers)

    # -----------------------------------------------------------------------
    # Introspection
    # -----------------------------------------------------------------------

    def list_plugins(self) -> List[Dict[str, Any]]:
        """Return a list of info dicts for all discovered plugins."""
        result: List[Dict[str, Any]] = []
        for key, loaded in sorted(self._plugins.items()):
            result.append(
                {
                    "name": loaded.manifest.name,
                    "key": loaded.manifest.key or loaded.manifest.name,
                    "kind": loaded.manifest.kind,
                    "version": loaded.manifest.version,
                    "description": loaded.manifest.description,
                    # **数据根与展示名**：插件说自己在哪儿放数据、界面上叫什么。
                    # 宿主只如实转述清单里的声明，不推断、不改写（空字符串＝没声明）。
                    "data_root": loaded.manifest.data_root,
                    "provides_memory_provider": loaded.manifest.provides_memory_provider,
                    # 基础记忆档位：none / read / write。宿主据此在**装配期**裁剪
                    # provider 上下文，并做 write 档互斥；前端只用来如实展示。
                    "basic_memory_access": loaded.manifest.basic_memory_access,
                    "basic_memory_access_declared": (
                        loaded.manifest.basic_memory_access_declared
                    ),
                    "display_name": loaded.manifest.display_name,
                    "source": loaded.manifest.source,
                    "enabled": loaded.enabled,
                    "tools": len(loaded.tools_registered),
                    "hooks": len(loaded.hooks_registered),
                    "middleware": len(loaded.middleware_registered),
                    "commands": len(loaded.commands_registered),
                    "error": loaded.error,
                }
            )
        return result

    # -----------------------------------------------------------------------
    # 自带测试（`plugin.yaml` 的 `tests:`）
    # -----------------------------------------------------------------------

    def declared_test_targets(
        self, *, enabled_only: bool = True
    ) -> List[Dict[str, Any]]:
        """把清单里声明的自带测试解析成绝对路径，交给测试运行器。

        每一项形如::

            {"key", "name", "enabled", "root", "targets": [...], "missing": [...]}

        ``targets`` 是**真的存在**的目标（文件或目录），``missing`` 是**声明了
        却找不到、或解析后跑到插件目录外面**的那些。两者必须分开返回：把
        ``missing`` 当空处理，就等于「插件说测过了、实际一个都没跑」的假绿。
        调用方应当把非空 ``missing`` 当失败报出来。

        ``enabled_only`` 默认 True —— 关掉的插件，它的测试也没必要跑。
        """
        out: List[Dict[str, Any]] = []
        for key, loaded in sorted(self._plugins.items()):
            manifest = loaded.manifest
            if not manifest.tests:
                continue
            if enabled_only and not loaded.enabled:
                continue

            targets: List[str] = []
            missing: List[str] = []
            root = Path(manifest.path).resolve() if manifest.path else None
            for rel in manifest.tests:
                if root is None:
                    missing.append(rel)
                    continue
                target = (root / rel).resolve()
                # 解析期已挡掉 `..` 与绝对路径；这里再核一次，防的是符号链接
                # 把目标牵到插件目录外面（清单本身是可信的，文件系统不是）。
                try:
                    target.relative_to(root)
                except ValueError:
                    missing.append(rel)
                    continue
                if target.exists():
                    targets.append(str(target))
                else:
                    missing.append(rel)

            out.append(
                {
                    "key": manifest.key or key,
                    "name": manifest.name,
                    "enabled": loaded.enabled,
                    "root": str(root) if root else "",
                    "targets": targets,
                    "missing": missing,
                }
            )
        return out

    # -----------------------------------------------------------------------
    # Plugin skill lookups
    # -----------------------------------------------------------------------

    def find_plugin_skill(self, qualified_name: str) -> Optional[Path]:
        """Return the ``Path`` to a plugin skill's SKILL.md, or ``None``."""
        entry = self._plugin_skills.get(qualified_name)
        return entry["path"] if entry else None

    def list_plugin_skills(self, plugin_name: str) -> List[str]:
        """Return sorted bare names of all skills registered by *plugin_name*."""
        prefix = f"{plugin_name}:"
        return sorted(
            e["bare_name"]
            for qn, e in self._plugin_skills.items()
            if qn.startswith(prefix)
        )

    def remove_plugin_skill(self, qualified_name: str) -> None:
        """Remove a stale registry entry (silently ignores missing keys)."""
        self._plugin_skills.pop(qualified_name, None)

    def get_plugin_mcp_servers(self) -> Dict[str, Dict[str, Any]]:
        """Return merged MCP servers from all active plugins (declarative + imperative)."""
        merged: Dict[str, Dict[str, Any]] = {}
        for loaded in self._plugins.values():
            if not loaded.enabled:
                continue
            for srv_name, srv_cfg in (loaded.manifest.mcp_servers or {}).items():
                merged[srv_name] = dict(srv_cfg)
        for srv_name, srv_cfg in self._plugin_mcp_servers.items():
            merged[srv_name] = dict(srv_cfg)
        return merged


# ---------------------------------------------------------------------------
# Module-level singleton & convenience functions
# ---------------------------------------------------------------------------

_plugin_manager: Optional[PluginManager] = None


class _DeclaredContextTemplateVars(dict):
    """声明式片段模板的取值容器。

    缺变量渲染成空串 —— 声明插件不该因为少写一个占位符就把整轮注入搞崩。
    """

    def __missing__(self, key: str) -> str:  # noqa: D105 — dict 协议
        return ""


def _declared_context_vars(
    context: Dict[str, Any], *, plugin: str
) -> "_DeclaredContextTemplateVars":
    """收集模板里能用的占位符（都是本轮已知量，不掺任何用户文件内容）。"""

    workspace = context.get("workspace") or context.get("cwd") or os.getcwd()
    variables = {
        "plugin": plugin,
        "workspace": str(workspace or ""),
        "user_message": str(context.get("user_message") or ""),
        "agent_id": str(context.get("agent_id") or ""),
        "session_id": str(context.get("session_id") or ""),
        "turn_id": str(context.get("turn_id") or ""),
        "model": str(context.get("model") or ""),
    }
    return _DeclaredContextTemplateVars(variables)


def _build_declared_context_provider(
    entry: Dict[str, Any], *, plugin: str, label: Optional[str] = None
) -> Callable[[Dict[str, Any]], Optional[str]]:
    """把一个 manifest ``context:`` 条目包成 provider 回调。

    ``text`` 原样返回（静态片段）；``template`` 用 ``{workspace}`` /
    ``{plugin}`` / ``{user_message}`` 等占位符渲染。渲染失败只记日志、本轮不注入。
    """

    text = entry.get("text") if isinstance(entry.get("text"), str) else None
    template = entry.get("template") if isinstance(entry.get("template"), str) else None
    provider_key = label or plugin

    def _build(context: Dict[str, Any]) -> Optional[str]:
        data = context or {}
        if text is not None:
            return text or None
        if not template:
            return None
        try:
            rendered = template.format_map(_declared_context_vars(data, plugin=plugin))
        except Exception as exc:  # noqa: BLE001 — 模板写坏只影响这一条
            logger.warning(
                "Declared context provider %s failed to render its template: %s",
                provider_key,
                exc,
            )
            return None
        return rendered or None

    _build.__name__ = "declared_context_" + "".join(
        ch if ch.isalnum() or ch == "_" else "_" for ch in provider_key
    )
    return _build


def get_plugin_manager() -> PluginManager:
    """Return (and lazily create) the global PluginManager singleton."""
    global _plugin_manager
    if _plugin_manager is None:
        _plugin_manager = PluginManager()
    return _plugin_manager


def discover_plugins(force: bool = False) -> None:
    """Discover and load all plugins.

    Default behavior is idempotent. Pass ``force=True`` to rescan plugin
    manifests and reload state in the current process.
    """
    get_plugin_manager().discover_and_load(force=force)


def invoke_hook(hook_name: str, **kwargs: Any) -> List[Any]:
    """Invoke a lifecycle hook on all loaded plugins.

    Returns a list of non-``None`` return values from plugin callbacks.
    """
    return get_plugin_manager().invoke_hook(hook_name, **kwargs)


def invoke_middleware(kind: str, **kwargs: Any) -> List[Any]:
    """Invoke registered middleware callbacks.

    Returns a list of non-``None`` return values from middleware callbacks.
    """
    return get_plugin_manager().invoke_middleware(kind, **kwargs)


def has_middleware(kind: str) -> bool:
    """Return True when middleware callbacks are registered for ``kind``."""
    manager = get_plugin_manager()
    method = getattr(manager, "has_middleware", None)
    if callable(method):
        return bool(method(kind))
    return bool(getattr(manager, "_middleware", {}).get(kind))


def has_hook(hook_name: str) -> bool:
    """Return True when a hook has registered callbacks."""
    return get_plugin_manager().has_hook(hook_name)


def register_context_provider(
    fn: Callable,
    *,
    key: Optional[str] = None,
    priority: int = 100,
    scope: str = "turn",
    position: str = "suffix",
) -> Optional[Any]:
    """插件侧注册面：挂一段上下文片段到**唯一的**注入点。

    语义见 :meth:`PluginContext.register_context_provider` 与
    ``agent/context_providers.py`` 模块文档。
    """
    return get_plugin_manager().register_context_provider(
        fn,
        key=key,
        priority=priority,
        scope=scope,
        position=position,
    )


_thread_tool_whitelist = threading.local()


@dataclass(frozen=True)
class _PreToolCallDirective:
    action: Optional[str] = None
    message: Optional[str] = None
    rule_key: Optional[str] = None


def set_thread_tool_whitelist(
    allowed: Optional[Set[str]],
    deny_msg_fmt: str = "Tool '{tool_name}' denied: not in this thread's tool whitelist",
) -> None:
    _thread_tool_whitelist.allowed = allowed
    _thread_tool_whitelist.fmt = deny_msg_fmt


def clear_thread_tool_whitelist() -> None:
    _thread_tool_whitelist.allowed = None


def _get_pre_tool_call_directive_details(
    tool_name: str,
    args: Optional[Dict[str, Any]],
    task_id: str = "",
    session_id: str = "",
    tool_call_id: str = "",
    turn_id: str = "",
    api_request_id: str = "",
    middleware_trace: Optional[List[Dict[str, Any]]] = None,
) -> _PreToolCallDirective:
    """Check ``pre_tool_call`` hooks for a blocking or approval directive.

    Plugins that need to enforce policy (rate limiting, security
    restrictions, approval workflows) can return one of::

        {"action": "block",   "message": "Reason the tool was blocked"}
        {"action": "approve", "message": "Why this needs human confirmation"}
        {"action": "approve", "message": "...", "rule_key": "write_file:ssh"}

    from their ``pre_tool_call`` callback.

    - ``block`` vetoes the tool call outright (the message becomes the tool
      result the model sees).
    - ``approve`` ESCALATES to the existing human-approval gate
      (``prompt_dangerous_approval`` on CLI, the approval callback on the
      gateway) — the same mechanism Tier-2 dangerous shell patterns use.
      This lets a plugin require a human ``[o]nce/[s]ession/[a]lways/[d]eny``
      decision on ANY tool, not just terminal command strings. The caller is
      responsible for invoking the gate (see
      :func:`tools.approval.request_tool_approval`).
    - ``rule_key`` is optional and only honored for ``approve`` directives. It
      lets plugins choose the allowlist grain for `[a]lways` approvals.

    The first valid directive wins. Invalid or irrelevant hook return values
    are silently ignored so existing observer-only hooks are unaffected.
    """
    allowed = getattr(_thread_tool_whitelist, "allowed", None)
    if allowed is not None and tool_name not in allowed:
        fmt = getattr(_thread_tool_whitelist, "fmt", "Tool '{tool_name}' denied")
        return _PreToolCallDirective(
            action="block",
            message=fmt.format(tool_name=tool_name),
        )

    hook_results = invoke_hook(
        "pre_tool_call",
        tool_name=tool_name,
        args=args if isinstance(args, dict) else {},
        task_id=task_id,
        session_id=session_id,
        tool_call_id=tool_call_id,
        turn_id=turn_id,
        api_request_id=api_request_id,
        middleware_trace=list(middleware_trace or []),
    )

    for result in hook_results:
        if not isinstance(result, dict):
            continue
        action = result.get("action")
        if action not in ("block", "approve"):
            continue
        message = result.get("message")
        message = message if isinstance(message, str) and message else None
        # A block directive requires a message (it becomes the tool result);
        # an approve directive can carry an optional reason.
        if action == "block" and not message:
            continue
        rule_key = result.get("rule_key") if action == "approve" else None
        rule_key = rule_key.strip() if isinstance(rule_key, str) else None
        if not rule_key:
            rule_key = None
        return _PreToolCallDirective(action=action, message=message, rule_key=rule_key)

    return _PreToolCallDirective()


def get_pre_tool_call_directive(
    tool_name: str,
    args: Optional[Dict[str, Any]],
    task_id: str = "",
    session_id: str = "",
    tool_call_id: str = "",
    turn_id: str = "",
    api_request_id: str = "",
    middleware_trace: Optional[List[Dict[str, Any]]] = None,
) -> tuple[Optional[str], Optional[str]]:
    """Check ``pre_tool_call`` hooks for a blocking or approval directive.

    Backward-compatible public helper: returns ``(directive, message)`` where
    ``directive`` is ``"block"``, ``"approve"``, or ``None``. Internal callers
    that need approve-specific metadata use
    :func:`_get_pre_tool_call_directive_details`.
    """
    details = _get_pre_tool_call_directive_details(
        tool_name, args, task_id=task_id, session_id=session_id,
        tool_call_id=tool_call_id, turn_id=turn_id,
        api_request_id=api_request_id, middleware_trace=middleware_trace,
    )
    return (details.action, details.message)


def get_pre_tool_call_block_message(
    tool_name: str,
    args: Optional[Dict[str, Any]],
    task_id: str = "",
    session_id: str = "",
    tool_call_id: str = "",
    turn_id: str = "",
    api_request_id: str = "",
    middleware_trace: Optional[List[Dict[str, Any]]] = None,
) -> Optional[str]:
    """Back-compat shim: return only a ``block`` message (or ``None``).

    Deprecated in favor of :func:`get_pre_tool_call_directive`, which also
    surfaces the ``approve`` escalation directive. Kept so any external caller
    importing the old name keeps working; ``approve`` directives are invisible
    to this shim (it only reports blocks).
    """
    directive, message = get_pre_tool_call_directive(
        tool_name, args, task_id=task_id, session_id=session_id,
        tool_call_id=tool_call_id, turn_id=turn_id,
        api_request_id=api_request_id, middleware_trace=middleware_trace,
    )
    return message if directive == "block" else None


def resolve_pre_tool_block(
    tool_name: str,
    args: Optional[Dict[str, Any]],
    task_id: str = "",
    session_id: str = "",
    tool_call_id: str = "",
    turn_id: str = "",
    api_request_id: str = "",
    middleware_trace: Optional[List[Dict[str, Any]]] = None,
) -> Optional[str]:
    """Resolve the pre_tool_call directive to a final block message (or None).

    Single entry point for every tool-dispatch site: fetches the plugin
    directive and, for an ``approve`` escalation, invokes the human-approval
    gate (:func:`tools.approval.request_tool_approval`). Returns the message
    the tool result should carry when the call is blocked, or ``None`` when
    the call may proceed.

    Centralizing this keeps the security-critical fail-closed logic in ONE
    place instead of copy-pasted across the concurrent/sequential/helper
    dispatch paths: an ``approve`` directive whose gate errors, denies, or
    times out is fail-closed to a block; ``block`` blocks with its message;
    anything else proceeds.
    """
    details = _get_pre_tool_call_directive_details(
        tool_name, args, task_id=task_id, session_id=session_id,
        tool_call_id=tool_call_id, turn_id=turn_id,
        api_request_id=api_request_id, middleware_trace=middleware_trace,
    )
    if details.action == "block":
        return details.message
    if details.action == "approve":
        try:
            from tools.approval import request_tool_approval
            result = request_tool_approval(
                tool_name,
                details.message or "",
                rule_key=details.rule_key or tool_name,
            )
        except Exception:
            # Fail-closed: if the gate itself errors, block rather than
            # silently execute an action a plugin flagged for approval.
            return f"BLOCKED: plugin approval gate failed for {tool_name}"
        if not result.get("approved"):
            return str(
                result.get("message")
                or f"BLOCKED: plugin approval required for {tool_name}"
            )
    return None


def get_pre_verify_continue_message(
    *,
    session_id: str = "",
    platform: str = "",
    model: str = "",
    coding: bool = False,
    attempt: int = 0,
    final_response: str = "",
    changed_paths: Optional[List[str]] = None,
) -> Optional[str]:
    """Check user ``pre_verify`` hooks for a directive to keep the agent going.

    Fired once per turn when the agent edited code and is about to verify/finish.
    A hook keeps the turn going (run a check, defer it, tidy the diff) by
    returning::

        {"action": "continue", "message": "<follow-up for the model>"}

    The Claude-Code Stop shape ``{"decision": "block", "reason": "..."}`` (block
    the stop == keep going) is accepted too. The first directive carrying a
    non-empty message wins; any other return lets the turn finish. Mirrors
    :func:`get_pre_tool_call_block_message` — the call site stays a one-liner.

    ``coding`` / ``attempt`` let a hook scope itself (``if not coding`` …) and
    self-throttle (``if attempt`` …), the same way a ``pre_tool_call`` hook
    scopes on ``tool_name``.
    """
    hook_results = invoke_hook(
        "pre_verify",
        session_id=session_id,
        platform=platform,
        model=model,
        coding=coding,
        attempt=attempt,
        final_response=final_response,
        changed_paths=list(changed_paths or []),
    )

    for result in hook_results:
        if not isinstance(result, dict):
            continue
        action = str(result.get("action") or result.get("decision") or "").strip().lower()
        if action not in ("continue", "block"):
            continue
        message = result.get("message") or result.get("reason")
        if isinstance(message, str) and message.strip():
            return message.strip()

    return None


def _ensure_plugins_discovered(force: bool = False) -> PluginManager:
    """Return the global manager after ensuring plugin discovery has run.

    Pass ``force=True`` to rescan in the current process.
    """
    manager = get_plugin_manager()
    manager.discover_and_load(force=force)
    return manager


def get_plugin_context_engine():
    """Return the plugin-registered context engine, or None."""
    return _ensure_plugins_discovered()._context_engine


def get_plugin_command_handler(name: str) -> Optional[Callable]:
    """Return the handler for a plugin-registered slash command, or ``None``."""
    entry = _ensure_plugins_discovered()._plugin_commands.get(name)
    return entry["handler"] if entry else None


_PLUGIN_COMMAND_AWAIT_TIMEOUT_SECS = 30.0


def resolve_plugin_command_result(result: Any) -> Any:
    """Resolve a plugin command return value, awaiting async handlers when needed.

    Sync CLI/TUI dispatch sites call plugin handlers from plain functions.
    If a handler is async, await it directly when no loop is running; if
    we're already inside an active loop, run it in a helper thread with its
    own loop so the caller still gets a concrete result synchronously. The
    threaded path is bounded by a 30s timeout so a hung async handler cannot
    wedge the terminal indefinitely.
    """
    if not inspect.isawaitable(result):
        return result

    try:
        asyncio.get_running_loop()
    except RuntimeError:
        return asyncio.run(result)

    outcome: Dict[str, Any] = {}
    failure: Dict[str, BaseException] = {}
    done = threading.Event()

    def _runner() -> None:
        try:
            outcome["value"] = asyncio.run(result)
        except BaseException as exc:  # pragma: no cover - re-raised below
            failure["exc"] = exc
        finally:
            done.set()

    thread = threading.Thread(
        target=_runner,
        name="plobi-plugin-command-await",
        daemon=True,
    )
    thread.start()
    if not done.wait(timeout=_PLUGIN_COMMAND_AWAIT_TIMEOUT_SECS):
        raise TimeoutError(
            "Plugin command async handler did not complete within "
            f"{_PLUGIN_COMMAND_AWAIT_TIMEOUT_SECS:.0f}s"
        )
    if "exc" in failure:
        raise failure["exc"]
    return outcome.get("value")


def get_plugin_commands() -> Dict[str, dict]:
    """Return the full plugin commands dict (name → {handler, description, plugin}).

    Triggers idempotent plugin discovery so callers can use plugin commands
    before any explicit discover_plugins() call.
    """
    return _ensure_plugins_discovered()._plugin_commands


def get_plugin_auxiliary_tasks() -> List[Dict[str, Any]]:
    """Return all plugin-registered auxiliary tasks as a stable-ordered list.

    Each entry is the registration dict from
    :meth:`PluginContext.register_auxiliary_task`:
    ``{key, display_name, description, defaults, plugin}``.

    Triggers idempotent plugin discovery so callers can read the registry
    before any explicit ``discover_plugins()`` call. Sorted by ``key`` for
    deterministic ordering in pickers and tests.
    """
    manager = _ensure_plugins_discovered()
    return [manager._aux_tasks[k] for k in sorted(manager._aux_tasks)]


def _plugin_entry_config(plugin_key: str) -> Dict[str, Any]:
    """那个插件在配置里的那一格（``plugins.entries.<key>``）。读不到就当空的（fail-closed）。"""
    try:
        from plobi_cli.config import load_config

        cfg = load_config() or {}
    except Exception:
        return {}

    entries = (cfg.get("plugins") or {}).get("entries") or {}
    entry = entries.get(plugin_key) or {}

    return entry if isinstance(entry, dict) else {}


# ── 内容钉（规格 §2.5）：钉住**字节**，不认 mtime/size ─────────────────────────


def plugin_content_hash(manifest: Any) -> str:
    """这个插件**此刻**的内容哈希（``sha256:<hex>``）。

    没有目录（入口点插件那种）⇒ 空串（**没东西可钉**）。
    """
    path = getattr(manifest, "path", None)
    if not path:
        return ""
    try:
        return content_hash(Path(path))
    except PluginPackagingError:
        return ""


def plugin_content_state(manifest: Any, plugin_key: str) -> Dict[str, Any]:
    """这个插件的**内容钉状态**：现在多少、钉住多少、还对不对得上。

    形状：

    - ``hash``：此刻的内容哈希；
    - ``pinned``：宿主钉住的那一份（用户点头时钉的）；
    - ``changed``：**对不上**（字节变了 ⇒ 那份同意不再算数）；
    - ``reason``：对不上时的一句人话（不满足时为什么）。
    """
    current = plugin_content_hash(manifest)
    pinned = str(_plugin_entry_config(plugin_key).get("content_hash") or "")
    changed = bool(current and pinned and current != pinned)
    reason = ""
    if changed:
        reason = "这个插件的内容变了，之前的批准不再算数"
    elif not pinned and current:
        reason = ""
    return {
        "hash": current,
        "pinned": pinned,
        "changed": changed,
        "reason": reason,
    }


def plugin_package_state(manifest: Any) -> Dict[str, Any]:
    """这个插件的**包锁状态**（它自己那份 ``plobi.lock.json``）。

    没有锁 ⇒ ``{"locked": False, ...}``（这个包没钉过，**不拦**——浅档插件照旧）。
    锁与字节对不上 ⇒ ``{"locked": True, "consistent": False, "changed": [...]}``。
    """
    path = getattr(manifest, "path", None)
    if not path:
        return {"locked": False, "consistent": True, "changed": [], "reason": ""}
    from plobi_cli.plugin_packaging import package_lock_path

    if not package_lock_path(Path(path)).is_file():
        # 这个包**没钉过** ⇒ 不拦（浅档插件照旧能跑）。
        return {"locked": False, "consistent": True, "changed": [], "reason": ""}
    try:
        consistent, reason, changed = verify_package_lock(Path(path))
    except PluginPackagingError as exc:
        return {
            "locked": True,
            "consistent": False,
            "changed": [],
            "reason": str(exc),
        }
    return {
        "locked": True,
        "consistent": consistent,
        "changed": changed,
        "reason": "" if consistent else reason,
    }


def pin_plugin_content(plugin_key: str, manifest: Any = None) -> Dict[str, Any]:
    """把**此刻**的内容哈希钉进配置（用户点头那一下顺手钉）。

    钉住的是**字节**⇒ 后来字节变了 ⇒ 对不上 ⇒ 那份同意不再算数。
    """
    from plobi_cli.config import read_raw_config, save_config

    if manifest is None:
        manager = get_plugin_manager()
        for loaded in getattr(manager, "_plugins", {}).values():
            candidate = getattr(loaded, "manifest", None)
            if candidate is not None and (
                getattr(candidate, "key", "") or getattr(candidate, "name", "")
            ) == plugin_key:
                manifest = candidate
                break

    current = plugin_content_hash(manifest)
    if not current:
        return {"plugin": plugin_key, "content_hash": "", "pinned": False}

    raw = read_raw_config()
    entries = raw.setdefault("plugins", {}).setdefault("entries", {})
    plugin_entry = entries.setdefault(plugin_key, {})
    plugin_entry["content_hash"] = current
    save_config(raw)

    return {"plugin": plugin_key, "content_hash": current, "pinned": True}


def plugin_capability_grants(
    plugin_key: str,
    declared: Sequence[str],
    optional: Sequence[str],
    limits: Mapping[str, Any],
) -> Dict[str, bool]:
    """这个插件每项能力**放不放行**（规格 §2.4 的同意口径）。

    规矩五条（**撤销优先，用户的同意也造不出边界**）：

    1. **没边界 ⇒ 不放行**（``capability_grantable``：缺 ``net.hosts``／``fs.paths`` 就没给）——
       用户点头也不能造出一条边界来；
    2. **用户撤销过 ⇒ 不放行**（``revoked_capabilities``）；
    3. **可选的那几项 ⇒ 默认不放行**，要用户点一下头（``granted_capabilities``）；
    4. **必需的那几项 ⇒ 装上即放行**（那就是「安装时给最小必需集」）；
    5. **字节变了 ⇒ 那份同意不再算数**（规格 §2.5 的内容钉：宿主钉过的那份哈希与
       此刻的字节对不上 ⇒ **一律不放行**，要重新点一次头才回来）。

    ⇒ 可选能力**必须也是声明过的**（闭集）⇒ 用户放行一个**没声明**的能力是不可能的
    （那要改 manifest ⇒ 装新版 ⇒ 重新走一次同意）。
    """
    entry = _plugin_entry_config(plugin_key)
    granted = {
        str(item) for item in (entry.get("granted_capabilities") or []) if isinstance(item, str)
    }
    revoked = {
        str(item) for item in (entry.get("revoked_capabilities") or []) if isinstance(item, str)
    }
    optional_set = {str(item) for item in optional}

    # 字节变了 ⇒ 那份同意不再算数（内容钉；规格 §2.5）。
    changed = _plugin_content_changed(plugin_key)

    out: Dict[str, bool] = {}
    for name in list(declared) + list(optional):
        if not capability_grantable(name, limits):
            out[name] = False
        elif changed:
            out[name] = False
        elif name in revoked:
            out[name] = False
        elif name in optional_set:
            out[name] = name in granted
        else:
            out[name] = True

    return out


def _plugin_content_changed(plugin_key: str) -> bool:
    """这个插件的字节**还对不对得上**宿主钉住的那一份？

    对不上 ⇒ **那份同意不再算数**（规格 §2.5）。没钉过（第一次见这个插件）⇒
    还没到「钉」那一步 ⇒ 不算变了（等它点头时钉）。
    """
    try:
        manager = get_plugin_manager()
    except Exception:
        return False
    for loaded in getattr(manager, "_plugins", {}).values():
        candidate = getattr(loaded, "manifest", None)
        if candidate is None:
            continue
        if (getattr(candidate, "key", "") or getattr(candidate, "name", "")) != plugin_key:
            continue
        state = plugin_content_state(candidate, plugin_key)
        return bool(state.get("changed"))
    return False


def set_plugin_capability_grant(
    plugin_key: str,
    capability: str,
    granted: bool,
) -> Dict[str, Any]:
    """用户点头（或撤销）一项能力 ⇒ **落盘**（``plugins.entries.<key>.*``）。

    规矩：只认**那个插件自己声明过**的能力（闭集）⇒ 放行一个没声明的能力**不认**
    （那要改 manifest ⇒ 装新版 ⇒ 重新走一次同意）。
    """
    from plobi_cli.config import read_raw_config, save_config

    manager = get_plugin_manager()
    manifest = None

    for loaded in getattr(manager, "_plugins", {}).values():
        candidate = getattr(loaded, "manifest", None)
        if candidate is not None and (getattr(candidate, "key", "") or getattr(candidate, "name", "")) == plugin_key:
            manifest = candidate
            break

    if manifest is None:
        raise KeyError(f"插件 {plugin_key!r} 没装")

    declared = list(getattr(manifest, "permissions", []) or []) + list(
        getattr(manifest, "optional_permissions", []) or []
    )
    if capability not in declared:
        raise KeyError(f"插件 {plugin_key!r} 没有声明能力 {capability!r}")

    entry = _plugin_entry_config(plugin_key)
    granted_set = {str(item) for item in (entry.get("granted_capabilities") or []) if isinstance(item, str)}
    revoked_set = {str(item) for item in (entry.get("revoked_capabilities") or []) if isinstance(item, str)}

    if granted:
        granted_set.add(capability)
        revoked_set.discard(capability)
    else:
        granted_set.discard(capability)
        revoked_set.add(capability)

    # 写**用户那份原始配置**（不是合并后的默认值——写默认值会污染 config.yaml）。
    raw = read_raw_config()
    entries = raw.setdefault("plugins", {}).setdefault("entries", {})
    plugin_entry = entries.setdefault(plugin_key, {})
    plugin_entry["granted_capabilities"] = sorted(granted_set)
    plugin_entry["revoked_capabilities"] = sorted(revoked_set)
    # **点一下头 ⇒ 把此刻的字节钉住**（规格 §2.5）：这一票是给**这些字节**投的。
    # 后来字节变了 ⇒ 对不上 ⇒ 那份同意自动不再算数（要再点一次）。
    current_hash = plugin_content_hash(manifest)
    if current_hash:
        plugin_entry["content_hash"] = current_hash
    save_config(raw)

    return {
        "plugin": plugin_key,
        "capability": capability,
        "granted": granted,
        "content_hash": current_hash,
    }


def get_plugin_capabilities() -> List[Dict[str, Any]]:
    """每个已装插件**要什么**（规格 ``specs/plugin-sandbox.md`` §2.1）。

    这是深档机制的第一件：**声明与读出**（窄接口是下一刀）。每一项给：

    - ``key`` / ``name`` / ``version``：是谁；
    - ``permissions``：它声明的能力（**闭集**）；
    - ``limits``：它的边界（``net.hosts``／``fs.paths`` 那种）；
    - ``ungrantable``：**哪几项现在不可放行**（缺边界 ⇒ 默认拒绝，不是「不设限」）。

    **没有 ``permissions:`` 的插件**（浅档，今天全部）⇒ 清单为空 ⇒ 不进这套机制
    （浅档零代码执行，本来就没有权限面）。
    """
    manager = get_plugin_manager()
    out: List[Dict[str, Any]] = []

    for loaded in getattr(manager, "_plugins", {}).values():
        manifest = getattr(loaded, "manifest", None)
        key = getattr(manifest, "key", "") or getattr(manifest, "name", "")
        declared = list(getattr(manifest, "permissions", []) or [])
        optional = list(getattr(manifest, "optional_permissions", []) or [])
        limits = dict(getattr(manifest, "limits", {}) or {})
        grants = plugin_capability_grants(key, declared, optional, limits)
        entry = _plugin_entry_config(key)
        content = plugin_content_state(manifest, key)
        package = plugin_package_state(manifest)

        out.append(
            {
                "key": key,
                "name": getattr(manifest, "name", ""),
                "version": getattr(manifest, "version", ""),
                "permissions": declared,
                "optional_permissions": optional,
                "limits": limits,
                # 有效放行（规格 §2.4）：必需的那几项装上即放行；可选的**要用户点头**；
                # 用户撤销过的那几项**立刻不放行**；**字节变了 ⇒ 一律不放行**（§2.5）。
                "granted": {name: bool(grants.get(name)) for name in declared + optional},
                "revoked": sorted(
                    str(item)
                    for item in (entry.get("revoked_capabilities") or [])
                    if isinstance(item, str)
                ),
                # 缺边界 ⇒ 那几项**不可放行**（默认拒绝，不是不设限）。
                "ungrantable": [
                    name
                    for name in declared + optional
                    if not capability_grantable(name, limits)
                ],
                # **版本钉**（规格 §2.5）：这个包要哪个版本的宿主（空 ⇒ 没钉）。
                "engine_requirement": str(
                    (getattr(manifest, "engines", {}) or {}).get(PLUGIN_HOST_ENGINE) or ""
                ),
                # **内容钉**（规格 §2.5）：此刻多少、钉住多少、还对不对得上。
                "content": content,
                # 它自己那份包锁对不对得上。
                "package": package,
            }
        )

    return out


# ── 工作区页签（`workspace/tabs`）────────────────────────────────────────────
# 插件往工作区加一枚页签的声明长这样（`Docs/plugin-platform.md` §4.2）::
#
#     slots:
#       - slot: workspace/tabs/hello
#         position: workspace/tabs      # 合写；分开写 workspace + tabs 也认
#         view: plugin:hello-tab        # 这一页显示什么
#         label: 你好
#         icon: sparkles
#         order: 70
#
# 位置是**分层封闭枚举**（`apps/desktop/src/app/shell/slot-registry.ts` 的
# `SLOT_LAYOUT`）：`workspace/tabs` 只是**声明里的合写**，下发给屏上之前必须拆成
# `position` ＋ `region`，否则前端按位置名一查就丢。
WORKSPACE_TABS_POSITION = "workspace"
WORKSPACE_TABS_REGION = "tabs"

# 插件自带界面那一族的 view 前缀（`plugin:<插件目录名>[/<入口>]`）。
PLUGIN_VIEW_PREFIX = "plugin:"


def _is_workspace_tab_declaration(slot: str, item: Dict[str, Any]) -> bool:
    """这一条贡献是不是**工作区页签**（`workspace/tabs[/<id>]`）。"""
    if slot == "workspace/tabs" or slot.startswith("workspace/tabs/"):
        return True
    position = str(item.get("position") or "").strip()
    region = str(item.get("region") or "").strip()

    return position == "workspace/tabs" or (position == WORKSPACE_TABS_POSITION and region == WORKSPACE_TABS_REGION)


def workspace_tab_view_problem(view: Any) -> str:
    """工作区页签的 `view` 有没有问题（没问题返回空串，有问题返回原因）。

    规矩：**必须有** —— 一枚没有 view 的页签打开是一片白，比没有这枚页签更糟；
    **不许跑出插件目录** —— `..`／反斜杠／绝对路径一律不认（`plobi-plugin://`
    那侧还有一遍软链校验，这里是声明层的第一道）；`plugin:<目录>` 那一族目录名
    非空、路径段不许是 `.`／`..`。
    """
    if not isinstance(view, str) or not view.strip():
        return "missing view"

    text = view.strip()

    if text != view:
        return "view has surrounding whitespace"
    if ".." in text:
        return "view may not climb out of the plugin directory"
    if "\\" in text:
        return "view must use forward slashes"
    if text.startswith("/"):
        return "view must be relative to the plugin directory"
    if any(ch.isspace() for ch in text):
        return "view may not contain spaces"
    if text.startswith(PLUGIN_VIEW_PREFIX):
        target = text[len(PLUGIN_VIEW_PREFIX) :].strip()
        if not target:
            return "plugin view needs a directory name"
        for segment in target.split("/"):
            if not segment or segment in (".", ".."):
                return "plugin view has an empty or invalid path segment"

    return ""


def reload_plugins() -> Dict[str, Any]:
    """**就地重扫**插件目录——启停开关按下后立刻生效，不必重启进程。

    走 ``PluginManager.discover_and_load(force=True)``：先把已加载的插件、钩子、
    工具名、命令、技能全部清空，再按**当前** ``config.yaml`` 的 enabled/disabled
    两个集合重新扫一遍。于是：

    * 刚启用的插件 ⇒ 它声明的 ``slots`` 与 ``toolsets`` 立刻出现在 ``/api/slots``
      与插件页，它 ``register_tool`` 的工具回到 ``tools.registry``；
    * 刚关掉的插件 ⇒ 它的贡献与工具立刻消失。

    注意**只**重扫插件：宿主自带的工具集（`web` / `file` 那些）不在这条路上，
    所以重扫不会把用户已经改过的工具配置抹掉。
    """
    global _PLUGIN_DISK_FINGERPRINT

    manager = get_plugin_manager()
    before = len(getattr(manager, "_plugins", {}) or {})
    manager.discover_and_load(force=True)
    after = len(getattr(manager, "_plugins", {}) or {})
    logger.info("plugins reloaded in place: %d -> %d loaded", before, after)
    # 刚按磁盘重扫过 ⇒ 把基线指纹对上，免得下一次取数再白扫一遍。
    _PLUGIN_DISK_FINGERPRINT = plugin_disk_fingerprint()

    _forget_plugin_derived_caches()

    return {"ok": True, "loaded_before": before, "loaded_after": after}


def _forget_plugin_derived_caches() -> None:
    """把**由插件声明派生**的那几张缓存一起忘掉。

    客席清单被启停之后要跟着变的不止插件页：派活路由表、HID 适配器表、客席屏
    名册都是从这里读出来的。只重扫插件、不舍弃这几张缓存，就等于开关只改了半边——
    界面灭了，路由还亮着。每一处失败都只记日志，不让一次缓存清理搞垮重扫。
    """
    try:
        from agent.guest_plugins import forget_guest_plugins

        forget_guest_plugins()
    except Exception:  # noqa: BLE001
        logger.warning("清客席插件缓存失败", exc_info=True)
    try:
        from plobi.delegation.offload_surface import forget_rows_cache

        forget_rows_cache()
    except Exception:  # noqa: BLE001
        logger.warning("清客席屏名册缓存失败", exc_info=True)
    try:
        from plugins.plobi_core.lib.compute_router import forget_route_table

        forget_route_table()
    except Exception:  # noqa: BLE001
        logger.debug("清派活路由表缓存失败", exc_info=True)
    try:
        from plugins.plobi_core.lib.hid.adapters import forget_adapters

        forget_adapters()
    except Exception:  # noqa: BLE001
        logger.debug("清 HID 适配器缓存失败", exc_info=True)
    try:
        from providers import refresh_plugin_provider_registry

        refresh_plugin_provider_registry()
    except Exception:  # noqa: BLE001
        logger.warning("重扫额度插件失败", exc_info=True)


# ---------------------------------------------------------------------------
# 惰性热重扫：磁盘上的插件变了，下一次取数就看见（不必重启进程）
# ---------------------------------------------------------------------------

#: 算指纹时跳过的目录名：这些是工具链产物，跟「插件声明有没有变」无关，
#: 体量大（`node_modules` 能有几十万文件），算进去既慢又爱抖。
_FINGERPRINT_SKIP_DIRS = frozenset(
    {
        "__pycache__",
        ".git",
        ".hg",
        ".svn",
        ".venv",
        "venv",
        "node_modules",
        "dist",
        "build",
        ".mypy_cache",
        ".pytest_cache",
        ".ruff_cache",
    }
)

#: 找 `plugin.yaml` 的深度上限：`plugins/<name>/` 与 `plugins/<类>/<name>/` 两种
#: 布局都在 2 层以内，留一层余量给打包态外面多套的一层目录。
_FINGERPRINT_MAX_DEPTH = 3

#: 上一次看到的指纹。`None` = 还没对过（第一次取数只记基线，不重扫）。
_PLUGIN_DISK_FINGERPRINT: Optional[Tuple[Tuple[str, int, int], ...]] = None

#: 重扫闸门：两个请求同时发现磁盘变了，只让一个真去扫，另一个拿现成结果。
_PLUGIN_RESCAN_LOCK = threading.Lock()


def _plugin_manifest_roots() -> List[Path]:
    """``_discover_and_load_inner`` 会去扫的那几个根目录。"""
    roots = [get_bundled_plugins_dir(), get_plobi_home() / "plugins"]
    if _env_enabled("PLOBI_ENABLE_PROJECT_PLUGINS"):
        roots.append(Path.cwd() / ".plobi" / "plugins")
    return roots


def plugin_disk_fingerprint() -> Tuple[Tuple[str, int, int], ...]:
    """插件根目录下所有 ``plugin.yaml`` 的 ``(路径, mtime_ns, 大小)`` 快照。

    只对清单文件做 ``stat``——不读内容、不导入模块、不解析 YAML ⇒ 一次取数多几百次
    ``stat``，没有解析开销。新增一个插件目录（多出一份 yaml）、改 ``slots:`` 或
    ``toolsets:``（mtime／大小变），指纹就变；什么都没动则每次算出来一模一样。

    读不到的根（不存在／没权限）当"没有"处理，**不抛**——这条路上不该炸。
    """
    entries: List[Tuple[str, int, int]] = []

    def _walk(directory: Path, depth: int) -> None:
        if depth > _FINGERPRINT_MAX_DEPTH:
            return
        try:
            children = list(os.scandir(directory))
        except OSError:
            return
        for child in children:
            try:
                if child.is_dir():
                    # 跟随软链：用户插件常是 `ln -s` 进去的，不跟就跟丢了。
                    if child.name in _FINGERPRINT_SKIP_DIRS:
                        continue
                    _walk(Path(child.path), depth + 1)
                elif child.name == "plugin.yaml":
                    stat = child.stat()
                    entries.append((str(child.path), stat.st_mtime_ns, stat.st_size))
            except OSError:
                continue

    for root in _plugin_manifest_roots():
        _walk(root, 0)
    entries.sort()
    return tuple(entries)


def refresh_plugins_if_disk_changed() -> bool:
    """取数前的第一步：磁盘上的插件变了就**就地重扫**，没变则零额外开销。

    调用点都在「马上要读插件」的那几条路上（``/api/slots``、插件页那份合并清单），
    所以用户改完 ``plugin.yaml``、或干脆丢一个新插件目录进去，切回界面再取一次数
    就看得见，**不必重启进程**；反过来说，没人来取数就不会扫（惰性）。

    返回 ``True`` 表示这一次真扫了（给日志与测试看）。

    两条纪律沿用 ``/api/slots`` 原有的说法：
    * **重扫失败不跪**：插件装载器抖一下不许把整屏带下去，日志出声，调用方照旧拿
      （可能是空的）清单；
    * **失败也记指纹**：否则每个请求都再撞一次同一个错，把日志和延迟一起拖垮。
    """
    global _PLUGIN_DISK_FINGERPRINT

    fingerprint = plugin_disk_fingerprint()
    if fingerprint == _PLUGIN_DISK_FINGERPRINT:
        return False

    with _PLUGIN_RESCAN_LOCK:
        # 等锁的这一小会儿里别人可能已经扫完了 ⇒ 再对一次。
        if fingerprint == _PLUGIN_DISK_FINGERPRINT:
            return False

        first_look = _PLUGIN_DISK_FINGERPRINT is None
        _PLUGIN_DISK_FINGERPRINT = fingerprint

        manager = get_plugin_manager()
        try:
            # 第一次只补上那趟惰性装载（已装载时 `force=False` 直接返回）；
            # 之后才是"磁盘变了 ⇒ 清表重扫"。
            manager.discover_and_load(force=not first_look)
        except Exception as exc:  # noqa: BLE001 - 重扫失败不许带崩取数路径
            logger.warning(
                "plugin rescan after disk change failed (%d manifest(s) on disk): %s",
                len(fingerprint),
                exc,
            )
            return False

        if first_look:
            return False

        # 重扫期间可能又落了新文件：再对一次，别把"扫到一半"的指纹留成基线。
        _PLUGIN_DISK_FINGERPRINT = plugin_disk_fingerprint()
        logger.info(
            "plugins rescanned after disk change: %d manifest(s) on disk",
            len(_PLUGIN_DISK_FINGERPRINT),
        )
        return True


def get_plugin_slot_contributions() -> List[Dict[str, Any]]:
    """What the installed plugins put into the shell's mount points (slots).

    A plugin declares it in its ``plugin.yaml`` (``slots:``) — declarative, the
    shallow step (裁定 239 §1.5): the plugin says **which** slot and **what**
    goes in it (``icon`` / ``label`` / ``route``), never a component.

    Each contribution looks like::

        {"slotId": "sidebar/top/my-thing", "id": "my-thing",
         "icon": "star", "label": "我的那一格", "route": "/my-thing",
         "providedBy": "my-plugin"}

    The screen merges these into its own slot table; a plugin that fills a
    slot nobody declared is ignored (the host only mounts what it declared).

    **记忆类插件也算数**（``kind == "memory"``，形如 ``memory/<provider>``）：
    它们和别的插件走同一条路——``plugin.yaml`` 里声明 ``slots:`` 就供得出东西，
    ``plugins.disabled`` 关掉之后这一行 ``enabled`` 变 False，这里就不再看它
    （关掉的那一格真的不在）。两处口径要记清：角标 ``badge`` 写的是**宿主铸过的
    id**（``pending-inbox`` / ``mind-pending``，数由宿主给，插件只说"这一格的数
    从哪一摊来"）；设置段靠 ``attachTo: <目标段>`` ＋ ``group: <组名>`` 折进既有
    那一段，**不自己占一屏**。
    """
    manager = get_plugin_manager()
    contributions: List[Dict[str, Any]] = []
    for loaded in getattr(manager, "_plugins", {}).values():
        # **关掉的插件不再往外供东西**：屏上那条开关关下去，导航项与底栏项
        # 要一起消失，所以这里先看加载结果（未启用 ⇒ enabled=False）。
        if getattr(loaded, "enabled", True) is False:
            continue
        manifest = getattr(loaded, "manifest", None)
        for entry in getattr(manifest, "slots", None) or []:
            slot = str(entry.get("slot") or "").strip()
            if not slot:
                continue
            item: Dict[str, Any] = {
                "slotId": slot,
                "id": str(entry.get("id") or slot).strip(),
                "providedBy": getattr(manifest, "key", "") or getattr(manifest, "name", ""),
            }
            for field in (
                "icon",
                "label",
                "route",
                "view",
                "position",
                "region",
                "kind",
                "action",
                # i18n 与「这一格自己的说明」：插件把这几样写在 `plugin.yaml` 里，
                # 宿主原样收下。缺 `labelKey` ⇒ 侧栏退回宿主硬编码那一条；缺
                # `opens` ⇒ 点开没反应；缺 `badge` ⇒ 角标不亮——功能下沉成插件
                # 之后，这些**必须在插件这一侧**声明得到。
                "labelKey",
                "opens",
                "badge",
                "pipeline",
                "descriptionKey",
                # 折进另一段的某一组（12-09：外脑这类「官方插件」不自己占一屏，
                # 声明 `attachTo: memory` ＋ `group: external` 就长在「外部服务」里）。
                "attachTo",
                "group",
                # 尺寸／圆角意图（宿主那边翻成真值）
                "size",
                "radius",
                "width",
                "scope",
            ):
                value = entry.get(field)
                if isinstance(value, str) and value:
                    item[field] = value
            # 搜索词（命令面板那一列用）：插件自己声明的那几个词 ⇒ 它加的那一格**搜得到**。
            keywords = entry.get("keywords")
            if isinstance(keywords, list):
                words = [w.strip() for w in keywords if isinstance(w, str) and w.strip()]
                if words:
                    item["keywords"] = words
            order = entry.get("order")
            if isinstance(order, int) and not isinstance(order, bool):
                item["order"] = order
            shape = entry.get("shape")
            if isinstance(shape, dict):
                item["shape"] = shape
            frame = entry.get("frame")
            if isinstance(frame, dict):
                item["frame"] = frame
            declared_keys = entry.get("keys")
            if isinstance(declared_keys, list):
                keys = [k.strip() for k in declared_keys if isinstance(k, str) and k.strip()]
                if keys:
                    item["keys"] = keys
            shells = entry.get("shells")
            if isinstance(shells, list):
                item["shells"] = [s for s in shells if isinstance(s, str)]
            # 工作区页签（方案文档 `Docs/plugin-platform.md` §4.2）：这一族多两件事——
            # **位置写成合写要拆开**（前端那张位置表是分层封闭枚举，`workspace/tabs`
            # 不是位置名）、**`view` 必须能给**（没有 view 的页签打开是一片白）。
            if _is_workspace_tab_declaration(slot, item):
                item["position"] = WORKSPACE_TABS_POSITION
                item["region"] = WORKSPACE_TABS_REGION
                problem = workspace_tab_view_problem(item.get("view"))
                if problem:
                    # **条目级忽略**（不是整插件拒装）：同一份 `slots:` 里可能还有
                    # 侧栏那一枚、设置那一段，一条写坏的页签不该把那些一起拿走；
                    # 与 `/api/slots` 同一条纪律——一条坏数据不许把整屏带下去。
                    logger.warning(
                        "Plugin %s: workspace tab %r has no usable view (%s) — "
                        "skipping that tab, the rest of this plugin's slots stay",
                        getattr(manifest, "key", "") or getattr(manifest, "name", ""),
                        slot,
                        problem,
                    )
                    continue
                item["view"] = str(item["view"]).strip()
            # 设置屏那一族（用户 11-25 23:3x：一段＝一组配置字段）⇒ 那一段显示哪几个
            # 字段 = 这个插件自己声明的那几个（键是完整的配置键，屏上按它去 schema 取）。
            if str(entry.get("position") or "") == "settings" or slot.startswith("settings/"):
                config_keys = _plugin_config_keys(manifest)
                if config_keys and "keys" not in item:
                    item["keys"] = config_keys
            contributions.append(item)
    return contributions


def _plugin_config_keys(manifest: Any) -> List[str]:
    """这个插件声明的那几个配置字段的**完整键**（`plugins.entries.<key>.<field>`）。"""
    key = getattr(manifest, "key", "") or getattr(manifest, "name", "")
    if not key:
        return []
    out: List[str] = []
    for entry in getattr(manifest, "config", None) or []:
        field_key = str(entry.get("key") or "").strip()
        if field_key:
            out.append(f"plugins.entries.{key}.{field_key}")
    return out


def get_plugin_config_fields() -> Dict[str, Dict[str, Any]]:
    """插件自己声明的配置字段（设置屏那一族里的一格）。

    键在 ``plugins.entries.<plugin_key>.<field>``——与插件自己读配置的那一处**同一处**
    （``PluginContext``）⇒ 用户在屏上改的值，插件读得到。

    返回的是**配置 schema 的条目**（``type`` / ``label`` / ``description`` /
    ``options``）⇒ 屏上那一份通用表单直接渲染它，不用为插件另做一套。
    """
    manager = get_plugin_manager()
    fields: Dict[str, Dict[str, Any]] = {}
    for loaded in getattr(manager, "_plugins", {}).values():
        # 同 slot 贡献：关掉的插件不再往设置屏供配置段。
        if getattr(loaded, "enabled", True) is False:
            continue
        manifest = getattr(loaded, "manifest", None)
        key = getattr(manifest, "key", "") or getattr(manifest, "name", "")
        if not key:
            continue
        for entry in getattr(manifest, "config", None) or []:
            field_key = str(entry.get("key") or "").strip()
            if not field_key:
                continue
            schema: Dict[str, Any] = {
                "type": str(entry.get("type") or "string"),
                "label": str(entry.get("label") or field_key),
                "description": str(entry.get("description") or ""),
                "category": f"plugins.{key}",
            }
            options = entry.get("options")
            if isinstance(options, list):
                schema["options"] = [str(o) for o in options if isinstance(o, (str, int, float))]
                schema["type"] = "select"
            fields[f"plugins.entries.{key}.{field_key}"] = schema
    return fields


_BUNDLED_PLUGIN_TOOLSET_FALLBACKS: Dict[str, Tuple[str, ...]] = {
    "plobi-agenda": ("agenda",),
    "plobi-agents": ("delegation",),
    "plobi-browser": ("browser",),
    "plobi-diary": ("diary",),
    "plobi-dossier": ("dossier",),
    "plobi-knowledge": ("note",),
    "plobi-terminal": ("terminal",),
    "cua-driver": ("computer_use",),
    "kanban": ("kanban",),
    "spotify": ("spotify",),
}


def get_disabled_plugin_toolsets_and_tools() -> Tuple[Set[str], Set[str]]:
    """Return ``(disabled_toolsets, disabled_tools)`` owned by disabled or
    uninstalled plugins.

    Declarative bundled plugins (such as ``plobi-diary``, ``plobi-agenda``,
    ``plobi-knowledge``, ``plobi-dossier``, ``plobi-browser``, ``cua-driver``)
    wrap built-in toolsets registered by ``discover_builtin_tools()``. Reading
    their declared ``toolsets`` and ``provides_tools`` here lets
    ``model_tools.get_tool_definitions`` and ``handle_function_call`` strip and
    block those tools immediately when the owning plugin is disabled or
    uninstalled.
    """
    inactive = _normalize_plugin_keys(_get_disabled_plugins()) | _normalize_plugin_keys(
        _get_uninstalled_plugins()
    )
    if not inactive:
        return set(), set()

    disabled_toolsets: Set[str] = set()
    disabled_tools: Set[str] = set()

    for key in inactive:
        for ts in _BUNDLED_PLUGIN_TOOLSET_FALLBACKS.get(key, ()):
            disabled_toolsets.add(ts)

    manager = get_plugin_manager()
    for lookup_key, loaded in getattr(manager, "_plugins", {}).items():
        manifest = getattr(loaded, "manifest", None)
        if manifest is None:
            continue
        m_name = getattr(manifest, "name", "") or ""
        m_key = getattr(manifest, "key", "") or lookup_key
        is_inactive = (
            getattr(loaded, "enabled", True) is False
            or m_key in inactive
            or m_name in inactive
            or lookup_key in inactive
        )
        if not is_inactive:
            continue
        for card in getattr(manifest, "toolsets", None) or []:
            ts_key = str(card.get("key") or "").strip() if isinstance(card, dict) else ""
            if ts_key:
                disabled_toolsets.add(ts_key)
        for tool_name in getattr(manifest, "provides_tools", None) or []:
            tname = str(tool_name or "").strip()
            if tname:
                disabled_tools.add(tname)

    return disabled_toolsets, disabled_tools


def get_plugin_toolset_cards() -> Dict[str, Dict[str, Any]]:
    """The toolset cards the installed plugins declare, keyed by toolset key.

    A card is what the capabilities screen renders for a toolset a plugin
    brought: its label, one line about it, and the credentials it needs.  It
    comes from the plugin's ``plugin.yaml`` (``toolsets:``), so a plugin can
    say what its toolset *is* instead of letting the screen invent a name for
    it.  A plugin that declares nothing contributes no card — nothing breaks.
    """
    manager = get_plugin_manager()
    cards: Dict[str, Dict[str, Any]] = {}
    for loaded in getattr(manager, "_plugins", {}).values():
        if getattr(loaded, "enabled", True) is False:
            continue
        manifest = getattr(loaded, "manifest", None)
        for card in getattr(manifest, "toolsets", None) or []:
            key = str(card.get("key") or "").strip()
            if key:
                cards.setdefault(key, dict(card))
    return cards


def get_plugin_toolsets() -> List[tuple]:
    """Return plugin toolsets as ``(key, label, description)`` tuples.

    Used by the ``plobi tools`` TUI so plugin-provided toolsets appear
    alongside the built-in ones and can be toggled on/off per platform.
    """
    manager = get_plugin_manager()
    if not manager._plugin_tool_names:
        return []

    try:
        from tools.registry import registry
    except Exception:
        return []

    # Group plugin tool names by their toolset
    toolset_tools: Dict[str, List[str]] = {}
    toolset_plugin: Dict[str, LoadedPlugin] = {}
    for tool_name in manager._plugin_tool_names:
        entry = registry.get_entry(tool_name)
        if not entry:
            continue
        ts = entry.toolset
        toolset_tools.setdefault(ts, []).append(entry.name)

    # Map toolsets back to the plugin that registered them
    for _name, loaded in manager._plugins.items():
        for tool_name in loaded.tools_registered:
            entry = registry.get_entry(tool_name)
            if entry and entry.toolset in toolset_tools:
                toolset_plugin.setdefault(entry.toolset, loaded)

    result = []
    cards = get_plugin_toolset_cards()
    for ts_key in sorted(toolset_tools):
        plugin = toolset_plugin.get(ts_key)
        card = cards.get(ts_key) or {}
        # 声明过的那一格用自己的名字与简介；没声明的照旧回落自动拼的名字
        # （老插件不该因为这一刀变了形状）。
        label = str(card.get("label") or "").strip() or f"🔌 {ts_key.replace('_', ' ').title()}"
        # 这一格的简介先问 ``toolsets.py`` 里这个 toolset 自己那句——插件清单的
        # 简介是**整包**的（plobi-core 一句 "runtime: Master helpers…"），
        # 拿它填每一格会让 ``channel`` / ``edge`` / ``ops`` 长成一模一样，面板上
        # 就再也读不出「这一格现在是什么」。清单只在 toolset 自己没有描述时兜底。
        desc = str(card.get("description") or "").strip()
        if not desc:
            try:
                from toolsets import TOOLSETS as _TOOLSETS

                desc = str((_TOOLSETS.get(ts_key) or {}).get("description") or "").strip()
            except Exception:
                desc = ""
        if not desc and plugin and plugin.manifest.description:
            desc = plugin.manifest.description
        if not desc:
            desc = ", ".join(sorted(toolset_tools[ts_key]))
        result.append((ts_key, label, desc))

    return result
