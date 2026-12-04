#!/usr/bin/env python3
"""
Toolsets Module

This module provides a flexible system for defining and managing tool aliases/toolsets.
Toolsets allow you to group tools together for specific scenarios and can be composed
from individual tools or other toolsets.

Features:
- Define custom toolsets with specific tools
- Compose toolsets from other toolsets
- Built-in common toolsets for typical use cases
- Easy extension for new toolsets
- Support for dynamic toolset resolution

Usage:
    from toolsets import get_toolset, resolve_toolset, get_all_toolsets
    
    # Get tools for a specific toolset
    tools = get_toolset("research")
    
    # Resolve a toolset to get all tool names (including from composed toolsets)
    all_tools = resolve_toolset("full_stack")
"""

from typing import List, Dict, Any, Set, Optional


# Shared tool list for CLI and all messaging platform toolsets.
# Edit this once to update all platforms simultaneously.
_PLOBI_CORE_TOOLS = [
    # Web
    "web_search", "web_extract",
    # Terminal + process management
    "terminal", "process",
    # File manipulation + read-only view of the human's open desktop tabs
    "read_file", "write_file", "patch", "search_files", "list_open_files",
    # Vision + image generation
    "vision_analyze", "image_generate",
    # Skills
    "skills_list", "skill_view", "skill_manage",
    # Capabilities（`WP-AGENT-CAPABILITIES`）：**问**自己现在能调什么——只读那一把
    "agent_capabilities",
    # Browser automation（16b 起只剩一把 `browser_exec` ＋ 裸 CDP 那把 `browser_cdp`；
    # 旧那十几把点击类已停止注册，能力一条没丢——都在 `browser_exec` 的 helper 集里）
    "browser_exec", "browser_cdp",
    # Text-to-speech
    "text_to_speech",
    # Planning & memory
    "todo", "memory",
    # 记忆的两枚产品面原子（裁 185：工具只给原子动作，业务流程交给模型判断）。
    # 与 ``pool_read``／``pool_mark`` 同一 rung、同一理由：读自己家的记忆是每个角色
    # 都需要的，按 role 过滤就等于再造一个特权入口。上游那把带 action 枚举的
    # ``memory`` 留在束里当"手"，但产品承诺面是这两枚。
    "memory_read", "memory_write",
    # 信息池的通用读手。刻意放在默认束里而不是某个角色的工具集：读自己家的信息
    # 是每个角色都需要的（WP-POOL-READ-ANY / 用户 10-19「给所有 Agent 配备一个
    # 通用地读取信息的工具」），按 role 过滤就是把它重新变成特权入口。
    "pool_read", "pool_mark",
    # 信源那一族（WP-SOURCE-TOOLS）：看见每条信源现在的读数、翻它的开关、改它的频率、
    # 落它的配置，**以及自己触发一轮采集**（用户 11-16 19:3x：「我希望给Agent一个自己
    # 触发某个信源采集的原子工具」）。与池那两枚同一 rung：读自己家的信源、动手让它采一次，
    # 不是哪个角色的特权——按 role 过滤就把这件事重新变成特权入口。
    "source_list", "source_read", "source_enable", "source_set_cadence",
    "source_configure", "source_collect",
    # 信源包那三把（WP-SOURCE-PACKAGES）：列外面装着的包、装一个、卸一个。
    # 与上面六把同一 rung：**接一个自己的信源**也是每个角色都要的手（用户 11-16 20:1x
    # 拍「让 Agent 能装/卸一个信源包」——真装真卸）。装与卸是**两件**事，所以是**两把**
    # 工具（裁 185：参数里不许有 action/intent/mode）。装包＝跑那个包的代码 ⇒ 这两把
    # 都在循环守卫的改动名单里。
    "source_package_list", "source_package_install", "source_package_remove",
    # 日程的读手与写手（WP-AGENDA-ATOMS / 裁定 185）。同一 rung、同一理由：
    # 「看得见自己家的日程、也改得动」不是秘书的特权，是每个角色都需要的手——课程 Agent
    # 要读课表才能问作业，项目 Agent 要知道今天哪几块是它的。而**写**这一枚刻意给到所有角色：
    # 旧形状是一张带 `intent`＋`action` 枚举的嘴，按角色过滤那张表就是这套违例的遮羞布；
    # 换成原子之后不需要过滤，需要的是逐条留痕（`store.log_action` 在服务层那一侧）。
    "agenda_read", "agenda_write",
    # NOTE: the desktop Project tools (project_list/create/switch) are
    # deliberately NOT here. They only make sense where a GUI can follow the
    # move, so they live in the `project` toolset and are enabled solely by the
    # GUI gateway (tui_gateway/server.py::_load_enabled_toolsets) — keeping them
    # off every CLI/messaging/cron schema (narrow waist).
    # Session history search
    "session_search",
    # Clarifying questions
    "clarify",
    # Code execution + delegation
    "execute_code", "delegate_task",
    # Cronjob management
    "cronjob",
    # Home Assistant smart home control (gated on HASS_TOKEN via check_fn)
    "ha_list_entities", "ha_get_state", "ha_list_services", "ha_call_service",
    # Kanban multi-agent coordination — only in schema when the agent is
    # spawned as a kanban worker (PLOBI_KANBAN_TASK env set) or the current
    # profile explicitly enables the kanban toolset. Gated via check_fn in
    # tools/kanban_tools.py.
    "kanban_show", "kanban_list",
    "kanban_complete", "kanban_block", "kanban_heartbeat",
    "kanban_comment", "kanban_create", "kanban_link",
    "kanban_unblock",
    # Computer use (macOS, gated on cua-driver being installed via check_fn)
    "computer_use",
]

