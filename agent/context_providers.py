"""统一上下文注入点（阶段一）。

德彧 12-06 的要求：「上下文注入要有统一插入点（不要每个功能各写一套）」。

落地形状：

  * 插件侧只有一个注册面 ——
    ``register_context_provider(fn, *, key=None, priority=100, scope='turn')``
    （见 ``plobi_cli/plugins.py`` 的 ``PluginContext`` 与模块级同名函数）。
    ``fn(context)`` 返回一段文本（``None`` / 空串 ⇒ 本轮不注入）。
  * 宿主原来散落硬编码的 4 份来源（记忆块、插件 ``pre_llm_call`` 钩子上下文、
    工作台 open-files 快照、当前时间）全部改成 provider，和插件 provider 排同一队。
  * 唯一求值 / 去重 / 预算裁剪 / 拼接点是本模块的 ``collect`` + ``render``，
    由 ``agent/conversation_loop.py`` 构造 API 消息时调用**一次**。

纪律（继承既有约束，不放宽）：

  * 只进 user message 的 API-call-time 副本，**永不**进 system prompt ——
    保 prompt 缓存前缀；也不落库、不上屏（用户气泡保持干净）。
  * 单个 provider 抛异常 ⇒ 只记日志跳过，不影响别的 provider，更不阻断这一轮。
  * 同一 ``key`` 后注册覆盖先注册（插件可以顶掉一个内置片段，重载后也能幂等重注册）。
  * 按 ``priority`` **升序**拼接（数值小的排前面，同 priority 先注册先拼接）。
  * 全量片段有总字符预算。超预算时按 **priority 从低到高**裁剪：先整段丢掉
    优先级最低（``priority`` 数值最大）的片段，``priority`` 最小的那段最后才动，
    并且**永远保留**；当只剩它仍超预算时截断它。裁剪与截断都写 WARNING 日志。
"""

from __future__ import annotations

import logging
from dataclasses import dataclass, field
from typing import Any, Callable, Dict, List, Optional, Tuple

logger = logging.getLogger(__name__)

__all__ = [
    "DEFAULT_TOTAL_BUDGET_CHARS",
    "TRUNCATION_MARKER",
    "VALID_CONTEXT_POSITIONS",
    "VALID_CONTEXT_SCOPES",
    "CollectedContext",
    "ContextProvider",
    "ContextProviderRegistry",
    "collect_pre_llm_hook_context",
    "compose_effective_system_prompt",
    "get_context_registry",
    "register_host_providers",
    "render_turn_context",
    "render_turn_message_content",
]


#: 片段作用域**闭集**。``turn`` = 注入本轮 user message（今天唯一的落点）；
#: 别的名字先拒掉，免得插件注册了却以为已经生效（失败要可见）。
VALID_CONTEXT_SCOPES: Tuple[str, ...] = ("turn",)

#: 片段位置：``prefix`` = 拼在正文之前（时间戳那类），``suffix`` = 拼在正文之后。
VALID_CONTEXT_POSITIONS: Tuple[str, ...] = ("prefix", "suffix")

#: 全量片段总字符预算。给得足够宽，正常一轮（记忆 + 钩子 + 工作台 + 时间）
#: 远远用不满 ⇒ 现网拼出来的字节不变；只有插件失控膨胀时才会触发裁剪。
DEFAULT_TOTAL_BUDGET_CHARS = 16000

#: 截断标记（只在「只剩最高优先级那段还超预算」时出现）。
TRUNCATION_MARKER = "\n…[context truncated]"

# 宿主内置 provider 的 priority —— 顺序与阶段一之前的硬编码顺序**逐字对齐**：
# 时间（prefix，最前）→ 记忆块 → 插件钩子上下文 → 工作台快照 → 正文。
HOST_PRIORITY_TIME = 0
HOST_PRIORITY_MEMORY = 10
HOST_PRIORITY_PLUGIN_HOOK = 20
HOST_PRIORITY_WORKSPACE = 30


