/**
 * 裁定 242 硬闸：卡面只有三套原语，新增卡不许自己拼。
 *
 * 这一条为什么需要闸：设置屏 2026-12-08 那一轮把站点卡、配额卡、外脑卡、Provider 卡
 * 的视觉收敛到 `.dl-card` 一枚令牌之后，「看起来一样」已经不需要人工守；但结构层
 * 没人守 —— 新屏只要手写一句 `rounded-xl border bg-card shadow`，视觉照样像，复习
 * 时才被发现是第 N 套实现。所以这里盯的不是长相，是「卡面从哪来」。
 *
 * 三层判据：
 *   ① 令牌层（硬闸）：`.dl-card` / `.dl-sheet` 在 styles.css 里各只有一处定义，
 *      圆角与阴影各只有一枚变量。改圆角只改那一个数。
 *   ② 结构层（硬闸）：三套原语必须各自存在且被人用 —— 设置正文卡
 *      (`settings/primitives.tsx`)、侧栏内联卡 (`shell/rail-kit.tsx`)、
 *      弹层列表 (`overlays/panel.tsx`)。原语被删或被孤立，闸就红。
 *   ③ 入口层（冻结，只减不增）：`dl-card` 的直接使用者、以及手写卡面的文件计数
 *      记在 `card-surface.baseline.json`。存量允许存在，但只许变少 —— 新增一处即红。
 *      清理掉一处后要把基线数字下调，否则下一处同类违规会被旧数字掩盖。
 *
 * 为什么 `components/ui/**` 豁免：dialog / dropdown / context-menu / error-state
 * 的圆角边框是「控件边界」，不是「内容卡」。把它们算进来只会让闸变成噪音。
 *
 * Run: `npm run test:arch`  (node env — no jsdom)
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'

import { describe, expect, it } from 'vitest'

const SRC_ROOT = join(process.cwd(), 'src')
const BASELINE_PATH = join(SRC_ROOT, 'app', 'card-surface.baseline.json')

/** 控件外壳：圆角与边框是控件自身的边界，不归内容卡管。 */
const CONTROL_SHELL_PREFIXES = ['components/ui/']

/**
 * 手写卡面的判据：同一行里圆角 + 边框 + 实体底色齐全。
 *
 * **`full` 不算卡面圆角**（12-09 再修）：满圆角是胶囊/徽章的外形（`rounded-full
 * bg-primary/15` 那种「已生成」「已安装」小标签），不是卡壳。卡只有 squircle/圆角矩形
 * 这一种外形；`pet-settings` 那枚生成标签此前被记成一处手写卡面。
 */
const ROUNDED = /rounded-(?:sm|md|lg|xl|2xl|3xl)/
const BORDER = /\bborder(?:-[a-z0-9]+)?\b/
/**
 * 面：**默认态就有的实体底色**。
 *
 * 这一条最早写成「实体底色或阴影」，被三件事连着打穿，12-09 一次性修完：
 *
 * 1. **`bg-transparent` 不算面** —— 它没有底，是输入框、幽灵按钮的写法。此前
 *    `egress-panel` 三个 `<input>` 被记成三处手写卡面。
 * 2. **阴影不再单独算面** —— 卡面就是一层底 + 一圈发丝边；只有 `border` + `shadow`
 *    的是画布/预览框（`appearance-settings` 的主题缩略图，底色由内联 style 给）。
 * 3. **状态前缀的底色不算面** —— `hover:bg-*` / `focus-visible:bg-*` 是悬停反馈，
 *    不是卡壳。此前侧栏和右键菜单的行（`border-transparent` + `hover:bg-*`）被当成
 *    手写卡面记进基线。
 *
 * 反过来说，底色是 `bg-(--var)` / `bg-[color-mix(...)]` 这类 CSS 变量与任意值写法时
 * **必须认** —— 那才是浮层和产物卡的真底色，早期版本只认 `[a-z0-9-]` 的字面量底色，
 * 把一整批浮层卡漏成了「阴影框」。
 */
