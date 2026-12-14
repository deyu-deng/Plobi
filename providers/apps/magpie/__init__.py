"""magpie 的宿主资产。

``providers.yaml`` 是 magpie 名册的**唯一真源**：卡片的标题、字幕键、登录通道
都从这里读。生成链 ``scripts/gen_hub_software.py`` 读它产出
``providers/hub_software.py``，两边漂了测试就红。

本包目前只放数据，magpie 的腿实现仍在 bezel，等阶段 5 摘壳时搬进来。
"""
