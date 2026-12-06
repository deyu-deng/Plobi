/**
 * 插件能力桥的**口径**（P2 · 深档机制第四刀 · 规格 ``Docs/specs/plugin-sandbox.md``
 * §2.2／§2.3）。
 *
 * 三件事都落在这一个文件里；组件（`plugin-frame.tsx`）只负责"把判定结果变成一条回话"，
 * 自己不判权限——判定必须是**纯函数**，否则单测只能靠渲染整棵树来验。
 *
 * 1. **消息白名单**：``plobi:ready``／``plobi:request``／``plobi:event`` 三条，别的形状
 *    一律不认（`parsePluginMessage` 用的就是这一份真值，别再写第二份）；
 * 2. **请求 → 能力**：插件发来的每一个 ``plobi:request`` 都得落到
 *    ``PLUGIN_CAPABILITIES``（``plobi_cli/plugin_capabilities.py:54`` 那个闭集）里的一个
 *    名字上；落不到的**一律拒**，回一条结构化 error（不抛未捕获异常），日志里带插件名
 *    与请求名——拒的原因必须能被插件作者看见，不能静默吞掉；
 * 3. **只读／写两类**（`PLUGIN_CAPABILITY_CLASS`）＋**放行条件**：只读类默认放行（前提是
 *    总开关开着）；写类必须 manifest 的 ``permissions`` 显式声明过、且插件**不是**
 *    ``experimental`` 才放行。
 *
 * ⚠️ **闭集的唯一真值在后端**（``PLUGIN_CAPABILITIES``）。这里那份是**镜像**：
 * 后端加了名字而这里没加 ⇒ 桥会把那项能力当成 `unknown_request` 拒掉（宁可少开）；
 * 这里凭空多了名字 ⇒ `plugin-bridge.test.ts` 里那条"闭集与后端一致"会红。那条测试不许删。
 */

/**
 * 桥认的三条消息（`type` 字段的封闭枚举）。
 *
 * 协议本身由 P0 定死（P1 已落到 `plugin-frame.tsx`），这次只是把真值**挪到**这里，
 * 让"判定"与"校验"用同一份，避免两处枚举漂移。
 */
export const PLUGIN_BRIDGE_MESSAGE_TYPES = Object.freeze([
  'plobi:ready',
  'plobi:request',
  'plobi:event'
] as const)

/** 一条认得出来的消息种类。 */
export type PluginBridgeMessageType = (typeof PLUGIN_BRIDGE_MESSAGE_TYPES)[number]

/**
 * 能力名的**闭集镜像**（顺序照后端那份抄，不做字母序重排——比对着看时省事）。
 *
 * 来源：``plobi_cli/plugin_capabilities.py`` 的 ``PLUGIN_CAPABILITIES``。
 * **这次不改闭集本身**：不增、不删、不改名，只在这八项上盖一层"读／写"与"放行条件"。
 */
export const PLUGIN_CLOSED_CAPABILITIES = Object.freeze([
  'fs.read',
  'fs.write',
  'net.fetch',
  'config.read',
  'config.write',
  'model.invoke',
  'tools.register',
  'ui.render'
] as const)

/** 闭集里的一个能力名。 */
export type PluginCapabilityName = (typeof PLUGIN_CLOSED_CAPABILITIES)[number]

/** 两类：只读（默认放行）／写（要显式声明）。 */
export type PluginCapabilityAccess = 'read' | 'write'

/**
 * **只读类**——默认放行（前提：总开关开着）。
 *
 * 判据：**这一项调用会不会留下持久副作用**。只读三项都不动宿主状态：
 * 读一个文件、读一项配置、渲染插件自己的界面（越界由各自的后端边界挡：``fs.paths``、
 * 配置键白名单）。
 */
export const PLUGIN_READ_ONLY_CAPABILITIES = Object.freeze(['config.read', 'fs.read', 'ui.render'] as const)

/**
 * **写类**——必须 manifest 的 ``permissions`` 显式声明过、且插件**不是** ``experimental``
 * 才放行；声明在 ``optional_permissions`` 里的还得用户点头过。
 *
 * | 能力 | 为什么算写 |
 * | --- | --- |
 * | ``fs.write`` | 落盘（父目录不存在时还会建目录） |
 * | ``config.write`` | 覆盖用户配置 |
 * | ``tools.register`` | 往宿主工具注册表里加东西，影响后续所有回合 |
 * | ``net.fetch`` | 方法不止 GET：POST／PUT 能改远端状态；也是数据外发的口子 |
 * | ``model.invoke`` | 把插件的数据发给模型（外发）并消耗额度，不是本地读 |
 *
 * 保守的两处（``net.fetch``／``model.invoke``）：它们严格说"不一定改本地"，但都是
 * **数据出圈＋效果落在别处**，放行门槛按写类走。宁可少开——这是安全优先的取舍，
 * 不是分类错误。要放宽，改这两张表加理由，别在调用点上单独开口子。
 */
