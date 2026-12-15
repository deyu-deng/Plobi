<!-- 本文件由 Docs/ 脱敏迁移而来，公开版。 -->
# Plugin Surfaces — 插件呈现与设置规范（混合式入口）

> 状态：**规范先行，代码未改**。本文定义"插件怎么被看见、怎么被配置、怎么被管住"。
> 位置体系本身（有哪些槽位、尺寸圆角、scope、通道判据）以 [`shell-slots.md`](./shell-slots.md) 为唯一真源，本文**不重复**、只引用。
> 对标：DeepSeek Harness（DSH，`dsh.fish`）的插件契约风格——清单＋patch 组合、schema 校验、秘密只存引用、`keepMounted` 生命期。

---

## 0. 一句话

插件的呈现面只有**三种**：**栏目内的一格**（走槽位声明）、**一段 schema 表单**（走配置字段）、**一个官方预装插件**（插件管理器自己也不例外）。除此之外，宿主不得为任何插件预留硬编码位置、硬编码视图、硬编码开关。

### 0.1 本文与 `shell-slots.md` 的分工

| 问题 | 谁回答 |
|---|---|
| 宿主到底分配了哪些位置、每格什么形状、多大圆、全局还是 agent | `shell-slots.md` §1–§4 |
| 一格内容怎么声明、插件怎么填、官方预装怎么区分 | `shell-slots.md` §6–§8 |
| **插件从哪个入口被用户看见与开关**（混合式） | 本文 §1 |
| **"加号"到底是什么意思**（空态跳转） | 本文 §2 |
| **插件管理器自己是不是插件**（是） | 本文 §3 |
| **配置型设置与界面型扩展的边界** | 本文 §4 |
| **秘密值怎么存** | 本文 §5 |
| **切走/收合时组件留不留**（生命期字段） | 本文 §6 |
| **今天离这份规范还差什么、按什么次序补** | 本文 §7–§8 |

### 0.2 落地状态标记

本文每条规则标注落地状态，避免"写了当做了"：

| 标记 | 含义 |
|---|---|
| ✅ | 代码已符合本规范 |
| 🟡 | 契约已符合，消费侧/界面侧还没接 |
| ⛔ | 契约与代码都没有，需要新增 |

---

## 1. 混合式入口

用户已拍板：**混合式**。一处管存量，各栏目管增量。

### 1.1 两个入口的分工（唯一分工，不许交叉）

| 入口 | 在哪 | 只回答 | 不许做 |
|---|---|---|---|
| **统一入口**（存量） | 设置 → 扩展 → 插件（现 `plugins` 视图） | 装了哪些、开没开、从哪来、要不要卸 | 不许"往某处加一个"（加是栏目的事，加完回来这里能看见就行） |
| **栏目内入口**（增量） | 每个可插件化栏目自己的"加"位（页签栏、底栏、设置段、卡片右上角） | 往**这一格**加东西 | 不许列全量清单、不许提供卸载、不许改别处的开关 |

判定口诀：**"看看我有什么 / 关掉它 / 删掉它" → 统一入口；"往这里再加一个" → 栏目内。**

### 1.2 统一入口的四个职责（缺一不可）

| 职责 | 必须展示的内容 | 数据来源（今天） |
|---|---|---|
| **存量** | 全部已加载插件：`builtin` 与第三方分组；每条：名字、版本、一句话、它占用了哪些格 | `GET /api/slots`（`plobi_cli/web_server.py:5841`）＋出厂 `DEFAULT_SLOT_DECLARATION` |
| **开关** | 每一格/每一个插件的启用状态；关掉后**那一格真的不在**（不得留灰按钮） | 配置 `slots.removed`（`shell-slots.md` §7.3、`readRemovedSlots`） |
| **来源** | `providedBy`（`builtin` / 第三方）、清单路径、版本；将来：市场包 id、签名状态 | `plugin.yaml` 的 `name` / `version` / `description`；`SlotContent.providedBy` |
| **卸载** | 卸载 = 移除包 + 撤掉它所有声明 + 清理它的配置字段 + 清理它对凭证的引用；二次确认 | 包目录 + `/api/config/schema` 里 `plugins.entries.<key>.*` |

**开关与卸载是两件事，不许合并成一个按钮**：

- 关（可逆）：只把 key 记进 `slots.removed`，包还在盘上，配置字段保留。
- 卸（半可逆）：包移出、`plugins.entries.<key>.*` 一并清、对应 `apiKeyEnv` 引用失效并在统一入口提示"某插件引用了 `DEEPSEEK_API_KEY`，已无插件使用"。

### 1.3 栏目内入口的三条硬约束

1. **只带参跳转，不自己出清单**：栏目内的"加"最终落到 `navigate('/settings?tab=plugins&target=<位置/区域>')`，由统一入口按 `target` 预筛候选。禁止栏目内再实现第二份插件列表（两份清单必然不同步）。
2. **不提供卸载**：卸载是破坏性操作，只在统一入口，且必须二次确认（与 §1.2 一致）。
3. **候选必须来自既有的两处真源**：要么是 schema 的 `options_source: 'registry'` 枚举，要么是槽位声明表已收下的贡献；**不得**由栏目自己手写一份候选名单。

