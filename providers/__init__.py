"""Provider module registry.

Provider profiles can live in two places:

1. Bundled plugins: ``plugins/model-providers/<name>/`` (shipped with plobi-agent)
2. User plugins: ``$PLOBI_HOME/plugins/model-providers/<name>/``

Each plugin directory contains:
  - ``__init__.py`` — calls ``register_provider(profile)`` at import
  - ``plugin.yaml`` — manifest (name, kind: model-provider, version, description)

Discovery is lazy: the first call to ``get_provider_profile()`` or
``list_providers()`` scans both locations and imports every plugin. User
plugins override bundled plugins on name collision (last-writer-wins), so
third parties can monkey-patch or replace any built-in profile without
editing the repo.

For backward compatibility, ``providers/*.py`` files (other than ``base.py``
and ``__init__.py``) are still discovered via ``pkgutil.iter_modules``.
This lets out-of-tree users drop a single-file profile into an editable
install without the plugin dir structure. New profiles should prefer the
plugin layout.

Usage::

    from providers import get_provider_profile
    profile = get_provider_profile("nvidia")   # ProviderProfile or None
    profile = get_provider_profile("kimi")     # checks name + aliases
"""

from __future__ import annotations

import importlib
import importlib.util
import logging
import sys
from pathlib import Path
from typing import Dict

from providers.base import OMIT_TEMPERATURE, ProviderGroup, ProviderProfile  # noqa: F401

logger = logging.getLogger(__name__)

_REGISTRY: dict[str, ProviderProfile] = {}
_ALIASES: dict[str, str] = {}
# 组节点：组不是可选 provider，所以单独一张表，绝不混进 _REGISTRY。
_GROUPS: dict[str, ProviderGroup] = {}
_discovered = False

#: 哪家插件注册了哪几个 provider 名字（``目录名 → ("cursor",)``）。
#: 插件页启停时靠这张表知道该撤谁、该把谁装回来。
_PLUGIN_PROVIDER_NAMES: Dict[str, tuple[str, ...]] = {}

# Repo-root ``plugins/model-providers/`` — populated at discovery time.
_BUNDLED_PLUGINS_DIR = (
    Path(__file__).resolve().parent.parent / "plugins" / "model-providers"
)


def register_provider(profile: ProviderProfile) -> None:
    """Register a provider profile by name and aliases.

    Later registrations with the same name replace earlier ones — so user
    plugins under ``$PLOBI_HOME/plugins/model-providers/`` can override
    bundled profiles without editing repo code.
    """
    _REGISTRY[profile.name] = profile
    for alias in profile.aliases:
        _ALIASES[alias] = profile.name


def get_provider_profile(name: str) -> ProviderProfile | None:
    """Look up a provider profile by name or alias.

    Returns None if the provider has no profile (falls back to generic).
    """
    if not _discovered:
        _discover_providers()
    # 注册表里已经有一家的名字，就别拿全局别名去改写它。模型的厂商别名
    # （``grok`` → ``xai`` 之类）服务的是「用户手写了个近义词」那种情况；而
    # 网关名册里那几家软件里有几家的名字本身就跟厂商别名撞字（`grok`）。撞上时
    # 该答的是**这家软件**——它的模型 id 前缀就是这个名字，答成别名就等于把
    # 订阅那条腿切到别家去。裁定 47：软件名先于别名。
    profile = _REGISTRY.get(name)
    if profile is not None:
        return profile
    canonical = _ALIASES.get(name, name)
    profile = _REGISTRY.get(canonical)
    if profile is not None:
        return profile
    # 查不到 provider 时，落到**组节点**的 owner 上：那才是组级凭据、端点与请求字段
    # 的承载者（网关名册里那几家软件共用 `bezel` 这一份）。owner 不进 `_REGISTRY` ⇒
    # `list_providers()` 里没有它，不上屏、不进 picker、不进 parity 契约。
    group = group_for_name(canonical)
    if group is not None and group.owner is not None:
        return group.owner
    return None


