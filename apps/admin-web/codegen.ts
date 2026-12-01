import { readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import type { CodegenConfig } from '@graphql-codegen/cli'

const contractsDir = resolve(import.meta.dirname, '../../contracts')

// 加载全部 admin-*.graphql 契约（共 10 份），与 servers/admin-api 对齐；
// @graphql-tools/merge 会自动合并多文件 `type Query`/`type Mutation` 及重复定义的类型
// （如 admin-billing.graphql 与 admin-llm.graphql 的 Model/Provider/ModelPricing 等，并保留 Model.contextLength）。
const adminContractSchemas = readdirSync(contractsDir)
  .filter((file) => file.endsWith('.graphql') && file.startsWith('admin-'))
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
  schema: adminContractSchemas,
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
