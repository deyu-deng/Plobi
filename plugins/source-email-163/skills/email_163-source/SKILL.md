---
name: email_163-source
description: Check status and collect NetEase 163 Mail messages via IMAP into the unified Plobi source pool.
---

# NetEase 163 Mail Source Plugin

This plugin is self-contained and stores its state inside `PLOBI_PLUGIN_DATA_DIR`.

- Call `email_163_status` to inspect readiness and unified pool count.
- Call `email_163_collect` to trigger collection into the unified source pool (`sources_search`).
