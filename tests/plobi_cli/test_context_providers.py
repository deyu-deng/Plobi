"""阶段一：统一上下文注入点（agent.context_providers）的单元测试。

覆盖：多 provider 排序、同 key 覆盖、超预算裁剪、声明式 context、
宿主内置来源与 ``render_turn_context`` 的等价拼接。
"""

import logging

import pytest

from agent.context_providers import (
    DEFAULT_TOTAL_BUDGET_CHARS,
    HOST_PRIORITY_MEMORY,
    HOST_PRIORITY_PLUGIN_HOOK,
    HOST_PRIORITY_TIME,
    HOST_PRIORITY_WORKSPACE,
    TRUNCATION_MARKER,
    CollectedContext,
    ContextProviderRegistry,
    register_host_providers,
    render_turn_context,
)


def _static(text):
    """返回一个恒定产出 *text* 的 provider。"""

    def _build(context):  # noqa: ARG001 — provider 协议固定签名
        return text

    return _build


class TestRegistration:
    def test_register_returns_key_and_appears_in_keys(self):
        registry = ContextProviderRegistry()
        provider = registry.register(_static("a"), key="a", priority=10)
        assert provider is not None
        assert provider.key == "a"
        assert registry.keys() == ["a"]

    def test_default_key_derives_from_plugin_and_function(self):
        def my_provider(context):
            return "x"

        registry = ContextProviderRegistry()
        provider = registry.register(my_provider, plugin="plobi-x")
        assert provider is not None
        assert provider.key.startswith("plobi-x:")
        assert "my_provider" in provider.key

    def test_same_key_register_overrides_previous(self):
        registry = ContextProviderRegistry()
        registry.register(_static("first"), key="dup", priority=10)
        registry.register(_static("second"), key="dup", priority=10)
        assert registry.keys() == ["dup"]
        assert registry.collect({}).texts() == ["second"]

    def test_invalid_priority_is_refused(self):
        registry = ContextProviderRegistry()
        assert registry.register(_static("x"), key="bad", priority="not-a-number") is None
        assert registry.keys() == []

    def test_unknown_scope_is_rejected(self, caplog):
        registry = ContextProviderRegistry()
        with caplog.at_level(logging.WARNING, logger="agent.context_providers"):
            assert registry.register(_static("x"), key="x", scope="forever") is None
        assert registry.keys() == []
        assert any("scope" in r.getMessage() for r in caplog.records)

    def test_unregister_plugin_drops_only_that_plugin(self):
        registry = ContextProviderRegistry()
        registry.register(_static("a"), key="p1:a", plugin="p1")
        registry.register(_static("b"), key="p2:b", plugin="p2")
        assert registry.unregister_plugin("p1") == ["p1:a"]
        assert registry.keys() == ["p2:b"]

    def test_unregister_with_mismatched_plugin_is_refused(self):
        registry = ContextProviderRegistry()
        registry.register(_static("a"), key="p1:a", plugin="p1")
        assert registry.unregister("p1:a", plugin="p2") is False
        assert registry.keys() == ["p1:a"]


class TestOrdering:
    def test_providers_are_concatenated_by_ascending_priority(self):
        registry = ContextProviderRegistry()
        registry.register(_static("third"), key="c", priority=30)
        registry.register(_static("first"), key="a", priority=10)
        registry.register(_static("second"), key="b", priority=20)
        collected = registry.collect({})
        assert collected.texts() == ["first", "second", "third"]
        assert collected.render("base") == "base\n\nfirst\n\nsecond\n\nthird"

    def test_equal_priority_keeps_registration_order(self):
        registry = ContextProviderRegistry()
        registry.register(_static("1"), key="k1", priority=50)
        registry.register(_static("2"), key="k2", priority=50)
        assert registry.collect({}).texts() == ["1", "2"]

    def test_prefix_position_goes_before_base_with_single_newline(self):
        registry = ContextProviderRegistry()
        registry.register(
            _static("[now]"), key="t", priority=0, position="prefix"
        )
        registry.register(_static("tail"), key="s", priority=10)
        assert registry.collect({}).render("base") == "[now]\nbase\n\ntail"

    def test_empty_and_whitespace_results_are_skipped(self):
        registry = ContextProviderRegistry()
        registry.register(_static(""), key="empty", priority=1)
        registry.register(_static("   \n"), key="blank", priority=2)
        registry.register(_static("kept"), key="kept", priority=3)
        assert registry.collect({}).texts() == ["kept"]

    def test_failing_provider_is_isolated(self):
        def _boom(context):  # noqa: ARG001
            raise RuntimeError("provider blew up")

        registry = ContextProviderRegistry()
        registry.register(_boom, key="boom", priority=1)
        registry.register(_static("survivor"), key="ok", priority=2)
        collected = registry.collect({})
        assert collected.texts() == ["survivor"]
        # 抛异常的 provider 由 _safe_build 兜成空片段，不算「因预算被裁」
        assert collected.dropped_keys == []

    def test_collect_filters_by_scope(self):
        registry = ContextProviderRegistry()
        registry.register(_static("turn-only"), key="t", scope="turn")
        assert registry.collect({}, scope="turn").texts() == ["turn-only"]


