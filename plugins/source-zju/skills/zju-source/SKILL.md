---
name: zju-source
description: Check status and collect Learning in ZJU assignments/deadlines into the unified Plobi source pool.
---

# Learning in ZJU Source Plugin

This plugin is self-contained and stores its state inside `PLOBI_PLUGIN_DATA_DIR`.

- Call `zju_status` to inspect readiness and unified pool count.
- Call `zju_collect` to trigger collection into the unified source pool (`sources_search`).