# Webhook events may originate from untrusted third-party content (for example,
# public PR titles/comments). Keep the default webhook toolset intentionally
# constrained to avoid local file/system execution by prompt injection.
_PLOBI_WEBHOOK_SAFE_TOOLS = [
    "web_search",
    "web_extract",
    "vision_analyze",
    "clarify",
]


# Core toolset definitions
# These can include individual tools or reference other toolsets
TOOLSETS = {
    # Basic toolsets - individual tool categories
    "web": {
        "description": "Web research and content extraction tools",
        "tools": ["web_search", "web_extract"],
        "includes": []  # No other toolsets included
    },
    
    "search": {
        "description": "Web search only (no content extraction/scraping)",
        "tools": ["web_search"],
        "includes": []
    },

    "x_search": {
        "description": (
            "Search X (Twitter) posts and threads via xAI's built-in "
            "x_search Responses tool. Available when xAI credentials are "
            "configured (SuperGrok OAuth or XAI_API_KEY). Off by default; "
            "enable in `plobi tools` → X (Twitter) Search."
        ),
        "tools": ["x_search"],
        "includes": []
    },
    
    "vision": {
        "description": "Image analysis and vision tools",
        "tools": ["vision_analyze"],
        "includes": []
    },

    "video": {
        "description": "Video analysis and understanding tools (opt-in, not in default toolset)",
        "tools": ["video_analyze"],
        "includes": []
    },
    
    "image_gen": {
        "description": "Creative generation tools (images)",
        "tools": ["image_generate"],
        "includes": []
    },

    "video_gen": {
        "description": (
            "Video generation tools. Single ``video_generate`` tool covers "
            "text-to-video (prompt only) and image-to-video (prompt + "
            "image_url), plus reference-to-video. Provider-specific edit/"
            "extend workflows may appear as separate tools. Configure via "
            "``plobi tools`` → Video Generation."
        ),
        "tools": ["video_generate", "xai_video_edit", "xai_video_extend"],
        "includes": []
    },

    "computer_use": {
        "description": (
            "Background desktop control via cua-driver (macOS/Windows/Linux) — "
            "screenshots, mouse, keyboard, scroll, drag. Does NOT steal the "
            "user's cursor or keyboard focus. Works with any tool-capable model."
        ),
        "tools": ["computer_use"],
        "includes": []
    },

    "terminal": {
        "description": "Terminal/command execution and process management tools",
        "tools": ["terminal", "process"],
        "includes": []
    },
    
    "skills": {
        "description": "Access, create, edit, and manage skill documents with specialized instructions and knowledge",
        "tools": ["skills_list", "skill_view", "skill_manage"],
        "includes": []
    },

    # Capabilities（`WP-AGENT-CAPABILITIES`，11-15）：**这把只读**，答的是
    # 「这个 Agent 现在能自主调什么」——技能／工具门类／MCP 服务器三样并排报出来。
    # 它不进 Tools 页的可勾选清单（不是开关，是**问**的那一把）。
    "capabilities": {
        "description": "Report what an agent can currently call on its own (skills, toolsets, MCP servers)",
        "tools": ["agent_capabilities"],
        "includes": []
    },

    "browser": {
        "description": "Browser automation for web interaction (navigate, click, type, scroll, iframes, hold-click) with web search for finding URLs",
        "tools": [
            "browser_exec", "browser_cdp",
            "web_search"
        ],
        "includes": []
    },
    
    "cronjob": {
        "description": "Cronjob management tool - create, list, update, pause, resume, remove, and trigger scheduled tasks",
        "tools": ["cronjob"],
        "includes": []
    },
    

    "file": {
        "description": "File manipulation tools: read, write, patch (with fuzzy matching), search (content + files), and see the human's open desktop tabs",
        "tools": ["read_file", "write_file", "patch", "search_files", "list_open_files"],
        "includes": []
    },
    
    "tts": {
        "description": "Text-to-speech: convert text to audio with Edge TTS (free), ElevenLabs, OpenAI, or xAI",
        "tools": ["text_to_speech"],
        "includes": []
    },
    
    "todo": {
        "description": "Task planning and tracking for multi-step work",
        "tools": ["todo"],
        "includes": []
    },
    
    "memory": {
        "description": "Persistent memory across sessions (read / write a scope: global, this agent, user profile, status digest)",
        "tools": ["memory_read", "memory_write", "memory"],
        "includes": []
    },

    "pool": {
        "description": "Structured information collected by the source collectors (read + mark)",
        "tools": ["pool_read", "pool_mark"],
        "includes": []
    },

    "sources": {
        "description": ("The source face: see what each collector is doing, switch one on/off, set how "
                        "often to pull it, write its config, or trigger one collection round now; "
                        "plus the third-party source packages: list them, install one, remove one "
                        "(read + write)"),
        "tools": ["source_list", "source_read", "source_enable", "source_set_cadence",
                  "source_configure", "source_collect",
                  "source_package_list", "source_package_install", "source_package_remove"],
        "includes": []
    },

    "agenda": {
        "description": "The agenda face: read the day's real event rows, write them back (create / edit / cancel / acknowledge done)",
        "tools": ["agenda_read", "agenda_write"],
        "includes": []
    },

    "context_engine": {
        "description": "Runtime tools exposed by the active context engine",
        "tools": [],
        "includes": []
    },
    
    "session_search": {
        "description": "Search and recall past conversations with summarization",
        "tools": ["session_search"],
        "includes": []
    },

    "project": {
        "description": "Desktop Projects — create/switch named workspaces (GUI sessions only)",
        "tools": ["project_list", "project_create", "project_switch"],
        "includes": []
    },

    # 桌面 GUI 那一面（上游 Hermes 的同名门类 ``desktop_ui``）：只在**桌面会话**里折进去。
    #
    # 为什么是门类而不是 check_fn（上游 tools/AGENTS.md 的那三条纪律）：
    # **表面能力是会话的属性，不是进程 env 的属性**。``PLOBI_DESKTOP`` 答的是
    # 「谁把这个进程起起来的」，不是「谁在这次会话里」——桌面客户端连**远程后端**时，
    # 后端进程上没有那个变量 ⇒ 靠它当闸 ⇒ 工具**从工具表里静默消失**，而能力其实可用
    # （renderer 的 WS 桥就在那个连接上）。
    #
    # 门类则是**会话级**的：GUI 网关按**这一会话的平台**把它折进去（platform=desktop 折、
    # tui 不折），CLI／消息／cron 的复合体压根不带它 ⇒ 窄腰。
    "desktop_ui": {
        "description": "Desktop GUI affordances — the in-app terminal pane (read / close) (GUI sessions only)",
        "tools": ["read_terminal", "close_terminal"],
        "includes": [],
        # 表面门类（上游 Hermes 同名字段）：**不进 `all` 那一扫**——它只能由
        # GUI 网关按**这一会话的平台**折进去（上游：surface capability is a
        # property of the SESSION, never of the process env）。
        "platforms": frozenset({"desktop"}),
    },

    # ── 10-31 工具面按「用户能说出口的一件事」重排（WP-TOOLSET-INBOUND-2）──
    # 每个门类在 Tools 页可开关；`plobi` 那枚 area/action 元工具不再注册，
    # 它下面的 task / compute / preview / ops 各自成门类。
    "office": {
        "description": "Office documents (DOCX / XLSX / PPTX): read the structure, edit a cell or a run, validate, render a page",
        "tools": ["office_read", "office_edit", "office_validate", "office_render"],
        "includes": []
    },

    # 11-13（用户 11-13 原话「以后不要 surface 这个概念了」）：人读面那一族拆成
    # **一类一门类**——笔记一把、日记一把、档案一把。拆的理由不是好看：这三样
    # 的**规矩不一样**（笔记有硬契约、日记永不自动、档案只增不改），合成一个
    # 门类就只有一个开关，用户没法只关日记。旧的 ``surface`` 门类退役（读存量
    # 开关时按 ``_LEGACY_PROVIDER_CATEGORIES`` 展开，见 plobi_cli/tools_config.py）。
    "note": {
        "description": "The human side's notes: read, write, rename, delete — one note per call",
        "tools": [
            "note_read",
            "note_write",
            "note_rename",
            "note_delete",
            "agent_notes",
            "note_list",
            "note_links",
            "note_set_property",
        ],
        "includes": []
    },
    "diary": {
        "description": "The human side's diary: one entry per day, never written automatically",
        "tools": [
            "diary_read",
            "diary_write",
            "diary_list",
            "diary_append",
        ],
        "includes": []
    },
    "dossier": {
        "description": "The human side's dossiers: an agent's record — read it, update it",
        "tools": [
            "dossier_read",
            "dossier_write",
            "dossier_list",
            "dossier_task_toggle",
            "dossier_stage_update",
        ],
        "includes": []
    },

    "mind": {
        "description": "The brain's own pages (Mind/): wiki, raw, persona — read, write, and resolve what was learned",
        "tools": ["mind_read", "mind_write", "learn_observe", "learn_drafts", "learn_resolve"],
        "includes": []
    },

    "task": {
        "description": "The task queue: enqueue, board, get, approve / reject, complete, update, advance a stage",
        "tools": [
            "task_board",
            "task_enqueue",
            "task_get",
            "task_approve",
            "task_reject",
            "task_complete",
            "task_update",
            "task_stage_advance",
            "task_stage_approve"
        ],
        "includes": []
    },

    "channel": {
        "description": "Talk to another Agent: say (deliver and return) / ask (deliver and wait for the answer)",
        "tools": ["say", "ask"],
        "includes": []
    },

    "edge": {
        "description": "Edge capability: compute routing, HID workers, and the preview bus",
        "tools": [
            "edge_compute",
            "edge_hid_status",
            "edge_hid_run",
            "edge_preview_push",
            "edge_preview_list",
            "edge_preview_latest"
        ],
        "includes": []
    },

    "ops": {
        "description": "Operator duties for conductor: daily plan, morning report, night tick, mobile board, domains, diagnose",
        "tools": [
            "ops_plan",
            "ops_summarize",
            "ops_morning",
            "ops_night",
            "ops_mobile_board",
            "ops_mobile_instruct",
            "ops_domain_list",
            "ops_domain_register",
            "ops_diagnose"
        ],
        "includes": []
    },
    
    "clarify": {
        "description": "Ask the user clarifying questions (multiple-choice or open-ended)",
        "tools": ["clarify"],
        "includes": []
    },
    
    "code_execution": {
        "description": "Run Python scripts that call tools programmatically (reduces LLM round trips)",
        "tools": ["execute_code"],
        "includes": []
    },
    
    "delegation": {
        "description": "Spawn subagents with isolated context for complex subtasks",
        "tools": ["delegate_task"],
        "includes": []
    },

    # 名手（进程内专家）派发，与上面的普通子代理派发**分组分开**（用户 11-25：
    # 「名手的派发我希望也能做一个专属的工具集，而不是直接用普通子代理的工具」）。
    # 两条路的产物也不同：名手只带本行当的工具面、进左栏专家抽屉、
    # 点开日志进对话卡片；普通子代理进底栏那棵树。
    "virtuoso": {
        "description": (
            "Hand one piece of work to an in-process Virtuoso (名手: file / browser / "
            "software / computer) that carries only its trade's toolset"
        ),
        "tools": ["delegate_virtuoso"],
        "includes": []
    },

    # "honcho" toolset removed — Honcho is now a memory provider plugin.
    # Tools are injected via MemoryManager, not the toolset system.

    "homeassistant": {
        "description": "Home Assistant smart home control and monitoring",
        "tools": ["ha_list_entities", "ha_get_state", "ha_list_services", "ha_call_service"],
        "includes": []
    },

    "offload": {
        "description": (
            "Hand one concrete piece of work to an external AI CLI installed on "
            "this machine (CodeBuddy, agy) instead of spending the owner's own "
            "quota doing it in-process. OPT-IN ONLY — not in any platform's "
            "default toolset; the owner enables it in config `toolsets` or "
            "`plobi tools` (裁定 78: the entry point never defaults on). Every "
            "run reports who got it, which directory, which permission mode, the "
            "artifacts with sha256, and usage — cost stays null when this box "
            "cannot measure it (R-073)."
        ),
        "tools": [
            "external_offload_status", "external_offload_run",
            # 会话面那两枚（列/判）。**必须列在这张静态表里**：只挂在运行期注册表上
            # 的话，quiet 那种没触发工具发现的进程就看不见它们（10-27 实测：子进程报
            # 「我当前没有这两个工具」）。
            "external_sessions_scan", "external_sessions_mark",
            "external_sessions_rename", "external_sessions_archive", "external_sessions_delete",
            # 11-08 补：三枚**通用原子**会话工具（说得上话 / 记模型预设 / 记权限档）。
            # 它们在运行期注册表上才有 ⇒ 这张静态表**也**得列出它们，quiet 那种
            # 没触发工具发现的进程才看得见（与上面那两枚同一个理由）。
            "external_session_send", "external_session_model", "external_session_permission",
        ],
        "includes": [],
    },

    "kanban": {
        "description": (
            "Kanban multi-agent coordination — only active when the agent "
            "is spawned by the kanban dispatcher (PLOBI_KANBAN_TASK env "
            "set). The dispatcher runs inside the gateway by default; see "
            "`kanban.dispatch_in_gateway` in config.yaml. Lets workers mark "
            "tasks done with structured handoffs, block for human input, "
            "heartbeat during long ops, comment on threads, and (for "
            "orchestrators) list, unblock, and fan out tasks."
        ),
        "tools": [
            "kanban_show", "kanban_list", "kanban_complete", "kanban_block",
            "kanban_heartbeat", "kanban_comment",
            "kanban_create", "kanban_link",
            "kanban_unblock",
        ],
        "includes": [],
    },

    "discord": {
        "description": "Discord read and participate tools (fetch messages, search members, create threads)",
        "tools": ["discord"],
        "includes": [],
    },

    "discord_admin": {
        "description": "Discord server management (list channels/roles, pin messages, assign roles)",
        "tools": ["discord_admin"],
        "includes": [],
    },

    "yuanbao": {
        "description": "Yuanbao platform tools - group info, member queries, DM, stickers",
        "tools": [
            "yb_query_group_info",
            "yb_query_group_members",
            "yb_send_dm",
            "yb_search_sticker",
            "yb_send_sticker",
        ],
        "includes": []
    },

    "feishu_doc": {
        "description": "Read Feishu/Lark document content",
        "tools": ["feishu_doc_read"],
        "includes": []
    },

    "feishu_drive": {
        "description": "Feishu/Lark document comment operations (list, reply, add)",
        "tools": [
            "feishu_drive_list_comments", "feishu_drive_list_comment_replies",
            "feishu_drive_reply_comment", "feishu_drive_add_comment",
        ],
        "includes": []
    },

    "spotify": {
        "description": "Native Spotify playback, search, playlist, album, and library tools",
        "tools": [
            "spotify_playback", "spotify_devices", "spotify_queue", "spotify_search",
            "spotify_playlists", "spotify_albums", "spotify_library",
        ],
        "includes": []
    },


    # Scenario-specific toolsets
    
    "debugging": {
        "description": "Debugging and troubleshooting toolkit",
        "tools": ["terminal", "process"],
        "includes": ["web", "file"]  # For searching error messages and solutions, and file operations
    },
    
    "safe": {
        "description": "Safe toolkit without terminal access",
        "tools": [],
        "includes": ["web", "vision", "image_gen"]
    },

    # Coding posture (base Plobi — CLI/TUI/desktop/ACP). Auto-selected in a
    # code workspace; see agent/coding_context.py. Keeps everything you reach
    # for while pairing on code and drops the rest (messaging, tts, image_gen,
    # spotify, home-assistant, cron, computer-use).
    "coding": {
        "description": "Coding-focused toolset: files, terminal, search, web docs, skills, todo, delegate, vision, browser",
        "tools": [
            "web_search", "web_extract",
            "terminal", "process",
            "read_file", "write_file", "patch", "search_files",
            "vision_analyze",
            "skills_list", "skill_view", "skill_manage",
            "browser_exec", "browser_cdp",
            "todo", "memory",
            "session_search", "clarify",
            "execute_code", "delegate_task",
        ],
        "includes": [],
        # Posture toolset: selected per-session by agent/coding_context.py,
        # never auto-recovered into per-platform tool config (see the
        # non-configurable-toolset recovery loop in plobi_cli/tools_config.py).
        "posture": True,
    },
    
    # ==========================================================================
    # Full Plobi toolsets (CLI + messaging platforms)
    #
    # All platforms share the same core tools. Note: agents do NOT get an
    # agent-callable send_message tool — outbound platform messaging is handled
    # outside the agent loop (cron delivery, the gateway kanban notifier, and
    # the `plobi send` CLI), not by the model deciding to send on its own.
    # ==========================================================================

    "plobi-acp": {
        "description": "Editor integration (VS Code, Zed, JetBrains) — coding-focused tools without messaging, audio, or clarify UI",
        "tools": [
            "web_search", "web_extract",
            "terminal", "process",
            "read_file", "write_file", "patch", "search_files",
            "vision_analyze",
            "skills_list", "skill_view", "skill_manage",
            "browser_exec", "browser_cdp",
            "todo", "memory",
            "session_search",
            "execute_code", "delegate_task",
        ],
        "includes": []
    },

    "plobi-api-server": {
        "description": "OpenAI-compatible API server — full agent tools accessible via HTTP (no interactive UI tools like clarify or send_message)",
        "tools": [
            # Web
            "web_search", "web_extract",
            # Terminal + process management
            "terminal", "process",
            # File manipulation
            "read_file", "write_file", "patch", "search_files",
            # Vision + image generation
            "vision_analyze", "image_generate",
            # Skills
            "skills_list", "skill_view", "skill_manage",
            # Browser automation
            "browser_exec", "browser_cdp",
            # Planning & memory
            "todo", "memory",
            # Session history search
            "session_search",
            # Code execution + delegation
            "execute_code", "delegate_task",
            # Cronjob management
            "cronjob",
            # Home Assistant smart home control (gated on HASS_TOKEN via check_fn)
            "ha_list_entities", "ha_get_state", "ha_list_services", "ha_call_service",

        ],
        "includes": []
    },
    
    "plobi-cli": {
        "description": "Full interactive CLI toolset - all default tools plus cronjob management",
        "tools": _PLOBI_CORE_TOOLS,
        "includes": []
    },

    "plobi-cron": {
        # Mirrors plobi-cli so cron's "default" toolset is the same set of
        # core tools users see interactively — then `plobi tools` filters
        # them down per the platform config. _DEFAULT_OFF_TOOLSETS (moa,
        # homeassistant) are excluded by _get_platform_tools() unless
        # the user explicitly enables them.
        "description": "Default cron toolset - same core tools as plobi-cli; gated by `plobi tools`",
        "tools": _PLOBI_CORE_TOOLS,
        "includes": []
    },

    "plobi-telegram": {
        "description": "Telegram bot toolset - full access for personal use (terminal has safety checks)",
        "tools": _PLOBI_CORE_TOOLS,
        "includes": []
    },
    
    "plobi-discord": {
        "description": "Discord bot toolset - full access (terminal has safety checks via dangerous command approval)",
        "tools": _PLOBI_CORE_TOOLS + [
            "discord",
            "discord_admin",
        ],
        "includes": []
    },
    
    "plobi-whatsapp": {
        "description": "WhatsApp bot toolset - similar to Telegram (personal messaging, more trusted)",
        "tools": _PLOBI_CORE_TOOLS,
        "includes": []
    },
    
    "plobi-slack": {
        "description": "Slack bot toolset - full access for workspace use (terminal has safety checks)",
        "tools": _PLOBI_CORE_TOOLS,
        "includes": []
    },
    
    "plobi-signal": {
        "description": "Signal bot toolset - encrypted messaging platform (full access)",
        "tools": _PLOBI_CORE_TOOLS,
        "includes": []
    },

    "plobi-bluebubbles": {
        "description": "BlueBubbles iMessage bot toolset - Apple iMessage via local BlueBubbles server",
        "tools": _PLOBI_CORE_TOOLS,
        "includes": []
    },

    "plobi-homeassistant": {
        "description": "Home Assistant bot toolset - smart home event monitoring and control",
        "tools": _PLOBI_CORE_TOOLS,
        "includes": []
    },

    "plobi-email": {
        "description": "Email bot toolset - interact with Plobi via email (IMAP/SMTP)",
        "tools": _PLOBI_CORE_TOOLS,
        "includes": []
    },

    "plobi-mattermost": {
        "description": "Mattermost bot toolset - self-hosted team messaging (full access)",
        "tools": _PLOBI_CORE_TOOLS,
        "includes": []
    },

    "plobi-matrix": {
        "description": "Matrix bot toolset - decentralized encrypted messaging (full access)",
        "tools": _PLOBI_CORE_TOOLS,
        "includes": []
    },

    "plobi-dingtalk": {
        "description": "DingTalk bot toolset - enterprise messaging platform (full access)",
        "tools": _PLOBI_CORE_TOOLS,
        "includes": []
    },

    "plobi-feishu": {
        "description": "Feishu/Lark bot toolset - enterprise messaging via Feishu/Lark (full access)",
        "tools": _PLOBI_CORE_TOOLS + [
            "feishu_doc_read",
            "feishu_drive_list_comments",
            "feishu_drive_list_comment_replies",
            "feishu_drive_reply_comment",
            "feishu_drive_add_comment",
        ],
        "includes": []
    },

    "plobi-weixin": {
        "description": "Weixin bot toolset - personal WeChat messaging via iLink (full access)",
        "tools": _PLOBI_CORE_TOOLS,
        "includes": []
    },

    "plobi-qqbot": {
        "description": "QQBot toolset - QQ messaging via Official Bot API v2 (full access)",
        "tools": _PLOBI_CORE_TOOLS,
        "includes": []
    },

    "plobi-wecom": {
        "description": "WeCom bot toolset - enterprise WeChat messaging (full access)",
        "tools": _PLOBI_CORE_TOOLS,
        "includes": []
    },

    "plobi-wecom-callback": {
        "description": "WeCom callback toolset - enterprise self-built app messaging (full access)",
        "tools": _PLOBI_CORE_TOOLS,
        "includes": []
    },

    "plobi-yuanbao": {
        "description": "Yuanbao Bot 元宝消息平台工具集 - 群信息、成员查询、私聊、贴纸表情",
        "tools": _PLOBI_CORE_TOOLS + [
            "yb_query_group_info",
            "yb_query_group_members",
            "yb_send_dm",
            "yb_search_sticker",
            "yb_send_sticker",
        ],
        "module": "tools.yuanbao_tools",
        "includes": []
    },

    "plobi-sms": {
        "description": "SMS bot toolset - interact with Plobi via SMS (Twilio)",
        "tools": _PLOBI_CORE_TOOLS,
        "includes": []
    },

    "plobi-webhook": {
        "description": "Webhook toolset - receive and process external webhook events",
        "tools": _PLOBI_WEBHOOK_SAFE_TOOLS,
        "includes": []
    },

    "plobi-gateway": {
        "description": "Gateway toolset - union of all messaging platform tools",
        "tools": [],
        "includes": ["plobi-telegram", "plobi-discord", "plobi-whatsapp", "plobi-slack", "plobi-signal", "plobi-bluebubbles", "plobi-homeassistant", "plobi-email", "plobi-sms", "plobi-mattermost", "plobi-matrix", "plobi-dingtalk", "plobi-feishu", "plobi-wecom", "plobi-wecom-callback", "plobi-weixin", "plobi-qqbot", "plobi-webhook", "plobi-yuanbao"]
    }
}


