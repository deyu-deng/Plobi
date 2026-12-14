"""Cursor —— 这一家的额度身份（双插件里的额度那一半）。

Cursor 的模型不是走公网 API，而是走本机额度网关（``bezel``）那条腿：网关里有一个
``CursorProvider`` 拿着 Cursor 账号自身的登录态与额度，把请求换成本家协议发出去。
所以这条 profile 的端点、凭据、请求字段全部**继承组 owner**（``bezel``）那一份，
自己不另起一套 —— 它和名册里其他软件是同一种东西，唯一的区别是：

它不再由 ``providers/hub_software.py`` 的生成表代注册，而是住在自己的插件目录里。
清单里的 ``software_id: cursor`` 就是认领凭据（见 ``providers.plugin_software_ids()``），
于是「Cursor 这条 provider 身份是什么」这件事只有这一处真源，改它不用碰生成表。

**不要给这里加 ``fallback_models``**：模型 id 由网关名册（哪家软件在服务哪个模型）
回答，写死一份种子表就是让升级后的真实名册和这份拷贝对不上，用户点到不存在的模型。
"""

from __future__ import annotations

from urllib.parse import urlparse

from providers import register_provider
from providers.base import ProviderProfile
from providers.hub_software import GROUP_ID, HubSoftwareProfile

from plobi.agents.registry import BEZEL_KEY_ENV_VARS, BEZEL_URL_ENV_VARS, bezel_base_url

_BASE_URL = bezel_base_url()
_LABEL = "Cursor"


class CursorProfile(HubSoftwareProfile):
    """Cursor 的额度身份：端点/凭据/请求字段仍归组，这里只认名字与屏上标签。"""


cursor = CursorProfile(
    name="cursor",
    aliases=(),
    group=GROUP_ID,
    api_mode="chat_completions",
    display_name=_LABEL,
    description=f"{_LABEL} — 订阅额度里的那一家（经本地网关转出去）",
    env_vars=BEZEL_KEY_ENV_VARS + BEZEL_URL_ENV_VARS,
    base_url=_BASE_URL,
    hostname=urlparse(_BASE_URL).netloc.lower(),
    auth_type="api_key",
    supports_vision=False,
)

register_provider(cursor)

__all__ = ["CursorProfile", "cursor"]
