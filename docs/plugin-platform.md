---
AIGC:
    Label: "1"
    ContentProducer: 001191440300708461136T1XGW3
    ProduceID: 8eedff1fe7e84c1d5b90a145153aac3c_90e5def2f04611f1afe3525400ffa3eb
    ReservedCode1: P8l/50WjrlRnOk6fGBhy39mnBJmzWPlccAFZqo8PL15Zjj0k7e2phP6euD/XvxJ79cijS7L5zLJ40BVHPsa83HbOMtFQPloi3P/HKcctqSDR7brse+79Y3HPtixA1SDkJYrHKp+hai9IUoGXyA/07qN2pkwVxgzf+WNMc94ICPe6oY1q+ZFDuLfB2/4=
    ContentPropagator: 001191440300708461136T1XGW3
    PropagateID: 8eedff1fe7e84c1d5b90a145153aac3c_90e5def2f04611f1afe3525400ffa3eb
    ReservedCode2: P8l/50WjrlRnOk6fGBhy39mnBJmzWPlccAFZqo8PL15Zjj0k7e2phP6euD/XvxJ79cijS7L5zLJ40BVHPsa83HbOMtFQPloi3P/HKcctqSDR7brse+79Y3HPtixA1SDkJYrHKp+hai9IUoGXyA/07qN2pkwVxgzf+WNMc94ICPe6oY1q+ZFDuLfB2/4=
---



# Plobi 插件平台：现状、结论与路线

> 本文档用于跨会话保存上下文。
> 工作区根：`/Users/ciel/Projects/Plobi/Plobi-Desktop/Code`

---

## 零、总体 UI 规范（强制）

- **能用矢量图标表示的信息，不要在界面上平铺文字**；文字说明统一在鼠标悬浮时显现（tooltip / `title`，并同步提供 `aria-label` 保持无障碍可读）。
- **所有插件的更新统一收敛到设置页对应插件卡片旁的矢量图标更新按钮**（点击即触发更新），禁止在状态栏、网关弹窗等处为单个插件（如 Magpie）或未开启的本地服务追加特殊 UI 栏。

---

## 一、本轮已完成：插件设置页改造

### 1.1 已安装页：六组平铺卡片（12-12 复核行号）

`apps/desktop/src/app/settings/` 下 `plugins-list-model.ts` 与 `plugins-settings.tsx`（行号按 12-12 双插件落地后的工作树核对）

| 位置 | 内容 |
|---|---|
| `plugins-settings.tsx:57` | `import { ConfigCard } from './config-card'` |
| `plugins-list-model.ts:36` | `PLUGIN_GROUPS = ['builtin','integrations','providers','guests','experimental','system']`（六组） |
| `plugins-list-model.ts:54` | `pluginGroupOf(row)`：判定顺序 experimental → `kind==='model-provider'` → `kind==='backend'\|'platform'` → `kind==='guest-surface'`（归 guests） → `source==='bundled' && (kind ?? 'standalone')==='standalone'` → 其余归 integrations |
| `plugins-list-model.ts:88 / :284` | `groupPlugins` 六桶、`monogramOf`（`plobi-agenda`→`PA`，`deepseek`→`D`，`observability/nemo_relay`→`ON`） |
| `plugins-settings.tsx:145 / :173` | `PluginGroupSection`（平铺组）、`CollapsiblePluginGroup`（默认折叠组） |
| `plugins-settings.tsx:728` | 单卡渲染：`ConfigCard`，`mode="toggle"`，`checked` 取 `runtime_status==='enabled'`，`onToggle` 走 `toggleEnabled` 乐观更新链路，`onActivate` 展开，`below` 放能力清单与「打开它的设置」 |
| `plugins-settings.tsx:793–:847` | 六组按序渲染（793 / 800 / 807 / 817 / 827 / 836 六处）；模型供应商、客席、实验性三组默认折叠并在标题显示数量；实验性组 `length > 0` 才渲染 |

分组数量（12-12 实测，口径＝`plugins/*/*/plugin.yaml` 逐份解析后按 `pluginGroupOf` 规则归档）：**内置 11 / 能力与集成 43 / 模型供应商 36 / 客席 50 / 实验性 0**，共 140 份清单。
断言位置：`plugins-settings.test.tsx:149–:176`。

分组依据（数据事实，勿再凭印象）：

- 140 份 `plugin.yaml`；`kind` 分布：`guest-surface` 50、`model-provider` 36、`backend` 23、`platform` 20、`standalone` 11（含缺省的，按 standalone 处理）。
- 客席 50 家单独成组，是 12-12「一家软件两个插件」落地后的结果：客席面在 `plugins/guests/<id>/plugin.yaml`，额度面在 `plugins/model-providers/<id>/plugin.yaml`，两侧只共享 `software_id`，见 `docs/software-dual-plugin.md` 与 `docs/guest-layer.md`。
- `display_name`、插件级 `icon`、`experimental: true` 全库 **0 个**；`dashboard_manifest.json` **0 个**；声明 `slots` 的只有 `plobi-agenda` 1 个（且是设置段，不是工作区页签）。

### 1.2 插件章拆两个子页签

| 文件 | 改动 |
|---|---|
| `settings/nav-tree.ts:397–:403` | 插件章两格 nodes（`plugins`、`plugin-market`）＋ `tabs` 声明（`installed` / `market`） |
| `settings/index.tsx:51, :307, :333` | 注册并渲染 `plugin-market` |
| `settings/types.ts:15` | 视图枚举加 `'plugin-market'` |

市场页第一版按**方案 A**：复用「添加插件」（identifier 从 git / 本地路径安装），无远端 registry、无假数据，空态给引导文案。方案 B（内置 market 索引 json）与 C（远端 registry）均未做。

### 1.3 「日程」从导航章撤出

原先 `plugin-section:plobi-agenda` 被无条件拼进「插件」章尾部，导致同一个插件的「配置」与「启停」两个层面被压平在导航同一层。现已撤出该节点，配置入口下移到已安装页 `plobi-agenda` 卡片的 `below` 区。

### 1.4 开关真联动（乙方案）

`apps/desktop/src/app/shell/slot-registry.ts`

| 位置 | 内容 |
|---|---|
| `:1579` | `pluginIdOf()`：取末段 → 小写 → 按 `_ . -` 切词 → 丢 `plobi`/`official` → 连字符连回。`plobi.official.agenda`、`plobi-agenda`、`plugins/plobi-agenda`、`Plobi-Agenda` 全部折成 `agenda` |
| `:1652–:1653` | `disabledPlugins` 集合由 `options.disabledPlugins.map(pluginIdOf)` 构建 |
| `:1656–:1660` | `pluginSwitchedOff()` 判定 |
| `:1667` | 默认槽：`if (slot.default && !removed.has(key) && !pluginSwitchedOff(slot.default.providedBy))` |
| `:1712` | 贡献槽：`if (!key \|\| removed.has(key) \|\| pluginSwitchedOff(contribution.providedBy))` |
| `:1880` | `settingsSectionsFor` 同步过滤 |

