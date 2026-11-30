import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import path from "path";

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  test: {
    environment: "node",
    include: ["src/**/*.test.{ts,tsx}"],
    // 并发上限：vitest 默认按可用核心数开满 worker（本机 24 核 => 24 个进程
    // 同时加载 node 模块图），单进程峰值不高但数量叠起来照样把内存打满。
    // 1~2 路对这套用例的墙钟时间几乎没有影响，却把峰值钉在可控区间。
    maxWorkers: 2,
  },
});
