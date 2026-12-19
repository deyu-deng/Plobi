---
name: wechat-source
description: Manage WeChat group/contact allowlist and trigger on-demand collection into the unified Plobi source pool.
---

# WeChat Source Plugin

This plugin is self-contained and stores its state inside `PLOBI_PLUGIN_DATA_DIR`:

- Call `wechat_status` to check `chatlog` binary availability, allowlist size, and cache count.
- Call `wechat_conversations` (`list` / `add` / `remove` / `replace`) to manage which groups or contacts are collected.
- Call `wechat_collect` to pull messages from the local `chatlog` HTTP endpoint and append accepted entries into the unified source pool (`sources_search`).
