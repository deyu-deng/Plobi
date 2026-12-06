"""`plobi-mind` — Mind 待批（官方预置插件）。

**只做声明**：这一格界面由 `plugin.yaml` 的 `slots:` 说明（位置、图标、文案键、
点开后是哪个 view），工具集由 `toolsets:` 说明。实现仍在宿主那侧——界面在
`apps/desktop/src/app/mind-pending-overlay`，后端在 `plobi/mind/pending_api.py`——所以这里没有一句
`register_tool`：宿主实现不动，动的只是「这枚功能归谁声明、能不能关」。

这也是"官方预置"的形态：默认装、可以关；关掉那一刻页签／卡片收起，贡献
（`get_plugin_slot_contributions`）不再往外供。
"""

from __future__ import annotations


def register(ctx) -> None:
    """声明式插件：**没有**工具/钩子要注册，`plugin.yaml` 即全部内容。

    但这个空函数必须留着——加载器把「没有 `register()`」当作加载失败
    （`LoadedPlugin.enabled` 停在 False），而 `get_plugin_slot_contributions()`
    只认 enabled 的插件。少了它，插件页的开关明明打开了，侧栏那一枚与工作区
    页签却一格都不出现（静默失效）。
    """
    return
