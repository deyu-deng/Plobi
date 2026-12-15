<!-- 本文件由 Docs/ 脱敏迁移而来，公开版。 -->
# Shell Slots — 宿主位置体系与插件接入契约

> **状态**：契约（硬）。实现真源＝`apps/desktop/src/app/shell/slot-registry.ts`；本文件与它**必须同步**：改枚举/字段 ⇒ 同一提交里改本文件。
> **上游**：[`ui-master.md`](ui-master.md) §3.6（一个 Shell、一个 ChatSurface、L1/L2 是两套槽位配置）、[`console-ui.md`](console-ui.md) §3.6（三栏槽位冻结）、[`desktop-design-system.md`](desktop-design-system.md)（圆角与 primitive 规则）、`../DECISIONS.md`（内部文档，不公开） #50.2（"清单只有一份真源，界面负责渲染"）。
> **本文档回答四件事**：①宿主到底分配了哪些位置（封闭枚举）；②每个位置里一格能带什么字段（字段契约）；③插件怎么往里填（三种接入方式）；④官方预装与第三方插件怎么区分。

---

## 0. 一句话

**slot ＝ 宿主分配好「位置 ＋ 区域 ＋ 形状 ＋ 尺寸圆角」的一个挂载点；宿主管形状，插件只填内容。**

对外只开放三样东西：

| 开放的 | 归宿主的 |
|---|---|
| 这一格**放什么**（图标、标题、落点、渲染者名字、配置字段） | 这一格**长在哪儿**（位置＋区域，封闭枚举） |
| 这一格**是全局的还是当前 Agent 的**（`scope`） | 这一格**多大、多圆**（`size`/`radius` 档位 → 宿主令牌真值） |
| 这一格**怎么显出来**（`navigate` 或自带渲染的登记名） | 这一格**在那一块排第几**（`order` 由声明与区域决定） |

⚠️ **外壳仍然是三个位置**（侧边栏、一张对话卡片、工作区）。`settings`／`command-center`／`composer`／`overlay` 是**盖在壳上的**那几族（整屏卡、一排控件、弹层），**不是第四套界面**——见 `ui-master.md` §3.6 的硬冻结。

---

## 1. 位置的封闭枚举

位置与区域都是**封闭枚举**，唯一真源是 `SLOT_LAYOUT`（`slot-registry.ts`）：

```ts
export const SLOT_LAYOUT = {
  sidebar: ['top', 'middle', 'middle-global', 'middle-agent', 'bottom-nav', 'bottom'],
  'chat-card': ['top-right'],
  workspace: ['tabs'],
  settings: ['sections'],
  'command-center': ['sections'],
  composer: ['controls'],
  overlay: ['center', 'side', 'toast']
} as const
```

规矩两条：

1. **位置封闭**：`SlotPosition` ＝ 上面那张表的键 ⇒ 插件写错位置名，类型层直接报错；
2. **区域封闭**：某个位置有哪几块区域，就是表里那几项 ⇒ 拼错一个 `region` 不再"静默不渲染"（旧实现里 `region` 是自由 `string`，写错就悄悄消失）。

### 1.1 逐位置说明

