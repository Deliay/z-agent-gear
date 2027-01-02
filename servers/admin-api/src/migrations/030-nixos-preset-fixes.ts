import { logger } from '../observability/logger.js';
import { CloudWorkload } from '../models/cloud-workload.js';
import {
  ASPIRE_NIXOS_SCRIPT,
  DOCKER_NIXOS_SCRIPT,
  GITHUB_NIXOS_SCRIPT,
  PLAYWRIGHT_NIXOS_SCRIPT,
} from './028-container-workloads-and-nixos.js';
import {
  PLAYWRIGHT_DOWNLOAD_HOST_DEFAULT,
  PLAYWRIGHT_NIXOS_SCRIPT_V2,
} from './029-nixos-runtime-refresh.js';
import {
  ASPIRE_NIXOS_PARAM_SCHEMA,
  ASPIRE_NIXOS_SCRIPT_V2,
  DOCKER_NIXOS_PARAM_SCHEMA,
  DOCKER_NIXOS_SCRIPT_V2,
  GITHUB_NIXOS_PARAM_SCHEMA,
  GITHUB_NIXOS_SCRIPT_V2,
  PLAYWRIGHT_NIXOS_PARAM_SCHEMA,
  PLAYWRIGHT_NIXOS_SCRIPT_V3,
  type NixosPresetParamDefinition,
} from './nixos-preset-scripts.js';

const log = logger.child({ component: 'migration/030-nixos-preset-fixes' });

/**
 * 030-nixos-preset-fixes：刷新 4 条 NixOS 预置标准工作负载脚本并补齐缺失参数。
 *
 * 刷新口径（实现计划 §3.2.1 / D1 / D3 / D4 / D5 / D12）：
 * - 仅按 `presetKey + workloadKind='standard' + isPreset:true` 定位（不按 name 回退、不创建）；
 *   查不到（含非 standard/非 preset/已删除）记录 `missing_skipped` 跳过，不重建；
 * - `initScript` 严格字节匹配历史集合才刷新；已是目标脚本进入参数补齐；其余（含 null/管理员定制）
 *   记录 `customized_skipped` 整条跳过（脚本与参数都不动）；
 * - `playwright-nixos` 历史集合包含 028 V1 与 029 V2；缺参默认值复用 029 公开镜像常量；
 * - 参数仅按 key 追加缺失项，保留既有顺序/默认值/options/label，不覆盖管理员已有 key；
 * - 有变更才以含当前 `initScript` 的条件执行 `updateOne`；并发变更 0 匹配不覆写；
 * - 不修改 `name`/`presetKey`/`dependsOnWorkloadIds`/`workloadKind`/`isPreset`/`visibility` 等；
 * - 结构化日志事件：`script_refreshed`/`params_refreshed`/`already_current`/`customized_skipped`/
 *   `missing_skipped`，不输出脚本全文或敏感信息。
 */
export const name = '030-nixos-preset-fixes';

interface PresetFixTarget {
  presetKey: string;
  oldScripts: readonly string[];
  newScript: string;
  paramSchema: readonly NixosPresetParamDefinition[];
}

export const NIXOS_PRESET_FIX_TARGETS: readonly PresetFixTarget[] = [
  {
    presetKey: 'github-nixos',
    oldScripts: [GITHUB_NIXOS_SCRIPT],
    newScript: GITHUB_NIXOS_SCRIPT_V2,
    paramSchema: GITHUB_NIXOS_PARAM_SCHEMA,
  },
  {
    presetKey: 'playwright-nixos',
    oldScripts: [PLAYWRIGHT_NIXOS_SCRIPT, PLAYWRIGHT_NIXOS_SCRIPT_V2],
    newScript: PLAYWRIGHT_NIXOS_SCRIPT_V3,
    paramSchema: PLAYWRIGHT_NIXOS_PARAM_SCHEMA,
  },
  {
    presetKey: 'docker-nixos',
    oldScripts: [DOCKER_NIXOS_SCRIPT],
    newScript: DOCKER_NIXOS_SCRIPT_V2,
    paramSchema: DOCKER_NIXOS_PARAM_SCHEMA,
  },
  {
    presetKey: 'aspire-nixos',
    oldScripts: [ASPIRE_NIXOS_SCRIPT],
    newScript: ASPIRE_NIXOS_SCRIPT_V2,
    paramSchema: ASPIRE_NIXOS_PARAM_SCHEMA,
  },
];