export const PLUGIN_WRITE_CAPABILITIES = Object.freeze([
  'config.write',
  'fs.write',
  'model.invoke',
  'net.fetch',
  'tools.register'
] as const)

/**
 * **能力分类表**——本次唯一允许改的"能力口径"（由上面两张表派生，不另抄第三份）。
 *
 * 闭集里的每一项都必须落进这两张表之一：``plugin-bridge.test.ts`` 钉着
 * "只读 ∪ 写 ＝ 闭集"和"只读 ∩ 写 ＝ ∅"，漏一项就红。
 */
export const PLUGIN_CAPABILITY_CLASS: Readonly<Record<PluginCapabilityName, PluginCapabilityAccess>> =
  Object.freeze(
    Object.fromEntries([
      ...PLUGIN_READ_ONLY_CAPABILITIES.map(name => [name, 'read'] as const),
      ...PLUGIN_WRITE_CAPABILITIES.map(name => [name, 'write'] as const)
    ]) as Record<PluginCapabilityName, PluginCapabilityAccess>
  )

/**
 * **请求名 → 能力名**的映射表。
 *
 * 插件在 ``plobi:request`` 的 payload 里给的是**请求名**（`request` 字段），不是能力名：
 * 一个能力将来会裂成好几个请求（`fs.read` ↔ `fs.readText`／`fs.stat`），插件看见的是
 * 手边那一件事，宿主看见的是权限。**表里没有的名字一律拒**——这是"映射不到就拒"的落点，
 * 不允许"看起来像就放行"。
 */
export const PLUGIN_REQUEST_CAPABILITY: Readonly<Record<string, PluginCapabilityName>> = Object.freeze({
  'config.get': 'config.read',
  'config.set': 'config.write',
  'fs.read': 'fs.read',
  'fs.write': 'fs.write',
  'model.invoke': 'model.invoke',
  'net.fetch': 'net.fetch',
  'tools.register': 'tools.register',
  'ui.render': 'ui.render'
})

/**
 * **总开关的默认值：关**。
 *
 * 关着的时候插件 iframe 照常渲染、`plobi:ready` 照常收（界面上看得见插件长什么样），
 * 但**任何** `plobi:request` 都回 `bridge_disabled`。理由：这一刀先把"通路＋判定"立起来，
 * 让它在真实插件上跑一段时间、看着日志确认没有插件在要奇怪的东西，再决定给谁开口子。
 *
 * 以后要开，必须**按插件**开（`PluginFrame` 的 `bridge.enabled`），**不许**把这个常量
 * 改成 `true` 当全局默认值——那等于给所有已装插件一次性授权。
 */
export const PLUGIN_BRIDGE_DEFAULT_ENABLED = false

/**
 * 拒绝的原因码（**宿主侧**的细分原因，封闭枚举，别自由发挥）。
 *
 * ⚠️ 这里只是"写进 ring buffer 与日志的那份细分原因"，**不再原样回给插件**：
 * 回话一律用 `PLUGIN_BRIDGE_FUZZY_CODE`（见下），否则已批准的插件能靠
 * `unknown_request`（宿主不认识这个名）与 `capability_not_declared`（认识但没声明）
 * 的差别把宿主的能力表一条条枚举出来。
 */
export type PluginBridgeErrorCode =
  | 'bridge_disabled'
  | 'capability_not_declared'
  | 'experimental_plugin'
  | 'plugin_changed'
  | 'plugin_not_approved'
  | 'request_rejected'
  | 'unknown_capability'
  | 'unknown_request'

/**
 * 回给插件的那个**模糊码**：不区分"没批准 / 没声明 / 不认识"。
 *
 * 细分原因只留在宿主侧（ring buffer + console），用户能在设置页「最近被拒」里看到，
 * 插件自己看不到差别 —— 这条边界就是第 6 条攻击面的修法。
 */
export const PLUGIN_BRIDGE_FUZZY_CODE = 'request_rejected' satisfies PluginBridgeErrorCode

/** 模糊码配的那句话：只说"被宿主拒了、去看设置页"，不透露任何细分原因。 */
export const PLUGIN_BRIDGE_FUZZY_MESSAGE =
  'request rejected by the host; check this plugin\'s approval state in Plobi settings'

