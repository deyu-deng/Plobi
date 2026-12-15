# 设置分类契约（settings taxonomy）

> 版本：v2.3（十五章契约 + 子 tab 层 + 节点迁移 + 别名表；信源由插件章迁入连接章）
> 上一版：v1.0 八章契约，已废弃，废弃原因见 §0
> 状态：v2.3 现役——`nav-tree.ts` 是十五章唯一真源，49 个图标位与父子展示名按 §2 去重完成；插件章只剩「已安装」一格按单格章合并渲染。
> 本文件是设置屏章节树的**唯一真源**。`nav-tree.ts` 第 1 行引用本文件，引用的必须是本版。

---

## 0. 为什么从八章改成十五章

v1.0 按「一个被配置主体一章」分了八章，否决，实测三处硬伤：

1. **声音撑不起独立章**：`stt` 11 + `tts` 21 + `voice` 6 折叠后仅 8 项。v1.0 把它塞进「界面」，章内混装视觉与听觉两个主体。
2. **`display` 是巨域**：52 键折叠后 49 项，占全部 316 项的 15.5%。放哪一章，哪一章就是最大章。
3. **章数不足**：八章不满足「每章至少 10 项、总数至少 10 章」的结构要求。

v2.0 达成十五章，靠三个动作：

- **`display` 拆成两章**：视觉属性 19 项进「外观」，内容呈现 29 项进「显示」。
- **声音独立**：并入 3 项到达提示音后 11 项，过线。
- **新增两章**：「插件」承接插件统一管理（10 项，非 schema 来源）；「关于」由页脚转正（10 项）。

> **重要现状说明**：本契约定义的是**目标结构**。当前 508 个后端字段中仅 90 键已上屏，418 键无渲染入口（详见 v1.0 第 3 章统计数据）。因此十五章落地时，`浏览器`、`子智能体`、`自动化` 等章的多数子 tab 暂时无内容，属**结构先行、内容分批补屏**，不是实现遗漏。

---

## 1. 三条铁律（沿用 v1.0，未改）

**铁律一：语义优先于名字。** 一个键归哪一章，看它**改变系统什么行为**，不看键名里的单词。`display.personality` 名字在 `display`，语义是"新会话默认用哪种助手人格"，属于模型章。

**铁律二：域优先于键。** 字段的归属由它所属的**后端顶层域**（`/api/config/schema` 里 `key` 的第一段）查表决定。同一个域默认整域进同一章。只有"一个域里装着两个不同主体"才按键拆开，且必须写进 §2 的例外说明。

**铁律三：例外登记，不改名。** 语义与名字冲突的键，以"登记例外"解决，禁止为对齐分类去改键名（会破坏用户配置与插件兼容）。

---

## 2. 十五章定义

章 id 即路由锚点与 `config:xxx` 深链的段名，一经发布不得复用。

