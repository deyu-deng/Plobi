---
name: cua-driver-linux
description: 在 Linux（Wayland 或 X11）上通过 CDP、AT-SPI、xdg-desktop-portal RemoteDesktop、wtype、ydotool 或 xdotool 安全控制桌面应用与纯 GUI 客席。
---

# Linux Computer-Use 驱动规范 (`cua-driver-linux`)

本插件为 Linux 提供自包含的 `bin/cua-driver-linux` 可执行驱动（纯 Python 3 标准库实现，无 pip 强制依赖）。

## 通道优先级
1. **CDP（Chromium / Electron 桌面应用）**：提供 `--cdp-port <port>` 时优先通过 localhost RFC6455 WebSocket 注入并回车，兼容 Wayland 与 X11。
2. **Wayland 原生通道**：
   - 自动检测 `XDG_SESSION_TYPE=wayland` / `WAYLAND_DISPLAY`。
   - 探测 `org.freedesktop.portal.RemoteDesktop`（xdg-desktop-portal）、`AT-SPI`（`gi.repository.Atspi` / D-Bus）、`wtype`、`ydotool`、`wl-copy`。
   - 优先使用 `wtype`（wlroots 合成器如 Sway/Hyprland/niri），其次 `ydotool`（`/dev/uinput` 通用输入）。
3. **X11 原生通道**：
   - 探测 `DISPLAY`、`xdotool`、`xclip` / `xsel`。
   - 通过 `xdotool search --name` 激活窗口后输入或粘贴并回车。

## 常用命令
- 健康检查：`bin/cua-driver-linux doctor`
- 发送消息：`bin/cua-driver-linux send --app "<窗口标题或类名>" --text "<消息内容>" [--cdp-port <port>]`

## 安全与诚实汇报原则
- 执行前先通过 `doctor` 查看会话类型（`wayland`/`x11`）及可用后端列表。
- 在非 Linux 系统或缺少对应输入工具时必须如实返回缺失项与安装建议。
