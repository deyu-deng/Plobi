---
name: cua-driver
description: 通过 Cua-Driver 后台控制本地桌面应用与纯 GUI 客席（不抢占用户鼠标与窗口焦点）的标准工作流。
---

# Cua-Driver 后台桌面控制规范

`cua-driver` 是 Plobi 官方桌面控制插件（`developer: Plobi`），底层通过 Cua-Driver（MCP over stdio / CLI fallback）以**不抢占焦点**的方式操控本地原生窗口，并同时充当纯 GUI 客席（`legs: [gui]`，例如 Marvis）的驱动腿。

## 核心原则

1. **优先 AX 树 / SOM 编号，少用裸像素坐标**
   - 先调用 `computer_use(action="capture", mode="som", app="<应用名>")`（或纯文本场景 `mode="ax"`）获取窗口元素列表。
   - 点击、输入、设置值时优先传入 `element` 编号（后端会自动附带防过期 `element_token`），避免窗口位移或分辨率缩放导致点歪。
2. **后台聚焦不打扰用户**
   - 使用 `focus_app(app="<应用名>", raise_window=False)` 锁定目标窗口 PID，不要主动前置窗口打断用户当前工作。
   - 若目标应用尚未启动，先确认是否需要启动后再执行交互。
3. **纯 GUI 客席优先走 `external_offload_run`**
   - 对于已声明 `legs: [gui]` 的客席（如 Marvis），优先通过 `external_offload_run(agent="marvis", task=...)` 派活：宿主会自动复用 Cua-Driver 后台输入并从本地数据库回读完整回复与会话号，无需手动多轮截图。
4. **安全与诊断**
   - 切勿绕过系统安全快捷键拦截规则；不要在未确认的情况下向终端或系统设置输入破坏性命令。
   - 若工具报 `cua-driver` 不可用，提示用户运行 `plobi computer-use doctor` 或通过官方脚本安装 `cua-driver`（并在 macOS 系统设置中授予「辅助功能」与「屏幕录制」权限）。