| # | id | 中文名 | 英文名 | 图标（`tabler`） | 项数 | 子 tab（项数） | 收什么 |
|---|---|---|---|---|---|---|---|
| 1 | `model` | 模型 | Model | `Cpu` | 36 | 模型与预算 5 / 辅助推理 9 / 行为 10 / 校验 12 | 用什么脑子想 |
| 2 | `appearance` | 外观 | Appearance | `Palette` | 23 | 主题与宠物 10 / 回显与时间 8 / 引导 5 | 长什么样 |
| 3 | `display` | 显示 | Display | `DeviceDesktop` | 29 | 推理显示 7 / 工具显示 8 / 消息呈现 7 / 流式与恢复 7 | 内容怎么显示出来 |
| 4 | `sound` | 声音 | Sound | `Volume2` | 11 | 平铺（不开 tab） | 听觉输入输出 |
| 5 | `runtime` | 运行环境 | Runtime | `Terminal2` | 27 | 终端 9 / 容器 9 / 镜像 9 | 代码在哪跑 |
| 6 | `browser` | 浏览器 | Browser | `Globe` | 16 | 引擎与配置 8 / 会话与超时 8 | 网页怎么开 |
| 7 | `permission` | 安全 | Permission | `ShieldLock` | 33 | 审批 8 / 围栏 8 / 安全策略 9 / 输出限制 8 | 什么允许做 |
| 8 | `agents` | 协作 | Agents | `GitBranch` | 14 | 平铺（不开 tab） | 派活给谁 |
| 9 | `memory` | 记忆 | Memory | `Brain` | 34 | 长期记忆 9 / 压缩 8 / 上下文 9 / 检查点 8 | 记得什么 |
| 10 | `extensions` | 能力 | Extensions | `LayoutGrid` | 20 | 技能与工具 7 / 网页与搜索 7 / 目标 6 | 能装什么能力 |
| 11 | `plugins` | 插件 | Plugins | `Package` | 1 格 | 平铺（单格章，与章合并渲染） | 装了什么、开没开、从哪来 |
| 12 | `automation` | 自动化 | Automation | `Calendar` | 29 | 定时 9 / 看板 11 / 策展 9 | 什么时候自动做 |
| 13 | `connections` | 连接 | Connections | `Route` | 41 | 网关 8 / 网络与密钥 8 / 采集 10 / 面板 8 / 语言服务 7 | 和外面连什么：出向通道 + 入向采集 |
| 14 | `data` | 数据 | Data | `Archive` | 13 | 平铺（不开 tab） | 存了什么、怎么清 |
| 15 | `about` | 关于 | About | `InfoCircle` | 10 | 平铺（不开 tab） | 版本与许可 |

### 扩展：格子图标（v2.2）

屏上共 49 个图标位：15 章 + 34 个独立格子。分组切出来的格（记忆四格、声音两格、高级三格）由 `nav-tree.ts` 的 `GROUP_ICONS` 供图，其余格由格子声明 `icon` 决定。

章侧显式写 `icon`：`buildSettingsNav` 的回落链是 `chapter.icon ?? sectionIcon(sectionId) ?? visible[0].icon ?? Settings2`，单格章的章图标会跟着首格跑，因此外观、浏览器、安全、协作、自动化、数据、关于七章补了显式 `icon`，且与自己的格图标互不相同。

| 章 | 格子 id | 中文名 | 图标（`tabler`） |
|---|---|---|---|
| model | `pview:accounts` | 账号 | `Users` |
| model | `pview:keys` | API 密钥 | `Key` |
| model | `pview:desktop` | 订阅额度 | `Gauge` |
| model | `config:model` | 兜底设置 | `Bolt` |
| appearance | `config:appearance` | 主题与配色 | `Sun` |
| display | `notifications` | 通知 | `Bell` |
| display | `config:chat` | 对话 | `MessageCircle` |
| sound | `gview:voice:stt` | 听写 | `Microphone` |
| sound | `gview:voice:tts` | 朗读 | `WaveSine` |
| runtime | `config:workspace` | 工作区 | `FolderOpen` |
| runtime | `gview:advanced:runtime` | 终端后端 | `Command` |
| runtime | `gview:advanced:agent` | 并发控制 | `SteeringWheel` |
| runtime | `gview:advanced:output` | 输出快照 | `FileText` |
| browser | `config:browser` | 页面行为 | `Eye` |
| permission | `config:safety` | 权限策略 | `AdjustmentsHorizontal` |
| agents | `config:delegation` | 任务分派 | `Sitemap` |
| memory | `gview:memory:working` | 短期上下文 | `Refresh` |
| memory | `gview:memory:longTerm` | 长期档案 | `Notebook` |
| memory | `gview:memory:mind` | 外脑 | `ChartDots3` |
| memory | `gview:memory:external` | 外部服务 | `Cloud` |
| extensions | `cview:skills` | 技能 | `Wand` |
| extensions | `cview:toolsets` | 工具集 | `Tool` |
| extensions | `cview:mcp` | MCP | `Server` |
| extensions | `cview:hub` | 浏览技能中心 | `Radar` |
| extensions | `cview:virtuosos` | 名手 | `Paw` |
| extensions | `kview:tools` | 工具密钥 | `Hash` |
| plugins | `plugins` | 已安装 | `Box` |
| automation | `offload` | 托管任务 | `ListCheck` |
| connections | `gateway` | 网关 | `Send` |
| connections | `network` | 代理 | `Wifi` |
| connections | `kview:settings` | 服务端变量 | `Settings2` |
| connections | `sources` | 信源 | `Rss` |
| data | `sessions` | 已归档对话 | `History` |
| about | `about` | 版本信息 | `Versions` |