/**
 * 批准绑定的**内容指纹**状态（判定侧的唯一依据，见 `grantFingerprintState`）。
 *
 * - `match`：批准过且指纹一致 ⇒ 唯一放行的状态；
 * - `mismatch`：批准过但插件内容变了 ⇒ 拒，码是 `plugin_changed`；
 * - `legacy`：批准过但记录里没有指纹（旧版裸 `true`）⇒ 拒，fail-closed；
 * - `missing`：没批准／明确拒绝过；
 * - `unknown`：当前这一版算不出指纹（后端没给）⇒ 无从比对，拒。
 */
export type PluginFingerprintState = 'legacy' | 'match' | 'mismatch' | 'missing' | 'unknown'

/** 一座桥的配置（每个 `PluginFrame` 一份；缺省＝全拒）。 */
export interface PluginBridgeConfig {
  /**
   * 这个插件**自己被批准了没有**（`plugins.bridge_grants` 里那一条），缺省 `false`。
   *
   * 只有它是 `true` 且 `enabled` 也是 `true` 才往下看它声明了什么：总闸管"这一台机器
   * 上插件能不能碰宿主"，这一格管"这个插件能不能"。
   */
  approved?: boolean
  /** 总开关：只有显式 `true` 才算开（`undefined`／`false` 都是关）。 */
  enabled?: boolean
  /** 插件是不是 `experimental`（`true` ⇒ 写类一律不放行）。由**来源**判定，见 `isExperimentalPluginRow`。 */
  experimental?: boolean
  /**
   * 批准绑定的内容指纹状态（`match` 才放行）。
   *
   * 缺省按 `missing` 处理：调用点没有明确说"指纹对上了"，就不该当成对上了。
   */
  fingerprint?: PluginFingerprintState
  /**
   * 这个插件在授权表里的**授权键**（完整来源标识，含来源段）。只用于日志与设置页
   * 对号，不参与判定；取不到就是空串。
   */
  grantKey?: string
  /** 用户点头过的**可选项**（`optional_permissions` 里被放行的那几项）。 */
  grantedOptional?: readonly string[]
  /** manifest 的 `optional_permissions`（可选能力：**默认不放行**，要用户点头）。 */
  optionalPermissions?: readonly string[]
  /** manifest 的 `permissions`（必需能力：装上即声明）。 */
  permissions?: readonly string[]
  /** 插件目录名（只用于日志与回话，不参与判定）。 */
  plugin?: string
}

/** 放行。 */
export interface PluginBridgeAllow {
  /** 归类（只读／写）——调用点据此决定要不要再走一道边界校验。 */
  access: PluginCapabilityAccess
  capability: PluginCapabilityName
  ok: true
  /** 插件给的请求名（原样带回，便于插件对上号）。 */
  request: string
}

/** 拒绝（结构化，不抛异常）。 */
export interface PluginBridgeDeny {
  error: {
    code: PluginBridgeErrorCode
    /** 给插件作者看的一句英文说明（不面向最终用户，不进 i18n 目录）。 */
    message: string
  }
  /** 一行可以直接落日志的话：带插件名与请求名。 */
  log: string
  ok: false
  request: string
}

export type PluginBridgeDecision = PluginBridgeAllow | PluginBridgeDeny

/** 从 `plobi:request` 的 payload 里取请求名（取不到 ⇒ `null`，随后按"映射不到"拒）。 */
export function pluginRequestName(payload: unknown): string | null {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return null
  }

  const request = (payload as Record<string, unknown>).request

  return typeof request === 'string' && request.trim() ? request.trim() : null
}

/** 这项能力有没有被**显式声明**（必需项直接算；可选项还得用户点头）。 */
function capabilityDeclared(capability: PluginCapabilityName, config: PluginBridgeConfig): boolean {
  const required = new Set(config.permissions ?? [])

  if (required.has(capability)) {
    return true
  }

  const optional = new Set(config.optionalPermissions ?? [])
  const granted = new Set(config.grantedOptional ?? [])

  return optional.has(capability) && granted.has(capability)
}

function deny(
  request: string,
  plugin: string,
  code: PluginBridgeErrorCode,
  message: string
): PluginBridgeDeny {
  return {
    error: { code, message },
    log: `[plugin-bridge] plugin=${plugin} request=${request || '∅'} deny=${code} (${message})`,
    ok: false,
    request
  }
}

