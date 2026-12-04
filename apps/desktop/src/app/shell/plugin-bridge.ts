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

/** 拒绝的原因码（插件作者能据它查文档的那几个，封闭枚举，别自由发挥）。 */
export type PluginBridgeErrorCode =
  | 'bridge_disabled'
  | 'capability_not_declared'
  | 'experimental_plugin'
  | 'unknown_capability'
  | 'unknown_request'

/** 一座桥的配置（每个 `PluginFrame` 一份；缺省＝全拒）。 */
export interface PluginBridgeConfig {
  /** 总开关：只有显式 `true` 才算开（`undefined`／`false` 都是关）。 */
  enabled?: boolean
  /** 插件是不是 `experimental`（`true` ⇒ 写类一律不放行）。 */
  experimental?: boolean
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
 * 顺序是有意的——先看总开关（关着的时候连"这个请求叫什么"都不必解析），再查请求表，
 * 再查分类，最后才看"插件声明了什么"。任何一步落空都只是拒，不抛。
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

/** 把一条拒绝拼成回话（`id` 原样带上，插件靠它把请求与回话对上）。 */
export function pluginBridgeDenial(id: string | undefined, decision: PluginBridgeDeny): PluginBridgeDeniedEvent {
  const event: PluginBridgeDeniedEvent = {
    payload: { error: decision.error, ok: false, request: decision.request },
    type: 'plobi:event'
  }

  if (id) {
    event.id = id
  }

  return event
}