class TestBudget:
    def test_lowest_priority_provider_is_dropped_when_over_budget(self):
        registry = ContextProviderRegistry()
        registry.register(_static("A" * 40), key="keep", priority=1)
        registry.register(_static("B" * 40), key="drop", priority=900)
        collected = registry.collect({}, budget_chars=60)
        assert collected.texts() == ["A" * 40]
        assert collected.dropped_keys == ["drop"]
        assert collected.truncated_keys == []

    def test_budget_never_trims_host_side_blocks_into_garbage(self):
        """超预算时被裁掉的是整块，不会留下半截上下文。"""

        registry = ContextProviderRegistry()
        registry.register(_static("head-block"), key="head", priority=1)
        registry.register(_static("tail-block" * 100), key="tail", priority=2)
        collected = registry.collect({}, budget_chars=40)
        assert collected.texts() == ["head-block"]

    def test_truncation_is_logged(self, caplog):
        registry = ContextProviderRegistry()
        registry.register(_static("X" * 200), key="huge", priority=500)
        with caplog.at_level(logging.WARNING, logger="agent.context_providers"):
            collected = registry.collect({}, budget_chars=50)
        # 单块超预算：留下被截断的一块，并记一次 warning
        assert collected.total_chars <= 50
        assert collected.truncated_keys == ["huge"]
        assert any(record.levelno >= logging.WARNING for record in caplog.records)

    def test_default_budget_is_the_module_constant(self):
        registry = ContextProviderRegistry()
        provider = registry.register(_static("x"), key="k")
        assert registry.collect({}).budget_chars == DEFAULT_TOTAL_BUDGET_CHARS
        # 调用点显式传预算时不污染注册表默认值
        assert registry.collect({}, budget_chars=5).budget_chars == 5
        assert (
            ContextProviderRegistry(budget_chars=7).collect({}).budget_chars
            == 7
        )
        assert provider is not None


class TestCollectedContext:
    def test_empty_collection_renders_base_untouched(self):
        collected = CollectedContext()
        assert collected.is_empty()
        assert collected.render("base") == "base"

    def test_lower_priority_block_is_trimmed_first(self):
        registry = ContextProviderRegistry()
        registry.register(_static("Y" * 120), key="mid", priority=10)
        registry.register(_static("Z" * 120), key="late", priority=20)
        collected = registry.collect({}, budget_chars=130)
        rendered = collected.render("base")
        # 优先级最低的整块被裁掉，高优先级块原样保留
        assert collected.dropped_keys == ["late"]
        assert "Y" * 120 in rendered
        assert "Z" * 120 not in rendered

    def test_oversized_single_block_is_cut_and_marked(self):
        registry = ContextProviderRegistry()
        registry.register(_static("Y" * 500), key="huge", priority=10)
        collected = registry.collect({}, budget_chars=120)
        rendered = collected.render("base")
        # 单块超预算：保留头部 + 截断标记，标记长度计入预算
        assert collected.truncated_keys == ["huge"]
        assert TRUNCATION_MARKER.strip() in rendered
        assert collected.total_chars <= 120
        assert rendered.startswith("base")