# 表面门类（带 ``platforms`` 的那几格）——**不进 `all` 那一扫**。
#
# 上游 Hermes 同款（toolsets.py：``TOOLSET_SESSION_PLATFORMS``）：「表面能力是**会话**
# 的属性，不是进程 env 的属性」⇒ 那一格只能由 GUI 网关按**这一会话的平台**折进去，
# 不能被「全都给」顺手捎上（否则 TUI／CLI／cron 会白拿那两把）。
TOOLSET_SESSION_PLATFORMS: Dict[str, frozenset] = {
    name: spec["platforms"]
    for name, spec in TOOLSETS.items()
    if isinstance(spec, dict) and "platforms" in spec
}



def get_toolset(name: str, *, include_registry: bool = True) -> Optional[Dict[str, Any]]:
    """
    Get a toolset definition by name.

    Args:
        name (str): Name of the toolset
        include_registry (bool): When True (default), merge in tools that
            plugins/overlays registered into this toolset via the registry.
            When False, return only the static ``TOOLSETS`` definition (the
            composite-authored view). Platform reverse-mapping in
            ``_get_platform_tools`` uses False so that a tool registered into a
            toolset but absent from a platform's static composite does not drop
            the whole toolset from inference. See issue #49622.

    Returns:
        Dict: Toolset definition with description, tools, and includes
        None: If toolset not found. With include_registry=False the static
            view only recognizes names literally present in ``TOOLSETS``, so
            registry/MCP-only toolsets AND registry-derived aliases return None
            (they have no static counterpart).
    """
    toolset = TOOLSETS.get(name)

    if not include_registry:
        # Static view only: return the built-in definition (copying the nested
        # tools/includes lists so callers can't mutate TOOLSETS), or None for
        # registry/MCP-only toolsets that have no static counterpart.
        if not toolset:
            return None
        return {
            **toolset,
            "tools": list(toolset.get("tools", [])),
            "includes": list(toolset.get("includes", [])),
        }

    try:
        from tools.registry import registry
    except Exception:
        return toolset if toolset else None

    if toolset:
        merged_tools = sorted(
            set(toolset.get("tools", []))
            | set(registry.get_tool_names_for_toolset(name))
        )
        return {**toolset, "tools": merged_tools}

    registry_toolset = name
    description = f"Plugin toolset: {name}"
    alias_target = registry.get_toolset_alias_target(name)

    if name not in _get_plugin_toolset_names():
        registry_toolset = alias_target
        if not registry_toolset:
            return None
        description = f"MCP server '{name}' tools"
    else:
        reverse_aliases = {
            canonical: alias
            for alias, canonical in _get_registry_toolset_aliases().items()
            if alias not in TOOLSETS
        }
        alias = reverse_aliases.get(name)
        if alias:
            description = f"MCP server '{alias}' tools"

    return {
        "description": description,
        "tools": registry.get_tool_names_for_toolset(registry_toolset),
        "includes": [],
    }


