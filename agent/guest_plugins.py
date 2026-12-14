"""客席插件（``guest-surface``）：一家外部软件一个 ``plugins/guests/<id>/plugin.yaml``。

**为什么要有这一层**

一家外部 AI 软件在 Plobi 里会留下**两副面孔**：

* 额度面（``kind: model-provider``）——"借它的登录态当模型用"，
  落在 ``plugins/model-providers/<id>/``；
* 客席面（``kind: guest-surface``，本模块）——"首席能指挥它干活的会话"，
  落在 ``plugins/guests/<id>/``。

两副面孔**互不 import**，只共享一枚显式身份 ``software_id``——那枚 id 才是
"这俩说的是同一家软件"的唯一凭据，**不许**从目录名或插件名反推。

**这一层只管"声明"，不管"执行"**

客席插件不是一段要跑起来的代码，是一份**声明书**：这一家怎么装、用什么身份、
有几条腿（CLI／ACP／GUI）、会话落在哪个库、屏上排第几、路由走哪条路。
宿主（``agent/vendor_registry.py`` 等）读这份声明，把它们折算成自己原来那几张
出口表——**读到的东西与搬走之前逐项相等**，所以"改成插件"对下游是无感的。

**装载与否只看盘上有没有**

声明层不参与代码装载，所以插件的 ``enabled/disabled`` 集合不管它的显隐：
装＝目录在盘上，卸＝目录不在了。清单里另给一格 ``enabled: false`` 供临时停用
（改这一格要重启宿主才生效，因为出口表在 import 期就成型了）。
"""

from __future__ import annotations

import dataclasses
import logging
import types
import typing
from pathlib import Path
from typing import Any, Dict, Iterator, List, Optional, Set, Tuple

logger = logging.getLogger(__name__)

#: 客席插件的 kind。写进 ``plugin.yaml`` 的顶层 ``kind``。
GUEST_KIND = "guest-surface"

#: 随应用一起装的客席插件根目录。
BUNDLED_GUESTS_DIR = Path(__file__).resolve().parent.parent / "plugins" / "guests"

#: 用户自己装的客席插件根目录（``$PLOBI_HOME/plugins/guests``）。
USER_GUESTS_SUBDIR = Path("plugins") / "guests"

# 进程内只装一次：名册、路由、HID、客席屏都要这五十份清单。
_CACHE: Dict[str, Tuple[GuestPlugin, ...]] = {}


# ──────────────────────────────────────────────────────────────────────────
# 清单
# ──────────────────────────────────────────────────────────────────────────


@dataclasses.dataclass(frozen=True)
class GuestPlugin:
    """一份客席声明书。

    ``guest`` 里放的是**这一家外部软件的特有事实**——形状与 ``VendorRow``
    一一对应，但这一层不认识 ``VendorRow``（那样会绕回来形成循环 import）：
    宿主拿到 :attr:`guest` 自己折算，本模块只负责"从盘上读出来、按规矩校验"。
    """

    #: 目录键（``plugins/guests/<key>/``），也是插件屏上的技术标识前缀。
    key: str
    #: 清单 ``name``（``cursor-guest``）。
    name: str
    #: 界面标题（i18n 键 ``pluginNames.guests-cursor``）。
    display_name: str
    version: str
    description: str
    author: str
    #: 与额度插件共享的显式软件身份（``cursor``）。**必填**，不许从路径反推。
    software_id: str
    #: 这一家的特有事实（``VendorRow`` 那段声明）。
    guest: Dict[str, Any]
    #: 路由声明：``{surface, path, reason, fallback}``。
    route: Dict[str, Any]
    #: 这一家的 HID 适配器落在哪个 surface 上（空 = 不参与 HID）。
    hid_surface: str
    #: HID 适配器类的导入路径（``cursor:CursorAdapter``，模块名相对 plobi-core
    #: 的 ``hid/adapters`` 包解析；也容得下 ``hid.adapters.cursor:CursorAdapter``）。
    hid_adapter: str
    #: 名册里的位次（＝搬进插件之前那一行在 ``VENDOR_ROWS`` 里的位置）。空 = 没排。
    order: Optional[int]
    #: 排在哪一家后面（名册里那一行的 id）。只在没写 ``order`` 时用来插位。
    after: str
    #: 清单自己说"先别用我"。
    enabled: bool
    #: 这份声明书在哪。
    path: Path
    #: ``bundled``（随应用装）／``user``（用户自己装的）。
    source: str

    @property
    def identifier(self) -> str:
        """启停、授权、内容指纹按它查——与其它插件同一口径（``category/name``）。"""
        return f"guests/{self.key}"