| 位置 | 区域 | 家族（`kind`） | 说明 | 默认作用域 |
|---|---|---|---|---|
| `sidebar` | `top` | `entry-row` / `action` | 顶上那排导航格子（图标＋文字，钉在顶上不滚动）；`new-agent` 那一枚是独立的 `action` | `global` |
| `sidebar` | `middle` | `panel` | 中间那一大块：名单 ↔ 外包 两页来回切（会滚动） | `global` |
| `sidebar` | `middle-global` | 任意 | 中段**全局分区**（`middle` 之上那一截）——capability / knowledge 这一类**同形态全局项**落这里 | `global` |
| `sidebar` | `middle-agent` | 任意 | 中段**当前 Agent 分区**（`middle` 之下那一截） | `agent` |
| `sidebar` | `bottom-nav` | `entry-row` | 展开态底栏那一排按钮（**与顶区同形状、作用域是当前这个 Agent**） | `agent` |
| `sidebar` | `bottom` | `status-item` | 最下面那排状态栏小图标（内容来自状态栏管道，不是导航） | `agent`（见 §4 注） |
| `chat-card` | `top-right` | `entry-row` | 对话卡顶栏右上角那几枚（卡片自带的面 ＋ 插件挂的按钮） | `global` |
| `workspace` | `tabs` | `entry-row` | 工作区页签条（每个页签就是一枚插件） | `global` |
| `settings` | `sections` | `section` | 设置屏的分区（一段＝一组配置字段） | `global` |
| `command-center` | `sections` | `section` | 命令中心的分区（一段＝一块屏） | `global` |
| `composer` | `controls` | `entry-row` | 输入框右下角那一排（一格＝一个控件位） | `global` |
| `overlay` | `center` / `side` / `toast` | 任意 | 盖在外壳上的弹层（**尺寸与圆角归宿主**，插件只填内容） | `global` |

### 1.2 slot 的身份 ＝ `位置/区域/短名`

```ts
slotKey('workspace', 'tabs', 'agenda')  // => 'workspace/tabs/agenda'
```

**同一短名可以在不同区域各出现一次**（`agenda`：工作区那个页签 ＋ 左栏那枚），所以身份必须是三元组而不是短名本身——用户关掉一处**不许**把另一处一起带走（见 §7.3）。

### 1.3 已分配但尚无出厂项的预留位置

`sidebar/middle-global`、`sidebar/middle-agent`、`overlay/*` 三块**契约已就位、出厂声明为空**（屏上暂时不长东西）。插件可以往里填，但**渲染侧接线状态见 §8**——没接线的位置填了也不会显形，这属于已知缺口，不属契约变更。

---

## 2. 形状家族（`SlotKind`）

```ts
type SlotKind = 'action' | 'entry-row' | 'panel' | 'status-item' | 'section'
```

| 家族 | 长什么样 | 谁管什么 |
|---|---|---|
| `entry-row` | 一排格子（侧栏顶区、底栏按钮排、卡片右上角、工作区页签） | 宿主给尺寸/圆角/间距，插件给图标＋标题＋落点 |
| `action` | **一枚独立的行动按钮**（整行、透明底＋内描边），不是导航行里的一格 | 同上，但用不同组件渲染 |
| `panel` | 一整块面板（侧栏中间那一块） | 宿主给外框，插件给内容 |
| `status-item` | 状态栏那一件：小图标、无文字标签、**内容来自状态栏管道** | 状态由宿主管道提供；点开整屏（`props.opens: 'overlay'`）或一小张面板（`'panel'`） |
| `section` | 设置/命令中心里的一段（一段＝一组字段/一块屏） | 宿主给段容器的排版，插件给 `keys` 或 `view` |

⚠️ **形状像 ≠ 同一族**：侧栏顶区与 `bottom` 的状态小图标**形状近似**，但宿主管的东西不同——上面那排是**导航**（点开去某页），`bottom` 是**状态栏那一件**（反映一件状态、内容来自管道）。

每格还能带 `shape: { icon: boolean; label: boolean }` 声明"这一格画不画图标／写不写标题"，这是**形状约束**，不是样式自由。

---

## 3. 尺寸与圆角：归宿主（`SlotFrame`）

用户口径（2026-11-27）：**「底栏一排按钮统一尺寸圆角由宿主定义」**——所以尺寸与圆角是**契约**，不是插件的自由：**插件只能挑档位，真值由宿主令牌表说了算**。

### 3.1 档位

