"""Memory provider plugin discovery.

Scans two directories for memory provider plugins:

1. Bundled providers: ``plugins/memory/<name>/`` (shipped with plobi-agent)
2. User-installed providers: ``$PLOBI_HOME/plugins/<name>/``

Each subdirectory must contain ``__init__.py`` with a class implementing
the MemoryProvider ABC.  On name collisions, bundled providers take
precedence.

Only ONE provider can be active at a time, selected via
``memory.provider`` in config.yaml.

Usage:
    from plugins.memory import discover_memory_providers, load_memory_provider

    available = discover_memory_providers()   # [(name, desc, available), ...]
    provider = load_memory_provider("mnemosyne")  # MemoryProvider instance
"""

from __future__ import annotations

import importlib
import importlib.machinery
import importlib.util
import logging
import sys
from pathlib import Path
from typing import List, Optional, Tuple
from plobi_cli.config import cfg_get

logger = logging.getLogger(__name__)

_MEMORY_PLUGINS_DIR = Path(__file__).parent

# Synthetic parent package for user-installed providers, so they don't
# collide with bundled providers in sys.modules.
_USER_NAMESPACE = "_plobi_user_memory"


def _register_synthetic_package(name: str, search_locations: List[str]) -> None:
    """Register an empty package shell in sys.modules.

    User-installed providers import as ``_plobi_user_memory.<name>``, a
    dotted name whose parents exist nowhere on disk.  Unless those parents
    are present in ``sys.modules``, any relative import inside the plugin
    (``from . import config``) fails with
    ``ModuleNotFoundError: No module named '_plobi_user_memory'`` — the
    same reason the loader already registers ``plugins`` and
    ``plugins.memory`` for bundled providers.
    """
    if name in sys.modules:
        return
    spec = importlib.machinery.ModuleSpec(name, None, is_package=True)
    spec.submodule_search_locations = search_locations
    sys.modules[name] = importlib.util.module_from_spec(spec)


# ---------------------------------------------------------------------------
# Directory helpers
# ---------------------------------------------------------------------------

def _get_user_plugins_dir() -> Optional[Path]:
    """Return ``$PLOBI_HOME/plugins/`` or None if unavailable."""
    try:
        from plobi_constants import get_plobi_home
        d = get_plobi_home() / "plugins"
        return d if d.is_dir() else None
    except Exception:
        return None


def _is_memory_provider_dir(path: Path) -> bool:
    """Heuristic: does *path* look like a memory provider plugin?

    Checks for ``register_memory_provider`` or ``MemoryProvider`` in the
    ``__init__.py`` source.  Cheap text scan — no import needed.
    """
    init_file = path / "__init__.py"
    if not init_file.exists():
        return False
    try:
        source = init_file.read_text(errors="replace")[:8192]
        return "register_memory_provider" in source or "MemoryProvider" in source
    except Exception:
        return False


# ---------------------------------------------------------------------------
# Per-provider enable / disable（插件式启停通道）
# ---------------------------------------------------------------------------
# 记忆 provider 从硬阻塞清理之后就是**普通插件行**：每个 provider 在插件管理器里
# 有一条 `memory/<name>`，走的是与别的插件同一套 ``plugins.enabled`` /
# ``plugins.disabled`` 开关。这里把那个开关接进记忆侧的发现与加载，否则
# "能 disable" 只是清单上看着关了、记忆里照样可用。
#
# 默认值沿用既有语义：**装着即可用**（bundled 八家不需要先 opt-in，
# ``apps/desktop`` 的 provider 选择器一直按这个前提工作），只有
# ``plugins.disabled`` 是真正的关闭键；``plugins.enabled`` 里显式列出的条目可以
# 把一条被通配规则误伤的 provider 拉回来。

def _normalize_gate_keys(raw) -> set:
    """Normalize a config list of plugin keys into a set of strings."""
    try:
        from plobi_cli.plugins import _normalize_plugin_keys
        return set(_normalize_plugin_keys(raw) or ())
    except Exception:
        return {str(x).strip() for x in (raw or []) if str(x).strip()}