# ──────────────────────────────────────────────────────────────────────────
# 读盘
# ──────────────────────────────────────────────────────────────────────────


def _load_yaml(path: Path) -> Dict[str, Any]:
    import yaml  # 迟到一步：没装 yaml 时不该连模块都 import 不进来

    try:
        raw = yaml.safe_load(path.read_text(encoding="utf-8"))
    except Exception as exc:  # noqa: BLE001 - 清单坏了要照实说，不要装作没这一家
        raise ValueError(f"{path}: 读不动这份清单：{type(exc).__name__}: {exc}") from exc
    if raw is None:
        return {}
    if not isinstance(raw, dict):
        raise ValueError(f"{path}: 清单顶层得是映射，读到的是 {type(raw).__name__}")
    return raw


def user_guests_dir() -> Optional[Path]:
    """``$PLOBI_HOME/plugins/guests``；没这个目录就是 ``None``（不建空壳）。"""
    try:
        from plobi_cli.config import get_plobi_home
    except Exception:  # noqa: BLE001 - 独立跑（如插件自带测试）时没有宿主
        return None
    try:
        path = Path(get_plobi_home()) / USER_GUESTS_SUBDIR
    except Exception:  # noqa: BLE001
        return None
    return path if path.is_dir() else None


def _parse_guest_manifest(path: Path, *, key: str, source: str) -> GuestPlugin:
    data = _load_yaml(path)
    software_id = str(data.get("software_id") or "").strip()
    if not software_id:
        # 少了这枚 id，"额度插件和客席插件说的是同一家"就只剩猜——宁可炸。
        raise ValueError(f"{path}: 客席清单必须写 software_id（与额度插件共享的那枚软件身份）")

    guest = data.get("guest")
    if not isinstance(guest, dict) or not guest:
        raise ValueError(f"{path}: 客席清单必须有 guest 段（这一家的特有事实）")

    declared_id = str(guest.get("id") or "").strip()
    if declared_id and declared_id != software_id:
        raise ValueError(
            f"{path}: guest.id={declared_id!r} 与 software_id={software_id!r} 不一致"
            "（这两个格子说的是同一件事，不许各说各话）"
        )

    route = data.get("route")
    if route is not None and not isinstance(route, dict):
        raise ValueError(f"{path}: route 要么不写，要么写成映射")

    raw_order = data.get("order")
    order: Optional[int] = None
    if raw_order is not None:
        try:
            order = int(raw_order)
        except (TypeError, ValueError) as exc:
            raise ValueError(f"{path}: order 得是个整数（名册位次），读到 {raw_order!r}") from exc

    return GuestPlugin(
        key=key,
        name=str(data.get("name") or key).strip() or key,
        display_name=str(data.get("display_name") or f"pluginNames.guests-{key}"),
        version=str(data.get("version") or "0.0.0"),
        description=str(data.get("description") or ""),
        author=str(data.get("author") or ""),
        software_id=software_id,
        guest=guest,
        route=dict(route or {}),
        hid_surface=str(data.get("hid_surface") or "").strip(),
        hid_adapter=str(data.get("hid_adapter") or "").strip(),
        order=order,
        after=str(data.get("after") or "").strip(),
        enabled=data.get("enabled", True) is not False,
        path=path,
        source=source,
    )


def _scan(root: Optional[Path], source: str) -> Iterator[GuestPlugin]:
    if root is None or not root.is_dir():
        return
    for child in sorted(root.iterdir()):
        if not child.is_dir() or child.name.startswith((".", "_")):
            continue
        manifest = child / "plugin.yaml"
        if not manifest.is_file():
            continue
        try:
            yield _parse_guest_manifest(manifest, key=child.name, source=source)
        except ValueError as exc:
            # 坏清单照实报，但别把整个宿主拖死：这一家当没装。
            logger.error("客席插件清单不合格，已忽略：%s", exc)