/**
 * 判一条请求（**纯函数**：同样的输入永远同样的结论，不读全局、不碰 DOM）。
 *
 * 顺序是有意的——先看总开关（关着的时候连"这个请求叫什么"都不必解析），再看**这个
 * 插件自己批没批**，再查请求表，再查分类，最后才看"插件声明了什么"。任何一步落空都
 * 只是拒，不抛。
 *
 * 批准这一步排在解析请求**之前**：未被批准的插件不该从回话里读到"你这条请求名我
 * 不认识"这种信息（那等于让它拿拒绝码去探能力表）。也正因为排在最前，总闸关着时
 * 一律是 `bridge_disabled`——总闸优先于任何单插件设置，不会因为某个插件批准过就漏。
 */
export function decidePluginRequest(
  request: string | null,
  config: PluginBridgeConfig = {}
): PluginBridgeDecision {
  const plugin = config.plugin ?? 'unknown-plugin'
  const name = request ?? ''

  if (config.enabled !== true) {
    return deny(name, plugin, 'bridge_disabled', 'capability bridge is off; no request is served')
  }

  // 指纹排在最前（在批准之前）：插件换过一版代码时，回话与日志要能直接说出"是内容变了
  // 才拒的"，否则用户只会看到一句"没批准"，然后反复拨那个开关也拨不亮。
  if (config.fingerprint === 'mismatch') {
    return deny(
      name,
      plugin,
      'plugin_changed',
      'plugin content changed since it was approved; re-approve it in settings'
    )
  }

  if (config.fingerprint === 'legacy') {
    return deny(
      name,
      plugin,
      'plugin_not_approved',
      'approval has no content fingerprint (written before fingerprinting); re-approve it in settings'
    )
  }

  if (config.approved !== true) {
    return deny(
      name,
      plugin,
      'plugin_not_approved',
      'this plugin is not approved by the user; approval is per plugin and defaults to off'
    )
  }

  if (!name) {
    return deny(name, plugin, 'unknown_request', 'a plobi:request needs a string payload.request')
  }

  const capability = PLUGIN_REQUEST_CAPABILITY[name]

  if (!capability) {
    return deny(
      name,
      plugin,
      'unknown_request',
      `request "${name}" is not mapped to any capability in PLUGIN_CAPABILITIES`
    )
  }

  if (!PLUGIN_CLOSED_CAPABILITIES.includes(capability)) {
    // 表自己写错了（映射到一个闭集外的名字）：一样拒，别把错的名字递给后端。
    return deny(name, plugin, 'unknown_capability', `capability "${capability}" is outside the closed set`)
  }

  if (PLUGIN_CAPABILITY_CLASS[capability] === 'read') {
    return { access: 'read', capability, ok: true, request: name }
  }

  if (config.experimental === true) {
    return deny(
      name,
      plugin,
      'experimental_plugin',
      `capability "${capability}" writes state; experimental plugins never get it`
    )
  }

  if (!capabilityDeclared(capability, config)) {
    return deny(
      name,
      plugin,
      'capability_not_declared',
      `capability "${capability}" must be declared in the manifest permissions`
    )
  }

  return { access: 'write', capability, ok: true, request: name }
}

/** 回给插件的那条 `plobi:event`（拒的时候的形状；放行由调用点自己回）。 */
export interface PluginBridgeDeniedEvent {
  id?: string
  payload: {
    error: { code: PluginBridgeErrorCode; message: string }
    ok: false
    request: string
  }
  type: 'plobi:event'
}

/**
 * 把一条拒绝拼成回话（`id` 原样带上，插件靠它把请求与回话对上）。
 *
 * ⚠️ **回话里的码恒为 `PLUGIN_BRIDGE_FUZZY_CODE`**：`decision.error.code` 是宿主侧的
 * 细分原因（`unknown_request` / `capability_not_declared` / `experimental_plugin` …），
 * 只写日志与 ring buffer。为什么不回细分码：一个**已批准**的插件能把
 * `unknown_request`（宿主不认识）与 `capability_not_declared`（认识但没声明）的差别当
 * 探针用——逐条名字打过去，回 `capability_not_declared` 的就说明宿主认识它，宿主有
 * 哪些能力、哪些能力能写就被它枚举出来了。模糊码把这条信道压成"是／否"。
 *
 * `request` 仍原样回（插件自己发的名字，回给它是它自己的东西，不泄露宿主信息）。
 */
export function pluginBridgeDenial(id: string | undefined, decision: PluginBridgeDeny): PluginBridgeDeniedEvent {
  const event: PluginBridgeDeniedEvent = {
    payload: {
      error: { code: PLUGIN_BRIDGE_FUZZY_CODE, message: PLUGIN_BRIDGE_FUZZY_MESSAGE },
      ok: false,
      request: decision.request
    },
    type: 'plobi:event'
  }

  if (id) {
    event.id = id
  }

  return event
}
