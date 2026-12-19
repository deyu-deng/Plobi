---
name: email_qq-source
description: Check status and collect QQ Mail messages via IMAP into the unified Plobi source pool.
---

# QQ Mail Source Plugin

This plugin is self-contained and stores its state inside `PLOBI_PLUGIN_DATA_DIR`.

- Call `email_qq_status` to inspect readiness and unified pool count.
- Call `email_qq_collect` to trigger collection into the unified source pool (`sources_search`).