注意：**没有**真的往 `removed` 集合塞元素——两者来源不同，塞进去就无法区分「用户手写关掉」与「插件被停用」。改为在两个查询口加判定，效果等价（`contentFor` 返回 `undefined`）。

`slot-registry-context.tsx:50–:65` 由 hub 的 `runtime_status==='disabled'` 装配 `disabledPlugins`。

`use-statusbar-items.tsx:94–:104, :427`：删掉原有 `agenda` 硬编码（`agendaSlotLive`），改为通用 `dropStatusItemsWithoutSlot`——状态栏项 id 与 `sidebar/bottom` 同名格子、而注册表里那格无内容，则该项不挂。`agenda`、`cron` 走同一条。

**三处消失的证明**：

| 处 | 测试 | 断言 |
|---|---|---|
| 侧栏/底栏格 | `slot-registry.test.ts:347 起` | 停用后 `contentFor('sidebar','bottom','agenda')` 为 `undefined` |
| 工作区页签 | 同上 | `contentFor('workspace','tabs','agenda')` 为 `undefined`；四种名字变体效果一致 |
| 状态栏项 | `use-statusbar-items.test.tsx:81–:110` | 停用 `plobi-agenda` 少 `agenda`；停用 `plobi.official.cron` 少 `cron`（证明非特判）；`client-version` 不受影响 |
| 设置段 | `slot-registry.test.ts` | 停用后 `settingsSectionsFor` 不含 `plobi-agenda` |

### 1.5 hub 透传 icon

- 后端：`plobi_cli/web_server.py` 的 `_merged_plugins_hub` 在 `rows.append` 处补 `icon`（优先 `manifest_data['icon']`，否则取 slots 里第一个 `icon`）。
- 前端：`apps/desktop/src/plobi.ts:531` 的 `PluginHubRow` 加 `icon?: string`。
- 97 份 yaml 没有插件级 icon，卡片图标以 `monogram` 兜底，未批量改 yaml。

---

## 二、验证结论（2026-12-04）

- **tsc**：`tsc -p . --noEmit` → 0 诊断
- **eslint**：本轮改动文件 0 error，6 warning（全部在 `slot-registry.test.ts:32/203/306/316/321/325`，属存量行）
- **vitest**：`src/app/settings` + `src/app/shell` + `copy-register.test.ts` → 68 文件 / 642 用例全通过

---

## 三、遗留问题（未解决，勿当成已完成）

1. **后端刷新链路缺失**：前端开关只影响渲染。`get_plugin_slot_contributions()` 后端仍按自己的 `runtime_status` 判断，停用与后端口径之间存在一次 hub 重拉的时间差。要做到「停用瞬间后端也不再吐该插件贡献」，需补一条显式刷新链路。
2. **`retired-words.test.ts` 红灯（非本任务）**：另一条工作正在把 L1/L2/L3 改称「指挥/首席/客席（Conductor/Principal/Virtuoso/Guest）」，植入句已改成「首席派工时…」「Follow the conductor」，但 `RETIRED` 正则（`:24`）仍只覆盖 `L[123]`/主管/Steward/Foreman，导致断言期望 7 条实得 5 条。需那条线补齐 `首席|conductor`。
3. **全仓另有 19 个无关失败测试文件**（`use-prompt-actions`、`fallback-model` 等），属工作区存量 WIP。
4. **市场页只有形态，没有数据源**：无远端 registry、无内置索引、无 CLI search。安装只能靠用户给 identifier。
5. **文案门禁**：新增文案必须同时过 `copy-register.test.ts` 与 `retired-words.test.ts`，四语（en/zh/zh-hant/ja）齐全。已知 `providersSectionNote` 曾因含「东西」被 C4「口语词」判掉，已改为「同一批接入，这里也能改」。

---

## 四、页签插件化方案

### 4.1 结论先行

**不该把所有工作区页签都做成可卸载插件。** 按三层处理：

| 层 | 成员 | 处理 |
|---|---|---|
| 核心壳 | 工作区文件、终端、浏览器 | 宿主内置，不可卸载，仅允许隐藏（`slots.removed`） |
| 内容型工作台 | 笔记、日记、知识库、档案 | 做成官方插件，各贡献一个 `workspace/tabs` 页签 |
| 第三方页 | 市场安装 | 同上，走插件目录 |

理由：前三个是宿主运行的地板，关掉即残废；后四个边界清晰（自己的数据、自己的界面），关掉不影响宿主。

### 4.2 技术架构：view 承载 + 能力桥 + 数据隔离

现状障碍：`workspace/tabs` 的 slot `content` 是**宿主 React 组件**（`slot-registry.ts:1974` 的 `workspaceTabDefsFor` 直接返回组件）。插件界面不在宿主包内，必须改成 **view id + PluginFrame**。

```
插件目录/
├── plugin.yaml     slots: [{position: workspace/tabs, view: notes, label: 笔记, icon: notebook}]
└── index.html      插件自己的界面
```

宿主侧三件事：

1. **view 注册表**：`content` 支持 `view:<id>`，渲染时走 `PluginFrame` 加载 `plobi-plugin://<plugin>/index.html`。协议与 `app/shell/plugin-frame.tsx` 已存在（`app/views.ts:59–66` 有 `VIEW_RENDERERS` 与 `plobi-plugin://` 引用），属现成地基。
2. **能力桥**：iframe 需读写文件、调模型、存自身数据。宿主通过 `postMessage` 暴露最小 API，并校验来源、按 manifest 声明鉴权。
3. **数据隔离**：每插件独立存储空间，建议 `~/.plobi/plugins/<name>/data`，禁止跨插件读写。

### 4.3 阶段规划

| 阶段 | 内容 | 验收 |
|---|---|---|
| P0 | 协议：manifest 支持 `position: workspace/tabs` + `view`；后端透传该类型贡献 | 声明能被 hub 读到，单测覆盖 |
| P1 | 承载：view 注册表 + `PluginFrame` 加载插件 index.html；页签可渲染可切换 | 试点插件页签能出现在工作区并被点开 |
| P2 | 能力桥：`context` / `storage.get` / `storage.set` / `notify` 四接口 + 来源校验 + 权限声明 | 试点插件能存读自己的数据 |
| P3 | 试点迁移：选一个内容型页（笔记或日记）做成官方插件，与原宿主页并存，验证后切换 | 两者表现一致，关掉插件页签消失 |
| P4 | 批量迁移：笔记、日记、知识库、档案逐个转为插件 | 逐个验收 |

