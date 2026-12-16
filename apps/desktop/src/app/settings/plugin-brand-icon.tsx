import SiApple from '@icons-pack/react-simple-icons/icons/SiApple'
import SiApplemusic from '@icons-pack/react-simple-icons/icons/SiApplemusic'
import SiBaidu from '@icons-pack/react-simple-icons/icons/SiBaidu'
import SiBilibili from '@icons-pack/react-simple-icons/icons/SiBilibili'
import SiBytedance from '@icons-pack/react-simple-icons/icons/SiBytedance'
import SiCloudflare from '@icons-pack/react-simple-icons/icons/SiCloudflare'
import SiDiscord from '@icons-pack/react-simple-icons/icons/SiDiscord'
import SiDocker from '@icons-pack/react-simple-icons/icons/SiDocker'
import SiFigma from '@icons-pack/react-simple-icons/icons/SiFigma'
import SiGithub from '@icons-pack/react-simple-icons/icons/SiGithub'
import SiGmail from '@icons-pack/react-simple-icons/icons/SiGmail'
import SiGoogle from '@icons-pack/react-simple-icons/icons/SiGoogle'
import SiGooglecalendar from '@icons-pack/react-simple-icons/icons/SiGooglecalendar'
import SiHomebrew from '@icons-pack/react-simple-icons/icons/SiHomebrew'
import SiLinear from '@icons-pack/react-simple-icons/icons/SiLinear'
import SiNotion from '@icons-pack/react-simple-icons/icons/SiNotion'
import SiObsidian from '@icons-pack/react-simple-icons/icons/SiObsidian'
import SiPerplexity from '@icons-pack/react-simple-icons/icons/SiPerplexity'
import SiRaycast from '@icons-pack/react-simple-icons/icons/SiRaycast'
import SiSpotify from '@icons-pack/react-simple-icons/icons/SiSpotify'
import SiTelegram from '@icons-pack/react-simple-icons/icons/SiTelegram'
import SiWechat from '@icons-pack/react-simple-icons/icons/SiWechat'
import SiWhatsapp from '@icons-pack/react-simple-icons/icons/SiWhatsapp'
import SiYoutube from '@icons-pack/react-simple-icons/icons/SiYoutube'
import type { ComponentType, SVGProps } from 'react'

import { vendorLegIdFor } from '@/app/chat/sidebar/offload-vendor-icon'
import { Codicon } from '@/components/ui/codicon'
import { type IconComponent, Puzzle } from '@/lib/icons'

import { EntityAvatar } from './entity-avatar'
import { monogramOf } from './plugins-list-model'
import { ProviderBrand } from './provider-brand'
import { QuotaAppIcon } from './quota-app-icon'

type SimpleIconComponent = ComponentType<SVGProps<SVGSVGElement> & { color?: string; title?: string }>

const BRAND_ICONS: Array<[readonly string[], SimpleIconComponent, string]> = [
  [['spotify'], SiSpotify, '#1DB954'],
  [['apple-music', 'applemusic'], SiApplemusic, '#FA243C'],
  [['apple-notes', 'apple-reminders', 'apple', 'macos'], SiApple, '#1D1D1F'],
  [['notion'], SiNotion, '#191919'],
  [['linear'], SiLinear, '#5E6AD2'],
  [['obsidian'], SiObsidian, '#7C3AED'],
  [['github'], SiGithub, '#181717'],
  [['discord'], SiDiscord, '#5865F2'],
  [['telegram'], SiTelegram, '#26A5E4'],
  [['whatsapp'], SiWhatsapp, '#25D366'],
  [['wechat', 'weixin'], SiWechat, '#07C160'],
  [['gmail'], SiGmail, '#EA4335'],
  [['google-calendar', 'googlecalendar', 'gcal'], SiGooglecalendar, '#4285F4'],
  [['youtube'], SiYoutube, '#FF0000'],
  [['google-drive', 'google-workspace', 'google'], SiGoogle, '#4285F4'],
  [['figma'], SiFigma, '#F24E1E'],
  [['docker'], SiDocker, '#2496ED'],
  [['bilibili'], SiBilibili, '#00A1D6'],
  [['raycast'], SiRaycast, '#FF6363'],
  [['homebrew', 'brew'], SiHomebrew, '#FBB040'],
  [['cloudflare'], SiCloudflare, '#F38020'],
  [['perplexity'], SiPerplexity, '#1FB8CD'],
  [['baidu'], SiBaidu, '#2932E1'],
  [['feishu', 'lark', 'bytedance'], SiBytedance, '#325AB4']
]

const PROVIDER_SLUGS = new Set([
  'anthropic',
  'claude-code',
  'deepseek',
  'gemini',
  'vertex',
  'nvidia',
  'ollama',
  'ollama-cloud',
  'openrouter',
  'alibaba',
  'alibaba-cn',
  'dashscope',
  'ai-gateway',
  'meta',
  'meta-ai',
  'minimax',
  'minimax-cn',
  'minimax-oauth',
  'kimi',
  'kimi-coding',
  'kimi-coding-cn',
  'moonshot',
  'xiaomi',
  'qwen',
  'qwen-oauth',
  'qwen-cli',
  'github-copilot',
  'copilot',
  'mistral',
  'huggingface'
])