def _provider_switch() -> Tuple[set, set]:
    """Return ``(enabled_keys, disabled_keys)`` from the plugin config."""
    try:
        from plobi_cli.plugins import _get_disabled_plugins, _get_enabled_plugins
        enabled = _normalize_gate_keys(_get_enabled_plugins())
        disabled = _normalize_gate_keys(_get_disabled_plugins())
        return enabled, disabled
    except Exception:
        return set(), set()


def is_provider_disabled(name: str) -> bool:
    """True when the plugin switch says this memory provider is off."""
    enabled, disabled = _provider_switch()
    keys = (f"memory/{name}", name)
    if any(k in enabled for k in keys):
        return False
    return any(k in disabled for k in keys)


def _iter_provider_dirs() -> List[Tuple[str, Path]]:
    """Yield ``(name, path)`` for all discovered provider directories.

    Scans bundled first, then user-installed.  Bundled takes precedence
    on name collisions (first-seen wins via ``seen`` set).
    """
    seen: set = set()
    dirs: List[Tuple[str, Path]] = []

    # 1. Bundled providers (plugins/memory/<name>/)
    if _MEMORY_PLUGINS_DIR.is_dir():
        for child in sorted(_MEMORY_PLUGINS_DIR.iterdir()):
            if not child.is_dir() or child.name.startswith(("_", ".")):
                continue
            if not (child / "__init__.py").exists():
                continue
            if is_provider_disabled(child.name):
                logger.debug(
                    "Memory provider '%s' disabled via plugins.disabled — hidden",
                    child.name,
                )
                continue
            seen.add(child.name)
            dirs.append((child.name, child))

    # 2. User-installed providers ($PLOBI_HOME/plugins/<name>/)
    user_dir = _get_user_plugins_dir()
    if user_dir:
        for child in sorted(user_dir.iterdir()):
            if not child.is_dir() or child.name.startswith(("_", ".")):
                continue
            if child.name in seen:
                continue  # bundled takes precedence
            if not _is_memory_provider_dir(child):
                continue  # skip non-memory plugins
            if is_provider_disabled(child.name):
                logger.debug(
                    "Memory provider '%s' disabled via plugins.disabled — hidden",
                    child.name,
                )
                continue
            dirs.append((child.name, child))

    return dirs


def find_provider_dir(name: str) -> Optional[Path]:
    """Resolve a provider name to its directory.

    Checks bundled first, then user-installed.
    """
    # Bundled
    bundled = _MEMORY_PLUGINS_DIR / name
    if bundled.is_dir() and (bundled / "__init__.py").exists():
        return bundled
    # User-installed
    user_dir = _get_user_plugins_dir()
    if user_dir:
        user = user_dir / name
        if user.is_dir() and _is_memory_provider_dir(user):
            return user
    return None


# ---------------------------------------------------------------------------
# Public API
# ---------------------------------------------------------------------------

def discover_memory_providers() -> List[Tuple[str, str, bool]]:
    """Scan bundled and user-installed directories for available providers.

    Returns list of (name, description, is_available) tuples.
    Bundled providers take precedence on name collisions.
    """
    results = []

    for name, child in _iter_provider_dirs():
        # Read description from plugin.yaml if available
        desc = ""
        yaml_file = child / "plugin.yaml"
        if yaml_file.exists():
            try:
                import yaml
                with open(yaml_file, encoding="utf-8-sig") as f:
                    meta = yaml.safe_load(f) or {}
                desc = meta.get("description", "")
            except Exception:
                pass

        # Quick availability check — try loading and calling is_available()
        available = True
        try:
            provider = _load_provider_from_dir(child)
            if provider:
                available = provider.is_available()
            else:
                available = False
        except Exception:
            available = False

        results.append((name, desc, available))

    return results