const SURFACE = /(?<![\w:-])bg-(?!transparent\b|current\b|none\b)[a-z0-9\-[\]()_,.%/]+/
const COMMENT_LINE = /^\s*(?:\*|\/\/|\/\*)/
/** 明确无描边的写法：`border-0` 的行与卡壳无关。 */
const NO_BORDER = /\bborder(?:-0|-none)\b/

interface Baseline {
  dlCardUsers: Record<string, number>
  handWrittenSurfaces: Record<string, number>
}

function toPosix(p: string) {
  return p.split(sep).join('/')
}

function collectSourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)

    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === 'dist') {
        continue
      }

      collectSourceFiles(full, out)

      continue
    }

    if (!entry.name.endsWith('.tsx') || entry.name.includes('.test.')) {
      continue
    }

    out.push(full)
  }

  return out
}

function sourceFiles() {
  return collectSourceFiles(SRC_ROOT)
    .map(full => ({ rel: toPosix(relative(SRC_ROOT, full)), text: readFileSync(full, 'utf8') }))
    .sort((a, b) => a.rel.localeCompare(b.rel))
}

/** 一行里是否同时具备圆角 / 边框 / 面。判定逻辑单独抽出，供自检用例喂假样本。 */
export function isHandWrittenSurfaceLine(line: string) {
  if (COMMENT_LINE.test(line) || NO_BORDER.test(line)) {
    return false
  }

  return ROUNDED.test(line) && BORDER.test(line) && SURFACE.test(line)
}

function handWrittenSurfaceCount(text: string) {
  return text.split('\n').reduce((n, line) => n + (isHandWrittenSurfaceLine(line) ? 1 : 0), 0)
}

function isControlShell(rel: string) {
  return CONTROL_SHELL_PREFIXES.some(prefix => rel.startsWith(prefix))
}

function readBaseline(): Baseline {
  return JSON.parse(readFileSync(BASELINE_PATH, 'utf8')) as Baseline
}

function stylesCss() {
  return readFileSync(join(SRC_ROOT, 'styles.css'), 'utf8')
}

