"""`plobi-terminal` — 终端页签（官方预置插件）。

这个插件**只声明、不写代码**：它把「工作区多一格 `terminal` 页签」这件事从宿主
出厂声明里搬了出来（用户 12-06「文件、终端、浏览器做成可自由开关的真插件」）。
页面内容仍是宿主的 `TerminalPaneChrome`
（`apps/desktop/src/app/right-sidebar/terminal/chrome.tsx`），由宿主
`VIEW_RENDERERS.terminal` 内建渲染——它读的是 `window.plobiDesktop.terminal`
那套 PTY 桥（主进程里是 node-pty 会话、还有常驻 overlay 追着这一个 DOM 走），
`plugin:` 的独立 origin iframe 摸不到，所以**不能**改成 iframe 视图。

没有 `register()` 会被加载器当成加载失败（`enabled` 停在 False），
`get_plugin_slot_contributions()` 只认启用的插件 ⇒ 页签会静默消失。
"""


def register(ctx) -> None:
    """注册声明式插件（无工具/钩子，仅 plugin.yaml 生效）。"""
    return