def bundle_non_core_tools(toolset_name: str) -> Set[str]:
    """Return a ``plobi-*`` bundle's platform-specific tools, excluding core.

    Platform bundles are defined as ``_PLOBI_CORE_TOOLS + [platform extras]``.
    When a bundle name appears in ``disabled_toolsets``, subtracting the whole
    bundle would strip core tools (terminal, read_file, …) shared by every
    other enabled toolset, emptying the model's tool list (#33924). This
    returns only the bundle's non-core delta (its own extras plus those of any
    one-level ``includes``), so disabling a bundle removes its platform tools
    while leaving core intact.

    Bundle nesting is one level deep in practice (only ``plobi-gateway``
    includes other bundles, and those leaves don't nest further), so a single
    ``includes`` pass is sufficient. Unknown/garbage names fall back to the
    full resolution minus core — never re-introducing the core wipe.
    """
    core = set(_PLOBI_CORE_TOOLS)
    ts_def = get_toolset(toolset_name)
    if not (ts_def and "tools" in ts_def):
        return set(resolve_toolset(toolset_name)) - core
    to_remove = set(ts_def["tools"]) - core
    for inc in ts_def.get("includes", []):
        inc_def = get_toolset(inc)
        if inc_def and "tools" in inc_def:
            to_remove.update(set(inc_def["tools"]) - core)
    return to_remove