# 官方记忆脑不是插件（裁定 198；用户 10-25「不要再是插件形态了」）：它是内核一等公民
# plobi.mind.provider.MindProvider，与下面这八家第三方服务不是同一类东西。
# 这里只保留 *一个* 装载函数做统一入口：官方名短路到内核，不查插件目录；
# 目录发现那条路只服务第三方。类名沿用 MemoryProvider 是 ABC 契约，不是身份声明。
# Mind 外脑已退役，宿主不再内建外脑 provider；所有外部记忆扩展（如 Poyi 等）统一走插件发现。
CORE_PROVIDERS: Dict[str, tuple[str, str]] = {}


def _apply_manifest_basic_memory_access(provider, provider_dir: Path) -> None:
    """把 ``plugin.yaml`` 里声明的基础记忆档位贴到 provider 实例上。

    优先级：**provider 类自己声明的**（非 ``None``）> 清单声明的 > 都没有（``None``）。
    类比清单更接近事实，所以类说了就不覆盖。两边都没有 ⇒ 保持 ``None``，
    走老行为、不受档位裁剪（不让老插件升级后悄悄少掉写入镜像）。
    """
    if getattr(provider, "basic_memory_access", None) is not None:
        return
    manifest_file = Path(provider_dir) / "plugin.yaml"
    try:
        if not manifest_file.exists():
            return
        from utils import fast_safe_load

        data = fast_safe_load(manifest_file.read_text(encoding="utf-8")) or {}
    except Exception as exc:  # 清单读不动不该拦住加载本身
        logger.debug("Could not read %s for basic_memory_access: %s", manifest_file, exc)
        return
    if not isinstance(data, dict) or "basic_memory_access" not in data:
        return
    from agent.basic_memory_tier import normalize_tier

    try:
        provider.basic_memory_access = normalize_tier(data.get("basic_memory_access"))
    except AttributeError:  # 只读实例也无妨：档位按未声明处理
        logger.debug(
            "Memory provider in %s does not accept basic_memory_access", provider_dir
        )


def load_memory_provider(name: str) -> Optional["MemoryProvider"]:
    """Return the memory face for ``name``.

    官方名（``agent.memory_manager.OFFICIAL_MEMORY_PROVIDER``）⇒ 直接从内核构造
    官方记忆脑，**不经过插件发现**；其余名字仍按 bundled（plugins/memory/<name>/）
    与用户安装目录发现。
    """
    core = CORE_PROVIDERS.get((name or "").strip())
    if core:
        try:
            module_name, attr = core
            module = __import__(module_name, fromlist=[attr])
            return getattr(module, attr)()
        except Exception as exc:  # noqa: BLE001
            logger.warning("Core memory provider '%s' failed to load: %s", name, exc)
            return None
    if is_provider_disabled(name):
        logger.info(
            "Memory provider '%s' is disabled (plugins.disabled) — not loading",
            name,
        )
        return None

    provider_dir = find_provider_dir(name)
    if not provider_dir:
        logger.debug("Memory provider '%s' not found in bundled or user plugins", name)
        return None

    try:
        provider = _load_provider_from_dir(provider_dir)
        if provider:
            _apply_manifest_basic_memory_access(provider, provider_dir)
            return provider
        logger.warning("Memory provider '%s' loaded but no provider instance found", name)
        return None
    except Exception as e:
        logger.warning("Failed to load memory provider '%s': %s", name, e)
        return None


