---
name: email_gmail-source
description: Check status and collect Gmail messages via IMAP into the unified Plobi source pool.
---

# Gmail Source Plugin

This plugin is self-contained and stores its state inside `PLOBI_PLUGIN_DATA_DIR`.

- Call `email_gmail_status` to inspect readiness and unified pool count.
- Call `email_gmail_collect` to trigger collection into the unified source pool (`sources_search`).