@dataclass(frozen=True)
class ContextProvider:
    """一个上下文片段来源。

    ``build(context)`` 收到的 context 是本轮现场（见 ``render_turn_context``），
    至少包含 ``user_message`` / ``agent`` / ``messages`` / ``base``。
    """

    key: str
    build: Callable[[Dict[str, Any]], Optional[str]]
    priority: int = 100
    scope: str = "turn"
    position: str = "suffix"
    plugin: str = "host"
    seq: int = 0


@dataclass
class CollectedContext:
    """一次收集的结果（可按 position 拼回正文，也可用于测试断言）。"""

    blocks: List[Tuple[ContextProvider, str]] = field(default_factory=list)
    dropped_keys: List[str] = field(default_factory=list)
    truncated_keys: List[str] = field(default_factory=list)
    total_chars: int = 0
    budget_chars: int = DEFAULT_TOTAL_BUDGET_CHARS

    def is_empty(self) -> bool:
        return not self.blocks

    def keys(self) -> List[str]:
        return [p.key for p, _ in self.blocks]

    def texts(self) -> List[str]:
        return [t for _, t in self.blocks]

    def render(self, base: str) -> str:
        """把片段拼回正文。

        字节行为与阶段一之前完全一致：``prefix`` 段按 ``"\\n"`` 接在正文前面，
        ``suffix`` 段按 ``"\\n\\n"`` 接在正文后面。
        """
        prefix = [t for p, t in self.blocks if p.position == "prefix"]
        suffix = [t for p, t in self.blocks if p.position != "prefix"]
        out = base
        if suffix:
            out = out + "\n\n" + "\n\n".join(suffix)
        if prefix:
            out = "\n".join(prefix) + "\n" + out
        return out


def _safe_build(provider: ContextProvider, context: Dict[str, Any]) -> str:
    """求值单个 provider；异常/非字符串一律当作「本轮不注入」并记日志。"""

    try:
        raw = provider.build(context)
    except Exception as exc:  # noqa: BLE001 — 一个坏 provider 不许拖垮整轮
        logger.warning(
            "context provider %r (plugin=%s) raised: %s",
            provider.key,
            provider.plugin,
            exc,
        )
        return ""
    if raw is None:
        return ""
    if not isinstance(raw, str):
        logger.warning(
            "context provider %r (plugin=%s) returned %s, expected str — ignored",
            provider.key,
            provider.plugin,
            type(raw).__name__,
        )
        return ""
    return raw if raw.strip() else ""