def _load_provider_from_dir(provider_dir: Path) -> Optional["MemoryProvider"]:
    """Import a provider module and extract the MemoryProvider instance.

    The module must have either:
    - A register(ctx) function (plugin-style) — we simulate a ctx
    - A top-level class that extends MemoryProvider — we instantiate it
    """
    name = provider_dir.name
    # Use a separate namespace for user-installed plugins so they don't
    # collide with bundled providers in sys.modules.
    _is_bundled = _MEMORY_PLUGINS_DIR in provider_dir.parents or provider_dir.parent == _MEMORY_PLUGINS_DIR
    module_name = f"plugins.memory.{name}" if _is_bundled else f"{_USER_NAMESPACE}.{name}"
    init_file = provider_dir / "__init__.py"

    if not init_file.exists():
        return None

    # Check if already loaded.  A synthetic package shell registered by
    # discover_plugin_cli_commands() for relative-import support has no
    # __file__; only reuse modules that were actually loaded from disk.
    cached = sys.modules.get(module_name)
    if cached is not None and getattr(cached, "__file__", None):
        mod = cached
    else:
        # Handle relative imports within the plugin
        # First ensure the parent packages are registered
        for parent in ("plugins", "plugins.memory"):
            if parent not in sys.modules:
                parent_path = Path(__file__).parent
                if parent == "plugins":
                    parent_path = parent_path.parent
                parent_init = parent_path / "__init__.py"
                if parent_init.exists():
                    spec = importlib.util.spec_from_file_location(
                        parent, str(parent_init),
                        submodule_search_locations=[str(parent_path)]
                    )
                    if spec:
                        parent_mod = importlib.util.module_from_spec(spec)
                        sys.modules[parent] = parent_mod
                        try:
                            spec.loader.exec_module(parent_mod)
                        except Exception:
                            pass

        # User-installed plugins need their synthetic parent registered the
        # same way, or relative imports inside the plugin cannot resolve.
        if not _is_bundled:
            _register_synthetic_package(_USER_NAMESPACE, [])

        # Now load the provider module
        spec = importlib.util.spec_from_file_location(
            module_name, str(init_file),
            submodule_search_locations=[str(provider_dir)]
        )
        if not spec:
            return None

        mod = importlib.util.module_from_spec(spec)
        sys.modules[module_name] = mod

        # Register submodules so relative imports work
        # e.g., "from .store import MemoryStore" in holographic plugin
        for sub_file in provider_dir.glob("*.py"):
            if sub_file.name == "__init__.py":
                continue
            sub_name = sub_file.stem
            full_sub_name = f"{module_name}.{sub_name}"
            if full_sub_name not in sys.modules:
                sub_spec = importlib.util.spec_from_file_location(
                    full_sub_name, str(sub_file)
                )
                if sub_spec:
                    sub_mod = importlib.util.module_from_spec(sub_spec)
                    sys.modules[full_sub_name] = sub_mod
                    try:
                        sub_spec.loader.exec_module(sub_mod)
                    except Exception as e:
                        logger.debug("Failed to load submodule %s: %s", full_sub_name, e)

        try:
            spec.loader.exec_module(mod)
        except Exception as e:
            logger.debug("Failed to exec_module %s: %s", module_name, e)
            sys.modules.pop(module_name, None)
            return None

    # Try register(ctx) pattern first (how our plugins are written)
    if hasattr(mod, "register"):
        collector = _ProviderCollector()
        try:
            mod.register(collector)
            if collector.provider:
                return collector.provider
        except Exception as e:
            logger.debug("register() failed for %s: %s", name, e)

    # Fallback: find a MemoryProvider subclass and instantiate it
    from agent.memory_provider import MemoryProvider
    for attr_name in dir(mod):
        attr = getattr(mod, attr_name, None)
        if (isinstance(attr, type) and issubclass(attr, MemoryProvider)
                and attr is not MemoryProvider):
            try:
                return attr()
            except Exception:
                pass

    return None


class _ProviderCollector:
    """Fake plugin context that captures register_memory_provider calls."""

    def __init__(self):
        self.provider = None

    def register_memory_provider(self, provider):
        self.provider = provider

    # No-op for other registration methods
    def register_tool(self, *args, **kwargs):
        pass

    def register_hook(self, *args, **kwargs):
        pass

    def register_cli_command(self, *args, **kwargs):
        pass  # CLI registration happens via discover_plugin_cli_commands()


