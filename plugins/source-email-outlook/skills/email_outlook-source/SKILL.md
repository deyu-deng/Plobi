---
name: email_outlook-source
description: Check status and collect Outlook / Microsoft 365 messages via IMAP into the unified Plobi source pool.
---

# Outlook / Microsoft 365 Source Plugin

This plugin is self-contained and stores its state inside `PLOBI_PLUGIN_DATA_DIR`.

- Call `email_outlook_status` to inspect readiness and unified pool count.
- Call `email_outlook_collect` to trigger collection into the unified source pool (`sources_search`).
