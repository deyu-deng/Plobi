"""名手派发必须拿到父 Agent 上下文（2026-12-03 修）。

这一条以前漏在执行层：`delegate_virtuoso` 只注册了 registry handler，
模型调用它时走的是 `model_tools.handle_function_call` → `registry.dispatch`，
那条路只带 task_id / session_id / user_task，handler 拿到的 `parent_agent`
恒为 None，于是 `delegate_task` 回一句 "requires a parent agent context"。

既有测试全部直接调 `delegate_virtuoso(..., parent_agent=_mock_parent())`，
自己把父上下文塞进去，接线的缺口从没被走过一遍——所以这里走真路径。
"""

from __future__ import annotations

import json
import sys
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from agent.agent_runtime_helpers import invoke_tool  # noqa: E402


def _fake_agent():
    seen: dict = {}

    def _dispatch_virtuoso(args: dict) -> str:
        seen["args"] = args
        return json.dumps({"results": [{"status": "delegated"}]}, ensure_ascii=False)

    agent = SimpleNamespace(
        session_id="session-1",
        valid_tool_names=["delegate_virtuoso"],
        enabled_toolsets=["virtuoso"],
        disabled_toolsets=None,
        _current_turn_id="turn-1",
        _current_api_request_id="req-1",
        _delegate_depth=0,
        clarify_callback=None,
        _memory_manager=None,
        _dispatch_virtuoso=_dispatch_virtuoso,
    )
    return agent, seen


def test_a_virtuoso_tool_call_goes_through_the_agent_dispatch():
    agent, seen = _fake_agent()

    result = invoke_tool(
        agent,
        "delegate_virtuoso",
        {"role": "file", "goal": "把三份资料折成一份汇总"},
        "task-1",
        pre_tool_block_checked=True,
        skip_tool_request_middleware=True,
    )

    assert seen["args"]["role"] == "file"
    assert seen["args"]["goal"] == "把三份资料折成一份汇总"
    assert "delegated" in result


def test_the_agent_class_owns_both_dispatch_entries():
    import run_agent

    assert hasattr(run_agent.AIAgent, "_dispatch_delegate_task")
    assert hasattr(run_agent.AIAgent, "_dispatch_virtuoso")


def test_a_virtuoso_call_without_a_parent_names_itself():
    from tools.delegate_tool import delegate_virtuoso

    payload = json.loads(delegate_virtuoso(role="file", goal="整理资料", parent_agent=None))

    # 不许再把 delegate_task 那句错误顶出来：文案要指向真正出问题的那一层。
    assert "delegate_virtuoso" in payload["error"]
    assert "delegate_task requires" not in payload["error"]
