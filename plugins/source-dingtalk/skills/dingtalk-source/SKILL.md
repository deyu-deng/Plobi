---
name: dingtalk-source
description: Manage DingTalk group allowlist and trigger collection into the unified Plobi source pool.
---

# DingTalk Source Plugin

This plugin is self-contained and stores its state inside `PLOBI_PLUGIN_DATA_DIR`.

- Call `dingtalk_status` to inspect readiness and unified pool count.
- Call `dingtalk_collect` to trigger collection into the unified source pool (`sources_search`).
