"""`plobi-review` — 代码评审页签（官方预置插件）。

这个插件**只声明、不写代码**：它把「工作区多一格 `review` 页签」这件事从宿主
出厂声明里搬了出来（用户 12-06「review 也要插件化」）。页面内容仍是宿主的
`ReviewPane`（`apps/desktop/src/app/right-sidebar/review`），由宿主
`VIEW_RENDERERS.review` 内建渲染——它读的是 `window.plobiDesktop.git` 那套
preload 桥，`plugin:` 的独立 origin iframe 摸不到，所以**不能**改成 iframe 视图。

没有 `register()` 会被加载器当成加载失败（`enabled` 停在 False），
`get_plugin_slot_contributions()` 只认启用的插件 ⇒ 页签会静默消失。
"""


def register(ctx) -> None:
    """注册声明式插件（无工具/钩子，仅 plugin.yaml 生效）。"""
    return
