import { gql } from '@apollo/client'
import type { HarnessProtocolModeValue } from './types'
import { HARNESS_PROTOCOL_MODE_LABELS } from '@/lib/harness-config'

/**
 * Harness 平台配置（压缩指令 + 原生终端接管命令）。
 *
 * 契约见 `contracts/admin-harness.graphql`：`harnessconfigs` 由 admin-api 唯一写方维护，
 * 列表为「内置 + 保留内置 ACP + 自定义 Harness 全集」，主键为 `harnessKey`；未配置行由
 * 服务端以默认 `/compact` 归一返回。
 */

/** Harness 来源（契约 HarnessConfigSource）。 */
export type HarnessConfigSource = 'BUILTIN' | 'CUSTOM'

export type { HarnessProtocolModeValue }

export const DEFAULT_COMPACT_COMMAND = '/compact'

export { HARNESS_PROTOCOL_MODE_LABELS }

export interface HarnessConfigData {
  /** 小写 slug，同时是 ACP server type / 工作负载 harnessKey */
  harnessKey: string
  /** 展示名称（来自 Harness 工作负载，缺省回退工作负载名称） */
  displayName: string
  source: HarnessConfigSource
  compactCommand: string
  /** 运行形态（内置/保留内置恒 ACP） */
  protocolMode: HarnessProtocolModeValue
  /** 原生 TUI 接管命令模板（空 = 不支持终端接管；PTY_CLI 恒 []） */
  tuiAttachCommand: string[]
  /** 通用终端 CLI 启动命令模板（PTY_CLI 必填；ACP 恒 []） */
  ptyCliCommand: string[]
  /** Hook 环境变量名覆盖（仅 PTY_CLI 可非空） */
  hookEnvName: string | null
  updatedAt: string
}

/**
 * 字段级整体替换入参（契约 HarnessRuntimeConfigInput）：
 * 提供字段即整体替换；缺省 = 保持现值。
 */
export interface HarnessRuntimeConfigInputData {
  protocolMode?: HarnessProtocolModeValue | null
  tuiAttachCommand?: string[] | null
  ptyCliCommand?: string[] | null
  hookEnvName?: string | null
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
  runtime?: HarnessRuntimeConfigInputData
}

export const ADMIN_HARNESS_CONFIGS = gql`
  query AdminHarnessConfigs {
    adminHarnessConfigs {
      harnessKey
      displayName
      source
      compactCommand
      protocolMode
      tuiAttachCommand
      ptyCliCommand
      hookEnvName
      updatedAt
    }
  }
`

export const UPSERT_HARNESS_CONFIG = gql`
  mutation UpsertHarnessConfig(
    $harnessKey: String!
    $compactCommand: String!
    $runtime: HarnessRuntimeConfigInput
  ) {
    upsertHarnessConfig(harnessKey: $harnessKey, compactCommand: $compactCommand, runtime: $runtime) {
      harnessKey
      displayName
      source
      compactCommand
      protocolMode
      tuiAttachCommand
      ptyCliCommand
      hookEnvName
      updatedAt
    }
  }
`
