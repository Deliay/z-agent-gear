/// <reference types="vitest/config" />

import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { playwright } from '@vitest/browser-playwright'
import { resolve } from 'path'

const proxyTarget = process.env.VITE_API_URL || process.env.VITE_BASE_URL || 'http://localhost:4000'
console.log(`Proxy to server ${proxyTarget}`)
export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      '@': resolve(__dirname, 'src'),
    },
  },
  server: {
    proxy: {
      '/graphql': {
        target: proxyTarget,
        changeOrigin: true,
      },
      '/api': {
        target: proxyTarget,
        changeOrigin: true,
        // 应用预览的 HMR WebSocket / Upgrade 与 REST 共用 /api 同源代理
        ws: true,
      },
    },
  },
  build: {
    rollupOptions: {
      output: {
        // 裁决 7：monaco 单列独立 chunk（动态 import 隔离，首屏不加载）
        manualChunks(id: string) {
          if (id.includes('node_modules') && id.includes('monaco-editor')) return 'monaco';
          // 裁决 C9：元素局部截图库仅按需懒加载，独立分包不进入首屏主 bundle
          if (id.includes('node_modules') && id.includes('html-to-image')) return 'html-to-image';
          return undefined;
        },
      },
    },
  },
  test: {
    projects: [
      {
        extends: true,
        test: {
          name: 'unit',
          globals: true,
          environment: 'jsdom',
          setupFiles: './vitest.setup.ts',
          include: ['src/**/*.test.{ts,tsx}'],
          exclude: ['src/**/*.browser.test.{ts,tsx}', 'node_modules', 'dist'],
        },
      },
      {
        extends: true,
        test: {
          name: 'browser',
          globals: true,
          setupFiles: './src/test/browser/setup.ts',
          include: ['src/**/*.browser.test.{ts,tsx}'],
          browser: {
            enabled: true,
            headless: true,
            provider: playwright(),
            instances: [{ browser: 'chromium' }],
          },
        },
      },
    ],
  },
})