# ── Group nodes ──────────────────────────────────────────────


def register_provider_group(group: ProviderGroup) -> None:
    """Register a group node. 成员仍各自 ``register_provider``，组本身不注册。"""
    _GROUPS[group.group_id] = group


def get_provider_group(group_id: str) -> ProviderGroup | None:
    """按组 id 取组节点。"""
    if not _discovered:
        _discover_providers()
    return _GROUPS.get((group_id or "").strip().lower())


def list_provider_groups() -> list[ProviderGroup]:
    """所有组节点（结构用，不是 picker 行）。"""
    if not _discovered:
        _discover_providers()
    return list(_GROUPS.values())


def group_for_name(name: str) -> ProviderGroup | None:
    """这个名字（成员 / 组 id / owner 名）归哪个组；不归任何组返回 None。

    「这家是不是有人在替它服务」只需要问这一句 —— 别再散着比名字。
    """
    if not _discovered:
        _discover_providers()
    key = (name or "").strip().lower()
    if not key:
        return None
    for group in _GROUPS.values():
        if group.owns(key):
            return group
    return None


def list_providers() -> list[ProviderProfile]:
    """Return all registered provider profiles (one per canonical name)."""
    if not _discovered:
        _discover_providers()
    # Deduplicate: _REGISTRY has canonical names; _ALIASES points to same objects
    seen: set[int] = set()
    result: list[ProviderProfile] = []
    for profile in _REGISTRY.values():
        pid = id(profile)
        if pid not in seen:
            seen.add(pid)
            result.append(profile)
    return result


# ── 插件认领的软件身份 ────────────────────────────────────────

_plugin_software_ids: frozenset[str] | None = None


def plugin_software_ids() -> frozenset[str]:
    """哪些软件身份已经由 ``plugins/model-providers/`` 里的插件认领。

    认领方式是清单里写 ``software_id``（例：``plugins/model-providers/cursor/
    plugin.yaml`` 写 ``software_id: cursor``）。那家软件的额度身份就住在它自己的
    插件目录里，``providers/hub_software.py`` 那张由生成脚本产出的名册**不要**
    再替它注册一遍 —— 两份真源迟早对不上，而且名册是后注册的一方，会把插件
    覆盖掉（详见该模块 ``register_software_providers()``）。

    组归属不因此改变：认领的是「provider 身份住哪」，不是「谁在替它服务」，
    所以 ``HUB_GROUP.members`` 里仍然留着这个名字。
    """
    global _plugin_software_ids
    if _plugin_software_ids is not None:
        return _plugin_software_ids

    ids: set[str] = set()
    roots: list[Path] = []
    if _BUNDLED_PLUGINS_DIR.is_dir():
        roots.append(_BUNDLED_PLUGINS_DIR)
    user_dir = _user_plugins_dir()
    if user_dir is not None:
        roots.append(user_dir)

    for root in roots:
        for child in sorted(root.iterdir()):
            manifest = child / "plugin.yaml"
            if not child.is_dir() or not manifest.is_file():
                continue
            try:
                import yaml

                data = yaml.safe_load(manifest.read_text(encoding="utf-8")) or {}
            except Exception as exc:  # 坏清单不该拦住整条 provider 发现
                logger.warning("读不动 %s 的软件身份声明：%s", manifest, exc)
                continue
            if not isinstance(data, dict):
                continue
            claimed = str(data.get("software_id") or "").strip().lower()
            if claimed:
                ids.add(claimed)

    _plugin_software_ids = frozenset(ids)
    return _plugin_software_ids


def _user_plugins_dir() -> Path | None:
    """Return ``$PLOBI_HOME/plugins/model-providers/`` if it exists."""
    try:
        from plobi_constants import get_plobi_home

        d = get_plobi_home() / "plugins" / "model-providers"
        return d if d.is_dir() else None
    except Exception:
        return None