def _get_active_memory_provider() -> Optional[str]:
    """要接的那一家**外部**记忆服务名；没接就 None。

    官方脑不在这个答案里：它是内核一等公民（``CORE_PROVIDERS``），既没有插件目录
    可以被发现，也不该被当成「一家外部服务」去决定 CLI 注册与备份路径。以前这个
    函数会返回 ``"mind"``，那是旧 schema 把两件事压在一个单选框上的残留
    （``WP-MIND-COEXIST``）。

    老配置的 ``provider: "mind"`` 由
    :func:`agent.memory_manager.resolve_external_provider_name` 读成 ``""``。
    """
    try:
        from plobi_cli.config import load_config
        config = load_config()
        from agent.memory_manager import resolve_external_provider_name

        return resolve_external_provider_name(cfg_get(config, "memory", "provider")) or None
    except Exception:
        return None


def discover_plugin_cli_commands() -> List[dict]:
    """Return CLI commands for the **active** memory plugin only.

    Only one memory provider can be active at a time (set via
    ``memory.provider`` in config.yaml).  This function reads that
    value and only loads CLI registration for the matching plugin.
    If no provider is active, no commands are registered.

    Looks for a ``register_cli(subparser)`` function in the active
    plugin's ``cli.py``.  Returns a list of at most one dict with
    keys: ``name``, ``help``, ``description``, ``setup_fn``,
    ``handler_fn``.

    This is a lightweight scan — it only imports ``cli.py``, not the
    full plugin module.  Safe to call during argparse setup before
    any provider is loaded.
    """
    results: List[dict] = []
    if not _MEMORY_PLUGINS_DIR.is_dir():
        return results

    active_provider = _get_active_memory_provider()
    if not active_provider:
        return results

    # Only look at the active provider's directory
    plugin_dir = find_provider_dir(active_provider)
    if not plugin_dir:
        return results

    cli_file = plugin_dir / "cli.py"
    if not cli_file.exists():
        return results

    _is_bundled = _MEMORY_PLUGINS_DIR in plugin_dir.parents or plugin_dir.parent == _MEMORY_PLUGINS_DIR
    module_name = f"plugins.memory.{active_provider}.cli" if _is_bundled else f"{_USER_NAMESPACE}.{active_provider}.cli"
    try:
        # Import the CLI module (lightweight — no SDK needed)
        if module_name in sys.modules:
            cli_mod = sys.modules[module_name]
        else:
            if not _is_bundled:
                # cli.py imports as _plobi_user_memory.<name>.cli, usually
                # before the provider itself is loaded.  Register its parent
                # packages so relative imports inside cli.py
                # ("from . import config") resolve without executing the
                # plugin's __init__.py.  The package shell has no __file__,
                # so _load_provider_from_dir() will still load the real
                # module later instead of reusing the shell.
                _register_synthetic_package(_USER_NAMESPACE, [])
                _register_synthetic_package(
                    f"{_USER_NAMESPACE}.{active_provider}", [str(plugin_dir)]
                )
            spec = importlib.util.spec_from_file_location(
                module_name, str(cli_file)
            )
            if not spec or not spec.loader:
                return results
            cli_mod = importlib.util.module_from_spec(spec)
            sys.modules[module_name] = cli_mod
            spec.loader.exec_module(cli_mod)

        register_cli = getattr(cli_mod, "register_cli", None)
        if not callable(register_cli):
            return results

        # Read metadata from plugin.yaml if available
        help_text = f"Manage {active_provider} memory plugin"
        description = ""
        yaml_file = plugin_dir / "plugin.yaml"
        if yaml_file.exists():
            try:
                import yaml
                with open(yaml_file, encoding="utf-8-sig") as f:
                    meta = yaml.safe_load(f) or {}
                desc = meta.get("description", "")
                if desc:
                    help_text = desc
                    description = desc
            except Exception:
                pass

        handler_fn = getattr(cli_mod, f"{active_provider}_command", None) or \
                     getattr(cli_mod, "honcho_command", None)

        results.append({
            "name": active_provider,
            "help": help_text,
            "description": description,
            "setup_fn": register_cli,
            "handler_fn": handler_fn,
            "plugin": active_provider,
        })
    except Exception as e:
        logger.debug("Failed to scan CLI for memory plugin '%s': %s", active_provider, e)

    return results
