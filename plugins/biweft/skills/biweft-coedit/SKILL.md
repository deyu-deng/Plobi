---
name: biweft-coedit
description: 当工作区中存在由 Biweft 追踪的协同编辑文档（如 .docx / .pptx / .xlsx）时，规范 Agent 如何尊重人工 GUI 修改（overrides）、读取语义差异、更新 base 规格并重新编译输出。
---

# Biweft 人机协同编辑规范

当用户在本机使用外部软件（Word / PowerPoint / Excel / WPS / Keynote 等）与你共同编辑同一份文档时，Biweft 通过「语义规格文件（`*.weft.json`）+ 覆盖层（`overrides`）+ 快照历史（`.biweft/`）」保证双方的修改互不覆盖。

## 核心原则

1. **先读取最新人工差异**：如果本轮上下文中注入了 `<coedit_human_diffs>`，先据此理解用户在外部软件里改了哪些段落、幻灯片或单元格，不要把用户刚改过的内容改回去。
2. **绝不覆盖 `overrides`**：修改 `*.weft.json` 时，只更新 `base` 字段或追加新块；`overrides` 记录着人类在 GUI 中做出的精确覆盖，除非用户明确要求重置，否则不要清空或覆写 `overrides`。
3. **改完后及时编译**：更新完 `*.weft.json` 后，触发 Biweft 编译（或提醒用户在文件栏点击「编译回写」），将 `base + overrides` 无损合并回目标文件。
4. **安全回滚**：若某次修改出现偏差，可通过协同编辑面板或 Biweft 历史快照一键回滚，不必手工恢复文件。
