---
name: mubu-source
description: Check status and collect Mubu outline notes into the unified Plobi source pool.
---

# Mubu Source Plugin

This plugin is self-contained and stores its state inside `PLOBI_PLUGIN_DATA_DIR`.

- Call `mubu_status` to inspect readiness and unified pool count.
- Call `mubu_collect` to trigger collection into the unified source pool (`sources_search`).
