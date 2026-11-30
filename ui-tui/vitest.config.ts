import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    exclude: ['dist/**', 'node_modules/**'],
    // 并发上限：同 web/，显式限流避免默认按核心数开满 worker。
    maxWorkers: 2
  }
})
