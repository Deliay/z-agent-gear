import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { ApolloProvider } from '@apollo/client/react'
import { createApolloClient } from './lib/apollo'
import { resolveApiBase } from './lib/api-base'
import { pruneExpiredReviewDrafts } from './lib/review-draft'
import { logger } from './lib/logger'
import { registerServiceWorker } from './lib/pwa'
import '@fontsource-variable/geist'
import './index.css'
import App from './App.tsx'

// Service Worker 注册不阻塞首屏：load 后异步执行，失败静默（仅影响后台推送能力）。
window.addEventListener('load', () => {
  void registerServiceWorker()
})

function renderApp(apiBase: string) {
  const client = createApolloClient(apiBase)

  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <ApolloProvider client={client}>
        <App />
      </ApolloProvider>
    </StrictMode>,
  )
}

async function bootstrap() {
  const root = document.getElementById('root')
  // 探测最坏耗时 2s，先给出加载占位，避免启动期白屏。
  if (root) root.textContent = '加载中…'

  // #757 D15：启动扫描过期评审草稿；异常不阻塞渲染
  try {
    const removed = pruneExpiredReviewDrafts()
    if (removed > 0) logger.info({ removed }, '[review-draft] pruned expired drafts')
  } catch (error) {
    logger.warn({ err: error }, '[review-draft] prune failed')
  }

  let apiBase: string
  try {
    apiBase = await resolveApiBase()
  } catch (error) {
    // 解析异常（如隐私模式/沙箱下 sessionStorage 不可用）时降级，避免白屏。
    logger.error({ err: error }, '[bootstrap] resolveApiBase failed, falling back to env')
    apiBase = import.meta.env.VITE_API_URL || ''
  }

  renderApp(apiBase)
}

bootstrap()
