// `vitest/config` re-exports vite's defineConfig with the `test` key typed;
// plain `vite` would reject it.
import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import path from 'path'
import fs from 'fs'

// `hgui` symlinks a worktree's node_modules to the main checkout. Vite realpaths
// those before enforcing server.fs.allow, so codicon/font assets resolve outside
// the worktree root and 404. Whitelist the real node_modules locations.
const real = (p: string): string | null => {
  try {
    return fs.realpathSync(p)
  } catch {
    return null
  }
}

const fsAllow = [
  ...new Set(
    [
      path.resolve(import.meta.dirname, '../..'),
      real(path.resolve(import.meta.dirname, 'node_modules')),
      real(path.resolve(import.meta.dirname, '../../node_modules'))
    ].filter((p): p is string => p !== null)
  )
]

export default defineConfig({
  base: './',
  plugins: [react(), tailwindcss()],
  css: {
    // Pin an explicit (empty) PostCSS config. Tailwind is handled entirely by
    // `@tailwindcss/vite`, so the renderer needs no PostCSS plugins — and
    // without this, Vite's `postcss-load-config` walks UP the filesystem
    // looking for a stray `postcss.config.*` / `tailwind.config.*`. The desktop
    // build runs from inside the user's home tree (e.g.
    // `C:\Users\<name>\AppData\Local\plobi\plobi-agent\apps\desktop`), so an
    // unrelated Tailwind v3 config higher up the tree gets picked up and
    // reprocesses our v4 stylesheet, failing the build with
    // "`@layer base` is used but no matching `@tailwind base` directive is
    // present." Pinning the config makes the build hermetic.
    postcss: { plugins: [] }
  },
  build: {
    // Keep desktop packaging stable: Shiki ships many dynamic chunks by
    // default, and electron-builder can OOM scanning thousands of files.
    // Collapsing to a single chunk is intentional, so the renderer bundle is
    // large by design (~22 MB). Raise the warning ceiling above that so the
    // cosmetic "chunk larger than 500 kB" nag stays quiet, while still acting
    // as a regression alarm if the bundle balloons well past today's size.
    chunkSizeWarningLimit: 25000,
    rolldownOptions: {
      output: {
        codeSplitting: false
      }
    }
  },
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname, './src'),
      '@plobi/shared': path.resolve(import.meta.dirname, '../shared/src'),
      react: path.resolve(import.meta.dirname, '../../node_modules/react'),
      // The whole repo dedupes to a single root copy (react-dom 19.3.0,
      // matching react 19.3.0); the desktop tree has no local react-dom
      // copy, so alias to the same root copy as `react` above.
      'react-dom': path.resolve(import.meta.dirname, '../../node_modules/react-dom'),
      'react/jsx-dev-runtime': path.resolve(import.meta.dirname, '../../node_modules/react/jsx-dev-runtime.js'),
      'react/jsx-runtime': path.resolve(import.meta.dirname, '../../node_modules/react/jsx-runtime.js')
    },
    dedupe: ['react', 'react-dom']
  },
  server: {
    host: '127.0.0.1',
    port: 5174,
    strictPort: true,
    fs: {
      allow: fsAllow
    }
  },
  preview: {
    host: '127.0.0.1',
    port: 4174
  },
  test: {
    environment: 'jsdom',
    // vitest 的 jsdom 默认**不开** pretendToBeVisual，于是 requestAnimationFrame
    // 在测试环境里压根不存在。而 list.tsx 的滚动 settle 是靠 rAF 排帧的
    // （连续 5 帧高度不变才算落定，上限 90 帧）：文件里自己 stub 过就能跑，
    // 可一旦用例结束、stub 被还原，还在飞的那个定时器回调再碰 rAF 就是
    // ReferenceError —— 用例 3172 条全过，进程却以 exit 1 结束，报出一串
    // 「8 unhandled errors」。这不是测试写错，是环境少了一块浏览器事实，
    // 打开 pretendToBeVisual 让 jsdom 自己实现它，比每个文件各自 stub 靠谱。
    environmentOptions: { jsdom: { pretendToBeVisual: true } },
    // 固定测试时区。这不是「让 CI 变绿」的权宜：conversation-list 那类组件是按
    // **用户本地时区**渲染时间的（getMonth / getHours），用例里写死 `10-26 15:48`。
    // 本地是 UTC+8 就绿，GitHub runner 是 UTC 就收到 `10-26 07:48` —— 断言红的
    // 原因跟被测代码毫无关系，只跟机器摆在哪个机房有关。锁成产品受众所在的
    // UTC+8，「本地时间」在测试里才有唯一含义；断言本身一个字没动。
    env: { TZ: 'Asia/Shanghai' },
    // Scoped to src on purpose: the electron/*.test.ts files are node:test
    // suites (run by `npm run test:desktop:platforms`). When vitest collected
    // them it reported "No test suite found" — a silently unrun file.
    include: ['src/**/*.test.{ts,tsx}'],
    // `pool: 'vmThreads'`：jsdom 变成**每个 worker 建一次**，不再每个文件重建。
    // 默认 forks 池下 vitest 自己会报 "jsdom was created 365 times · 88s"，那 88 秒
    // 纯属白等；全量 environment 一项就占 40~55%，换池后这段塌下去。
    // 代价是 vm 上下文的全局更严：`window` / `location` 是只读宿主绑定，`vi.stubGlobal
    // ('window', …)` 与 `defineProperty(window, 'location', …)` 直接抛。旧用例里十来处
    // 整颗换 window 只为塞一个 `plobiDesktop`，已改成只挂那一个桥；self-heal 那次
    // `location.reload()` 改由 `ErrorBoundary` 的 `onStaleReload` 交出来。web streams
    // 不在 vm 上下文里，已在 `src/test/jsdom-globals.ts` 补齐。
    // `isolate: false` 更快但串味：同一批 45 文件里 10 个文件 142 例直接崩，不作候选。
    pool: 'vmThreads',
    setupFiles: ['./src/test/jsdom-globals.ts'],
    // The default 5s is a render-speed assumption this suite outgrew. A single
    // Settings case that mounts `providers-settings` / `model-settings` takes
    // ~2.5s here (jsdom + the radix/tailwind module graph), so with ~30 files
    // transforming in parallel the first case of an unlucky file crossed 5s and
    // reported a timeout that no isolated run could reproduce. Assertions still
    // fail on their own merits — this only stops load from being mistaken for a
    // broken component.
    testTimeout: 20000,
    // `findBy*` / `waitFor` 的等待上限**是另一件事**：`testTimeout` 管的是整条用例，
    // 异步等待的默认上限只有 **1 秒**。挂载 `providers-settings` 那一屏要 ~2.5 秒
    // ⇒ 全量并发（303 个文件一起跑）时第一档就被 1 秒判超时，
    // 而**单跑永远复现不了**（`providers-settings` 那两条红就是它，全量红、单跑绿）。
    // 这里把异步等待也放宽到 10 秒：断言仍按自己的判据红，只是「慢」不再被当成「坏」。
    asyncUtilTimeout: 10000,
    // 并发上限：vitest 默认 `fileParallelism: true` + `maxWorkers =
    // availableParallelism()`，本机 24 核就是 24 个 worker 同时转译 jsdom +
    // radix/tailwind 模块图，峰值内存直接压满（全量跑被 OOM kill）。
    // 这里钉死 4 路：单个 jsdom 文件峰值约 0.6~0.8GB，4 路落在 3GB 以内。
    maxWorkers: 4
  }
})