**P0+P1 是地基，必须先做**；反过来先搬页签会因承载方式未定而反复返工。

#### 4.3.1 P0 协议细则（2026-12-04 落地）

- **声明写法**：`slot: workspace/tabs` 或 `slot: workspace/tabs/<id>`；`position` 可合写 `workspace/tabs`，也可分开写 `position: workspace` ＋ `region: tabs`，两者等价。新增字段：`view`（必填，见下）、`label`、`icon`、`order`。
- **位置下发口径**：后端 `plobi_cli/plugins.py` 的 `get_plugin_slot_contributions` 把合写拆成 `position: workspace` ＋ `region: tabs` 再下发——前端 `slot-registry.ts` 的位置表是分层封闭枚举，`workspace/tabs` 不是位置名。
- **后端是否存在 position 白名单**：此前没有。manifest 解析（`PluginManifest.slots`）只要求 `slot` 非空字符串，没有任何位置枚举或 slot 校验，因此 P0 不需要往枚举里加值，只在贡献解析这一层补拆分与校验。
- **`view` 校验规则**：非空、无前后空格、无 `..`、无反斜杠、不是绝对路径、不含空格；`plugin:<目录>[/<入口>]` 形态要求目录名非空且每段路径非空、不为 `.` / `..`。
- **缺 `view` 的处理策略：条目级忽略**（`continue` ＋ `logger.warning`），既不拒整插件，也不抛错。理由：
  1. 同一份 `slots:` 里通常还有侧栏格、设置段等其它声明，一条写坏的页签不该把它们一起拿走；
  2. 与 `/api/slots` 的既定纪律一致——一条坏数据不许把整屏带下去；
  3. 页签没有 `view` 打开就是白屏，下发等于把坏状态推给用户；
  4. 拒整插件会让「先加页签、后补界面」的增量开发不可行；
  5. 警告日志带插件名与 slot 名，失败可见而非静默丢弃。
- **hub 透传**：`/api/dashboard/plugins/hub` 每行新增 `workspace_tabs`（`id` / `slot_id` / `label` / `icon` / `view` / `order`），由 `plobi_cli/web_server.py` 的 `_workspace_tabs_by_plugin()` 按 `providedBy` 归拢 `/api/slots` 同一份贡献；前端 `apps/desktop/src/plobi.ts` 的 `PluginHubRow.workspace_tabs` 与 `SlotContribution.view` 均已同步。

#### 4.3.2 P1 承载层细则（2026-12-04 落地）

**一、view 命名真值表**（前端 `app/views.ts` 的 `parsePluginView`，与后端 `workspace_tab_view_problem` 同一套规矩，两边各拦一道）

| view | 结果 |
|---|---|
| `plugin:hello` | `{ dir: 'hello' }`，入口取默认 `index.html` |
| `plugin:hello/index.html` | `{ dir: 'hello', entry: 'index.html' }` |
| `plugin:hello/panels/board.html` | `{ dir: 'hello', entry: 'panels/board.html' }` |
| `plugin:`、`plugin:/x`、`plugin:hello/` | `null`（目录名或路径段为空） |
| `plugin:../x`、`plugin:hello/../y` | `null`（跑出插件目录） |
| `plugin:hello\x` | `null`（反斜杠） |
| `plugin:hello/a b.html` | `null`（空格） |
| `plugin:hello#/board` | `null`（不做 `#` 路由） |
| 非 `plugin:` 开头 | `null`（那是宿主 view 名，走 `VIEW_RENDERERS`） |

**二、`plugin:` 与 `plugin:#路由` 的取舍：只做前者。** `#` 之后那一段永远到不了 `plobi-plugin://` 的 handler（模板解析出的 path 不含 hash，Chromium 也不把 hash 发给自定义 scheme 的 handler），所以 `plugin:hello#/board` 既指不到文件、也传不出信息。插件要做页内路由，自己在 `ui/` 里用 hash/history 解决；宿主这一层只回答"哪个文件"。入口默认名不另立约定：`parsePluginView` 省略 `entry`，由 `PluginFrame` 的 `entry = 'index.html'` 兜底，UI 子目录名由 `electron/plugin-protocol.ts` 的 `PLUGIN_UI_SUBDIR = 'ui'` 决定。

**三、宿主 view 名冲突时的优先级：两个命名空间互斥，不裁决。** `plugin:` 是保留前缀，只可能指向插件自己的 `ui/` 产物，宿主表里查不到它，P1 也不提供"插件注册 view"的接口，所以插件无法用某个名字盖掉宿主页；反过来，插件写了跟宿主同名的 view（如 `knowledge`），渲染的**是宿主那一页**——插件只能**引用**宿主已有的页，不能**定义**新名字。`plugin:` 前缀但形状不合法（空目录、`..`、`#`、空格）时**不回落**宿主表（否则一枚写错的页签会显示成完全不相干的东西），直接不渲染。

**四、打包态 `resourcesPath/plugins` 已补齐（2026-12-04）。** 原先 `extraResources` 只有 `egress` / `backend` / `bezel` / `magpie` / `magpie-plugins` / `wheelhouse` / `toolchain` 与若干图标，没有 `plugins`，于是装机态 `findPluginUiRoot` 返回 `null` ⇒ handler 404 ⇒ `PluginFrame` 落 `failed`。现在 `build/plugins` 由 `scripts/collect-plugins.mjs` 铺、`extraResources` 投到 `resourcesPath/plugins`，根解析也换成 `pluginRoots()`（装机态单根／源码态两根）。投放链路、优先级、模拟装机态的步骤见 §4.3.3。

**五、生命周期策略：卸载，不是隐藏。** `RightRailWorkbench` 新增可选参数 `mountOnlyWhenActive`（`app/workbench/right-rail.tsx:105`），名单内的页签切走时内容**真的卸载**（`right-rail.tsx:258` 渲染 `null`）；不传该参数 ⇒ 行为与从前完全一致（每枚页签内容一直挂着、只靠 `hidden` 藏）。名单由 `app/desktop-controller.tsx` 的 `pluginTabContents.framedTabs` 产出：只收 `parsePluginView` 解析成功的那些 id，宿主的六个页签与落到宿主 view 的页签**不在**名单里。理由三条：

