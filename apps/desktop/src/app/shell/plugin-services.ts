import type { ComponentType } from 'react'

import { useSlotRegistry } from './slot-registry-context'

/**
 * 宿主级插件联动服务/能力注册表（Capability / Service Registry）。
 *
 * 设计原则：
 * - 插件之间**不直接 import 对方组件或私有 API**，而是通过宿主定义的稳定能力 ID
 *   进行声明式解耦：
 *   - 提供方在 `plugin.json` 中声明 `provides_capabilities` 并在宿主启动时注册实现；
 *   - 消费方在 `plugin.json` 中声明 `optional_capabilities`（或 `requires_capabilities`），
 *     运行时通过 `usePluginService(id)` 获取。
 * - 若提供方插件未注册或已被用户停用，`usePluginService` 返回 `null`，消费方必须优雅降级
 *   （隐藏该区块或展示轻量不可用提示），绝不抛错或白屏。
 */
export interface PluginCapabilityMap {
  /** 笔记插件提供的 Agent 关联笔记列表视图（用于档案看板/浮卡等跨插件嵌入）。 */
  'knowledge.agent-notes': ComponentType<{ agentId: string; variant?: 'rail' | 'item' }>
}

export type PluginCapabilityId = keyof PluginCapabilityMap

interface ServiceEntry<K extends PluginCapabilityId = PluginCapabilityId> {
  provider: string
  impl: PluginCapabilityMap[K]
}

const serviceRegistry = new Map<PluginCapabilityId, ServiceEntry<any>>()

export function registerPluginService<K extends PluginCapabilityId>(
  id: K,
  provider: string,
  impl: PluginCapabilityMap[K]
): void {
  serviceRegistry.set(id, { provider, impl })
}

export function unregisterPluginService(id: PluginCapabilityId): void {
  serviceRegistry.delete(id)
}

export function usePluginService<K extends PluginCapabilityId>(id: K): PluginCapabilityMap[K] | null {
  const registry = useSlotRegistry()
  const entry = serviceRegistry.get(id)

  if (!entry) {
    return null
  }

  if (!registry.isPluginEnabled(entry.provider)) {
    return null
  }

  return entry.impl as PluginCapabilityMap[K]
}
