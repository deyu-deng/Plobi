---
AIGC:
    Label: "1"
    ContentProducer: 001191440300708461136T1XGW3
    ProduceID: 8eedff1fe7e84c1d5b90a145153aac3c_8248f3aeefe211f1aa8b525400dc9a98
    ReservedCode1: yIxBb+GwglaKf+wJGd5FxX/xb0qJCblFEgOsn+U+OwBoS+BPqm0ljIr3lEQdnbyZDojVlDllZjjRd5t6jKSLa2UsZCD9E/rd8FQmDvpUn93UWE7pMCVrCcTOPE+1sSKhQYC6Cjpy0sCnjro7xfz+WfGj19RkdBsRaqZynbZI+HF9v5lDeWXuBNSC8W4=
    ContentPropagator: 001191440300708461136T1XGW3
    PropagateID: 8eedff1fe7e84c1d5b90a145153aac3c_8248f3aeefe211f1aa8b525400dc9a98
    ReservedCode2: yIxBb+GwglaKf+wJGd5FxX/xb0qJCblFEgOsn+U+OwBoS+BPqm0ljIr3lEQdnbyZDojVlDllZjjRd5t6jKSLa2UsZCD9E/rd8FQmDvpUn93UWE7pMCVrCcTOPE+1sSKhQYC6Cjpy0sCnjro7xfz+WfGj19RkdBsRaqZynbZI+HF9v5lDeWXuBNSC8W4=
---

# Plobi 插件平台：现状、结论与路线

> 本文档用于跨会话保存上下文。代码行号以 2026-12-04 的工作区状态为准。
> 工作区根：`/Users/ciel/Projects/Plobi/Plobi-Desktop/Code`

---

## 一、本轮已完成：插件设置页改造

### 1.1 已安装页：四组平铺卡片

`apps/desktop/src/app/settings/plugins-settings.tsx`

| 位置 | 内容 |
|---|---|
| `:49` | `import { ConfigCard } from './config-card'` |
| `:66` | `PLUGIN_GROUPS = ['builtin','integrations','providers','experimental']` |
| `:76` | `pluginGroupOf(row)`：判定顺序 experimental → `kind==='model-provider'` → `kind==='backend'\|'platform'` → `source==='bundled' && (kind ?? 'standalone')==='standalone'` → 其余归 integrations |
| `:99 / :115` | `groupPlugins` 四桶、`monogramOf`（`plobi-agenda`→`PA`，`deepseek`→`D`，`observability/nemo_relay`→`ON`） |
| `:455–:524` | 单卡渲染：`ConfigCard`，`mode="toggle"`，`checked` 取 `runtime_status==='enabled'`，`onToggle` 走 `toggleEnabled` 乐观更新链路，`onActivate` 展开，`below` 放能力清单与「打开它的设置」 |
| `:544–:596` | 四组按序渲染；模型供应商组默认折叠并在标题显示数量；实验性组 `length > 0` 才渲染 |

分组数量（真实清单）：**内置 10 / 能力与集成 44 / 模型供应商 35 / 实验性 0**。
断言位置：`plugins-settings.test.tsx:149–:176`。

分组依据（数据事实，勿再凭印象）：

- 97 份 `plugin.yaml`，其中 8 个 memory 插件被 `_discover_all_plugins` 排除，hub 实际可列 89 个。
- `kind` 分布：model-provider 35、backend 24、platform 20、显式 standalone 2、缺省 16（按 standalone 处理）。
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
1. **permissions 还没从后端接到前端**：`bridge` 入参得由调用点给，`views.ts` 的渲染器没传；`/api/dashboard/plugins/hub` 的 `permissions` / `optional_permissions` / `experimental` 也还没接进渲染层。于是桥永远"关"着——安全，但写类能力目前只能靠调用点硬写才开得起来。
2. **桥是"名字白名单"，不是权限执行器**：`decidePluginRequest` 只判"能不能放"，动作交给 `onRequest` 的上层；`fs.paths` / `net.hosts` 这类**限额**仍只在后端生效，前端不二次复核——上层若自己去读文件，桥拦不住。
3. **回话只能 `postMessage(..., '*')`**：sandbox 无 `allow-same-origin` ⇒ 对面是 opaque origin，写死任何 origin 都投不进去。**别**为了"收窄"去加 `allow-same-origin`——那等于把宿主 origin 交给插件页面，比 `'*'` 危险得多。
4. **`ready` 之后没有看门狗**：10s 超时兜的是"没 `load` 完"；若页面 `load` 成功但从不发 `plobi:ready`，状态停在 `ready`，桥仍逐条判请求——不会卡死，但"插件装死"没人报警。
5. **常驻表是模块级全局**：同一渲染进程内多个工作区共用这 2 个名额，极端情况下 A 工作区正在看的插件界面会被 B 工作区新开的挤掉（显示可点的 `suspended` 块，不是白屏）。
6. **manifest 是用户目录里的可写文件**（源码态 `$PLOBI_HOME/plugins`）：本机任意进程能改 manifest 就能给自己写 `permissions`。桥校验的是"声明过没"，"声明"本身的完整性不在本轮范围。

### 4.4 风险与约束

- `PluginFrame` 是 iframe/webview，样式与宿主不共享，页签内界面需自带样式体系，且要处理暗色主题、字体、缩放。
- 能力桥是新增攻击面：**已落地**来源校验（只认本 iframe 的 `event.source`）＋闭集映射＋只读/写分类＋总开关默认关（§4.3.4）；`origin` 在 sandbox 下恒为 `null`，不能当判据。未闭合项见 §4.3.4 第十条。
- 性能：每个页签一个 iframe，多页签常驻会吃内存。需明确「打开才实例化、切走可销毁」策略。
- 现有 6 个页签的宿主实现不能在本轮被改动，试点插件默认 disabled，避免影响日常使用。
- 文案门禁与四语同步对本阶段每一处新增文案都适用。

---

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
| 生命周期策略 | `apps/desktop/src/app/shell/plugin-lifecycle.ts` |
| 打包态插件投放 | `apps/desktop/scripts/collect-plugins.mjs`、`apps/desktop/package.json`（`extraResources`） |
| 插件根解析 | `apps/desktop/electron/plugin-protocol.ts`（`pluginRoots`）、`apps/desktop/electron/main.ts`（接线层传 `packaged`） |
| 状态栏项 | `apps/desktop/src/app/shell/hooks/use-statusbar-items.tsx` |
| hub 接口 | `plobi_cli/web_server.py`（`_merged_plugins_hub`） |
| 插件发现 | `plobi_cli/plugins_cmd.py`（`_discover_all_plugins`） |
| 槽贡献 | `plobi_cli/plugins.py`（`get_plugin_slot_contributions`） |
| 插件清单 | `plugins/*/plugin.yaml`、`plugins/<category>/*/plugin.yaml` |
*（内容由AI生成，仅供参考）*