> 上表 34 个格子图标加章表 15 个章图标，合计 49 位两两不重复。图标名称为 `@tabler/icons-react` 的组件名（经 `apps/desktop/src/lib/icons.ts` 别名导出，如 `Eye`→`Eye`、`WaveSine`→`AudioLines`、`Notebook`→`NotebookTabs`、`ChartDots3`→`Starmap`、`Refresh`→`RefreshCw`、`Paw`→`PawPrint`、`DeviceDesktop`→`Monitor`、`Terminal2`→`Terminal`、`InfoCircle`→`Info`、`AdjustmentsHorizontal`→`SlidersHorizontal`、`ListCheck`/`History`/`Sitemap`/`Versions` 为 v2.2 新增）。回归护栏：`apps/desktop/src/app/settings/nav-tree-icons.test.ts`（49 位互不重复 + 父子名不同名不互含）。

### 各章收的后端域

| 章 | 后端域 |
|---|---|
| `model` | model, model_context_length, fallback_providers, model_catalog, openrouter, vertex, bedrock, auxiliary, moa, prompt_caching, prompt_max_tokens, prefill_messages_file, streaming, agent, goals, timezone |
| `appearance` | display 的视觉类 19 键（skin/interface/language/compact/pet×5/timestamps/timestamp_format/show_cost/runtime_footer×2/user_message_preview×2/resume_display/turn_completion_explainer）、onboarding、paste_collapse×3 |
| `display` | display 的呈现类 29 键（reasoning×3/tool×5/markdown/inline_diffs/interim/persist_prompts/ephemeral/streaming/persistent×2/resume×6/输入交互×4/状态栏×3） |
| `sound` | stt, tts, voice, 到达提示音（bell_on_complete、credits_notices、memory_notifications） |
| `runtime` | terminal, computer_use, human_delay, max_concurrent_sessions, max_live_sessions |
| `browser` | browser（16 键） |
| `permission` | approvals, command_allowlist, code_execution, tool_loop_guardrails, tool_output, hooks_auto_accept, security, file_read_max_chars, context_file_max_chars |
| `agents` | delegation |
| `memory` | memory, context, compression, checkpoints |
| `extensions` | skills, tools, toolsets, web, x_search, mcp_discovery_timeout |
| `plugins` | **非 schema 来源**，插件管理器自身的状态（已安装清单，见 plugin-surfaces.md §3） |
| `automation` | cron, kanban, curator |
| `connections` | gateway, network, secrets, dashboard, lsp, telegram, discord, slack, mattermost, matrix, **collectors**（信源，落 `plobi/sources.yaml`，含外部采集器安装与单源启停） |
| `data` | sessions, updates, privacy, logging |
| `about` | **信息页**，不读 schema |

### 登记例外

- `display.personality` 语义是助手人格，归 `model`，不归 `appearance`。
- `secrets`（Bitwarden / 1Password）是凭证来源，归 `connections`，不进 `permission`。
- `code_execution` 是"允许执行什么"，归 `permission`，不进 `runtime`（runtime 管"在哪执行"）。
- `notifications` 视图页含通知开关，归 `display`，不进 `sound`（sound 只收听觉）。
- `kview:tools`（工具密钥）归 `extensions`：装技能时顺手填 key，不跨章找。

---

## 3. 子 tab 规则

1. **章内项数 ≥ 16 才开子 tab**，每格 5–12 项。
2. **章内项数 < 16 直接平铺**，不开 tab。
3. **只允许一层**，子 tab 内不再分组。
4. 子 tab 是渲染分组，**不进路由**（深链仍以章 id + 节点 id 定位）。
5. 子 tab 顺序即 `tabs` 数组顺序，与 `order` 字段无关。
6. **单格章与章合并渲染**：章渲染后只剩一格（无 tab 且格数 = 1）时，章名取代格名直接成为可点项，不画展开层、不画章内 tab 条（`nav-tree.ts` 的 `buildSettingsNav` / `settingsNavTabs`）。`plugins` 章自 v2.3 起即此形态。