def _import_plugin_dir(plugin_dir: Path, source: str) -> None:
    """Import a single plugin directory so it self-registers.

    ``source`` is "bundled" or "user", used only for log messages.
    """
    init_file = plugin_dir / "__init__.py"
    if not init_file.exists():
        return

    if _plugin_disabled(plugin_dir.name):
        # 插件页把这家额度插件关掉了：不 import 就不会 self-register，
        # 名册里也就没有它 —— 「装着的插件」和「能在 picker 里选到」是同一件事。
        logger.debug("provider 插件 %s 已在插件页关掉，不装", plugin_dir.name)
        return

    # Give bundled plugins a stable import path (``plugins.model_providers.<name>``)
    # so relative imports within the plugin work. User plugins load via
    # ``importlib.util.spec_from_file_location`` with a unique module name so
    # multiple PLOBI_HOME profiles don't alias each other.
    safe_name = plugin_dir.name.replace("-", "_")
    if source == "bundled":
        module_name = f"plugins.model_providers.{safe_name}"
    else:
        module_name = f"_plobi_user_provider_{safe_name}"

    if module_name in sys.modules:
        return  # already imported

    before = set(_REGISTRY)
    try:
        spec = importlib.util.spec_from_file_location(
            module_name, init_file, submodule_search_locations=[str(plugin_dir)]
        )
        if spec is None or spec.loader is None:
            return
        module = importlib.util.module_from_spec(spec)
        sys.modules[module_name] = module
        spec.loader.exec_module(module)
    except Exception as exc:
        logger.warning(
            "Failed to load %s provider plugin %s: %s", source, plugin_dir.name, exc
        )
        sys.modules.pop(module_name, None)
        return
    # 记下这家插件注册出来的 provider 名字：启停时才知道该撤谁。
    _PLUGIN_PROVIDER_NAMES[plugin_dir.name] = tuple(sorted(set(_REGISTRY) - before))


def _plugin_disabled(plugin_dir_name: str) -> bool:
    """插件页的 deny-list 里有没有这家额度插件。

    委托给 ``plobi_cli.plugins_cmd._get_disabled_set`` 作为唯一禁用真源，
    避免在此处重复读取和解析 ``config.yaml``。两种键名都认：
    ``model-providers/<目录名>`` 与清单 ``name``（例：``cursor-provider``）。
    """
    try:
        from plobi_cli.plugins_cmd import _get_disabled_set

        disabled = _get_disabled_set()
    except Exception:  # noqa: BLE001 - 读不到配置就当没人被关
        logger.warning("读 plugins.disabled 失败，额度插件按全开处理", exc_info=True)
        return False
    names = {str(item).strip() for item in disabled}
    stem = plugin_dir_name.replace("-", "_")
    return bool(
        {f"model-providers/{plugin_dir_name}", plugin_dir_name, plugin_dir_name + "-provider",
         f"model-providers/{stem}"}
        & names
    )


