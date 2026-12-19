---
name: notes-workflow
description: Use when reading, writing, searching, or organizing long-term Markdown notes in Plobi's self-contained knowledge plugin.
---

# Notes Workflow

Use the bundled MCP tools (`note_list`, `note_read`, `note_write`, `note_search`, `note_delete`) to manage Markdown notes stored under `<PLOBI_HOME>/data/knowledge/notes/`.

- Include optional YAML frontmatter (`title`, `topic`, `tags`, `belongs`) so notes appear under the right Agent tab and topic filter.
- Use `[[Note Title]]` wikilinks to cross-reference related notes.
- Prefer `note_delete` over raw deletion so removed notes go safely to `.trash/`.
