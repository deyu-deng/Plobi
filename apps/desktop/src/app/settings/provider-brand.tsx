import {
  SiAlibabacloud,
  SiAnthropic,
  SiDeepseek,
  SiGithubcopilot,
  SiGooglegemini,
  SiHuggingface,
  SiMeta,
  SiMinimax,
  SiMistralai,
  SiMoonshotai,
  SiNvidia,
  SiOllama,
  SiOpenrouter,
  SiQwen,
  SiVercel,
  SiXiaomi
} from '@icons-pack/react-simple-icons'

import zaiMark from './brand/zai.svg'
import { EntityAvatar } from './entity-avatar'

/**
 * Brand mark for one provider card (Accounts / API keys). User 2026-11-08: 「图标记得找啊」.
 *
 * Sources are the pack we already depend on (`@icons-pack/react-simple-icons`) plus
 * local official vendor SVGs in `./brand/*.svg`. A provider without an official mark
 * falls back to the first letter on a neutral tile rather than a made-up logo.
 */
const OFFICIAL_MARKS_BY_PREFIX: Array<[string, string, string]> = [
  ['ZAI', zaiMark, '#126EF6'],
  ['Z_AI', zaiMark, '#126EF6'],
  ['ZHIPU', zaiMark, '#126EF6'],
  ['CHATGLM', zaiMark, '#126EF6'],
  ['GLM_', zaiMark, '#126EF6']
]

const OFFICIAL_MARKS_BY_SLUG: Record<string, [string, string]> = {
  zcode: [zaiMark, '#126EF6'],
  zai: [zaiMark, '#126EF6'],
  'z-ai': [zaiMark, '#126EF6'],
  zhipu: [zaiMark, '#126EF6'],
  chatglm: [zaiMark, '#126EF6']
}

const BY_ENV_PREFIX: Array<[string, typeof SiAnthropic, string]> = [
  ['ANTHROPIC', SiAnthropic, '#D97757'],
  ['CLAUDE', SiAnthropic, '#D97757'],
  ['GEMINI', SiGooglegemini, '#8E75B2'],
  ['GOOGLE', SiGooglegemini, '#8E75B2'],
  ['DEEPSEEK', SiDeepseek, '#4D6BFE'],
  ['NVIDIA', SiNvidia, '#76B900'],
  ['MISTRAL', SiMistralai, '#FA520F'],
  ['HF_', SiHuggingface, '#FFD21E'],
  ['HUGGINGFACE', SiHuggingface, '#FFD21E'],
  ['OLLAMA', SiOllama, '#000000'],
  ['OPENROUTER', SiOpenrouter, '#94A3B8'],
  ['DASHSCOPE', SiAlibabacloud, '#FF6A00'],
  ['ALIBABA', SiAlibabacloud, '#FF6A00'],
  ['AI_GATEWAY', SiVercel, '#000000'],
  ['META', SiMeta, '#0467DF'],
  ['MINIMAX', SiMinimax, '#F23F79'],
  ['KIMI', SiMoonshotai, '#16191E'],
  ['MOONSHOT', SiMoonshotai, '#16191E'],
  ['XIAOMI', SiXiaomi, '#FF6900'],
  ['QWEN', SiQwen, '#6950EF'],
  ['GITHUB_COPILOT', SiGithubcopilot, '#000000']
]

/** The same table for rows that carry a provider slug instead of a credential var. */
/**
 * 下标指的是 `BY_ENV_PREFIX` 里的第几行 —— 老表变长时这行忘了跟着挪，导致
 * deepseek 显示 Gemini、openrouter 显示 Ollama（2026-11-19 修）。**加表项时两处一起改。**
 */
const BY_SLUG: Record<string, number> = {
  anthropic: 0, 'claude-code': 0, deepseek: 4, gemini: 2, vertex: 3, nvidia: 5,
  'ollama-cloud': 9, openrouter: 10, alibaba: 12, 'alibaba-cn': 12, 'ai-gateway': 13,
  'meta-ai': 14, minimax: 15, 'minimax-cn': 15, 'minimax-oauth': 15, 'kimi-coding': 16,
  'kimi-coding-cn': 16, xiaomi: 18, 'qwen-oauth': 19, 'qwen-cli': 19, qwen: 19,
  'github-copilot': 20, copilot: 20
}

export function ProviderBrand({
  className,
  envKey = '',
  name,
  slug = ''
}: {
  className?: string
  /** The provider's primary credential var (e.g. `DEEPSEEK_API_KEY`). */
  envKey?: string
  name: string
  /** The provider slug, for rows that never show a credential var. */
  slug?: string
}) {
  const upper = (envKey || '').toUpperCase()
  const lowerSlug = slug.toLowerCase()
  const monogram = (name || envKey || '?').trim().charAt(0).toUpperCase()

  const officialMark =
    OFFICIAL_MARKS_BY_SLUG[lowerSlug] ??
    (() => {
      const match = OFFICIAL_MARKS_BY_PREFIX.find(([prefix]) => upper.startsWith(prefix))

      return match ? ([match[1], match[2]] as [string, string]) : undefined
    })()

  if (officialMark) {
    return (
      <EntityAvatar
        className={className}
        color={officialMark[1]}
        iconUrl={officialMark[0]}
        monogram={monogram}
      />
    )
  }

  const bySlug = BY_SLUG[lowerSlug]

  const hit = bySlug !== undefined
    ? BY_ENV_PREFIX[bySlug]
    : BY_ENV_PREFIX.find(([prefix]) => upper.startsWith(prefix))

  if (!hit) {
    return <EntityAvatar className={className} monogram={monogram} />
  }

  const [, Icon, color] = hit

  return (
    <EntityAvatar
      className={className}
      color={color}
      glyph={<Icon aria-hidden className="size-4" color={color} title="" />}
      monogram={monogram}
    />
  )
}
