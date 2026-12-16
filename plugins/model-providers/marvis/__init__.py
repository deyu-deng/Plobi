"""Marvis provider profile (community Magpie bridge, data only).

本机 Marvis 没有公开 API，能把它的额度变成模型来源的只有社区桥接
（MYCF711/magpie-marvis）：桥自己起一个 OpenAI 兼容端点，端口和令牌都由
用户决定。所以这里**不预置 base_url**（不猜端口），也**不预置模型名**
（桥服务哪几个模型由它自己说，抄一份种子列表只会在桥升级后变成一堆选不中
的死名字）。

用户配：MARVIS_BASE_URL（如 http://127.0.0.1:<port>/v1）+ MARVIS_API_KEY
（桥没开鉴权时可留空）。桥没起来时该 provider 自动不可选，不会显示成一排
用不了的模型。

风险提示：该桥属社区逆向协议，可能触发上游 403 或风控，责任在用户。
"""

from providers import register_provider
from providers.base import ProviderProfile

marvis = ProviderProfile(
    name="marvis",
    aliases=("marvis-bridge", "magpie-marvis"),
    display_name="Marvis（Magpie 桥接）",
    description="通过社区 Magpie 桥接复用本机 Marvis 额度；端点由用户自填",
    # 端点不是公开服务，必须用户填：不猜端口。
    env_vars=("MARVIS_BASE_URL", "MARVIS_API_KEY"),
    base_url="",
    auth_type="api_key",
)

register_provider(marvis)