class TestHostProviders:
    def test_host_providers_are_registered_in_legacy_order(self):
        registry = register_host_providers(ContextProviderRegistry())
        providers = registry.providers()
        assert [p.key for p in providers] == [
            "host:time",
            "host:memory",
            "host:plugin-hook",
            "host:workspace",
        ]
        assert [p.priority for p in providers] == [
            HOST_PRIORITY_TIME,
            HOST_PRIORITY_MEMORY,
            HOST_PRIORITY_PLUGIN_HOOK,
            HOST_PRIORITY_WORKSPACE,
        ]

    def test_host_registration_is_idempotent(self):
        registry = register_host_providers(ContextProviderRegistry())
        register_host_providers(registry)
        assert len(registry.keys()) == 4

    def test_plugin_hook_context_is_passed_through_verbatim(self):
        registry = register_host_providers(ContextProviderRegistry())
        collected = registry.collect(
            {"plugin_hook_context": "[plugin] injected block"}
        )
        assert "[plugin] injected block" in collected.texts()

    def test_memory_provider_uses_the_fenced_memory_block(self, monkeypatch):
        import agent.memory_manager as memory_manager

        monkeypatch.setattr(
            memory_manager,
            "build_memory_context_block",
            lambda cache: f"[fenced:{cache}]",
        )
        registry = register_host_providers(ContextProviderRegistry())
        collected = registry.collect({"memory_prefetch_cache": "CACHE"})
        assert "[fenced:CACHE]" in collected.texts()

    def test_time_provider_is_prefix_and_isolated(self, monkeypatch):
        import plobi_time

        class _Moment:
            tzinfo = "UTC"

            def strftime(self, fmt):
                return "2026-12-06 09:00"

        monkeypatch.setattr(plobi_time, "now", lambda: _Moment())
        registry = register_host_providers(ContextProviderRegistry())
        rendered = registry.collect({}).render("base")
        assert rendered.startswith("[Current time: 2026-12-06 09:00 UTC]\nbase")

    def test_workspace_provider_survives_snapshot_failure(self, monkeypatch):
        import agent.workspace_context as workspace_context

        def _boom(*args, **kwargs):
            raise OSError("no snapshot")

        monkeypatch.setattr(workspace_context, "load_open_files_snapshot", _boom)
        registry = register_host_providers(ContextProviderRegistry())
        rendered = registry.collect({}).render("base")
        assert "[Workspace" not in rendered
        assert "base" in rendered

    def test_workspace_provider_formats_open_files(self, monkeypatch):
        import agent.workspace_context as workspace_context

        monkeypatch.setattr(
            workspace_context, "load_open_files_snapshot", lambda: {"files": []}
        )
        monkeypatch.setattr(
            workspace_context,
            "format_workspace_context",
            lambda snapshot: "[Workspace: a.txt]",
        )
        registry = register_host_providers(ContextProviderRegistry())
        assert "[Workspace: a.txt]" in registry.collect({}).texts()


class TestRenderTurnContext:
    def test_render_turn_context_uses_the_supplied_registry(self):
        registry = ContextProviderRegistry()
        registry.register(_static("extra"), key="x", priority=100)
        assert (
            render_turn_context("base", registry=registry)
            == "base\n\nextra"
        )

    def test_render_turn_context_returns_base_when_nothing_to_inject(self):
        registry = ContextProviderRegistry()
        assert render_turn_context("base", registry=registry) == "base"

    def test_render_turn_context_never_raises(self, monkeypatch):
        class _Exploding:
            def collect(self, *args, **kwargs):
                raise RuntimeError("registry exploded")

        assert (
            render_turn_context("base", registry=_Exploding()) == "base"
        )

    def test_render_turn_context_passes_base_to_providers(self):
        seen = {}

        def _peek(context):
            seen.update(context)
            return None

        registry = ContextProviderRegistry()
        registry.register(_peek, key="peek", priority=1)
        render_turn_context(
            "the-base",
            registry=registry,
            user_message="hello",
            session_id="sess-1",
        )
        assert seen["base"] == "the-base"
        assert seen["user_message"] == "hello"
        assert seen["session_id"] == "sess-1"

    def test_render_turn_context_prefers_plugin_manager_registry(self, monkeypatch):
        import plobi_cli.plugins as plugins_module
        import agent.context_providers as context_providers

        wrapper = ContextProviderRegistry()
        wrapper.register(_static("from-manager"), key="m", priority=1)

        class _Manager:
            def context_providers(self):
                return wrapper

        monkeypatch.setattr(
            plugins_module, "get_plugin_manager", lambda: _Manager()
        )
        monkeypatch.setattr(
            context_providers, "_FALLBACK_REGISTRY", None, raising=False
        )
        assert render_turn_context("base") == "base\n\nfrom-manager"