```ts
type SlotSize   = 'xs' | 'sm' | 'md' | 'lg'
type SlotRadius = 'none' | 'sm' | 'md' | 'lg' | 'full'

interface SlotFrame {
  size?: SlotSize          // 不给 ⇒ 按「家族 → 位置」默认档
  radius?: SlotRadius      // 同上
  width?: 'auto' | 'fill'  // 按内容 / 撑满那一块
}
```

### 3.2 令牌真值（`SLOT_SIZE_TOKENS` / `SLOT_RADIUS_TOKENS`，唯一真源）

| 尺寸档 | 高度 | 图标 | 间距 | class |
|---|---|---|---|---|
| `xs` | 24px | 14px | 4px | `h-6 text-[11px]` |
| `sm` | 28px | 16px | 6px | `h-7 text-xs` |
| `md` | 32px | 16px | 8px | `h-8 text-sm` |
| `lg` | 40px | 20px | 10px | `h-10 text-sm` |

| 圆角档 | 圆角 | class | 备注 |
|---|---|---|---|
| `none` | 0 | `rounded-none` | 文本按钮（`desktop-design-system.md`：方形、无圆角） |
| `sm` | 4px | `rounded-md` | **图标按钮的共享 4px 圆角就在这一档**——改这一档＝改全站图标按钮 |
| `md` | 8px | `rounded-lg` | |
| `lg` | 12px | `rounded-xl` | 弹层面板默认 |
| `full` | 9999px | `rounded-full` | 胶囊/圆形（开关、指示点） |

### 3.3 解析链（`resolveSlotFrame`）

```
content.size / content.radius / content.width
  > 声明.frame
    > 家族默认（KIND_FRAME_DEFAULTS）
      > 位置默认（SLOT_POSITION_META[position].frame）
```

家族默认：

| 家族 | size | radius | width |
|---|---|---|---|
| `action` | `lg` | `md` | `fill` |
| `entry-row` | `md` | `sm` | `auto` |
| `panel` | `md` | `md` | `fill` |
| `status-item` | `sm` | `sm` | `auto` |
| `section` | `md` | `md` | `fill` |

位置默认：

| 位置 | size | radius | width |
|---|---|---|---|
| `sidebar` | `md` | `sm` | `auto` |
| `chat-card` | `sm` | `sm` | `auto` |
| `workspace` | `sm` | `sm` | `auto` |
| `settings` | `md` | `md` | `fill` |
| `command-center` | `md` | `md` | `fill` |
| `composer` | `sm` | `sm` | `auto` |
| `overlay` | `md` | `lg` | `fill` |

解析结果 `ResolvedSlotFrame` 含 `{ size, radius, width, height, iconSize, gap, radiusPx, className }`——**渲染侧只认这一份**，不许自己在组件里再写尺寸/圆角 class。

### 3.4 对外出口

| 函数 | 用途 |
|---|---|
| `slotFrameFor(slot, content?)` | 某一格翻成真值（声明＋它自己那份内容一起看） |
| `resolveSlotFrame({position, kind, frame, size, radius, width})` | 原始解析（给宿主组件直接用） |
| `SLOT_POSITION_META[position]` | 位置那一层的元信息（区域清单＋默认档＋默认作用域＋一句说明），**规格与实现共用这一份** |

---

## 4. 作用域：`scope: global | agent`

用户口径（2026-11-25）：**「上面的消息平台和知识库一般是全局的，下面的一般是控制目前显示的这个 Agent 的组件」**——同一族形状、两样作用域。分界**不再靠 `region` ＋ 约定猜**，而是一个显式字段：

```ts
type SlotScope = 'global' | 'agent'
```

解析优先级（`slotScopeOf`）：

```
内容自己写的 scope  >  声明写的 scope  >  区域默认（AGENT_SCOPED_REGIONS）  >  'global'
```

`AGENT_SCOPED_REGIONS = ['bottom-nav', 'middle-agent']`：这两块区域**不写 `scope` 也按 `agent` 算**（老声明不用改就得到正确语义）。