function stripPrefix(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/^plobi-/, '')
    .replace(/^provider-/, '')
    .replace(/^guest-/, '')
    .replace(/^mcp-/, '')
    .replace(/^skill-/, '')
    .trim()
}

function normalizeToken(raw: string): string {
  return stripPrefix(raw).replace(/[_\s]+/g, '-')
}

function resolveProviderKey(id: string): string {
  const norm = normalizeToken(id)

  if (PROVIDER_SLUGS.has(norm)) {
    return norm
  }

  for (const slug of PROVIDER_SLUGS) {
    if (norm === slug || norm.startsWith(`${slug}-`) || norm.endsWith(`-${slug}`)) {
      return slug
    }
  }

  return ''
}

function resolveGuestLegId(id: string): string {
  const norm = normalizeToken(id)
  const direct = vendorLegIdFor(norm)

  if (direct) {
    return direct
  }

  if (norm === 'claude' || norm === 'claude-code') {
    return 'claude_code_cli'
  }

  if (norm === 'gemini' || norm === 'gemini-cli') {
    return 'gemini_api'
  }

  if (norm === 'qoder' || norm === 'qoder-cn') {
    return 'qoder'
  }

  if (norm === 'devin') {
    return 'devin'
  }

  if (norm === 'workbuddy' || norm === 'codebuddy') {
    return 'workbuddy'
  }

  if (norm === 'trae' || norm === 'trae-cn' || norm === 'trae-global') {
    return 'trae-cn'
  }

  return ''
}

export interface PluginBrandAvatarProps {
  className?: string
  fallbackIcon?: IconComponent
  icon?: string
  iconUrl?: string
  id: string
  kind?: string
  name: string
  testId?: string
}

/**
 * 统一渲染插件 / 技能 / 工具集 / 客席 / 模型提供方的真实官方图标：
 * 1. 模型提供方（`kind === 'model-provider'` 或命中 provider 标识）→ 复用 `ProviderBrand` 官方图标；
 * 2. 客席软件（`kind === 'guest'` 或命中客席标识）→ 复用 `QuotaAppIcon` 官方 SVG / simple-icons；
 * 3. 生态软件（Spotify、Notion、GitHub、Obsidian、Apple、Google、Linear 等）→ simple-icons 官方矢量；
 * 4. 其余走清单 `icon`（Codicon）或功能域图标兜底。
 */
export function PluginBrandAvatar({
  className,
  fallbackIcon: FallbackIcon,
  icon,
  iconUrl,
  id,
  kind,
  name,
  testId
}: PluginBrandAvatarProps) {
  const norm = normalizeToken(id)
  const monogram = monogramOf(name || id)

  if (iconUrl) {
    return <EntityAvatar className={className} iconUrl={iconUrl} monogram={monogram} testId={testId} />
  }

  // 1. 客席软件优先查官方 SVG / 品牌标识（如 Qoder、Cursor、Kiro、Antigravity、Devin）
  const guestLegId = kind === 'guest' ? resolveGuestLegId(norm) : resolveGuestLegId(norm)

  if (guestLegId && (kind === 'guest' || !resolveProviderKey(norm))) {
    const node = <QuotaAppIcon className={className} id={guestLegId} name={name} />

    return testId ? <span className="inline-flex shrink-0" data-testid={testId}>{node}</span> : node
  }

  // 2. 模型提供方复用 ProviderBrand 官方图标表
  const providerKey = resolveProviderKey(norm)

  if (kind === 'model-provider' || providerKey) {
    const envGuess = (providerKey || norm).replace(/-/g, '_').toUpperCase()

    const node = <ProviderBrand className={className} envKey={envGuess} name={name} slug={providerKey || norm} />

    return testId ? <span className="inline-flex shrink-0" data-testid={testId}>{node}</span> : node
  }

  // 3. 常见软件与服务官方 simple-icons 图标
  const haystack = `${norm} ${name.toLowerCase()}`

  for (const [keywords, Icon, color] of BRAND_ICONS) {
    if (keywords.some(kw => norm === kw || norm.includes(kw) || haystack.includes(kw))) {
      return (
        <EntityAvatar
          className={className}
          color={color}
          glyph={<Icon aria-hidden className="size-4" color={color} title="" />}
          monogram={monogram}
          testId={testId}
        />
      )
    }
  }

  // 4. 兜底：清单声明的 Codicon / 功能域图标 / 拼图图标
  const glyph = icon ? (
    <Codicon name={icon} size="0.95rem" />
  ) : FallbackIcon ? (
    <FallbackIcon aria-hidden size={16} stroke={1.75} />
  ) : (
    <Puzzle aria-hidden size={16} stroke={1.75} />
  )

  return <EntityAvatar className={className} glyph={glyph} monogram={monogram} testId={testId} />
}