### 1.4 用户路径（照此实现，不许发明第四条）

```
用户想"多一个东西" ──→ 在那个栏目里点"加" ──→ 跳到统一入口 & 预筛该栏目
                                          └─→ 装/开 ──→ 回原栏目，那一格已出现

用户想"少一个东西" ──→ 去设置→扩展→插件 ──→ 关（可逆）
                                          └─→ 卸（二次确认，清配置清引用）
```

### 1.5 现状差距（🔴 已确认，必须在 P2 补上）

`apps/desktop/src/app/settings/plugins-settings.tsx`（163 行）目前**只做了能力枚举**：`getPlobiPluginCapabilities()` 拉 `plugin-capabilities`，每行一枚 `CAPABILITY_ICONS` 图标 + 必需/可选同意。**没有清单、没有开关、没有来源、没有卸载**——四个职责一个未实现。本文 §1.2 即该项的验收规格。

---

## 2. 加号的语义

### 2.1 唯一合法含义：空态下的**导航跳转**

"+"**不是**"新建"，**不是**"打开选择菜单"，**不是**"占位"。它只有一个含义：

> 这一格现在**没有候选项**，点"+"= 去插件市场/统一入口**找**一个（跳转）。

### 2.2 有候选项时不出现加号

**有候选项 ≠ 有已安装项。** 判据是"能不能列出可选集合"：

| 情形 | 界面 | 为什么 |
|---|---|---|
| 候选集合为空（一个可选来源都没有） | 显示"+"，点击＝跳转 | 除了"去市场找"没有别的动作可给 |
| 候选集合非空（含已注册项，哪怕只有 1 个） | **不出现"+"**，直接给下拉/枚举/列表 | 直接选就行，加号是多余一层 |

关键纪律：**候选项由 schema 枚举自动包含已注册项**——插件注册了 provider，那一项就出现在枚举里，不需要用户先"添加"。这正是"加号该消失"的原因。

先例（已实现，可作样板）：`GET /api/config/schema`（`plobi_cli/web_server.py:5903`）把 provider / memory / tts / stt 的选项**每次请求现算**，`options` 旁挂 `options_source: 'registry'`；插件装上/卸下，下拉跟着变（`apps/desktop/src/app/settings/constants.ts:258` 注释同义）。同一份 docstring 也点明：**schema 里静态的 `options` 不可信**（`approvals.mode` 仍在列已退役的 `ask`/`yolo`/`deny`）。

### 2.3 判据（唯一实现，四处共用）

```ts
// 宿主唯一判定函数；四个"+"位（页签栏 / 底栏 / 设置段 / 卡片右上角）都调它
type AddAffordance =
  | { kind: 'none' }                                    // 有候选 ⇒ 不出加号
  | { kind: 'navigate'; to: string }                     // 无候选 ⇒ 跳转

function slotAddAffordance(position: SlotPosition, region: SlotRegion): AddAffordance {
  const candidates = registryCandidatesFor(position, region)  // 见下
  if (candidates.length > 0) return { kind: 'none' }
  return { kind: 'navigate', to: `/settings?tab=plugins&target=${position}/${region}` }
}
```

`registryCandidatesFor` 的合法来源**只有三条**：

1. 槽位声明表里已有、但当前被关掉（`slots.removed`）的格；
2. `contributions` 里声明了该位置、但尚未安装的候选（市场侧提供）；
3. schema 的 `options_source: 'registry'` 枚举（配置型栏目）。

三条都空 ⇒ 才允许出"+"。

### 2.4 反例清单（明确禁止）

| 反例 | 问题 |
|---|---|
| "+"→ 弹菜单但菜单是空的 | 用户点了个寂寞，等价于死按钮（违反 `shell-slots.md` §5"不留死按钮"） |
| "+"→ 新建一个空占位格 | 加号语义务被污染成"新建"，与插件化冲突 |
| 候选里塞"敬请期待"禁用项凑数 | 让 `candidates.length > 0` 恒真 ⇒ 加号永远不出现，空态无法自救 |
| 栏目内"+"自己弹全量插件清单 | 与 §1.3 第 1 条冲突（第二份清单） |
| 在有候选的情况下仍显示"+" | 违反 §2.2 |

### 2.5 现状

| 位置 | 今天有没有"+" | 落地状态 |
|---|---|---|
| `workspace/tabs` 页签栏 | 无（页签全由声明派生，无加位） | ✅ 符合（无候选时不出现多余入口；待 P0 后按 §2.3 补） |
| `sidebar/bottom-nav` 底栏 | 无 | 🟡 待 P2 |
| `settings/sections` 设置段 | 无 | 🟡 待 P1 |
| `chat-card/top-right` 卡片右上角 | 无 | 🟡 待 P3 |