def resolve_toolset(name: str, visited: Set[str] = None, *, include_registry: bool = True) -> List[str]:
    """
    Recursively resolve a toolset to get all tool names.

    This function handles toolset composition by recursively resolving
    included toolsets and combining all tools.

    Args:
        name (str): Name of the toolset to resolve
        visited (Set[str]): Set of already visited toolsets (for cycle detection)
        include_registry (bool): When True (default), include tools that
            plugins/overlays registered into a toolset. When False, resolve only
            the static ``TOOLSETS`` definition (includes are still resolved, but
            statically). Platform reverse-mapping uses False so a registry-added
            tool cannot drop the whole toolset from inference (see #49622 and
            ``_get_platform_tools``).

    Returns:
        List[str]: List of all tool names in the toolset
    """
    if visited is None:
        visited = set()

    # Special aliases that represent all tools across every toolset
    # This ensures future toolsets are automatically included without changes.
    if name in {"all", "*"}:
        all_tools: Set[str] = set()
        for toolset_name in get_toolset_names():
            # 表面门类（``platforms=``）**不进这一扫**：它们只能按**会话的平台**折进去
            # （上游 Hermes 同款口径）——「全都给」不等于「把桌面的那一格也捎上」。
            if toolset_name in TOOLSET_SESSION_PLATFORMS:
                continue
            # Use a fresh visited set per branch to avoid cross-branch contamination
            resolved = resolve_toolset(toolset_name, visited.copy(), include_registry=include_registry)
            all_tools.update(resolved)
        return sorted(all_tools)

    # Check for cycles / already-resolved (diamond deps).
    # Silently return [] — either this is a diamond (not a bug, tools already
    # collected via another path) or a genuine cycle (safe to skip).
    if name in visited:
        return []

    visited.add(name)

    # Get toolset definition
    toolset = get_toolset(name, include_registry=include_registry)
    if not toolset:
        # Auto-generate a toolset for plugin platforms (plobi-<name>).
        # Gives them _PLOBI_CORE_TOOLS plus any tools the plugin registered
        # into a toolset matching the platform name. This is a registry-derived
        # view, so it only applies when registry tools are requested; the static
        # view (include_registry=False) has no plugin-platform definition.
        if include_registry and name.startswith("plobi-"):
            platform_name = name[len("plobi-"):]
            try:
                from gateway.platform_registry import platform_registry
                if platform_registry.is_registered(platform_name):
                    plugin_tools = set(_PLOBI_CORE_TOOLS)
                    try:
                        from tools.registry import registry
                        plugin_tools.update(
                            e.name for e in registry._tools.values()
                            if e.toolset == platform_name
                        )
                    except Exception:
                        pass
                    return list(plugin_tools)
            except Exception:
                pass

        return []

    # Collect direct tools
    tools = set(toolset.get("tools", []))

    # Recursively resolve included toolsets, sharing the visited set across
    # sibling includes so diamond dependencies are only resolved once and
    # cycle warnings don't fire multiple times for the same cycle.
    for included_name in toolset.get("includes", []):
        included_tools = resolve_toolset(included_name, visited, include_registry=include_registry)
        tools.update(included_tools)

    return sorted(tools)