describe('裁定 242 · 卡面令牌层：圆角/描边/阴影各只有一处定义', () => {
  it('.dl-card 与 .dl-sheet 各只定义一次', () => {
    const css = stylesCss()
    const dlCardBlocks = css.match(/(?<![-\w])\.dl-card\s*\{/g) ?? []
    const dlSheetBlocks = css.match(/(?<![-\w])\.dl-sheet\s*\{/g) ?? []
    expect(dlCardBlocks).toHaveLength(1)
    expect(dlSheetBlocks).toHaveLength(1)
  })

  it('圆角与阴影各只有一枚变量，且被 .dl-card 消费', () => {
    const css = stylesCss()
    expect(css).toMatch(/--dl-shell-radius:\s*[^;]+;/)
    expect(css).toMatch(/--dl-card-shadow:\s*[^;]+;/)
    const dlCardBlock = css.match(/(?<![-\w])\.dl-card\s*\{[^}]*\}/)?.[0] ?? ''
    expect(dlCardBlock).toContain('border-radius: var(--dl-shell-radius)')
    expect(dlCardBlock).toContain('box-shadow: var(--dl-card-shadow)')
    expect(dlCardBlock).toContain('background: var(--dl-card-bg)')
  })
})

describe('裁定 242 · 结构层：三套原语必须存在且有人在用', () => {
  const PRIMITIVES = [
    {
      file: 'app/settings/primitives.tsx',
      exports: ['SettingsContent', 'SettingsPageHeader', 'SettingsGroup', 'ListRow'],
      purpose: '设置正文卡',
      anchor: 'ListRow',
      requiresCallers: true
    },
    {
      file: 'app/shell/rail-kit.tsx',
      exports: ['RailCard', 'RailRow', 'RailSection'],
      purpose: '侧栏内联卡',
      // 2026-12-08 实测：RailCard / RailRow / RailSection 在 app 层零调用方，只有测试在
      // 覆盖它们 —— 侧栏那几张卡（egress-panel、monitor-panel）宁肯自己拼也不接原语。
      // 这条债不放进闸里（带存量债的检查一进门就红，闸会被忽略），只做存在性硬闸：
      // 原语可以没人用，但不许被删。收敛动作见 Docs 裁定 242 的待办。
      anchor: null,
      requiresCallers: false
    },
    {
      file: 'app/overlays/panel.tsx',
      exports: ['Panel', 'PanelListRow'],
      purpose: '弹层列表',
      anchor: 'Panel',
      requiresCallers: true
    }
  ] as const

  for (const primitive of PRIMITIVES) {
    it(`${primitive.purpose}原语 ${primitive.file} 仍导出全部零件`, () => {
      const path = join(SRC_ROOT, ...primitive.file.split('/'))
      expect(existsSync(path)).toBe(true)
      const text = readFileSync(path, 'utf8')

      for (const name of primitive.exports) {
        expect(text, `${primitive.file} 少了导出 ${name}`).toMatch(
          new RegExp(`export\\s+(?:function|const)\\s+${name}\\b`)
        )
      }
    })

    if (!primitive.requiresCallers || primitive.anchor === null) {
      continue
    }

    it(`${primitive.purpose}原语至少被一个屏引用（防孤立/防悄悄绕过）`, () => {
      const anchor: string = primitive.anchor

      const moduleStem = primitive.file
        .split('/')
        .pop()!
        .replace(/\.tsx$/, '')

      // 导入写法有 `./primitives`、`@/app/settings/primitives`、`../settings/primitives`
      // 三种，所以判据落在「模块名尾段相等」上，而不是拼出一条规范路径再比字符串。
      const importers = sourceFiles().filter(
        file =>
          file.rel !== primitive.file &&
          new RegExp(`import\\s*\\{[^}]*\\b${anchor}\\b[^}]*\\}\\s*from\\s*['"][^'"]*?${moduleStem}['"]`).test(
            file.text
          )
      )

      expect(importers.length, `${anchor} 没有任何调用方，说明有人绕过去自己拼了`).toBeGreaterThan(0)
    })
  }
})

describe('裁定 242 · 入口层：dl-card 直接使用者只减不增', () => {
  const baseline = readBaseline()

  it('没有新增文件直接写 dl-card', () => {
    const offenders = sourceFiles()
      .map(file => ({
        rel: file.rel,
        count: (file.text.match(/(?<![-\w])dl-card(?![-\w])/g) ?? []).length
      }))
      .filter(file => file.count > 0 && !(file.rel in baseline.dlCardUsers))
      .map(file => `${file.rel} (${file.count} 处)`)

    expect(offenders, `新卡面请改用 settings/primitives、shell/rail-kit 或 overlays/panel`).toEqual([])
  })

  it('既有 dl-card 使用处只减不增', () => {
    const grown = sourceFiles()
      .map(file => ({
        rel: file.rel,
        count: (file.text.match(/(?<![-\w])dl-card(?![-\w])/g) ?? []).length
      }))
      .filter(file => file.rel in baseline.dlCardUsers && file.count > baseline.dlCardUsers[file.rel])
      .map(file => `${file.rel}: 基线 ${baseline.dlCardUsers[file.rel]} → 现在 ${file.count}`)

    expect(grown).toEqual([])
  })
})

describe('裁定 242 · 入口层：手写卡面（圆角+边框+面）只减不增', () => {
  const baseline = readBaseline()

  it('没有新增文件手写卡面', () => {
    const offenders = sourceFiles()
      .filter(file => !isControlShell(file.rel))
      .map(file => ({ rel: file.rel, count: handWrittenSurfaceCount(file.text) }))
      .filter(file => file.count > 0 && !(file.rel in baseline.handWrittenSurfaces))
      .map(file => `${file.rel} (${file.count} 处)`)

    expect(offenders, '内容卡请用 SettingsGroup / ConfigCard / RailCard / Panel，不要自己拼 rounded+border+bg').toEqual(
      []
    )
  })

  it('既有手写卡面只减不增', () => {
    const grown = sourceFiles()
      .filter(file => !isControlShell(file.rel))
      .map(file => ({ rel: file.rel, count: handWrittenSurfaceCount(file.text) }))
      .filter(file => file.rel in baseline.handWrittenSurfaces && file.count > baseline.handWrittenSurfaces[file.rel])
      .map(file => `${file.rel}: 基线 ${baseline.handWrittenSurfaces[file.rel]} → 现在 ${file.count}`)

    expect(grown).toEqual([])
  })

  it('基线里的文件必须还在（改名后不许静默放行）', () => {
    const all = new Set(sourceFiles().map(file => file.rel))

    const stale = [...Object.keys(baseline.dlCardUsers), ...Object.keys(baseline.handWrittenSurfaces)].filter(
      rel => !all.has(rel)
    )

    expect(stale, '文件已改名或删除，请同步更新 card-surface.baseline.json').toEqual([])
  })

  it('基线不许被写空', () => {
    expect(Object.keys(baseline.handWrittenSurfaces).length).toBeGreaterThan(0)
    expect(Object.keys(baseline.dlCardUsers).length).toBeGreaterThan(0)
  })
})

describe('裁定 242 · 判据自检：闸自身不许变哑', () => {
  it('能抓到典型手写卡面', () => {
    expect(isHandWrittenSurfaceLine('className="rounded-xl border bg-card p-4 shadow-sm"')).toBe(true)
    expect(isHandWrittenSurfaceLine("'rounded-lg border-border bg-background'")).toBe(true)
  })

  it('不误伤行级控件与纯排版', () => {
    expect(isHandWrittenSurfaceLine('className="flex items-center gap-2 px-3 py-2 text-sm"')).toBe(false)
    expect(isHandWrittenSurfaceLine('className="rounded-full border-border"')).toBe(false)
    expect(isHandWrittenSurfaceLine('const ROUNDED = /rounded-(?:sm|md|lg)/')).toBe(false)
  })

  it('不把胶囊徽章与画布预览框记成卡面', () => {
    // 满圆角小标签（`pet-settings` 的「已生成」）：有底有圆角，但没有描边，也没有卡的外形
    expect(
      isHandWrittenSurfaceLine(
        'className="shrink-0 rounded-full bg-primary/15 px-1.5 py-px text-[0.625rem] font-medium text-primary"'
      )
    ).toBe(false)
    // 满圆角 + 描边 + 底色：这是胶囊/圆环控件，不是卡（卡只有圆角矩形一种外形）
    expect(isHandWrittenSurfaceLine('className="rounded-full border bg-muted px-2"')).toBe(false)
    // 只是悬停才有底的行（侧栏/右键菜单）：不是卡壳
    expect(
      isHandWrittenSurfaceLine(
        'className="rounded-md border border-transparent px-2 text-left hover:bg-(--ui-control-hover-background)"'
      )
    ).toBe(false)
    // 反过来，`bg-(--var)` 的默认底色必须认，否则浮层卡会被漏成阴影框
    expect(
      isHandWrittenSurfaceLine(
        'className="rounded-lg border border-(--ui-stroke-secondary) bg-(--ui-chat-surface-background) p-3 shadow-lg"'
      )
    ).toBe(true)
    // 主题预览缩略图（`appearance-settings`）：只有描边和阴影，底色来自内联 style
    expect(isHandWrittenSurfaceLine('className="h-20 overflow-hidden rounded-xl border shadow-xs"')).toBe(false)
  })

  it('不把注释、输入框、无描边行记成卡面', () => {
    // JSDoc 规格表整行引用类名
    expect(
      isHandWrittenSurfaceLine(
        ' * | 浮层 | `fixed z-[1000] w-[280px] rounded-lg border border-border-tertiary bg-bg-container shadow-lg` |'
      )
    ).toBe(false)
    expect(
      isHandWrittenSurfaceLine(' * 浮层壳（`rounded-lg border border-border-tertiary bg-bg-container shadow-lg`）。')
    ).toBe(false)
    // 输入框：有圆角有描边，但没有底
    expect(
      isHandWrittenSurfaceLine(
        'className="min-w-0 flex-1 rounded-lg border border-(--stroke-nous) bg-transparent px-2 py-1.5 font-mono text-xs outline-none"'
      )
    ).toBe(false)
    // 行级按钮：border-0 明确无描边
    expect(isHandWrittenSurfaceLine("'rounded-md border-0 bg-transparent px-1 text-left text-xs'")).toBe(false)
  })
})