---

## 3. 插件管理界面本身是一个官方预装插件

**规则：插件管理器不是一个特殊的宿主页面，它是 `DEFAULT_SLOT_DECLARATION` 里的一格，`providedBy: 'builtin'`。** 宿主不得为它写专用分支。

### 3.1 它的声明（目标形态）

```ts
// 落点：settings/extensions/plugins（chapter 归属见 §7.3 新增字段 chapter/order）
{
  id: 'plugins',
  position: 'settings',
  region: 'sections',
  kind: 'section',
  scope: 'global',
  order: 900,                        // 排在 schema 段之后、about 之前
  shape: { icon: true, label: true },
  props: { view: 'plugins', chapter: 'extensions', surface: 'plugin-manager' },
  default: {
    id: 'plugins',
    icon: 'extensions',
    labelKey: 'settings.plugins',
    view: 'plugins',
    lifetime: 'remount',
    providedBy: 'builtin'
  }
}
```

### 3.2 "同一套契约"的三条推论（必须全部成立，否则不算插件化）

| 推论 | 含义 | 现状 |
|---|---|---|
| **可被覆盖** | 第三方插件对 `settings/extensions/plugins` 提交 `contribution` ⇒ 插件管理器那一页换成插件提供的（`shell-slots.md` §7.1 规则 A：插件位＝插件说话）。宿主的 `PluginsSettings` 只是**出厂默认实现** | ⛔ 当前是 `HOST_SETTINGS_VIEWS` 里的硬编码字符串 + if-chain 分支 |
| **可声明来源** | 它在统一入口自己的清单里也出现，`providedBy: 'builtin'`，可关 | ⛔ 未出现在任何清单 |
| **尺寸圆角归宿主** | 它自己的按钮尺寸不许写死（`sidebar-strip.tsx:59` 的 `rounded-md` 是反面例） | 🟡 `shell-slots.md` §3 已给令牌，未消费 |

### 3.3 自举风险与三条逃生口（这是本节最重要的部分）

一旦插件管理器是插件，就会出现"把它关掉之后再也打不开"的死锁。必须同时保留三条**与 UI 无关**的恢复路径：

1. **命令面板入口**：`jumpTargetsFor` 里恒有一条"插件管理"（走 `command-center/sections`，与 `settings` 那一格**不同槽**，所以关掉设置里那一格不影响它）；
2. **URL 直达**：`?tab=config:plugins`（今天的 `SettingsView` 已含 `config:${string}` 模板，`apps/desktop/src/app/settings/types.ts:7-19`，天然支持）；
3. **配置文件手改**：`slots.removed` 里删掉那一条 key，重启即恢复。

**唯一允许的宿主硬编码**：上述三条恢复路径的**引导逻辑本身**（读配置、生成命令项）。除此之外，插件管理器的任何一项内容都不许写进宿主类型联合。

---

## 4. 配置型设置 vs 界面型扩展

### 4.1 边界表（先看这张表再动手）

| 维度 | **配置型**（setting） | **界面型**（surface） |
|---|---|---|
| 用户动作 | 改一个值、存起来 | 看/操作一块界面 |
| 数据形态 | 标量/枚举/布尔/引用（可序列化） | 任意 React 渲染 |
| 谁画 | **宿主**（通用表单 `ConfigSettings`） | **插件**（`render.name` 登记名） |
| 落点 | `settings/sections`（一段 = 一组字段） | `workspace/tabs`、`overlay/*`、`sidebar/middle`、`chat-card/top-right`、`composer/controls` |
| 插件交付物 | **只交 schema 字段**，零组件 | 交一个渲染者的登记名 |
| 通道 | `navigate`（宿主按 `view` 渲染） | `render`（`shell-slots.md` §5） |
| 禁止 | 插件自带设置组件 | 用 `render` 承载可写配置项 |

### 4.2 配置型：schema 驱动，插件不得自带设置组件

**为什么不能自带组件**（这不是洁癖，是三个具体事故）：

1. **校验会分叉**：插件自带组件 = 插件自己校验；schema 是宿主唯一能统一校验的地方。两套校验必然出现"界面说存了、后端拒了"。
2. **真源会分叉**：字段键必须是 `plugins.entries.<plugin_key>.<field>`，这样"用户改的值"与"插件读配置的那一处"是同一处（`plobi_cli/plugins.py:2979-3010` 现状正是这个键位）。自带组件容易自己另存一份。
3. **秘密会漏**：自带组件最容易被写成 `type="text"` 明文存 key（见 §5）。

**插件要交付的东西**（字段声明，已有实现）：