1. 隐藏（`display:none`）只省了绘制，iframe 里的文档、脚本、定时器、`postMessage` 通道全都还活着——插件页面偷偷 `setInterval` 就一直在烧 CPU，宿主跨源读不到里面，拿它没辙；
2. 卸载才真的把内存还回去：插件界面是独立渲染进程，关掉即回收；
3. 重新打开的代价可控：本地协议读一个 html 是毫秒级（`plobi-plugin://` 走 `protocol.handle`，不走网络），比常驻一堆不可见的插件页面便宜得多。

代价明写：切走再切回会**重新加载**，插件页面自己的临时状态（输入框里的半句话、滚动位置）会丢。原计划把 `storage.get/set` 当 P2 的必需项，但 P2 落地时能力闭集固定为八项、**没有 storage 这一类**（见 §4.3.4），所以这个代价本轮照单全收：插件要么能从自己声明的数据重建界面，要么等闭集扩容。

**六、试点插件 `plugins/plobi-hello`**（双层目录：`plugins/<目录>/plugin.yaml`）

```
plugins/plobi-hello/
├── plugin.yaml     slots: [{slot: workspace/tabs/hello, view: plugin:plobi-hello, label/icon/order}]
├── __init__.py     空入口（加载器按目录加载模块，少了它会加载失败）
└── ui/index.html   一行文字 + 一个计数按钮，样式脚本全内联
```

默认不启用（不在 `config.yaml` 的 `plugins.enabled` 名单里 ⇒ 状态 not enabled），所以它一枚页签都不会出现在任何人的工作区；同时 `tests/plobi_cli` 里没有任何用例枚举 `plugins/` 目录，不启用也不装也能通过全部校验。手动验证：把它加进 `config.yaml` 的 `plugins.enabled`，重启后工作区右栏多出「你好插件」一枚页签，点开能看到那句文字，点按钮数字涨；切到别的页签再切回来，数字回到 0（＝iframe 真的被卸载重建）。

### 4.3.3 打包态投放：`resourcesPath/plugins`（2026-12-04）

**投放链路。** 仓库根 `plugins/` 是唯一真源，装机态盒子里的那一格由 `extraResources` 投进去：

| 环节 | 位置 |
|---|---|
| 铺料 | `apps/desktop/scripts/collect-plugins.mjs`（`postbuild` 里排在 `fetch-magpie-plugins` 之后、`assert-dist-built` 之前） |
| 中转 | `apps/desktop/build/plugins/`（electron-builder 的 `extraResources` 源目录一律在 `build/` 下） |
| 进包 | `apps/desktop/package.json` 的 `extraResources`：`{ "from": "build/plugins", "to": "plugins" }` |
| 落地 | `process.resourcesPath/plugins` |

只收**带 `ui/` 的插件目录**，且只收 `ui/` 子树 + 同级 `plugin.yaml`：仓库根 `plugins/` 里其余的是 Python 插件（代码已由后端那份随包），整棵树再塞一遍只给安装包加体积，换不来一个能显示的页签。`build/plugins` 每轮**先整格删再铺**，避免旧构建残留混进安装包；一个都没收到时仍建出空目录（`extraResources` 的 `from` 缺了 electron-builder 会报错）。体积闸门：`scripts/payload-size.mjs` 新增 `plugins` 一项，预算 5 MB——涨上去基本等于有人把整棵插件树收了进来。

**两个根与优先级。** `pluginRoots()`（`apps/desktop/electron/plugin-protocol.ts:173`，纯函数，不 import electron）按包态给根，`findPluginUiRoot` 按数组顺序先命中先给：

| 包态 | roots | 同名插件目录谁赢 |
|---|---|---|
| 装机态（`app.isPackaged`） | `[<resourcesPath>/plugins]` | 只有随包那份；**不回退** `$PLOBI_HOME/plugins` |
| 源码态（`npm run dev` / 未打包） | `[<PLOBI_HOME>/plugins, <仓库根>/plugins]` | **用户那份赢**（`$PLOBI_HOME/plugins` 排在前面） |

理由：装机态下用户目录那份不由桌面端投放，若回退就会出现「页签能开、界面却是另一份同名插件」，比 404 → `failed` 难查得多；没有 `resourcesPath` 时返回空数组 ⇒ 干净地 404 → `failed`。源码态反过来，`$PLOBI_HOME/plugins` 可写、随手改，同名目录压在仓里那份（只读基线）上面 ⇒ 调试插件不必动仓库。`app.isPackaged` 只在**接线层**读（`electron/main.ts` 的 `IS_PACKAGED`），纯函数收 `packaged` 入参。

**404 → `failed` 不受多根影响。** 任一合法根里命中 `ui/` ⇒ 文件正常发出；两根都没命中 ⇒ `findPluginUiRoot` 回 `null` ⇒ handler 404 ⇒ `PluginFrame` 落 `failed`。根的数量只影响「找几次」，不影响「找不到怎么办」。

**本地模拟装机态（不需要真签名）。**

1. `npm run build`（或至少 `node scripts/collect-plugins.mjs`）→ 确认 `apps/desktop/build/plugins/plobi-hello/{plugin.yaml,ui/index.html}` 存在。
2. `npx electron-builder --dir`（等价 `npm run pack` 的打包半段，只出目录、不出安装包、不签名）→ 打开 `release/<platform>-unpacked/Plobi.app`，确认 `Contents/Resources/plugins/plobi-hello/ui/index.html` 在。
3. 启动该 unpacked 应用：右栏应出现「你好插件」页签、点开能数数；从 `plugins.enabled` 里去掉它重启，页签消失 ⇒ 证明走的就是随包那份。
4. 只验根解析、不出包：`PLOBI_DESKTOP_IS_PACKAGED=1 npx electron .`（`electron/main.ts:268` 已把该环境变量折进 `IS_PACKAGED`）。此时 roots 只剩 `resourcesPath/plugins`，页签 404 → `failed` 才是**预期**，恰好说明装机态没有偷偷回退 `$PLOBI_HOME/plugins`；要让页签真开，把 `build/plugins` 拷到该 Electron 的 `Resources/` 下再启动。
5. 纯函数层：`node --import tsx --test electron/plugin-protocol.test.ts`——装机态单根、源码态两根、同名优先级、全未命中四组用例都不需要 electron。

**本轮验证。** `tsc -p . --noEmit` 与 `tsc -p tsconfig.electron.json --noEmit` 零诊断；eslint 仅改动文件 0 error；`node --import tsx --test electron/plugin-protocol.test.ts` 15/15 通过；`node scripts/payload-size.mjs` 的 `plugins` 项 present 且远低于 5 MB 预算（配置级 dry 校验，不需要签名）。

