---
name: email_imap-source
description: Check status and collect custom IMAP mailbox messages into the unified Plobi source pool.
---

# Custom IMAP Source Plugin

This plugin is self-contained and stores its state inside `PLOBI_PLUGIN_DATA_DIR`.

- Call `email_imap_status` to inspect readiness and unified pool count.
- Call `email_imap_collect` to trigger collection into the unified source pool (`sources_search`).