| 字段 | 谁给 | 现状 |
|---|---|---|
| `type` | 插件（`string`/`number`/`boolean`/`select`） | ✅ `plugins.py:2979-3010` |
| `label` / `description` | 插件 | ✅ |
| `options`（→ 自动升 `select`） | 插件 | ✅ |
| `category = plugins.<key>` | 宿主按 key 生成 | ✅ |
| **`chapter`（落哪一章）** | 插件 | ⛔ 缺（见 §7.2、§7.3） |
| **`order`（章内插哪）** | 插件 | ⛔ 缺 |
| **`secretRef`（是否只存引用）** | 插件 | ⛔ 缺（见 §5） |

### 4.3 界面型：走 `render` 通道

判据沿用 `shell-slots.md` §5 的 `slotChannelOf`：有 `render.name` ⇒ `render`；有 `route`/`view` ⇒ `navigate`；都没有 ⇒ 不渲染（跳过，不留死按钮）。

`render.name` 是**名字不是函数**，理由已在 `shell-slots.md` §5 写明（声明要能序列化、跨进程、沙箱前不跑插件代码）。本文追加一条：

> **`render` 通道的登记表按插件隔离**：`render.name` 全局唯一前缀 `<plugin_key>.<name>`，卸载时按前缀整体撤销；不得出现两个插件抢同一个名字（后注册者失败并报错，不静默覆盖）。

### 4.4 判定流程（遇到"我这算配置还是界面"照此走）

```
插件要提供的东西里，有没有"用户改完要存下来、宿主别处要读"的值？
├─ 有 ──→ 配置型：只声明 schema 字段（+ chapter/order）。界面由宿主 ConfigSettings 渲染。禁止自带组件。
│          └─ 里面若有秘密值 ──→ 走 §5：字段只存引用，值进凭证通道。
└─ 没有 ──→ 界面型：走 render 通道（workspace/tabs、overlay/*、侧栏面板…）。
```

### 4.5 五个容易踩界的例子（判定已给定，照抄）

| 例子 | 判定 | 依据 |
|---|---|---|
| 插件要加"我的插件设置"页（几个开关 + 一个 token） | **配置型** | 有可写值；token 走 §5 |
| 插件要加"任务看板"面板 | **界面型** | 纯呈现 + 交互，无可序列化配置 |
| 插件想在设置里显示"运行状态只读图表" | **界面型**，但落点是 `settings/sections` + `render` | 无任何**可写**字段；若图表旁带一个"重启插件"按钮 → 那个按钮是**动作**，允许（动作不是配置），但不得夹带可写配置 |
| 插件想自定义密码输入框（带"测试连接"） | **禁止** | 秘密值必须走 schema + 凭证通道；"测试连接"做成独立的**动作**入口，不在设置表单里自绘 |
| 插件想改自己那一格的按钮尺寸/圆角 | **禁止** | 尺寸圆角归宿主（`shell-slots.md` §3），插件只能选 `size`/`radius` 档位 |

---

## 5. 秘密值：配置里只存引用

### 5.1 规则（三句）

1. **配置文件里永远不出现秘密明文**；配置字段只能存"去哪儿取值"的引用（典型：环境变量名 `apiKeyEnv: DEEPSEEK_API_KEY`）。
2. **运行时经凭证通道解析**；插件拿到的是"当前可用的值"，不是"配置里那个字符串"。
3. **UI 不回显、日志不打印、导出不携带**；设置屏只显示引用名 + 是否已就绪。

对标 DSH 原文（其插件文档）：配置里不要放秘密值，只携带引用（`apiKeyEnv`），插件在需要时通过 `ctx.credentials` 解析真值。

### 5.2 形状约定

```ts
// 配置字段（schema 侧）
{
  key: 'plugins.entries.demo.apiKeyEnv',
  type: 'string',          // 存的是"变量名"，不是 key 本身
  secretRef: true,         // 宿主据此加"测试连通""去凭证池"等动作，且禁止回显
  label: 'API Key（环境变量名）'
}
```

| 约定 | 值 |
|---|---|
| 字段名后缀 | `Env`（存环境变量名）或 `CredentialRef`（存凭证池条目 id） |
| 校验 | 只校验"是个合法引用名"，**不校验它长得像不像 key**（`sk-` 前缀之类一律不管） |
| 已就绪判定 | 引用指向的凭证在凭证通道里存在 ⇒ 显示"已就绪"，否则显示"未配置（点击去配置）" |
| 缺失时行为 | 插件加载**失败并报可操作错误**，不得静默用空值跑（同 DSH："用明确的错误拒绝无效值，不要用静默默认值把问题盖过去"） |

### 5.3 凭证通道（宿主侧已有，直接复用）

| 能力 | 接口/位置 | 状态 |
|---|---|---|
| 凭证池 CRUD | `GET/POST /api/credentials/pool`、`DELETE /api/credentials/pool/{provider}/{index}`（`plobi_cli/web_server.py:12744`、`:12771`、`:12805`） | ✅ |
| 环境变量面板 | `apps/desktop/src/app/settings/env-credentials.tsx`、`keys-settings.tsx` | ✅ |
| 引用式声明先例 | `plobi_cli/auth.py` 的 `api_key_env_vars`（只存变量名，不存值） | ✅ 可作范式 |

