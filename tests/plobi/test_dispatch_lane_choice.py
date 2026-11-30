"""名手与客席的选路判据（11-25 立，11-30 改口径）。

现场：首席拿到一块活时不知道该派名手还是开客席。根因不在模型，在提示本身——
``delegate_task`` 的描述写着四类活 HARD RULE 派名手，``external_offload_run``
的描述写着"默认先想到它"，两边的触发条件几乎逐字重叠。两条互斥的强指令同时在
场，模型只能随机挑一条，最坏是两条都不用、自己上手。

11-25 的第一版补丁给的是**定序**（名手是默认，客席是特例）。用户 11-30 拍了
裁定 240：两条腿**平等**——「名手够不着」只是**能不能**的门槛，不再是「谁优先」
的判据；两条都够得着时谁先上，按累计派活次数与比例（默认 70/30）算。

这几条断言同时钉住两边：**旧的定序话不许溜回来**，**新的平等话不许被删掉**。
"""

from __future__ import annotations


def test_offload_lane_is_not_a_fallback_any_more():
    """客席那条工具描述：不许再说自己是"默认"或"例外"，要说自己是平等的腿。"""
    from tools.offload_tools import RUN_SCHEMA

    desc = RUN_SCHEMA["description"]
    assert "默认先想到它" not in desc, "客席又被写成默认了——和名手的 HARD RULE 打架"
    assert "它不是默认选项" not in desc, "旧的定序（名手默认、客席例外）又回来了"
    assert "平等的派活腿" in desc
    # 三种「名手够不着」的硬证要写全，否则模型手上没有可判的东西
    assert "登录态或账号" in desc
    assert "独家能力" in desc
    assert "接着那条会话" in desc
    # 两条都够得着时的取舍依据：按比例，且说要听回合入口那句结论
    assert "按比例" in desc or "看比例" in desc
    assert "回合入口" in desc
    # 用户点名某台软件是例外，不能被这条判据吞掉
    assert "点名" in desc


def test_virtuoso_lane_is_declared_an_equal_lane():
    """名手那条描述：自己的硬规则还在，但不许再自称这四类活的唯一归属方。"""
    from tools.delegate_tool import _build_top_level_description

    desc = _build_top_level_description()
    assert "HARD RULE" in desc, "四类活的硬规则被删了"
    assert "DEFAULT owner" not in desc, "旧的定序（名手是默认归属方）又回来了"
    assert "EQUAL" in desc
    assert "external offload" in desc
    assert "cannot reach the work" in desc
    # 两条都能干时的取舍依据：按派活次数的比例，而不是「名手更近所以选名手」
    assert "dispatch-count weight" in desc
    assert "70/30" in desc


def test_principal_soul_carries_the_equal_lane_rule():
    """首席的灵魂块里必须带着这条判据（它每轮都读，优先级高于工具描述）。"""
    import inspect

    from plobi.agents import registry

    src = inspect.getsource(registry)
    assert "两条平等的派活腿" in src
    assert "名手是默认，客席是特例" not in src, "旧的定序话还在，口径又回退了"
    assert "也优先外包" not in src, "旧的「两条都优先」还在，判据又被抹平了"
    # 门槛仍在：够不着只有三种；止损仍在：客席一趟失败不重派
    assert "够不着" in src
    assert "别派第二趟" in src
    # 正文只写"看比例、照注入走"，不写死数字（数字只有一个真源：配置）
    assert "七三开" in src
