---
name: zdbk-source
description: Check status and collect ZJU academic portal courses/exams into the unified Plobi source pool.
---

# ZJU Academic Portal Source Plugin

This plugin is self-contained and stores its state inside `PLOBI_PLUGIN_DATA_DIR`.

- Call `zdbk_status` to inspect readiness and unified pool count.
- Call `zdbk_collect` to trigger collection into the unified source pool (`sources_search`).