解析出来的作用域会**落到内容上**（`createSlotRegistry` 里的 `withSlotScope`）：渲染那一层手里只有 `content`，它得知道这一格是全局的还是当前 Agent 的，**不该再各自猜一遍**。

> 注：`sidebar/bottom`（状态栏那一排）的 `agents` 那一件显式写了 `scope: 'agent'`；其余状态项按区域默认算 `global`。要不要把整块 `bottom` 归为 `agent`，是**信息架构决定**（§8 的待收尾项），不是契约缺口。

---

## 5. 通道：`navigate` 与 `render`

```ts
type SlotChannel = 'navigate' | 'render'

interface SlotRenderRef {
  name: string                            // 宿主渲染登记表里的键（名字，不是函数）
  props?: Record<string, unknown>         // 只读数据（没有函数）
}
```

| 通道 | 判据 | 谁画 |
|---|---|---|
| `navigate` | 有 `route` 或 `view` | **宿主**按落点渲染（今天的出厂那几格全是这一条） |
| `render` | 有 `render.name` | **插件自己的渲染者**（宿主按名字去登记表取） |
| 无通道 | 两样都没有 | **画不出来** ⇒ 调用方应当跳过，不留死按钮 |

`slotChannelOf(content)` 是唯一判据；显式写 `channel: 'render'` 但没有 `render.name` 时不成立（回落到 `navigate` 判断）。

⚠️ **为什么 `name` 是名字而不是函数**：声明是**数据**，要序列化得过去（存进配置、跨进程传递）。沙箱与权限模型落地前，**浅的那一步不许在界面上跑插件代码**。

---

## 6. 字段契约

### 6.1 一格的内容：`SlotContent`

| 字段 | 类型 | 说明 |
|---|---|---|
| `id` | `string` | 屏上/路由那一侧用的短名 |
| `icon` | `string?` | 图标名（codicon） |
| `label` | `string?` | 屏上写的名字（插件来的格子用这个） |
| `labelKey` | `string?` | i18n 键（出厂那几格走它） |
| `route` | `string?` | 点开去哪儿 |
| `view` | `string?` | 显示应用的哪一页（`AppView` 的 id）；插件页签靠它拿到真内容 |
| `keys` | `string[]?` | 设置屏那一族：这一格显示哪几个配置字段（完整配置键） |
| `keywords` | `string[]?` | 命令面板的搜索词（不写就只能按名字搜） |
| `action` | `string?` | 快捷键 action id（没注册过就当没有，不报错） |
| `size` | `SlotSize?` | 尺寸档（宿主翻真值） |
| `radius` | `SlotRadius?` | 圆角档（同上） |
| `width` | `'auto' \| 'fill'?` | 宽度意图 |
| `render` | `SlotRenderRef?` | 自带渲染的登记名 |
| `channel` | `SlotChannel?` | 通道（一般不填，由 `render`/`route`/`view` 推断） |
| `scope` | `SlotScope?` | 全局 / 当前 Agent |
| `providedBy` | `string?` | 谁提供（出厂是 `'builtin'`） |

### 6.2 插件填进来的一格：`SlotContribution`（`extends SlotContent`）

在 `SlotContent` 之上追加：

| 字段 | 类型 | 说明 |
|---|---|---|
| `slotId` | `string` | 填哪个 slot（`位置/区域/短名`，或只写短名由宿主匹配） |
| `position` | `SlotPosition?` | **自己声明一个新 slot** 时给：位置（必须是宿主声明过的） |
| `region` | `SlotRegion?` | 同上：区域（封闭枚举） |
| `kind` | `SlotKind?` | 同上：家族（默认 `entry-row`） |
| `order` | `number?` | 同上：顺序（默认 `1000`，排在出厂项之后） |
| `shape` | `SlotShape?` | 同上：形状（默认 `{icon:true,label:true}`） |
| `frame` | `SlotFrame?` | 尺寸/圆角意图 |
| `shells` | `string[]?` | 在哪些壳里出现（`l1`/`l2`，默认两个都有） |
| `keys` | `string[]?` | 设置族：这一段的配置字段 |