### 5.4 插件侧调用约定

- 插件读配置得到 `apiKeyEnv = 'DEEPSEEK_API_KEY'`；
- 需要真值时经**凭证通道**解析（对应 DSH 的 `ctx.credentials`），拿不到就报 `CREDENTIAL_REQUIRED` 并让宿主弹出输入（DSH 的 `CREDENTIAL_REQUIRED` 交互即此形态）；
- 解析结果**只在内存里活一次调用**，不得写回配置、不得进日志、不得进事件总线。

### 5.5 反例（出现即视为规范违背）

| 反例 | 后果 |
|---|---|
| `apiKey: 'sk-xxxx'` 直接进配置 | 配置随备份/导出/同步泄露 |
| 设置屏把 secret 值以明文 prefill | 截图即泄露 |
| 插件自带密码框并 `localStorage` 存 | 双重违规（§4.2 + §5.1） |
| 错误信息里带 key 前 8 位"方便排查" | 泄露 |
| 校验失败就退回空字符串继续跑 | 用户以为配好了，实际全链路 401 |

---

## 6. 槽位契约补充：生命期字段

### 6.1 为什么现在必须补

`shell-slots.md` §6 的 `SlotContent` 有 `size/radius/width/render/channel/scope/providedBy`，**唯独没有"切走以后留不留"**。这个缺口在页签与面板上立刻出事：编辑器草稿、终端会话、远程监控面板、滚动位置，切一次页签全没了。

### 6.2 字段定义

```ts
type SlotLifetime = 'persist' | 'remount'

// SlotContent 追加（可选，老声明零改写）
lifetime?: SlotLifetime

// SlotDeclaration 追加（该挂载点的默认策略）
lifetime?: SlotLifetime
```

| 值 | 语义 | 实现要求 |
|---|---|---|
| `persist` | 切走/收合**不卸载**，保留 DOM 与内部状态（滚动、草稿、连接） | 用 `hidden` / `data-active` 切换可见性；**禁止** `{active && <X/>}` 条件渲染 |
| `remount` | 切走即卸载，回来重建（每次都是新实例） | 卸载必须释放订阅/定时器/连接；重建必须能从声明 + 配置完整恢复 |

解析优先级（与 `frame`/`scope` 同构）：

```
content.lifetime  >  declaration.lifetime  >  位置/家族默认（下表）
```

出口要求：所有 `*Def` / `*Item` 形状的出口（`workspaceTabDefsFor`、`sidebarMiddleItems`、`sectionsFor`、`composerControlsFor`、`chatCardFaceDefsFor`、`jumpTargetsFor`）**必须带 `lifetime`**，与今天已带的 `frame`/`channel` 一致——渲染侧不许自己判断。

### 6.3 默认值矩阵（按位置，逐格给死）

| 位置 / 区域 | 家族 | 默认 `lifetime` | 理由 |
|---|---|---|---|
| `sidebar/top` | entry-row | `remount` | 纯跳转按钮，无状态 |
| `sidebar/middle`（含 `middle-global` / `middle-agent`） | panel | **`persist`** | 面板常驻（Agent 列表/外包列表连续滚动位置） |
| `sidebar/bottom-nav` | entry-row | `remount` | 纯按钮 |
| `sidebar/bottom` | status-item | **`persist`** | 状态项靠订阅，重连代价高且会闪 |
| `chat-card/top-right` | entry-row | `remount` | 切卡面就是换内容 |
| `workspace/tabs` | entry-row | **`persist`** | 编辑器草稿、终端会话、文件树展开态 |
| `settings/sections` | section | `remount` | 每次重读 schema（否则插件装卸后表单不更新）；**例外**：声明可显式写 `persist` 的表单，必须自带脏检查与"未保存"提示 |
| `command-center/sections` | section | `remount` | 每次打开重算候选 |
| `composer/controls` | entry-row | **`persist`** | 输入区控件不许在打字时闪断 |
| `overlay/center` / `overlay/side` | 任意 | **`persist`** | 弹层内切页签不丢内容（DSH 同款行为） |
| `overlay/toast` | 任意 | `remount` | 一次性提示 |

### 6.4 与 DSH 的对齐（可核对的三个事实）

DSH 的槽位注册带 `keepMounted`，其工作站文档写明：

1. `sidebarRightTabs.register({ ..., keepMounted: true })`——"保证收合右栏、切会话时不销毁已打开文档"；
2. "文件/监控是两个各自保持挂载的面板，切换只改 `data-active`，不卸载组件"；
3. "所有注册都在 `ctx.effect` 内，热重载/卸载会释放"。

对应到本文：`keepMounted: true` ≡ `lifetime: 'persist'`；第 3 条 ≡ `remount`/`persist` 都必须在卸载时释放资源，且**插件卸载必须走声明注销**，不能靠"组件再也渲染不到"来间接释放。

### 6.5 约束与护栏（防 `persist` 被滥用）