def resolve_multiple_toolsets(toolset_names: List[str]) -> List[str]:
    """
    Resolve multiple toolsets and combine their tools.
    
    Args:
        toolset_names (List[str]): List of toolset names to resolve
        
    Returns:
        List[str]: Combined list of all tool names (deduplicated)
    """
    all_tools = set()
    
    for name in toolset_names:
        tools = resolve_toolset(name)
        all_tools.update(tools)
    
    return sorted(all_tools)


def _get_plugin_toolset_names() -> Set[str]:
    """Return toolset names registered by plugins (from the tool registry).

    These are toolsets that exist in the registry but not in the static
    ``TOOLSETS`` dict — i.e. they were added by plugins at load time.
    """
    try:
        from tools.registry import registry
        return {
            toolset_name
            for toolset_name in registry.get_registered_toolset_names()
            if toolset_name not in TOOLSETS
        }
    except Exception:
        return set()


def _get_registry_toolset_aliases() -> Dict[str, str]:
    """Return explicit toolset aliases registered in the live registry."""
    try:
        from tools.registry import registry
        return registry.get_registered_toolset_aliases()
    except Exception:
        return {}


def get_all_toolsets() -> Dict[str, Dict[str, Any]]:
    """
    Get all available toolsets with their definitions.

    Includes both statically-defined toolsets and plugin-registered ones.
    
    Returns:
        Dict: All toolset definitions
    """
    result = dict(TOOLSETS)
    aliases = _get_registry_toolset_aliases()
    for ts_name in _get_plugin_toolset_names():
        display_name = ts_name
        for alias, canonical in aliases.items():
            if canonical == ts_name and alias not in TOOLSETS:
                display_name = alias
                break
        if display_name in result:
            continue
        toolset = get_toolset(display_name)
        if toolset:
            result[display_name] = toolset
    return result


