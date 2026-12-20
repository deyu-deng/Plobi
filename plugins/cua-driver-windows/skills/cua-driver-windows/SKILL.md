---
name: cua-driver-windows
description: 在 Windows 平台上通过 CDP、pywinauto (UI Automation / Win32) 或 PowerShell SendKeys 安全控制桌面应用与纯 GUI 客席。
---

# Windows Computer-Use 驱动规范 (`cua-driver-windows`)

本插件为 Windows 提供自包含的 `bin/cua-driver-windows` 可执行驱动（纯 Python 3 标准库实现，可选加速依赖 `pywinauto`）。

## 通道优先级
1. **CDP（Chromium / Electron 桌面应用）**：提供 `--cdp-port <port>` 时优先通过 localhost RFC6455 WebSocket 注入并回车，不抢占系统焦点。
2. **pywinauto (UI Automation)**：若环境已安装 `pywinauto`，使用 `backend="uia"` 定位目标窗口并安全发送消息。
3. **PowerShell UIA / `AppActivate` + 剪贴板粘贴**：零第三方依赖兜底，利用 `System.Windows.Forms.SendKeys` 与 `Set-Clipboard` 发送文本，并在发送后恢复剪贴板。

## 常用命令
- 健康检查：`bin/cua-driver-windows doctor`
- 发送消息：`bin/cua-driver-windows send --app "<窗口标题或进程名>" --text "<消息内容>" [--cdp-port <port>]`

## 安全与诚实汇报原则
- 执行前可先运行 `doctor` 确认当前平台、PowerShell/UIA 可用性与 `pywinauto` 状态。
- 在非 Windows 系统上调用原生通道时必须如实返回不支持信息，不伪造成功状态。