---

## 4. 节点迁移映射（旧十章 → 新十五章）

| 旧章 | 旧节点 | 新归属 | 新子 tab |
|---|---|---|---|
| appearance | `config:appearance` | `appearance` | 主题与宠物 |
| notifications | `notifications` | `display` | 消息呈现 |
| conversation | `config:chat` | `display` | 消息呈现 |
| providers | `config:model` | `model` | 模型与预算 |
| providers | `pview:accounts` | `model` | 模型与预算 |
| providers | `pview:keys` | `model` | 模型与预算 |
| providers | `pview:desktop` | `model` | 模型与预算 |
| memory | `splitByGroups: memory` | `memory` | 长期记忆 / 压缩 / 上下文 / 检查点 |
| dispatch | `offload` | `automation` | 定时 |
| extensions | `cview:skills` | `extensions` | 技能与工具 |
| extensions | `cview:toolsets` | `extensions` | 技能与工具 |
| extensions | `cview:mcp` | `extensions` | 技能与工具 |
| extensions | `cview:hub` | `extensions` | 技能与工具 |
| extensions | `cview:virtuosos` | `extensions` | 技能与工具 |
| extensions | `kview:tools` | `extensions` | 技能与工具 |
| extensions | `plugins` | `plugins` | 平铺（v2.3 起为单格章） |
| extensions | `sources` | `connections` | 采集（v2.3 由 `plugins` 再迁入，章内第 4 格） |
| voice | `splitByGroups: voice` | `sound` | 平铺 |
| data | `config:workspace` | `runtime` | 终端 |
| data | `sessions` | `data` | 平铺 |
| advanced | `gateway` | `connections` | 网关 |
| advanced | `network` | `connections` | 网络与密钥 |
| advanced | `kview:settings` | `connections` | 网络与密钥 |
| advanced | `config:safety` | `permission` | 安全策略 |
| advanced | `config:advanced` | `runtime` | 容器（terminal 相关键） |
| FOOTER | `about` | `about` | 平铺（由页脚转为正式章） |

---

## 5. 章 id 别名表

旧章 id 不得删除，一律重定向到新章，保证历史深链与用户书签不失效。

| 旧章 id | 新章 id | 说明 |
|---|---|---|
| `appearance` | `appearance` | 同 id，内容重组 |
| `notifications` | `display` | |
| `conversation` | `display` | |
| `providers` | `model` | |
| `memory` | `memory` | 同 id，内容重组 |
| `dispatch` | `automation` | |
| `extensions` | `extensions` | 同 id，内容重组（`plugins`/`sources` 已移出） |
| `voice` | `sound` | |
| `data` | `data` | 同 id，内容重组（`config:workspace` 已移出） |
| `advanced` | `connections` | 拆散：gateway/network/key → connections，safety → permission，advanced → runtime |

实现要求：`LEGACY_CHAPTER_ALIASES` 映射表，`buildSettingsNav` 与深链解析入口都要过一遍 `normalizeChapterId()`。

---

## 6. 判定树（新增项归属）

Q1 该项所属后端域已在 §2 域表中 → 直接查表落章，零改动。

Q2 是新出现的后端域 → 在 §2 域表加一行，章不动。

Q3 出现一个全新的被配置主体，八问全否才允许新增章：

1. 它限制用哪个模型吗？（是 → `model`）
2. 它限制内容怎么显示吗？（是 → `display`）
3. 它限制在哪运行吗？（是 → `runtime`）
4. 它改变跨轮记住什么吗？（是 → `memory`）
5. 它能调用外部能力吗？（是 → `extensions`）
6. 它跟外部系统建立连接吗？（是 → `connections`）
   - 典型例：**信源（`sources` / `collectors` 域）**——把外部软件、站点、订阅源、邮箱、文件接进来，配连接参数、启停采集。属"入向采集"，与网关、telegram 那类"出向通道"同归连接章（v2.3 由插件章迁入）。