class ContextProviderRegistry:
    """provider 注册表：同一个 key 只有一份，按 (priority, 注册序号) 排队。"""

    def __init__(self, *, budget_chars: int = DEFAULT_TOTAL_BUDGET_CHARS) -> None:
        self._providers: Dict[str, ContextProvider] = {}
        self._seq = 0
        self.budget_chars = int(budget_chars)

    # -- 注册面 -------------------------------------------------------------

    def register(
        self,
        build: Callable[[Dict[str, Any]], Optional[str]],
        *,
        key: Optional[str] = None,
        priority: int = 100,
        scope: str = "turn",
        position: str = "suffix",
        plugin: str = "host",
    ) -> Optional[ContextProvider]:
        """注册（或覆盖）一个 provider。返回落库的 provider；被拒时返回 None。"""

        if not callable(build):
            logger.warning(
                "context provider reject (plugin=%s): build is not callable", plugin
            )
            return None

        resolved_key = str(key or "").strip() or self._default_key(build, plugin)

        try:
            resolved_priority = int(priority)
        except (TypeError, ValueError):
            logger.warning(
                "context provider %r (plugin=%s): priority %r is not an int — "
                "rejected",
                resolved_key,
                plugin,
                priority,
            )
            return None

        if scope not in VALID_CONTEXT_SCOPES:
            logger.warning(
                "context provider %r (plugin=%s): unknown scope %r (valid: %s) — "
                "rejected",
                resolved_key,
                plugin,
                scope,
                ", ".join(VALID_CONTEXT_SCOPES),
            )
            return None

        resolved_position = position if position in VALID_CONTEXT_POSITIONS else None
        if resolved_position is None:
            logger.warning(
                "context provider %r (plugin=%s): unknown position %r (valid: %s) — "
                "rejected",
                resolved_key,
                plugin,
                position,
                ", ".join(VALID_CONTEXT_POSITIONS),
            )
            return None

        previous = self._providers.get(resolved_key)
        if previous is not None and previous.plugin != plugin:
            logger.info(
                "context provider %r overwritten by plugin=%s (was plugin=%s)",
                resolved_key,
                plugin,
                previous.plugin,
            )

        self._seq += 1
        provider = ContextProvider(
            key=resolved_key,
            build=build,
            priority=resolved_priority,
            scope=scope,
            position=resolved_position,
            plugin=plugin,
            seq=self._seq,
        )
        self._providers[resolved_key] = provider
        logger.debug(
            "context provider registered: %s (priority=%d scope=%s position=%s plugin=%s)",
            resolved_key,
            resolved_priority,
            scope,
            resolved_position,
            plugin,
        )
        return provider

    @staticmethod
    def _default_key(
        build: Callable[[Dict[str, Any]], Optional[str]], plugin: str
    ) -> str:
        name = getattr(build, "__name__", "") or "provider"
        owner = str(plugin or "host")
        return f"{owner}:{name}"

    # -- 注销（重载 / 关闭插件时必须真的消失）--------------------------------

    def unregister(self, key: str, *, plugin: Optional[str] = None) -> bool:
        provider = self._providers.get(key)
        if provider is None:
            return False
        if plugin is not None and provider.plugin != plugin:
            return False
        del self._providers[key]
        return True

    def unregister_plugin(self, plugin: str) -> List[str]:
        """摘掉某个插件的全部 provider（插件被禁用 / 重载时调用）。"""

        removed = [k for k, p in self._providers.items() if p.plugin == plugin]
        for key in removed:
            del self._providers[key]
        if removed:
            logger.debug(
                "context providers removed for plugin=%s: %s", plugin, ", ".join(removed)
            )
        return removed

    def clear(self) -> None:
        self._providers.clear()
        self._seq = 0

    # -- 查询 ---------------------------------------------------------------

    def keys(self) -> List[str]:
        return [p.key for p in self.providers()]

    def providers(self) -> List[ContextProvider]:
        return sorted(self._providers.values(), key=lambda p: (p.priority, p.seq))

    def describe(self) -> List[Dict[str, Any]]:
        return [
            {
                "key": p.key,
                "priority": p.priority,
                "scope": p.scope,
                "position": p.position,
                "plugin": p.plugin,
            }
            for p in self.providers()
        ]

    # -- 求值 ---------------------------------------------------------------

    def collect(
        self,
        context: Optional[Dict[str, Any]] = None,
        *,
        scope: Optional[str] = "turn",
        budget_chars: Optional[int] = None,
    ) -> CollectedContext:
        """求值 → 去空 → 预算裁剪。返回可直接 ``render`` 的结果。"""

        ctx = context or {}
        selected = [
            p for p in self.providers() if scope is None or p.scope == scope
        ]

        built: List[Tuple[ContextProvider, str]] = []
        for provider in selected:
            text = _safe_build(provider, ctx)
            if text:
                built.append((provider, text))

        budget = self.budget_chars if budget_chars is None else int(budget_chars)
        total = sum(len(t) for _, t in built)
        dropped: List[str] = []
        truncated: List[str] = []

        if budget > 0 and total > budget and built:
            # 按 priority 从低到高裁剪：列表已按 priority 升序，从尾部（优先级最低）
            # 整段丢弃，索引 0（最高优先级）永远保留。
            for index in range(len(built) - 1, 0, -1):
                if total <= budget:
                    break
                victim_provider, victim_text = built.pop(index)
                total -= len(victim_text)
                dropped.append(victim_provider.key)
            if total > budget and built:
                head_provider, head_text = built[0]
                keep = max(0, budget - len(TRUNCATION_MARKER))
                trimmed = head_text[:keep] + TRUNCATION_MARKER if keep else TRUNCATION_MARKER
                built[0] = (head_provider, trimmed)
                total = len(trimmed)
                truncated.append(head_provider.key)
            logger.warning(
                "context injection over budget (%d > %d chars): dropped=%s truncated=%s",
                sum(len(t) for _, t in built),
                budget,
                ",".join(dropped) or "-",
                ",".join(truncated) or "-",
            )

        return CollectedContext(
            blocks=built,
            dropped_keys=dropped,
            truncated_keys=truncated,
            total_chars=sum(len(t) for _, t in built),
            budget_chars=budget,
        )