### 4.3.4 P2 能力桥与生命周期（2026-12-04 落地）

**一、两只口径文件，组件只做转接。**
- `apps/desktop/src/app/shell/plugin-bridge.ts`（312 行，纯函数，不 import React 也不碰 DOM）：消息白名单、闭集镜像、只读/写分类表、请求名→能力名映射、总开关、拒绝码、判定入口 `decidePluginRequest`。
- `apps/desktop/src/app/shell/plugin-lifecycle.ts`（159 行，纯函数＋一张常驻表）：`ready` 超时与退避节奏、常驻上限与 LRU 逐出。
- `apps/desktop/src/app/shell/plugin-frame.tsx`（391 行）只做三件事：接消息 → 问桥 → 回话（拒）或转上层（放）。**它自己不判权限**，权限口径全在 `plugin-bridge.ts` 一处，避免两处各写一半。

**二、桥的请求形状**（插件 → 宿主，`window.parent.postMessage`）：

| 字段 | 类型 | 说明 |
|---|---|---|
| `type` | `'plobi:ready'` / `'plobi:request'` / `'plobi:event'` | 只有这三条过闸，其它 `type` 由 `parsePluginMessage` 返 `null` 直接丢 |
| `id` | `string`，可选 | 请求标识，宿主原样带回；不给就不带 |
| `payload.request` | `string` | **请求名**（不是能力名），见下方映射表 |

宿主回话（宿主 → 插件）走白名单里的 `plobi:event`，形状固定：

```jsonc
{ "type": "plobi:event", "id": "req-1",
  "payload": { "ok": false, "request": "fs.write",
               "error": { "code": "capability_not_declared", "message": "..." } } }
```

拒绝码五种，全部是结构化 error、**不抛未捕获异常**（插件能把宿主搞崩就不叫"拒"）：`bridge_disabled`（总开关关着）、`unknown_request`（请求名映射不到闭集）、`capability_not_declared`（写类没在 manifest 声明）、`experimental_plugin`（`experimental` 插件要写类）、`unknown_capability`（映射出的名字不在闭集，兜底自检）。每次拒绝落一行 `[plugin-bridge] plugin=<目录> request=<请求名> deny=<码> (...)`，插件作者照着日志就能查。

**三、来源校验收紧到 `event.source`。** `handleMessage` 第一句是 `if (!frame || event.source !== frame.contentWindow) return;`。只比 `type` 字符串等于把宿主交给任意窗口；`origin` 在 `sandbox="allow-scripts"`（无 `allow-same-origin`）下恒为 `"null"`，同样靠不住——**只有 `event.source` 是硬的**。来源不对的消息连"拒"都不回（回话等于给陌生窗口一条应答通道）。

**四、能力分类表**（闭集八项，一项不漏；这张表是 P2 唯一允许动的"能力口径"，闭集本身没动）：

| 能力 | 分类 | 放行条件 |
|---|---|---|
| `config.read` | 只读 | 总开关开着即放 |
| `fs.read` | 只读 | 同上（越界由后端 `fs.paths` 边界挡） |
| `ui.render` | 只读 | 同上（渲染插件自己的界面） |
| `fs.write` | 写 | `permissions` 显式含之，且插件非 `experimental` |
| `config.write` | 写 | 同上 |
| `tools.register` | 写 | 同上（改宿主工具注册表，影响后续所有回合） |
| `net.fetch` | 写 | 同上（方法不止 GET，且是数据外发口） |
| `model.invoke` | 写 | 同上（数据出圈＋烧额度） |

`net.fetch` 与 `model.invoke` 严格说不一定改本地文件，但都属**数据出圈、效果落在别处**，门槛按写类走——安全优先的保守取舍，不是分类错误。

**五、请求名 → 能力名**（映射不到的**一律拒**，不猜、不兜到相近名字）：`config.get→config.read`、`config.set→config.write`、`fs.read→fs.read`、`fs.write→fs.write`、`model.invoke→model.invoke`、`net.fetch→net.fetch`、`tools.register→tools.register`、`ui.render→ui.render`。

**六、默认口径三条，缺省即最严。**
1. `PLUGIN_BRIDGE_DEFAULT_ENABLED = false`：不传 `bridge` 配置就是**总开关关着**——iframe 照常渲染（关的是桥，不是渲染），任何 `plobi:request` 都回 `bridge_disabled`。可以先让插件界面跑起来观察（点按钮、看布局），但不授权任何一项能力。
2. 只读类不看 manifest；写类必须在 `permissions` 里显式声明——`optional_permissions` 里写的不算，还要 `grantedOptional` 点头过。
3. `experimental` 插件只能拿只读，写类无论声明与否都回 `experimental_plugin`。
- 现状：宿主真实渲染路径（`views.ts` 的 `plugin:` 渲染器）**没有**给 `PluginFrame` 传 `bridge`，所以线上就是"关着"这一态；要开得由调用点按插件传 `{ enabled, permissions, experimental }`。

**七、生命周期**（`ready` 超时沿用 `PLUGIN_READY_TIMEOUT_MS = 10000`，数值与 P1 一致，本次不动）：
- 挂上起 10 秒还没 `load` ⇒ 记一次失败；`onError` 同样记一次。
- 退避重挂：**第 1 次等 1s、第 2 次等 3s**（`PLUGIN_READY_RETRY_DELAYS_MS`），共 **3 次尝试**（首次＋2 次重试）。用指数退避而不是固定间隔：真失败（文件根本不在）时重试再快也没用，别拿重试去撞同一个死结。
- 退避窗口内界面按"还在载入"呈现，不闪一下错误文案再自己好。
- 用尽 ⇒ 降级态：标题 + `retryExhaustedBody`（"试了 3 次仍未打开…"）+ 一个**手动重新载入**按钮（`retry`），不再自动重挂。手动重载会清零失败计数并**换 `iframe key` 真重来**——同 `src` 原地重挂会走 Chromium 缓存，等于没重试。

**八、常驻上限：2 枚 iframe**（`MAX_RESIDENT_PLUGIN_FRAMES = 2`，超出按最久未使用卸载）。理由（同样写在 `plugin-lifecycle.ts` 注释里）：宿主右栏只有 `l1` / `l2` 两条栏，一屏同时**看得见**的插件页签最多各一枚 ⇒ 2 枚正好装下正常态、不会误杀正在看的那枚；第 3 枚只出现在切换交叠的瞬间，逐出它不伤任何正在看的界面；每枚插件界面都是独立渲染进程（跨源 iframe），常驻 2 枚＝最坏两份额外进程内存，再往上代价线性、收益只是"切回来快一点"，而 `plobi-plugin://` 读本地协议是毫秒级，不值。被逐出的那枚不会白屏：显示 `suspendedBody`（"同时常驻的插件界面有上限…"）＋按钮，点一下重新认领名额。