7. 它管人的输入输出通道吗？（是 → `sound` 或 `appearance`）
8. 它只管落盘存储吗？（是 → `data`）

八问全否 → 才允许新增章，且必须同时更新 §2 表、§5 别名表、`SLOT_POSITION_META`。

---

## 7. 施工清单（本章节不含施工，只列改动面）

| 文件 | 改动 |
|---|---|
| `apps/desktop/src/app/settings/types.ts` | `NavChapter` 增加 `tabs?: readonly NavTab[]`；`NavTab { id, labelKey, nodes }` |
| `apps/desktop/src/app/settings/nav-tree.ts` | `CHAPTERS` 十章重写为十五章；新增 `LEGACY_CHAPTER_ALIASES` 与 `normalizeChapterId()`；`FOOTER` 移除（`about` 转正） |
| `apps/desktop/src/app/settings/index.tsx` | 渲染层支持子 tab 切换，默认落在第一个 tab |
| `apps/desktop/src/i18n/zh.ts` | 新增 15 个 `nav.chapter*` 标签，删除旧 10 个 |
| `apps/desktop/src/i18n/en.ts` | 同上 |
| `apps/desktop/src/i18n/types.ts` | 标签类型同步 |

---

## 8. 修订记录

- v1.0（八章契约）：模型 / 界面 / 运行 / 记忆 / 能力 / 连接 / 声音 / 数据。已废弃。
- v2.0（十五章契约）：本章。废弃 v1.0 的原因见 §0。
- v2.1（图标与命名去重）：十五章 + 三十四格**逐格一个图标**，同一图标组件在设置导航树内只出现一次（分组切出来的记忆四格、声音两格、高级三格各挂独立图标，见 §2 图标列与 `nav-tree.ts` 的 `GROUP_ICONS`）；三章改名消解父子同名与近义（`permission` 权限→安全、`agents` 子智能体→协作、`extensions` 扩展→逐出「扩展/插件」同义对），章内格名同步去重（插件格→已安装、关于格→版本信息、外包格→托管任务等）。只改展示名与图标，章 id、路由与 `normalizeChapterId` 不变。

- v2.2（收尾）：单格章补显式 `icon`（切断「章图标跟首格跑」的隐性重复），浏览器格→`Eye`、权限格→`AdjustmentsHorizontal`、协作格→`Sitemap`、托管任务格→`ListCheck`、归档对话格→`History`、版本信息格→`Versions`；图标位由 42 增至 49，`nav-tree-icons.test.ts` 改为「声明层全量 + 渲染层补分组格」，日文章名「情報」改「アプリ」消除与格名「バージョン情報」的包含关系。

- v2.3（信源归连接）：`sources`（`collectors` 域）由 `plugins` 章迁入 `connections` 章，章内顺序为 **网关 → 代理 → 服务端变量 → 信源**，新增章内子 tab「采集」（`nav.tabConnectionsCollectors`，五语言：Intake / 采集 / 採集 / 取り込み）。依据判定树 Q6——信源是"首次配置要用户填连接参数（包名、url、path、secret、cadence）"的连接器，属入向采集，与 telegram / discord 那类出向通道同构；原归插件章是按"装进来的东西"字面相似误判，插件章收的是"插件本体装没装、开没开"，信源收的是"外部数据源接通没接通"。`connections` 章由 31 项增至 41 项（信源按原估 10 项计入）、4 个子 tab；`plugins` 章迁后仅剩 `plugins`（已安装）一格，按 §3 第 6 条与章合并渲染，章图标 `Package` 与格图标 `Box` 维持不同，章内不再有展开层与 tab 条。图标位总数不变（仍 49），连接章 4 格 `Send` / `Wifi` / `Settings2` / `Rss` 两两不同且与 15 个章图标不冲突。`nav.sources` 文案随 key 走、五语言无需改动；测试同步：`nav-tree.test.ts` 断言信源归连接章与插件章单格平铺。
