---
name: agenda-workflow
description: Read, confirm, complete, dismiss, or update Plobi agenda items via the self-contained agenda MCP tools.
---

# Agenda Workflow

Use the `agenda_read` and `agenda_write` MCP tools provided by the `agenda` plugin:

- Always call `agenda_read` before confirming or completing an item when you do not already have its `id`.
- For user replies like "确认" or "做完了", map directly to `agenda_write(action="confirm", id=...)` or `agenda_write(action="complete", id=...)`.
- Keep item titles concise and store supporting details in `notes`.