1. **上限**：同一时刻 `persist` 的 `workspace/tabs` 实例数上限 = 声明表里 `workspace/tabs` 的条目总数（不得动态无限增长）；超出时按 LRU 降级为 `remount`。
2. **`persist` 不许跨会话**：切 Agent（`scope: 'agent'` 的格）时，`persist` 语义只保证**同一 Agent 内**保留；跨 Agent 一律重挂（否则 A 的草稿会出现在 B）。
3. **隐藏不等于失活**：`persist` 的面板必须能接收"已隐藏"信号以暂停轮询（`data-active=false` 时降频/暂停），否则 10 个持久面板会把后端打满。
4. **验收线**：`default` 那 43 条声明**一个字都不改**也必须拿到正确 `lifetime`（全靠 §6.3 矩阵），与 `shell-slots.md` §10 的兼容纪律一致。

### 6.6 与 `shell-slots.md` 的关系

本节是**新增字段**，需在下一刻同步进 `shell-slots.md` §6.1 / §6.3 与 §3.4 的出口清单（同一次提交，见 §9 变更程序）。本文先行定义、代码尚未落地。

---

## 7. 与 Plobi 现状的差距对照

三处差距 + 一处附带。证据均给 `路径:行号`，全部为当前磁盘真实状态。

### 7.1 差距一：11 个硬编码宿主视图（设置屏）

**证据**：`apps/desktop/src/app/settings/index.tsx:42-54`

```ts
const HOST_SETTINGS_VIEWS: readonly SettingsViewId[] = [
  'providers','gateway','network','keys','notifications','sessions',
  'offload','sources','capabilities','plugins','about'
]
```

配套硬编码三处：

| 点 | 位置 | 问题 |
|---|---|---|
| 视图清单 | `index.tsx:42-54` | 11 项写死；新增视图必须改源码 |
| 视图拼装 | `index.tsx:98-102`（`[...sections.map(s => 'config:'+s.id), ...HOST_SETTINGS_VIEWS]`） | schema 段与宿主视图两套来源并列，**没有统一归属** |
| 渲染映射 | `index.tsx:277-317` 的 if-chain | 视图 → 组件一对一写死，插件无法提供组件 |

类型侧：`types.ts:7-19` 的 `SettingsView` 已是"11 个字面量 + `config:${string}`"。**这一点要纠正一个常见误判**：模板串已让 `config:*` 可扩展，所以真正卡住插件的是**导航层（§7.3）与渲染层（if-chain）**，而不是类型本身。补 `chapter` 后类型只需从"字面量联合"收成"`string`"，改动很小。

逐项归属（按 §4 判定，这是改造的施工图）：

| # | 视图 | 今天怎么画 | 应归属 | 落地状态 |
|---|---|---|---|---|
| 1 | `providers` | `ProvidersSettings`（内部再按 `pview:accounts/keys/desktop` 切） | 界面型 · 官方预装 | ⛔ 待声明化 |
| 2 | `gateway` | 硬编码组件（`index.tsx:281-284`） | 界面型 · 官方预装 | ⛔ |
| 3 | `network` | 硬编码组件（同上） | 界面型 · 官方预装 | ⛔ |
| 4 | `keys` | `KeysSettings` | 界面型 · 官方预装（凭证面板） | ⛔ |
| 5 | `notifications` | `NotificationsSettings` | 界面型 · 官方预装 | ⛔ |
| 6 | `sessions` | `SessionsSettings` | 界面型 · 官方预装 | ⛔ |
| 7 | `offload` | `OffloadSettings` | 界面型 · 官方预装 | ⛔ |
| 8 | `sources` | `SourcesSettings` | 界面型 · 官方预装 | ⛔ |
| 9 | `capabilities` | `SkillsView`（embedded） | 界面型 · 官方预装（与插件管理器合并到"扩展"章） | ⛔ |
| 10 | `plugins` | `PluginsSettings` | **官方预装插件本体**（§3） | ⛔ |
| 11 | `about` | `AboutSettings` | 界面型 · 官方预装 | ⛔ |

### 7.2 差距二：插件的 schema 归属缺失

**事实**：字段层**已经插件化**——插件在清单里声明配置字段，后端并进 schema（`plobi_cli/plugins.py:2979-3010`，键位 `plugins.entries.<plugin_key>.<field>`，返回 `type`/`label`/`description`/`category`/`options`）；`GET /api/config/schema` 每次请求现算（`web_server.py:5903`；`constants.ts:258` 注释"插件装上／卸下都跟着变"）。

**缺的东西**：

| 缺 | 后果 |
|---|---|
| 声明里**没有 `chapter`**（落哪一章） | 插件字段只能靠 `category: plugins.<key>` 悬浮，无法进入十章的某章 |
| 声明里**没有 `order`**（章内插入位） | 即使有章也无处安放，只能排最后或被丢弃 |
| 段级**没有图标/标题的插件来源** | `use-settings-sections.ts:43` 只能 `SECTION_ICONS[section.id] ?? SlidersHorizontal`（通用图标兜底） |
| 段级**没有 `view` 之外的渲染者** | 配置段只能纯表单；要放只读图表就得抢宿主视图 |