# ---------------------------------------------------------------------------
# 宿主内置 provider（原 conversation_loop 里那 4 份硬编码来源）
# ---------------------------------------------------------------------------


def _build_time(context: Dict[str, Any]) -> Optional[str]:
    """当前时间戳（prefix，单行）。原 ``[Current time: …]`` 逐字保留。"""

    try:
        from plobi_time import now as _plobi_now

        moment = _plobi_now()
        return (
            f"[Current time: {moment.strftime('%Y-%m-%d %H:%M')} "
            f"{moment.tzinfo}]"
        )
    except Exception as exc:  # noqa: BLE001 — 取不到时间不算错，本轮不注入
        logger.debug("time context provider skipped: %s", exc)
        return None


def _build_memory(context: Dict[str, Any]) -> Optional[str]:
    """记忆管理器预取块（带围栏）。"""

    cache = context.get("memory_prefetch_cache")
    if not cache:
        return None
    from agent.memory_manager import build_memory_context_block

    return build_memory_context_block(cache) or None


def _build_plugin_hook(context: Dict[str, Any]) -> Optional[str]:
    """``pre_llm_call`` 钩子产出的上下文（保留兼容，不走 provider 的插件照旧生效）。"""

    return context.get("plugin_hook_context") or None


def _build_workspace(context: Dict[str, Any]) -> Optional[str]:
    """工作台 open-files 快照。每次求值都重读，切页签能立刻反映；失败静默。"""

    try:
        from agent.workspace_context import (
            format_workspace_context,
            load_open_files_snapshot,
        )

        return format_workspace_context(load_open_files_snapshot()) or None
    except Exception as exc:  # noqa: BLE001 — 便利信息，绝不阻断一轮
        logger.debug("workspace context provider skipped: %s", exc)
        return None


def register_host_providers(registry: ContextProviderRegistry) -> ContextProviderRegistry:
    """把 4 份宿主来源按阶段一之前的顺序登记进去（幂等）。"""

    registry.register(
        _build_time,
        key="host:time",
        priority=HOST_PRIORITY_TIME,
        scope="turn",
        position="prefix",
        plugin="host",
    )
    registry.register(
        _build_memory,
        key="host:memory",
        priority=HOST_PRIORITY_MEMORY,
        plugin="host",
    )
    registry.register(
        _build_plugin_hook,
        key="host:plugin-hook",
        priority=HOST_PRIORITY_PLUGIN_HOOK,
        plugin="host",
    )
    registry.register(
        _build_workspace,
        key="host:workspace",
        priority=HOST_PRIORITY_WORKSPACE,
        plugin="host",
    )
    return registry


# ---------------------------------------------------------------------------
# 唯一入口：conversation_loop 调它一次
# ---------------------------------------------------------------------------

#: 插件系统不可用时的兜底注册表（只有宿主那 4 份来源）。
_FALLBACK_REGISTRY: Optional[ContextProviderRegistry] = None


def get_context_registry() -> ContextProviderRegistry:
    """取当前进程的注册表（挂在 PluginManager 上，插件注册面走同一个对象）。"""

    global _FALLBACK_REGISTRY
    try:
        from plobi_cli.plugins import get_plugin_manager

        return get_plugin_manager().context_providers()
    except Exception as exc:  # noqa: BLE001 — 插件系统不可用也要能拼出上下文
        logger.debug("plugin manager unavailable for context providers: %s", exc)
        if _FALLBACK_REGISTRY is None:
            _FALLBACK_REGISTRY = register_host_providers(ContextProviderRegistry())
        return _FALLBACK_REGISTRY