**九、本轮验证。**
- `tsc -p . --noEmit`、`tsc -p tsconfig.electron.json --noEmit`：均 exit 0，零诊断。
- eslint 本次改动的 11 个文件（两个口径文件＋组件＋三个测试＋四语 catalog＋`types.ts`）：rc=0，0 error 0 warning。
- vitest：`plugin-bridge.test.ts` 20、`plugin-lifecycle.test.ts` 14、`plugin-frame.test.tsx` 18、`copy-register.test.ts` 8，四个文件 **60 / 60 通过**（新增文案 `retryExhaustedBody`、`suspendedBody` 四语齐全）。
- pytest：`tests/plobi_cli/test_plugin_capabilities.py` **11 passed**，含新增 `test_the_desktop_bridge_mirrors_the_closed_set`——钉死"前端闭集镜像＝后端闭集、只读∪写＝闭集且不相交"，谁以后往 `plugin-bridge.ts` 里多加一个名字，这条就红。

**十、仍未闭合（别当已解决）。**
1. ~~**permissions 还没从后端接到前端**~~：**2026-12-05 已闭合**，见第十一条（manifest → hub → 根部 Provider → `PluginFrame` → 判定整条接通，`views.ts` 的渲染器一个字没改，`bridge` 入参已删除，授权只有一个来源）。
2. **桥是"名字白名单"，不是权限执行器**：`decidePluginRequest` 只判"能不能放"，动作交给 `onRequest` 的上层；`fs.paths` / `net.hosts` 这类**限额**仍只在后端生效，前端不二次复核——上层若自己去读文件，桥拦不住。
3. **回话只能 `postMessage(..., '*')`**：sandbox 无 `allow-same-origin` ⇒ 对面是 opaque origin，写死任何 origin 都投不进去。**别**为了"收窄"去加 `allow-same-origin`——那等于把宿主 origin 交给插件页面，比 `'*'` 危险得多。
4. **`ready` 之后没有看门狗**：10s 超时兜的是"没 `load` 完"；若页面 `load` 成功但从不发 `plobi:ready`，状态停在 `ready`，桥仍逐条判请求——不会卡死，但"插件装死"没人报警。
5. **常驻表是模块级全局**：同一渲染进程内多个工作区共用这 2 个名额，极端情况下 A 工作区正在看的插件界面会被 B 工作区新开的挤掉（显示可点的 `suspended` 块，不是白屏）。
6. **manifest 是用户目录里的可写文件**（源码态 `$PLOBI_HOME/plugins`）：本机任意进程能改 manifest 就能给自己写 `permissions`。桥校验的是"声明过没"，"声明"本身的完整性不在本轮范围。

**十一、授权链路打通（2026-12-05 落地）**：第十条第 1 款那条断链补上了，`bridge` 不再需要调用点硬写。

**完整数据流（五段，每段只认上一段的产物）。**

1. **manifest**：插件自己的 `plugin.yaml` 写 `permissions` / `optional_permissions`。这是**声明**，不是授权——写在这里只说明"我想用"。
2. **hub**：`plobi_cli/web_server.py` 的 `_merged_plugins_hub` 用 `_declared_capabilities()`（:18313）逐行补 `permissions` / `optional_permissions`。该函数遍历 raw 列表、跳过空串、**丢弃不在 `PLUGIN_CAPABILITIES` 闭集里的名字并打日志**（`Plugin %s: unknown %s %r declared in manifest (host knows: %s) — dropped from hub row`），去重保序，且**返回空数组而非 `null`**（前端不必防 undefined）。行写入点在 :18454-18455，与 `experimental` / `key` / `kind` / `icon` / `workspace_tabs` 同段。于是前端拿到的每一行都自带宽严完整的一份"它想用什么"。
3. **Provider**：`plugin-grant-context.tsx` 的 `PluginGrantProvider` 挂在 app 根部（`bootstrap-app.tsx` 里 `SlotRegistryProvider` 内侧包住 `<App />`，**全场只挂一次**）。它用 `usePlobiConfigRecord()` 读配置、`readPluginBridgeSwitch()` 算总开关（键 `plugins.bridge_enabled`，**只有 JSON 里是 `true` 才算开**，`undefined` / `false` / 字符串 `"true"` / `1` 一律关），再 `buildPluginGrantTable(hubRows, { enabled, granted })` **按 `providedBy`（`row.key ?? row.name`）建表**——别名归一化复用 `slot-registry.pluginIdOf`（`:engine/name`、`dir/name`、裸名三套写法都认），先登记的赢。
4. **`PluginFrame`**：`const grant = usePluginBridgeConfig(dir)`，按 `dir` 从根部那张表里取自己那一份。**`bridge` 入参已删除**：它原本让任何调用点传一份 `{ approved: true, enabled: true }` 就能整体绕过两层授权（连配置都不读），生产代码不再有第二条授权来源；单测改成包一层 `PluginGrantProvider` 走真实判定。
5. **判定**：`decidePluginRequest()` 纯函数按序：**总闸 → 该插件是否被批准 → 请求名 → 映射表 → 闭集 → 只读放行 → experimental 拒写类 → `capabilityDeclared`**（前两步是两层授权，见下一节）。被拒时**双写**：`recordPluginBridgeDenial()` 进内存 ring buffer（设置页读），同时 `postMessage([type=plobi:event, ok=false, code, message], '*')` 回插件界面。

**为什么放根部而不是逐个入口传参。** `viewRenderer` 是纯函数（输入视图串，输出组件），要传 `bridge` 就得改签名，而它有两条入口：`views.ts` 的 `plugin:` 渲染器（`PluginFrame, { dir, entry, title: dir }`）与 workspace 页签的 `contents`（高亮插件页签时渲染 `views.ts` 那条）。**逐个传必然漏第三条**（今天还没有，明天会有）。改成"Provider 在树上一次性建好表、`PluginFrame` 自己按 `dir` 取"之后，两条路径**不改一行**就自动接通——新增入口只要还在 `PluginGrantProvider` 底下就自动有授权。这也是 `views.ts:141` 至今仍是三个参数的原因。

**为什么默认关。** 桥接的是跨源 iframe，且它只是**名字白名单**（第十条第 2 款）——放行之后真正的读写由上层执行；manifest 又落在用户目录、是可写文件（第十条第 6 款）。三件事叠起来，默认开等于"任何装进来的插件都能直接调宿主"。默认关的代价只是"用户要自己拨一下"，收益是**新装插件在无人知晓时一次也调不通**，且关着时**一律拒（连只读也拒）**——不是只拦写类，免得"先给个只读用着"变成事实上的默认放行。