### 6.3 一个挂载点的声明：`SlotDeclaration`

| 字段 | 类型 | 说明 |
|---|---|---|
| `id` | `string` | 在「位置＋区域」内唯一的稳定标识 |
| `position` | `SlotPosition` | 哪个位置（封闭枚举） |
| `region` | `SlotRegion` | 哪块区域（封闭枚举） |
| `kind` | `SlotKind` | 哪种形状家族 |
| `scope` | `SlotScope?` | 作用域（不给则按区域默认，§4） |
| `order` | `number` | 在那块区域里的顺序 |
| `shape` | `SlotShape` | 形状约束 |
| `frame` | `SlotFrame?` | 尺寸/圆角意图（不给则按家族/位置默认） |
| `props` | `Record<string, unknown>` | **插件能往里放什么的契约**（如 `opens`、`shells`、`badge`、`control`） |
| `default` | `SlotContent?` | 出厂默认挂什么（＝出厂预装的那个插件；用户可移除） |

---

## 7. 插件接入方式

### 7.1 三种接入

| 方式 | 怎么做 | 落到哪 |
|---|---|---|
| **A. 填已有 slot** | `contribution.slotId = 'workspace/tabs/files'`（或只写 `files` 由宿主后缀匹配） | 覆盖该 slot 的出厂内容（插件位＝插件说话） |
| **B. 新增 slot** | `contribution.slotId = 'workspace/tabs/my-tab'` ＋ `position`/`region`/`kind`/`order` | 宿主收下这条声明（位置必须是 `POSITIONS` 里的） |
| **C. 自带渲染** | `content.render = { name: 'my-tab-view', props: {...} }` | 这一格走 `render` 通道，内容由插件登记的那个渲染者画 |

入口只有三个参数（`createSlotRegistry(options)`）：

```ts
createSlotRegistry({
  declaration?: readonly SlotDeclaration[]      // 整份替换（不传＝出厂那份）
  contributions?: readonly SlotContribution[]   // 插件填/加的
  removed?: readonly string[]                   // 用户关掉的 slotKey
})
```

### 7.2 示例（一个工作区页签插件）

```ts
const contribution: SlotContribution = {
  slotId: 'workspace/tabs/review-board',   // 位置/区域/短名 一起写，最不容易歧义
  position: 'workspace',
  region: 'tabs',
  kind: 'entry-row',
  order: 70,                                // 排在出厂那六个（10–60）之后
  shape: { icon: true, label: true },
  icon: 'codicon codicon-checklist',
  label: '评审板',
  frame: { size: 'sm', radius: 'sm' },       // 只挑档；真值归宿主
  scope: 'global',
  render: { name: 'review-board-view' },     // 自带渲染；不写就得有 view/route
  providedBy: 'my-plugin'
}
```

### 7.3 关闭（`removed`）与整份替换

- **关闭**按 **slotKey** 记（`workspace/tabs/notes`），不按短名——同一短名在多个区域各有一份时，关一处不影响另一处。
- **被关掉的 slot 真的没有内容**（`contentFor` 返回 `undefined`，屏上那一格消失），不是"藏起来"。
- **`declaration` 传了就是整份替换**：此时**只有**你给的那些 slot 存在（出厂那 43 条不再生效）。默认插件（出厂那份）与用户装的插件走**同一条注册表、同一个 slot、同一套开关**。

### 7.4 兼容旧值（`LEGACY_SLOT_REGION_ALIASES`）

改造前 `region` 是自由 `string`，外部可能已经写了别的叫法。归一规则（`normalizeSlotRegion`）：

- **今天的正名** → 原样返回（**出厂 43 条声明一条都不改**，所以已有的 `removed` 记录照旧命中）；
- **认得的别名** → 映射到正名，不报错、不静默丢；
- **不认得的** → 原样留着（前向兼容：老插件不会被一棍子打死，渲染侧按未接线处理）。