def collect_pre_llm_hook_context(
    *,
    session_id: Optional[str],
    task_id: Optional[str],
    turn_id: Optional[str],
    user_message: str,
    conversation_history: List[Dict[str, Any]],
    is_first_turn: bool,
    model: Optional[str],
    platform: str = "",
    sender_id: str = "",
) -> str:
    """Invoke ``pre_llm_call`` plugin hooks and spill oversized chunks to disk.

    Centralizes legacy hook-based turn context collection alongside
    :func:`render_turn_context` so all turn-level context injection stays
    owned by ``agent.context_providers`` (never mutating the cached system
    prompt).
    """
    try:
        from plobi_cli.plugins import invoke_hook as _invoke_hook

        pre_results = _invoke_hook(
            "pre_llm_call",
            session_id=session_id,
            task_id=task_id,
            turn_id=turn_id,
            user_message=user_message,
            conversation_history=conversation_history,
            is_first_turn=is_first_turn,
            model=model,
            platform=platform,
            sender_id=sender_id,
        )
        ctx_parts: List[str] = []
        try:
            from tools.hook_output_spill import (
                get_spill_config as _spill_cfg,
                spill_if_oversized as _spill_if_oversized,
            )
            spill_config_cached = _spill_cfg()
        except Exception:
            _spill_if_oversized = None  # type: ignore[assignment]
            spill_config_cached = None

        for result in pre_results:
            piece = ""
            if isinstance(result, dict) and result.get("context"):
                piece = str(result["context"])
            elif isinstance(result, str) and result.strip():
                piece = result
            else:
                continue
            if _spill_if_oversized is not None:
                try:
                    piece = _spill_if_oversized(
                        piece,
                        session_id=session_id,
                        source="plugin hook",
                        config=spill_config_cached,
                    )
                except Exception as spill_exc:
                    logger.warning("hook context spill failed: %s", spill_exc)
            ctx_parts.append(piece)
        return "\n\n".join(ctx_parts) if ctx_parts else ""
    except Exception as exc:  # noqa: BLE001
        logger.warning("pre_llm_call hook failed: %s", exc)
        return ""


def compose_effective_system_prompt(
    base_system_prompt: Optional[str],
    ephemeral_system_prompt: Optional[str] = None,
) -> str:
    """Combine the cached system prompt with an optional ephemeral suffix."""
    effective = base_system_prompt or ""
    if ephemeral_system_prompt:
        effective = (effective + "\n\n" + ephemeral_system_prompt).strip()
    return effective


def render_turn_context(
    base: str,
    *,
    registry: Optional[ContextProviderRegistry] = None,
    **context: Any,
) -> str:
    """求值全部 provider 并拼进本轮 user message 的正文。

    永不抛异常：任何失败都退回 ``base``（底层的 provider 已各自被隔离）。
    """

    try:
        reg = registry if registry is not None else get_context_registry()
        collected = reg.collect({**context, "base": base})
        if collected.is_empty():
            return base
        return collected.render(base)
    except Exception as exc:  # noqa: BLE001
        logger.warning("turn context rendering failed, using base message: %s", exc)
        return base


def render_turn_message_content(
    content: Any,
    *,
    registry: Optional[ContextProviderRegistry] = None,
    **context: Any,
) -> Any:
    """Inject turn context into either a ``str`` or multimodal ``list`` content.

    For multimodal content blocks (``[{"type": "text", "text": ...}, ...]``),
    returns a shallow-copied list with turn context rendered into the first
    text block (or appended as a new text block if none exists), so the
    persisted original message is never mutated.
    """
    if isinstance(content, str):
        return render_turn_context(content, registry=registry, **context)
    if isinstance(content, list):
        new_blocks = [dict(b) if isinstance(b, dict) else b for b in content]
        for block in new_blocks:
            if isinstance(block, dict) and block.get("type") == "text" and isinstance(block.get("text"), str):
                block["text"] = render_turn_context(block["text"], registry=registry, **context)
                return new_blocks
        rendered = render_turn_context("", registry=registry, **context)
        if rendered:
            new_blocks.append({"type": "text", "text": rendered})
        return new_blocks
    return content