**写类放行的口径（P2，三者同时满足，缺一即拒）。** ① manifest 显式声明（必需项在 `permissions`；可选项还须同时在 `optional_permissions` 里且用户在插件卡片上点过头）；② 非 experimental；③ 全局开关打开。只读类只需 ① ＋ ③。

**为什么拒绝记录是 32 条内存环、不落盘。** 拒绝是**爆发式**的：一个 `useEffect` 连发五六个请求，全被拒就是五六条一起进。32 ≈ 6 个插件 × 5 种请求，够看清"是谁、试了什么、被哪条规则拦的"；再大只是同一句话抄更多遍。**不记 payload**（只存请求名），**不写插件界面内容**，**不落盘**——它服务于"我在设置页看一眼为什么这个插件不动"这个当场问题，不是审计日志；要审计得单独设计（且要考虑插件隐私）。

**回话限速（同一个插件 1 秒最多 5 条）。** `allowPluginBridgeReply()`（`plugin-bridge-log.ts`）按插件名记时间窗：`PLUGIN_BRIDGE_REPLY_WINDOW_MS = 1000`、`PLUGIN_BRIDGE_REPLIES_PER_WINDOW = 5`，超出的**不再 `postMessage`**——否则一个坏掉的插件能靠刷屏把 ring buffer 里别人的诊断记录挤干净，也让宿主替它刷消息队列。被吞掉的那条仍会以 `rate_limited` 补进环里并计数，证据不丢；回话里的码恒为模糊码 `request_rejected`，细分原因只留在宿主侧。


**十二、两层授权：总闸 ＋ 按插件粒度（2026-12-05 落地）**

**模型。** 第一层是**总闸**，沿用旧键 `plugins.bridge_enabled`（默认关）：它关着时，**所有插件一律拒，只读也一样，单插件批准也不作数**——总闸优先于任何单插件设置。第二层是**按插件授权**，新键 `plugins.bridge_grants`，一个对象 map，插件规范化键 → `true` / `false`；**缺省一律视为关**，没写等于没批。

```json
{
  "plugins": {
    "bridge_enabled": true,
    "bridge_grants": { "agenda": true, "fs-browser": false }
  }
}
```

**放行口径。** 只读类：总闸开 ＋ 该插件被批准 ＋ manifest 已声明。写类：总闸开 ＋ 该插件被批准 ＋ manifest 显式声明 ＋ 非 experimental（三者/四者缺一即拒）。读 map 时不做宽松解释：**非对象、数组、字符串 `"true"`、值非布尔 `true`** 的项一律按未批准处理（`readPluginBridgeGrants` 只收 `=== true`）。

**为什么总闸必须保留。** 三个理由都不靠"方便"：① 它是**一次性刹车**——插件出问题、怀疑某个陌生插件在探宿主能力时，关掉总闸是唯一不需要逐个确认"我批过哪些"的动作；若只留按插件授权，事故当下的正确操作变成"翻一遍列表把它们一个个关掉"，而列表可能很长、可能加载失败、可能被新装的插件悄悄加长。② 第二层的键来自**插件自己声明的身份**（`providedBy` / `key`），新插件第一次出现在列表里时用户**没有主动批过它**——如果总闸不存在，判定只能落到"单插件未批准 ⇒ 拒"，那么任何一条键解析回归（归一化变了、hub 少给了 `key`）都会让**全部插件同时失效或全部静默放行**，没有中间档。总闸给了这条链一个"与插件列表无关"的独立开关，回归时它会一直把门关着。③ 语义上两层回答的是两个不同问题：总闸答"这台机器允不允许插件碰宿主能力"，按插件答"哪一个插件被允许"——把后者当成前者，等于把"我信任 A"误读成"我信任所有插件"。

**为什么归一化键是正确性前提。** `plugins.bridge_grants` 的键必须是**规范化后的插件键**，取值走 `grantKeyOf()`，它复用 `slot-registry.pluginIdOf()`（不是第二套实现）：`engine/name`、`dir/name`、裸名三套写法归一到同一段短名，并滤掉 `plobi` / `official` 这类来源前缀（所以卡片上的 `plobi-agenda` 与表里的 `agenda` 是同一把钥匙）。若设置页的开关写的是卡片显示名、判定读的是 `providedBy`，一旦两者写法不同（`model-providers/x` 对 `x`），结果就是**开关拨了但判定读不到，而且不报错**——用户在界面上看到"已允许"，插件实际仍被拒；反过来更危险：`true` 写进了某个恰好被别的插件归一化命中的键，等于**批准了没打算批的那个插件**。故键的生成只在 `grantKeyOf` 一处，设置页、Provider、`buildPluginGrantTable` 全都调它；`grantKeyOf` 拿到非字符串返回空串，调用方按"没这颗开关"处理，绝不写空键。

**拒绝码语义（新增一个，不复用）。** 新码 `'plugin_not_approved'`，只表示**第二层没过**（总闸开着、但该插件在 `bridge_grants` 里没被批准或值为非 `true`）。它与既有码的分工：

| 码 | 含义 | 触发顺序 |
|---|---|---|
| `bridge_disabled` | 总闸关着，任何插件都不判 | 第一步 |
| `plugin_not_approved` | 总闸开着，但这个插件没被批准 | 第二步 |
| `unknown_request` | 请求名缺失或映射不到宿主能力 | 第三步起 |
| `unknown_capability` | 映射到了，但不在闭集 | — |
| `experimental_plugin` | 已批准且声明过，但插件是实验性、且请求是写类 | — |
| `capability_not_declared` | 已批准，但 manifest 没声明这个（写类或 optional 未点头） | 最后一步 |

`plugin_not_approved` **排在解析请求名之前**：没被批准的插件不该知道宿主认哪些请求名，回话里也就不会透出"你试的 `fs.write` 是认识的能力名"。

**设置页。** 顶部总闸开关保留，文案改成"这是总闸，默认关闭。关着一律拒，只读也一样，单个插件批过也不行"。每张插件卡片多一颗「允许此插件调用宿主能力」开关（默认关、`testId` 由标签 `名字 · 允许此插件调用宿主能力` 定位）；**实验性插件那颗开关置灰**并注明"即使批准，也不放行写类能力"；总闸关着时各插件开关**仍可正常拨动**，但卡片里显式挂一行"当前总闸关闭，这条授权暂不生效"——不静默禁用，否则用户会以为开关坏了。原有的能力清单与最近被拒记录不动。