interface WorkloadDoc {
  _id: unknown;
  initScript?: string | null;
  paramSchema?: Array<Record<string, unknown>> | null;
}

function cloneParamDefinition(def: NixosPresetParamDefinition): Record<string, unknown> {
  return {
    key: def.key,
    label: def.label,
    type: def.type,
    options: [...def.options],
    defaultValue: def.defaultValue,
  };
}

export async function run(): Promise<void> {
  let scriptRefreshed = 0;
  let paramsRefreshed = 0;
  let alreadyCurrent = 0;
  let customizedSkipped = 0;
  let missingSkipped = 0;

  for (const target of NIXOS_PRESET_FIX_TARGETS) {
    const doc = (await CloudWorkload.findOne({
      presetKey: target.presetKey,
      workloadKind: 'standard',
      isPreset: true,
    }).lean()) as WorkloadDoc | null;

    if (!doc) {
      missingSkipped += 1;
      log.warn(
        { event: 'missing_skipped', presetKey: target.presetKey },
        'nixos preset workload not found or not a standard preset, skipping (not recreated)',
      );
      continue;
    }

    const workloadId = String(doc._id);
    const currentScript = typeof doc.initScript === 'string' ? doc.initScript : null;
    let scriptChanged = false;

    if (currentScript === target.newScript) {
      scriptChanged = false;
    } else if (currentScript !== null && target.oldScripts.includes(currentScript)) {
      scriptChanged = true;
    } else {
      customizedSkipped += 1;
      log.warn(
        { event: 'customized_skipped', presetKey: target.presetKey, workloadId },
        'nixos preset initScript customized by admin, skipping script and params',
      );
      continue;
    }

    const existingParams = Array.isArray(doc.paramSchema) ? doc.paramSchema : [];
    const mergedParams = existingParams.map((param) => ({ ...param }));
    const existingKeys = new Set(
      existingParams
        .map((param) => (param && typeof param.key === 'string' ? param.key : null))
        .filter((key): key is string => key !== null),
    );
    let paramsChanged = false;
    for (const def of target.paramSchema) {
      if (existingKeys.has(def.key)) continue;
      mergedParams.push(cloneParamDefinition(def));
      existingKeys.add(def.key);
      paramsChanged = true;
    }

    if (!scriptChanged && !paramsChanged) {
      alreadyCurrent += 1;
      log.info(
        { event: 'already_current', presetKey: target.presetKey, workloadId },
        'nixos preset workload already up-to-date',
      );
      continue;
    }

    const result = await CloudWorkload.updateOne(
      {
        _id: doc._id,
        workloadKind: 'standard',
        isPreset: true,
        initScript: currentScript,
      },
      {
        $set: {
          initScript: target.newScript,
          paramSchema: mergedParams,
        },
      },
    );

    if (result.modifiedCount === 0) {
      log.warn(
        { event: 'concurrent_skipped', presetKey: target.presetKey, workloadId },
        'nixos preset workload changed concurrently, skipping',
      );
      continue;
    }

    if (scriptChanged) {
      scriptRefreshed += 1;
      log.info(
        { event: 'script_refreshed', presetKey: target.presetKey, workloadId },
        'nixos preset initScript refreshed',
      );
    }
    if (paramsChanged) {
      paramsRefreshed += 1;
      log.info(
        { event: 'params_refreshed', presetKey: target.presetKey, workloadId },
        'nixos preset paramSchema missing keys appended',
      );
    }
  }

  log.info(
    {
      scriptRefreshed,
      paramsRefreshed,
      alreadyCurrent,
      customizedSkipped,
      missingSkipped,
    },
    'nixos preset fixes migration completed',
  );
}

/** 供测试/文档引用的公开镜像默认源（来自 029，不重复定义）。 */
export { PLAYWRIGHT_DOWNLOAD_HOST_DEFAULT };