一句话：**字段有归属（category），段没有归属（chapter/order），段没有身份（icon/label）**——所以"插件配置分散落在设置里、但导航上看不见它们"（见 §7.3）。

### 7.3 差距三：导航树硬编码十章

**证据**：`apps/desktop/src/app/settings/nav-tree.ts`

| 点 | 行号 | 问题 |
|---|---|---|
| `CHAPTERS`（十章） | `83-193` | 章与格全部手写：appearance / notifications / conversation / providers / memory / dispatch / extensions / voice / data / advanced + footer `about` |
| `buildSettingsNav` | `316-336` | **只遍历 `CHAPTERS`**，对每格只做 `ctx.hasSection()` 过滤（`:325` `return sectionId ? ctx.hasSection(sectionId) : true`）——**从不为"不在十章里的新段"造节点** |
| `SETTINGS_CHAPTER_IDS` | `367` | 章 id 硬编码导出，其他代码据此判合法章 |

**致命后果（P1 唯一阻断点）**：插件新增的设置段，`sections` 里**有**（段已派生 ✅），导航树里**没有**（⛔）——用户只能在地址栏敲 `?tab=config:<id>` 才看得见。这不是"看不见"，是"功能存在但不可达"。

**缺的两个字段**（与 §7.2 同源）：

```ts
// 段声明追加
chapter?: string     // 落到 ten 章中的某一章（不在十章内 ⇒ 宿主自动建"其他"章，不许丢弃）
order?: number       // 章内插入位（默认 1000，排在内置格之后）
```

配套规则：`buildSettingsNav` 改为"**先按章内顺序栅格化内置格，再把未列段按 `order` 补入所属章；章不存在则新建`其他`章**"，并把 `hasSection` 的角色从"过滤"降为"存在性校验"（不存在的段跳过并记日志，不静默）。

### 7.4 附带差距：插件管理器四个职责全空

见 §1.5。`plugins-settings.tsx` 现有能力枚举（必需/可选同意、`CAPABILITY_ICONS`、撤销即收回），**没有**清单/开关/来源/卸载。这直接违反 §1.2。

补充事实：同一文件的"允许/拒绝"由宿主硬编码的 `grantPlobiPluginCapability()` 执行——能力授权本身**不算插件化对象**（它是权限，不是呈现面），本文不要求它插件化，只要求它在统一入口里被**展示**。

### 7.5 其余对不上的地方（一并登记，避免下一轮重复发现）

| 项 | 证据 | 违反本文哪条 |
|---|---|---|
| 设置段图标只能宿主兜底 | `use-settings-sections.ts:16-19`、`:43` | §7.2 |
| ~~`sidebar/bottom` 3 条 status-item 声明无消费点（死数据）~~ **此结论已于 12-03 被推翻** | 现行：`shell/rail-footer.ts` 从**当前注册表**取 `slotsFor('sidebar','bottom')`（`slots.removed` 与插件贡献生效），`statusbar-controls.tsx` 消费声明的 `icon` / `labelKey` / `props.opens`；宿主钉死三件 `HOST_PINNED_RAIL_IDS` | 已满足 §1.2"存量"；**残留**：状态项内容仍由 `use-statusbar-items.tsx` 依状态栏管道组装，插件声明的 `props.pipeline` 尚无提供方 |
| 「返回指挥」无任何声明 | `sidebar-strip.tsx:495-500` | §3"宿主不得硬编码"（同一条纪律的错误示范） |
| 插件页签自带渲染待接 | `desktop-controller.tsx:509-520`（`viewRenderer(view)` 只认宿主 view id） | §4.3 `render` 通道 |
| 内置 6 页签内容仍是字面量 | `desktop-controller.tsx:2211-2226` / `:2252-2266` | §3（同一条纪律） |

---

## 8. 改造次序（按此推进，不许并行抢跑）

排序原则：**契约先行**（否则三处各造一套）→ **唯一功能阻断点先修**（导航）→ **只读展示先放开**（风险最低）→ **破坏性动作最后**（卸载）。