def get_toolset_names() -> List[str]:
    """
    Get names of all available toolsets (excluding aliases).

    Includes plugin-registered toolset names.
    
    Returns:
        List[str]: List of toolset names
    """
    names = set(TOOLSETS.keys())
    aliases = _get_registry_toolset_aliases()
    for ts_name in _get_plugin_toolset_names():
        for alias, canonical in aliases.items():
            if canonical == ts_name and alias not in TOOLSETS:
                names.add(alias)
                break
        else:
            names.add(ts_name)
    return sorted(names)




def validate_toolset(name: str) -> bool:
    """
    Check if a toolset name is valid.
    
    Args:
        name (str): Toolset name to validate
        
    Returns:
        bool: True if valid, False otherwise
    """
    # Accept special alias names for convenience
    if name in {"all", "*"}:
        return True
    if name in TOOLSETS:
        return True
    if name in _get_plugin_toolset_names():
        return True
    return name in _get_registry_toolset_aliases()


def create_custom_toolset(
    name: str,
    description: str,
    tools: List[str] = None,
    includes: List[str] = None
) -> None:
    """
    Create a custom toolset at runtime.
    
    Args:
        name (str): Name for the new toolset
        description (str): Description of the toolset
        tools (List[str]): Direct tools to include
        includes (List[str]): Other toolsets to include
    """
    TOOLSETS[name] = {
        "description": description,
        "tools": tools or [],
        "includes": includes or []
    }