**本轮验证。**
- `tsc -p tsconfig.json --noEmit`、`tsc -p tsconfig.electron.json --noEmit`：均 exit 0，零诊断。
- eslint（本轮改动 16 个文件）：rc=0，**0 error 0 warning**；全仓 `src/ electron/` 为 0 error、22 条既有 warning，均不在改动文件内。
- vitest 全仓：**352 个文件 / 3147 例全过**（含新增的第二层用例：总闸关＋已批准仍拒、总闸开＋未批准、总闸开＋已批准只读放行、已批准但写类未声明、实验性已批准仍拒、别名两键一致、grants 脏值按未批准、设置页开关渲染与置灰）。
- pytest：见下条同批结论。

### 4.4 风险与约束

- `PluginFrame` 是 iframe/webview，样式与宿主不共享，页签内界面需自带样式体系，且要处理暗色主题、字体、缩放。
- 能力桥是新增攻击面：**已落地**来源校验（只认本 iframe 的 `event.source`）＋闭集映射＋只读/写分类＋两层授权（总闸默认关、按插件默认关，§4.3.4 第十二条）；`origin` 在 sandbox 下恒为 `null`，不能当判据。未闭合项见 §4.3.4 第十条。
- 性能：每个页签一个 iframe，多页签常驻会吃内存。需明确「打开才实例化、切走可销毁」策略。
- 现有 6 个页签的宿主实现不能在本轮被改动，试点插件默认 disabled，避免影响日常使用。
- 文案门禁与四语同步对本阶段每一处新增文案都适用。

---

**十三、批准绑在内容指纹上（2026-12-06 落地）**

**为什么绑指纹。** 按插件批准只是"我信任这个插件"的一句话，而插件目录是用户目录里的可写文件：批准之后谁改了它的 `plugin.yaml`（加一条 `fs.write`）或换了它的代码，那句"我信任"就变成对**另一份东西**的信任。所以批准记录不再是一个裸 `true`，而是 `{ approved: true, fingerprint: '<sha256>' }`（`plugins.bridge_grants` 的值形状变了，`readGrantEntry` 只认这一种）。

**指纹由后端算、随 hub 行下发。** `_plugin_content_fingerprint()`（`plobi_cli/web_server.py:18378`）对插件目录做内容摘要：跳过 `_FINGERPRINT_SKIP_DIRS` 里的工具链目录（`node_modules` 等，装个依赖不该让人重新授权），超过 `_FINGERPRINT_MAX_FILE_BYTES`（4 MiB）的文件只混名字与大小、不读内容，文件数超 `_FINGERPRINT_MAX_FILES`（4000）后混一个截断标记；结果按 `(mtime_ns, size)` 签名缓存（`_fingerprint_cache`），同一份内容只算一次。⇒ 改代码、改 `plugin.yaml`、加删文件都会换指纹；改编辑器里的空白不会。取不到目录（entrypoint 插件）时后端给空串。

**判定四态（`grantFingerprintState()`，全 fail-closed）。**

| 态 | 条件 | 结果 |
|---|---|---|
| `match` | 记录里的指纹 ＝ hub 行当前指纹（均非空） | 放行（再走总闸与声明那几步） |
| `mismatch` | 批过，但指纹不一致 | 拒，码 `plugin_changed`：**用户当时点头的那一版已经不是这一版了** |
| `legacy` | 批过，但记录里没有指纹（旧版裸 `true`，或有人手改过配置） | 拒，码 `plugin_not_approved`：老记录无从核对，按未批准算 |
| `unknown` | hub 行没给指纹（空串） | 无法批准，卡片上显式说明"宿主拿不到这个插件的内容指纹，暂时不能批准" |

**官方来源也在后端判。** `_is_official_plugin_source()`（`:18468`）只看两个**宿主侧**信号：`source == "bundled"`（随应用一起装的那批），或清单键／名字落在 `plobi.official.*` 命名空间。`source` 是后端按"插件装在哪个目录"给的，manifest 自己写 `plugin.yaml: source:` 改不动它——所以"官方 ⇒ 稳定版 ⇒ 可放行写类"这条不会被插件自报放宽。`experimental` 这一格只允许**加严**：非官方来源一律按 experimental 算，官方声明 `experimental: true` 也不会被放宽。


## 五、关键文件索引

| 用途 | 文件 |
|---|---|
| 插件卡片页 | `apps/desktop/src/app/settings/plugins-settings.tsx` |
| 共用卡片组件 | `apps/desktop/src/app/settings/config-card.tsx` |
| 行/组原语 | `apps/desktop/src/app/settings/primitives.tsx` |
| 设置导航树 | `apps/desktop/src/app/settings/nav-tree.ts` |
| 设置路由分发 | `apps/desktop/src/app/settings/index.tsx` |
| 槽注册表 | `apps/desktop/src/app/shell/slot-registry.ts` |
| 槽上下文 | `apps/desktop/src/app/shell/slot-registry-context.tsx` |
| 插件承载 | `apps/desktop/src/app/shell/plugin-frame.tsx`、`apps/desktop/src/app/views.ts` |
| 能力桥口径 | `apps/desktop/src/app/shell/plugin-bridge.ts` |
| 授权建表与总开关 | `apps/desktop/src/app/shell/plugin-grant.ts` |
| 授权 Provider（根部挂一次） | `apps/desktop/src/app/shell/plugin-grant-context.tsx` |
| 拒绝记录（内存环 32） | `apps/desktop/src/app/shell/plugin-bridge-log.ts` |
| 生命周期策略 | `apps/desktop/src/app/shell/plugin-lifecycle.ts` |
| 打包态插件投放 | `apps/desktop/scripts/collect-plugins.mjs`、`apps/desktop/package.json`（`extraResources`） |
| 插件根解析 | `apps/desktop/electron/plugin-protocol.ts`（`pluginRoots`）、`apps/desktop/electron/main.ts`（接线层传 `packaged`） |
| 状态栏项 | `apps/desktop/src/app/shell/hooks/use-statusbar-items.tsx` |
| hub 接口 | `plobi_cli/web_server.py`（`_merged_plugins_hub`） |
| 插件发现 | `plobi_cli/plugins_cmd.py`（`_discover_all_plugins`） |
| 槽贡献 | `plobi_cli/plugins.py`（`get_plugin_slot_contributions`） |
| 插件清单 | `plugins/*/plugin.yaml`、`plugins/<category>/*/plugin.yaml` |
*（内容由AI生成，仅供参考）*
*（内容由AI生成，仅供参考）*