| 阶段 | 内容 | 依赖 | 验收判据 | 风险 |
|---|---|---|---|---|
| **P0 契约** | ①`SlotContent` / `SlotDeclaration` 增 `lifetime`（§6）；②设置段声明增 `chapter` / `order`（§7.2）；③段声明增 `icon`/`label` 由插件提供，`SECTION_ICONS` 降为兜底；④`render.name` 加 `<plugin_key>.` 前缀隔离（§4.3）；⑤本文 §6 反向同步进 `shell-slots.md` | 无 | 出厂 43 条声明**零改写**下 `tsc` 零诊断；`resolveLifetime()` 单测覆盖矩阵 11 行；`shell-slots.md` §6 已同步 | 低（纯加可选字段） |
| **P1 设置导航（阻断点）** | `buildSettingsNav` 改为"章内核定 + 未列段按 `order` 补入 + 缺章建`其他`"；`hasSection` 由过滤降为校验；`SettingsView` 收敛为 `string` | P0 ②③ | 装一个声明 `chapter:'extensions'` 的插件 ⇒ **不敲 URL** 导航里直接出现该段；关掉 ⇒ 立即消失 | 中（影响设置页导航结构，需 UI 快照测试） |
| **P2 统一入口四职责** | 存量清单（builtin/第三方分组）＋ 开关（`slots.removed`）＋ 来源（`providedBy`/清单路径/版本）＋ 卸载（二次确认、清 `plugins.entries.<key>.*`、清凭证引用提示） | P1（清单要靠导航可达） | 卸载一个第三方插件 ⇒ 包移除、声明消失、配置字段消失、`apiKeyEnv` 失联有提示；关掉再开 ⇒ 那一格原样回来 | 中高（卸载是破坏性，需二次确认与回滚路径） |
| **P3 界面型放开** | 11 项宿主视图逐条转成声明（§7.1 施工图）；插件管理器本身改为 `providedBy:'builtin'` 的 `settings/sections` 一格；`render` 通道在 `workspace/tabs` / `overlay/*` 接通 | P0、P2 | 同一份页签栏代码，官方预装与第三方走同一遍历；把 `plugins` 那一格覆盖成第三方实现后仍能进设置 | 中（渲染映射拆 if-chain，回归面大） |
| **P4 加号与空态** | 四"+"位接入 `slotAddAffordance`（§2.3）；栏目内入口带 `target` 跳转统一入口（§1.3） | P2（跳转目标必须是真入口） | 候选为空 ⇒ 出"+"且跳转到已预筛的插件页；候选非空 ⇒ "加号"消失，下拉含已注册项 | 低 |
| **P5 生命期接线** | 各消费面按 `lifetime` 切 `data-active` / 条件渲染；`persist` 隐藏时降频 | P0 ① | 编辑器草稿、终端会话、滚动位置在页签切换后**原样保留**；跨 Agent 切换**必须重置** | 中（内存与轮询） |

**不许跳步的三条硬理由**：

1. 不先 P0 就改 P1/P3 ⇒ 每处各加一套"我的扩展字段"（历史病：`HOST_SETTINGS_VIEWS` 与 `constants.ts` 的手抄清单已经走过一次）。
2. 不先 P1 就做 P2 ⇒ 统一入口做完，插件段仍在导航里不可见，用户还是只能敲 URL。
3. 不先 P2 就做 P4 ⇒ "跳转去加"没有落点，加号会变成第二个死按钮。

---

## 9. 变更程序（本文是契约）

1. **改 §4 边界**（什么算配置、什么算界面）⇒ 必须同时改 §4.5 的五个例子，并在提交信息里点明哪一个例子改了判。
2. **改 §6 生命期**（字段名/默认矩阵）⇒ 同一次提交改 `shell-slots.md` §6 与 `resolveLifetime` 单测；默认矩阵的每一行都要有断言。
3. **改 §1/§2 入口语义**（混合式的分工、加号含义）⇒ 这是用户已拍板的决策，属**产品级变更**，必须回到用户确认，不得由实现侧自行调整。
4. **兼容线**：任何时刻，`DEFAULT_SLOT_DECLARATION` 那 43 条声明**一个字都不改**也必须符合本文（`providedBy:'builtin'`、`frame` 归宿主、`lifetime` 按矩阵默认、slotKey 不变）。
5. **禁区**：宿主不得为单个插件新增类型联合分支、不得在 `HOST_SETTINGS_VIEWS` 里加字符串、不得在 `SECTION_ICONS` 里加插件专属图标——这三处出现改动即为回归。

---

## 修订记录

| 日期 | 变更 |
|---|---|
| 2026-12-02 | 首版落盘。固化六条：①混合式入口（统一入口管存量/开关/来源/卸载，栏目内管增量）；②加号＝空态导航跳转，有候选（schema 枚举含已注册项）即不出加号；③插件管理器本身是官方预装插件、走同一槽位与声明契约；④配置型走 schema（插件不得自带设置组件）/ 界面型走 `render`，边界与五个判定例；⑤秘密只存引用（`apiKeyEnv`）经凭证通道解析；⑥新增槽位生命期字段 `lifetime: 'persist' \| 'remount'` 及 11 行默认矩阵。附「与 Plobi 现状的差距对照」：11 个硬编码宿主视图（`settings/index.tsx:42-54`、`:98-102`、`:277-317`）、插件 schema 归属缺 `chapter`/`order`（`plugins.py:2979-3010` 有字段无归属）、导航树十章硬编码（`nav-tree.ts:83-193`、`:316-336`、`:367`），并附插件管理器四职责全空与 P0–P5 改造次序。**本次只写文档，未改任何代码。** |