def get_toolset_info(name: str) -> Dict[str, Any]:
    """
    Get detailed information about a toolset including resolved tools.
    
    Args:
        name (str): Toolset name
        
    Returns:
        Dict: Detailed toolset information
    """
    toolset = get_toolset(name)
    if not toolset:
        return None
    
    resolved_tools = resolve_toolset(name)
    
    return {
        "name": name,
        "description": toolset["description"],
        "direct_tools": toolset["tools"],
        "includes": toolset["includes"],
        "resolved_tools": resolved_tools,
        "tool_count": len(resolved_tools),
        "is_composite": bool(toolset["includes"])
    }




if __name__ == "__main__":
    print("Toolsets System Demo")
    print("=" * 60)
    
    print("\nAvailable Toolsets:")
    print("-" * 40)
    for name, toolset in get_all_toolsets().items():
        info = get_toolset_info(name)
        composite = "[composite]" if info["is_composite"] else "[leaf]"
        print(f"  {composite} {name:20} - {toolset['description']}")
        print(f"     Tools: {len(info['resolved_tools'])} total")
    
    print("\nToolset Resolution Examples:")
    print("-" * 40)
    for name in ["web", "terminal", "safe", "debugging"]:
        tools = resolve_toolset(name)
        print(f"\n  {name}:")
        print(f"    Resolved to {len(tools)} tools: {', '.join(sorted(tools))}")
    
    print("\nMultiple Toolset Resolution:")
    print("-" * 40)
    combined = resolve_multiple_toolsets(["web", "vision", "terminal"])
    print("  Combining ['web', 'vision', 'terminal']:")
    print(f"    Result: {', '.join(sorted(combined))}")
    
    print("\nCustom Toolset Creation:")
    print("-" * 40)
    create_custom_toolset(
        name="my_custom",
        description="My custom toolset for specific tasks",
        tools=["web_search"],
        includes=["terminal", "vision"]
    )
    custom_info = get_toolset_info("my_custom")
    print("  Created 'my_custom' toolset:")
    print(f"    Description: {custom_info['description']}")
    print(f"    Resolved tools: {', '.join(custom_info['resolved_tools'])}")
