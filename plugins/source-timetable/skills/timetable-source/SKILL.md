---
name: timetable-source
description: Import course timetable files (.ics/.csv/.txt/.md) losslessly into the unified Plobi source pool.
---

# Course Timetable Source Plugin

This plugin is self-contained and stores its state inside `PLOBI_PLUGIN_DATA_DIR`.

- Call `timetable_status` to inspect readiness and unified pool count.
- Call `timetable_collect` to trigger collection into the unified source pool (`sources_search`).