| 别名 | 正名 |
|---|---|
| `bottom-bar` / `bottom-buttons` / `button-row` | `bottom-nav` |
| `middle-global-items` / `global-section` | `middle-global` |
| `middle-agent-items` / `agent-section` | `middle-agent` |
| `input` / `composer-controls` | `controls` |
| `top-right-buttons` | `top-right` |
| `section` | `sections` |
| `overlay-side` | `side` |
| `overlay-center` | `center` |
| `tabs` | `tabs` |

归一发生在三处：声明表加载时、`slotsFor`/`contentFor` 过滤时、插件自声明新 slot 时。**slot 身份不变**（正名不动 ⇒ key 不动）。

---

## 8. 官方预装与第三方的区分

**两者走同一条通道、同一张声明表、同一套开关**——区别只在两个显式标记：

| 判据 | 官方预装（内置） | 第三方插件 |
|---|---|---|
| `content.providedBy` | `'builtin'` | 插件自己的 id |
| 声明来源 | `DEFAULT_SLOT_DECLARATION`（`slot.default`） | `contributions` |
| 能否被用户关掉 | **能**（`removed` 里写 slotKey） | 能 |
| 能否被整体替换 | 能（`declaration` 整份替换） | — |
| 覆盖关系 | 被同一 slot 的插件贡献覆盖（插件说话） | 覆盖出厂那份 |
| 尺寸/圆角/位置 | 与插件完全同规矩 | 与出厂完全同规矩 |

### 8.1 出厂预装清单（`DEFAULT_SLOT_DECLARATION`，共 45 条）

| 位置 | 区域 | 条数 | 明细（按 order） |
|---|---|---|---|
| `sidebar` | `top` | 8 | `new-agent`(action,0) / `skills`(10) / `messaging`(20) / `artifacts`(30) / `knowledge`(40) / `diary`(50) / `command-center`(80) / `starmap`(100) |
| `sidebar` | `middle` | 2 | `agents`(10) / `outsourced`(20) |
| `sidebar` | `bottom-nav` | 2 | `capabilities`(10, `agent`) / `agent-artifacts`(20, `agent`) |
| `sidebar` | `bottom` | 6 | `system:settings`(5, `builtin`) / `agents`(10, `agent`, `builtin`) / `gateway-health`(20, `builtin`) / `agenda`(40, 官方预置插件) / `egress`(45, 官方预置插件·代理) / `cron`(50, 官方预置插件) |
| `chat-card` | `top-right` | 3 | `dossier`(10, `shells:['l2']`) / `pending`(20) / `mind-pending`(30) |
| `workspace` | `tabs` | 6 | `files`(10) / `agenda`(20) / `review`(30, `l2`) / `browser`(40, `l1,l2`) / `terminal`(50, `l1,l2`) / `notes`(60, `l2`) |
| `settings` | `sections` | 10 | `model`(10) / `chat`(20) / `appearance`(30) / `workspace`(40) / `browser`(45) / `safety`(50) / `delegation`(55) / `memory`(60, `groups`) / `voice`(70, `groups`) / `advanced`(80, `groups`) |
| `command-center` | `sections` | 4 | `sessions` / `system` / `usage` / `maintenance` |
| `composer` | `controls` | 4 | `model`(10) / `dictation`(20) / `auto-speak`(30) / `primary`(100) |

家族分布：`entry-row` 22 / `section` 14 / `status-item` 6 / `panel` 2 / `action` 1。

### 8.2 渲染接线状态（**已知缺口，如实列出**）

契约已就位不等于屏上已接线。当前真实状态：

