import { gql } from '@apollo/client'

/**
 * Harness 平台配置（压缩指令）。
 *
 * 契约见 `contracts/admin-harness.graphql`：`harnessconfigs` 由 admin-api 唯一写方维护，
 * 列表为「内置 + 自定义 Harness 全集」，主键为 `harnessKey`；未配置行由服务端以默认
 * `/compact` 归一返回。
 */

/** Harness 来源（契约 HarnessConfigSource）。 */
export type HarnessConfigSource = 'BUILTIN' | 'CUSTOM'

export const DEFAULT_COMPACT_COMMAND = '/compact'

export interface HarnessConfigData {
  /** 小写 slug，同时是 ACP server type / 工作负载 harnessKey */
  harnessKey: string
  /** 展示名称（来自 Harness 工作负载，缺省回退工作负载名称） */
  displayName: string
  source: HarnessConfigSource
  compactCommand: string
  updatedAt: string
}

export interface AdminHarnessConfigsData {
  adminHarnessConfigs: HarnessConfigData[]
}

export interface UpsertHarnessConfigData {
  upsertHarnessConfig: HarnessConfigData
}

export interface UpsertHarnessConfigVariables {
  harnessKey: string
  compactCommand: string
}

export const ADMIN_HARNESS_CONFIGS = gql`
  query AdminHarnessConfigs {
    adminHarnessConfigs {
      harnessKey
      displayName
      source
      compactCommand
      updatedAt
    }
  }
`

export const UPSERT_HARNESS_CONFIG = gql`
  mutation UpsertHarnessConfig($harnessKey: String!, $compactCommand: String!) {
    upsertHarnessConfig(harnessKey: $harnessKey, compactCommand: $compactCommand) {
      harnessKey
      displayName
      source
      compactCommand
      updatedAt
    }
  }
`