def load_guest_plugins(extra_roots: Optional[List[Path]] = None) -> Tuple[GuestPlugin, ...]:
    """按 ``bundled → user → extra`` 的顺序装客席声明，后到者覆盖先到者（同名 key）。

    覆盖语义与 ``model-providers`` 一致：用户装的同名插件顶掉随应用带的那一份，
    这样"改一家"不用动安装目录。

    五十份清单在名册、路由表、HID 表、客席屏上各要读一遍，所以**默认路径走进程内缓存**；
    传了 ``extra_roots``（测试用）就不缓存，免得一份临时目录被记住。
    """
    if extra_roots is None:
        cached = _CACHE.get("plugins")
        if cached is not None:
            return cached
    plugins = _load_uncached(extra_roots)
    if extra_roots is None:
        _CACHE["plugins"] = plugins
    return plugins


def forget_guest_plugins() -> None:
    """清单被改过之后调一下；测试之间也靠它互不串味。"""
    _CACHE.clear()


def _load_uncached(extra_roots: Optional[List[Path]] = None) -> Tuple[GuestPlugin, ...]:
    by_key: Dict[str, GuestPlugin] = {}
    roots: List[Tuple[Optional[Path], str]] = [
        (BUNDLED_GUESTS_DIR, "bundled"),
        (user_guests_dir(), "user"),
    ]
    for path in extra_roots or []:
        roots.append((path, "user"))

    for root, source in roots:
        for plugin in _scan(root, source):
            if not plugin.enabled:
                logger.debug("客席插件 %s 被清单自己停用（enabled: false）", plugin.key)
                continue
            by_key[plugin.key] = plugin
    return tuple(by_key[key] for key in sorted(by_key))


def disabled_guest_keys() -> Set[str]:
    """插件页**关掉过**的那几家。

    读的是插件系统的同一份 deny-list（``config.yaml`` 的 ``plugins.disabled``），
    不另起一套：插件页那枚开关按下去，客席屏、派活路由、HID 适配器要一起跟着灭，
    否则就是"开关亮着、其实没用"的假绿。
    """
    try:
        from plobi_cli.config import load_config_readonly

        config = load_config_readonly()
    except Exception:  # noqa: BLE001 - 读不到配置就当没人被关，别把客席整层拖死
        logger.warning("读 plugins.disabled 失败，客席开关按全开处理", exc_info=True)
        return set()
    plugins_cfg = config.get("plugins") if isinstance(config, dict) else None
    disabled = plugins_cfg.get("disabled") if isinstance(plugins_cfg, dict) else None
    if not isinstance(disabled, list):
        return set()
    return {str(item).strip() for item in disabled if str(item).strip()}


def guest_enabled(plugin: GuestPlugin) -> bool:
    """这一家现在算不算"装着的"。三个名字任一对上 deny-list 就算关掉。"""
    disabled = disabled_guest_keys()
    if not disabled:
        return True
    return not ({plugin.key, plugin.name, plugin.software_id} & disabled)


def guest_is_disabled(software_or_key: str) -> bool:
    """按软件身份或目录键问一句"这一家关了吗"。**查不到清单就当没关**。"""
    plugin = guest_plugin(software_or_key)
    if plugin is None:
        return False
    return not guest_enabled(plugin)


def guest_plugin(key: str, *, extra_roots: Optional[List[Path]] = None) -> Optional[GuestPlugin]:
    for plugin in load_guest_plugins(extra_roots):
        if plugin.key == key or plugin.software_id == key:
            return plugin
    return None


def software_id_of(key: str) -> str:
    """目录键 → 软件身份。**只认清单里写的那一枚**，猜不出来就回原样。"""
    plugin = guest_plugin(key)
    return plugin.software_id if plugin else key


# ──────────────────────────────────────────────────────────────────────────
# 声明 → dataclass
# ──────────────────────────────────────────────────────────────────────────


_UNION_ORIGINS = {typing.Union}
_UNION_TYPE = getattr(types, "UnionType", None)
if _UNION_TYPE is not None:  # pragma: no cover - Python 3.10+
    _UNION_ORIGINS.add(_UNION_TYPE)