| 位置 | 渲染消费点 | 状态 |
|---|---|---|
| `sidebar/top` | `chat/sidebar/index.tsx`（`sidebarNavItems`） | ✅ 已接线 |
| `sidebar/middle` | `chat/sidebar/index.tsx`（`sidebarMiddleItems`） | ✅ 已接线 |
| `sidebar/middle-global` / `middle-agent` | — | ⛔ 预留：无出厂项、无消费点 |
| `sidebar/bottom-nav` | `chat/sidebar/index.tsx`（`sidebarBottomNavItems`） | ✅ 已接线 |
| `sidebar/bottom` | `shell/rail-footer.ts` → `shell/statusbar-controls.tsx`（`pickRailFooterItems` / `railFooterSlotMap`） | ✅ 已接线：单子读**当前注册表**（`slots.removed` 与插件贡献生效）；`icon` / `labelKey` / `props.opens` 参与渲染；状态项内容仍由 `use-statusbar-items.tsx` 从状态栏管道供（12-03） |
| `chat-card/top-right` | `shell/monitor-faces.tsx` → `chat-top-bar.tsx` → `monitor-entry-button.tsx` | 🟡 已接线，但语义是"换卡面"；插件挂**通用按钮**要走新的 `render` 通道（契约已开，消费侧待接） |
| `workspace/tabs` | `desktop-controller.tsx`（`workspaceTabDefsFor` ＋ `pluginTabContents`） | ✅ 已接线（插件页签有 `view` 即渲染；自带渲染待接 `render`） |
| `settings/sections` | `settings/use-settings-sections.ts` | 🟡 段已派生；**导航十章硬编码在 `settings/nav-tree.ts`**，插件新增段不会自动出现在导航树里 |
| `command-center/sections` | `command-center/index.tsx` | ✅ 已接线 |
| `composer/controls` | `chat/composer/controls.tsx`（`composerControlsFor`） | ✅ 已接线 |
| `overlay/*` | — | ⛔ 预留：无出厂项、无消费点（尺寸圆角契约已可查） |

### 8.3 两个特殊件（宿主定义，不走通用格子）

| 特殊件 | 声明 | 渲染 | 说明 |
|---|---|---|---|
| **新建智能体** | 有：`sidebar/top`、`kind:'action'`、`order:0`、`props.action:'new-agent'` | 🟡 仍硬编码在 `sidebar-strip.tsx` | 宿主定义的特殊件，声明是"它在"，渲染未改走声明（**渲染行为不变**） |
| **返回指挥** | ❌ 无声明 | 🟡 硬编码在 `sidebar-strip.tsx`（`onBackToSecretary`） | 只在 L2 出现；补声明属于后续接线，不改契约 |

### 8.4 底栏出厂口径（2026-12-03 裁决）

底栏（`sidebar/bottom`）的取数规则只有一份，宿主与插件都按它走：

| 项 | 口径 | 落点 |
|---|---|---|
| 宿主固定三件 | `system:settings`（设置，最左）→ `gateway-health`（网关）→ `agents`（子代理）。**不可移除、顺序由宿主钉死**，用户的 `slots.removed` 与插件贡献都动不了这三格 | `HOST_PINNED_RAIL_IDS`（`slot-registry.ts` / `rail-footer.ts`） |
| 其余全部插件化 | 出厂只预置三枚官方插件：`agenda`（日程, 40）/ `cron`（定时任务, 50）/ `egress`（代理, 45）；`providedBy` 为官方插件 id，默认装、可以关 | `slot-registry.ts` 的 bottom 段 |
| 单子来源 | 读**当前注册表**，不读出厂常量 → 关掉即消失、插件贡献即出现 | `railFooterSlots(registry)` |
| 容器与视觉 | 宿主只定义容器与视觉：尺寸/圆角取自 `RAIL_STATUS_ITEM_FRAME`（28×28 / 6px），经 `--rail-status-item-size` / `--rail-status-item-radius` 下发；档位唯一来源是 `SLOT_SIZE_TOKENS` / `SLOT_RADIUS_TOKENS`，插件只能挑档位 | `statusbar-controls.tsx`、`styles.css` |
| 单一容器 | 展开态与收起态各有且只有**一个**底栏容器、**一条**上分界线、**一套**内边距；`bottom-nav`（技能/产物）排在容器内上方，`bottom`（状态项）排在其下 | `chat/sidebar/index.tsx`、`sidebar-strip.tsx` |
| 渲染字段 | 声明里的 `icon` / `labelKey` / `props.opens` 参与渲染（可被状态栏管道 items 覆盖），不再只消费 `id` 与 `order` | `rail-footer.ts` → `RailFooterSlot` |