def refresh_plugin_provider_registry() -> None:
    """插件页按下启停之后对账一遍：关掉的撤下，刚开的装上，并同步给 models 名册。

    只动**插件贡献过**的那几个 provider 名字（``_PLUGIN_PROVIDER_NAMES`` 记着），
    手写在 ``providers/`` 里的老式 profile 一概不碰 —— 它们跟插件开关无关。
    """
    for dir_name, names in list(_PLUGIN_PROVIDER_NAMES.items()):
        if not _plugin_disabled(dir_name):
            continue
        for name in names:
            profile = _REGISTRY.pop(name, None)
            for alias, target in list(_ALIASES.items()):
                if target == name:
                    _ALIASES.pop(alias, None)
            if profile is not None:
                for group in _GROUPS.values():
                    members = getattr(group, "members", ())
                    if name in members:
                        try:
                            group.members = tuple(m for m in members if m != name)
                        except Exception:  # noqa: BLE001 - 组节点是冻结的就跳过
                            logger.debug("组 %s 的成员改不动，跳过", getattr(group, "group_id", "?"))
            logger.info("额度插件 %s 被关掉，provider %s 已从名册撤下", dir_name, name)
        _drop_plugin_modules(dir_name)
        _PLUGIN_PROVIDER_NAMES.pop(dir_name, None)

    # 刚开回来的：目录还在、module 已被丢掉 ⇒ 重新 import 就会 self-register。
    if _BUNDLED_PLUGINS_DIR.is_dir():
        for child in sorted(_BUNDLED_PLUGINS_DIR.iterdir()):
            if not child.is_dir() or child.name.startswith(("_", ".")):
                continue
            _import_plugin_dir(child, "bundled")
    user_dir = _user_plugins_dir()
    if user_dir is not None:
        for child in sorted(user_dir.iterdir()):
            if not child.is_dir() or child.name.startswith(("_", ".")):
                continue
            _import_plugin_dir(child, "user")

    # 若 plobi_cli.models 已加载，同步更新 CANONICAL_PROVIDERS 与 _PROVIDER_LABELS，
    # 避免模型选择器继续展示已禁用的插件供应商或漏掉刚启用的供应商。
    models_mod = sys.modules.get("plobi_cli.models")
    sync_fn = getattr(models_mod, "sync_canonical_providers_from_registry", None)
    if callable(sync_fn):
        try:
            sync_fn()
        except Exception:  # noqa: BLE001
            logger.debug("sync_canonical_providers_from_registry failed", exc_info=True)


def _drop_plugin_modules(plugin_dir_name: str) -> None:
    """把这家的模块（含子模块、pyc 缓存）从 ``sys.modules`` 里摘掉。"""
    safe_name = plugin_dir_name.replace("-", "_")
    for stem in (f"plugins.model_providers.{safe_name}", f"_plobi_user_provider_{safe_name}"):
        for module_name in [
            m for m in list(sys.modules) if m == stem or m.startswith(stem + ".")
        ]:
            sys.modules.pop(module_name, None)


def _discover_providers() -> None:
    """Populate the registry by importing every provider plugin.

    Order:
      1. Bundled plugins at ``<repo>/plugins/model-providers/<name>/``
      2. User plugins at ``$PLOBI_HOME/plugins/model-providers/<name>/``
      3. Legacy per-file modules at ``providers/<name>.py`` (back-compat)

    Each step imports its plugins, which call ``register_provider()`` at
    module-level. Later steps win on name collision.
    """
    global _discovered
    if _discovered:
        return
    _discovered = True

    # 1. Bundled plugins — shipped with plobi-agent.
    if _BUNDLED_PLUGINS_DIR.is_dir():
        for child in sorted(_BUNDLED_PLUGINS_DIR.iterdir()):
            if not child.is_dir() or child.name.startswith(("_", ".")):
                continue
            _import_plugin_dir(child, "bundled")

    # 2. User plugins — under $PLOBI_HOME/plugins/model-providers/<name>/.
    #    These can override any bundled profile of the same name (last-writer-wins
    #    in register_provider()).
    user_dir = _user_plugins_dir()
    if user_dir is not None:
        for child in sorted(user_dir.iterdir()):
            if not child.is_dir() or child.name.startswith(("_", ".")):
                continue
            _import_plugin_dir(child, "user")

    # 3. Legacy single-file profiles at providers/<name>.py. Kept for
    #    back-compat — if someone drops a ``providers/foo.py`` into an
    #    editable install, it still works without the plugin layout.
    try:
        import pkgutil

        import providers as _pkg

        for _importer, modname, _ispkg in pkgutil.iter_modules(_pkg.__path__):
            if modname.startswith("_") or modname == "base":
                continue
            try:
                importlib.import_module(f"providers.{modname}")
            except ImportError as exc:
                logger.warning(
                    "Failed to import legacy provider module %s: %s", modname, exc
                )
    except Exception:
        pass
