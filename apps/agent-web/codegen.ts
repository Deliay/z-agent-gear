import { readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import type { CodegenConfig } from '@graphql-codegen/cli'

const contractsDir = resolve(import.meta.dirname, '../../contracts')

// 加载全部非 admin-* 的前端契约（共 21 份），与 servers/agent-api 对齐；
// 多份契约中并存的 `type Query` / `type Mutation` 由 @graphql-tools/merge 自动合并。
const agentContractSchemas = readdirSync(contractsDir)
  .filter((file) => file.endsWith('.graphql') && !file.startsWith('admin-'))
  .sort()
  .map((file) => resolve(contractsDir, file))

const sharedPluginConfig = {
  useTypeImports: true,
  enumsAsTypes: true,
  strictScalars: true,
  scalars: {
    JSON: 'unknown',
  },
  skipTypename: false,
  nonOptionalTypename: false,
  dedupeFragments: true,
}

const config: CodegenConfig = {
  overwrite: true,
  schema: agentContractSchemas,
  documents: ['src/**/*.{ts,tsx}', '!src/graphql/generated/**', '!src/**/*.{test,spec}.{ts,tsx}'],
  ignoreNoDocuments: false,
  generates: {
    'src/graphql/generated/schema.ts': {
      plugins: ['typescript'],
      config: sharedPluginConfig,
    },
    'src/graphql/generated/operations.ts': {
      plugins: ['typescript-operations'],
      config: sharedPluginConfig,
    },
  },
}

export default config