---

## 9. 消费面（宿主侧出口）

| 出口 | 给谁 |
|---|---|
| `slotsFor(position, region?)` / `allSlots()` / `contentFor(...)` | 所有渲染侧 |
| `defaultSlotsFor(position, region?)` | 需要看出厂声明原样时 |
| `sidebarMiddleItems(registry, t)` | 侧栏中区（带 `scope`/`frame`/`render`） |
| `sectionsFor(registry, position, region?)` / `settingsSectionsFor(registry)` | 设置屏、命令中心（带 `scope`/`frame`/`render`） |
| `composerControlsFor(registry)` / `composerControlTarget(control)` | 输入区控件排（带 `frame`/`render`/`channel`） |
| `jumpTargetsFor(registry)` | 命令面板（带 `frame`/`render`/`channel`） |
| `workspaceTabDefsFor(registry, shell, t)` | 工作区页签（带 `frame`/`render`/`channel`/`providedBy`） |
| `chatCardFaceDefsFor(registry, t)` | 对话卡右上角（同上） |
| `readRemovedSlots(config)` | 从配置里读用户关掉了哪些 |

所有 `*Def` / `*Item` 形状的出口都带 `frame`（宿主真值）与 `channel`（走哪条通道），渲染侧**不要**再自己算尺寸。

---

## 10. 变更程序

本文件是**硬契约**：

1. **改枚举**（`SLOT_LAYOUT` 增删位置/区域）⇒ 同一提交里：①改本文件 §1；②改 `slot-registry.test.ts` 的默认位置集合断言；③确认没有别名与新正名冲突。
2. **改字段**（`SlotContent`/`SlotContribution`/`SlotDeclaration`）⇒ 同一提交里改本文件 §6；**新增字段必须可选**（老声明不改写就要继续工作）。
3. **改令牌**（`SLOT_SIZE_TOKENS`/`SLOT_RADIUS_TOKENS`/家族或位置默认档）⇒ 影响全站尺寸圆角 ⇒ 同一提交里改本文件 §3 并在提交信息里点明视觉影响。
4. **兼容**：**今天出厂那 43 条声明一个字都不改**也要正常工作——这是每次改契约的验收线；别名表只用于外部旧值，不许拿它兜自己的错。

---

## 修订记录

| 日期 | 变更 |
|---|---|
| 2026-12-02 | 首版落盘（与实现同步）。位置/区域由自由联合/自由 string 收敛为 `SLOT_LAYOUT` 分层封闭枚举（7 位置 / 14 区域，含 `middle-global`·`middle-agent`·`overlay/*` 新增）；`SlotContent` 增 `size`/`radius`/`width`/`render`/`channel`/`scope`；`SlotDeclaration` 增 `scope`/`frame`；`SlotContribution.region` 收敛为 `SlotRegion` 并增 `frame`；新增 `SLOT_SIZE_TOKENS`/`SLOT_RADIUS_TOKENS`/`KIND_FRAME_DEFAULTS`/`SLOT_POSITION_META`/`resolveSlotFrame`/`slotFrameFor`/`slotChannelOf`/`slotScopeOf`/`normalizeSlotRegion`/`LEGACY_SLOT_REGION_ALIASES`；各 `*Def` 出口补 `frame`/`render`/`channel`/`providedBy`。出厂 43 条声明零改写。 |