def _coerce(annotation: Any, value: Any, *, where: str) -> Any:
    if value is None:
        return None

    origin = typing.get_origin(annotation)
    args = typing.get_args(annotation)

    if isinstance(annotation, type) and dataclasses.is_dataclass(annotation):
        if not isinstance(value, dict):
            raise ValueError(f"{where}: 该写映射（{annotation.__name__} 的那几个字段），读到 {type(value).__name__}")
        return coerce_dataclass(annotation, value, where=where)

    if origin in _UNION_ORIGINS:
        candidates = [arg for arg in args if arg is not type(None)]
        if len(candidates) == 1:
            return _coerce(candidates[0], value, where=where)
        return value

    if origin in (list, tuple):
        items = list(value) if isinstance(value, (list, tuple)) else [value]
        if not args:
            return tuple(items)
        inner = args[0]
        return tuple(_coerce(inner, item, where=f"{where}[{index}]") for index, item in enumerate(items))

    if origin is dict:
        return dict(value)

    return value


def coerce_dataclass(cls: type, payload: Dict[str, Any], *, where: str = "") -> Any:
    """把 YAML 读出来的映射折成 ``cls`` 实例。

    **多一格就报错**：清单里写了 ``VendorRow`` 没有的字段，那是笔误，
    静默忽略等于"写了却没生效"——最贵的那种 bug。
    """
    if not isinstance(payload, dict):
        raise ValueError(f"{where}: 该写映射，读到 {type(payload).__name__}")

    field_names = {field.name for field in dataclasses.fields(cls)}
    unknown = sorted(set(payload) - field_names)
    if unknown:
        raise ValueError(
            f"{where}: {cls.__name__} 没有这些字段：{', '.join(unknown)}"
            f"（清单的键要和宿主的结构字段一一对上，不许自造）"
        )

    hints = typing.get_type_hints(cls)
    kwargs: Dict[str, Any] = {}
    for name, value in payload.items():
        kwargs[name] = _coerce(hints.get(name, Any), value, where=f"{where}.{name}" if where else name)

    try:
        return cls(**kwargs)
    except TypeError as exc:
        raise ValueError(f"{where}: 折不成 {cls.__name__}：{exc}") from exc


# ──────────────────────────────────────────────────────────────────────────
# 路由与 HID
# ──────────────────────────────────────────────────────────────────────────


def guest_route_table(*, extra_roots: Optional[List[Path]] = None) -> Dict[str, Dict[str, Any]]:
    """``surface → {path, reason, fallback}``，取自各客席清单的 ``route`` 段。"""
    table: Dict[str, Dict[str, Any]] = {}
    for plugin in load_guest_plugins(extra_roots):
        if not plugin.route:
            continue
        if not guest_enabled(plugin):
            logger.debug("客席插件 %s 已在插件页关掉，路由不生效", plugin.key)
            continue
        surface = str(plugin.route.get("surface") or plugin.software_id).strip()
        if not surface:
            continue
        if surface in table:
            raise ValueError(f"两个客席插件都声明了 surface={surface!r} 的路由")
        table[surface] = {
            "path": str(plugin.route.get("path") or ""),
            "reason": str(plugin.route.get("reason") or ""),
            "fallback": str(plugin.route.get("fallback") or ""),
        }
    return table


def guest_hid_adapters(*, extra_roots: Optional[List[Path]] = None) -> Dict[str, str]:
    """``surface → "模块:类名"``，取自各客席清单的 ``hid_*`` 两格。

    这里只交出**声明**，不负责 import：模块名是相对 plobi-core 的
    ``hid/adapters`` 包写的，只有那个包自己知道怎么解析。
    """
    table: Dict[str, str] = {}
    for plugin in load_guest_plugins(extra_roots):
        if not plugin.hid_surface or not plugin.hid_adapter:
            continue
        if not guest_enabled(plugin):
            logger.debug("客席插件 %s 已在插件页关掉，HID 适配器不挂上", plugin.key)
            continue
        if plugin.hid_surface in table:
            raise ValueError(f"两个客席插件都声明了 HID surface={plugin.hid_surface!r}")
        table[plugin.hid_surface] = plugin.hid_adapter
    return table
