import {
  CONTAINER_ID_LABEL,
  type DeleteJobOptions,
  type K8sClient,
  type K8sJobEvent,
  type K8sJobInfo,
  type K8sJobManifest,
  type K8sResourceRequirements,
} from './k8s-client.js';

export const WORKER_LABEL_KEY = 'app';
export const WORKER_LABEL_VALUE = 'zag-worker';
export const WORKER_LABEL_SELECTOR = `${WORKER_LABEL_KEY}=${WORKER_LABEL_VALUE}`;
export const TTL_SECONDS_AFTER_FINISHED = 600;
export const DELETE_MAX_ATTEMPTS = 3;

/**
 * 工作容器资源约束：容器内含 dockerd，必须显式限制以免吃满节点。
 * request 为调度预留（0.1 vCPU / 256Mi），limit 为资源耗尽时的硬上限（4 vCPU / 8Gi）。
 */
export const JOB_RESOURCES = {
  requests: { cpu: '0.1', memory: '256Mi' },
  limits: { cpu: '4', memory: '8Gi' },
} as const;

/**
 * 将 PUBLIC_WS_ENDPOINT 规范化为 `wss://<host>/worker`。
 * PUBLIC_WS_ENDPOINT **只允许 host(:port)**（协议可选、尾部斜杠可省、`/worker` 可显式给出）；
 * 若携带其它路径（如 `host/gateway`）会拼出 `wss://host/gateway/worker`，namespace 变成
 * `/gateway/worker` 永远注册不上，故 fail-fast 抛错（建议 F）。
 * 一次性 token **不放入 URL**（避免进入 ingress/中间层 access log，问题 11），
 * 改由 worker 经 Socket.IO 握手 `auth.token` 携带（见 agent-controller connectToServer）。
 */
export function buildServerEndpoint(publicWsEndpoint: string): string {
  const raw = (publicWsEndpoint ?? '').trim();
  const withProtocol = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `wss://${raw}`;

  let url: URL;
  try {
    url = new URL(withProtocol);
  } catch {
    url = new URL(`wss://${raw.replace(/^\/+/, '')}`);
  }

  if (url.protocol === 'http:') url.protocol = 'ws:';
  else if (url.protocol === 'https:') url.protocol = 'wss:';
  else if (url.protocol !== 'ws:' && url.protocol !== 'wss:') url.protocol = 'wss:';

  url.hash = '';
  url.search = '';

  const trimmedPath = url.pathname.replace(/\/+$/, '');
  if (!trimmedPath) {
    url.pathname = '/worker';
  } else if (trimmedPath === '/worker') {
    url.pathname = trimmedPath;
  } else {
    throw new Error(
      `PUBLIC_WS_ENDPOINT must be a host(:port) without a path ` +
        `(got path "${trimmedPath}"); the "/worker" namespace is appended automatically`,
    );
  }

  return url.toString();
}

export interface JobManagerConfig {
  namespace: string;
  image: string;
  runtimeClassName?: string;
  publicWsEndpoint: string;
  /** 工作容器临时存储上限（仅 limits，不设 requests）；缺省 `10Gi`，由 `JOB_EPHEMERAL_STORAGE` 注入。 */
  ephemeralStorage?: string;
  /** archiver 镜像（归档恢复 initContainer 使用；缺省时恢复挂载不可用）。 */
  archiverImage?: string;
}

/**
 * 云存储挂载参数（契约 A.2.2）：携带时 Pod 挂 `/home/worker` + `fsGroup`，
 * 恢复时注入 `storage-restore` initContainer；**缺省时 manifest 与现状逐字节一致**。
 */
export interface JobStorageSpec {
  pvcName: string;
  /** 归档卷名称（仅 restore 时使用）。 */
  archivePvcName?: string | null;
  /** 本次启动恢复的归档完整路径（`/archive/<ws>/<storage>/<file>`）。 */
  restorePath?: string | null;
  /** 覆盖 JobManagerConfig.archiverImage（测试/多镜像场景）。 */
  archiverImage?: string | null;
}

export interface CreateJobInput {
  jobName: string;
  containerId: string;
  token: string;
  /** 可选覆盖基础镜像（缺省回落 JobManagerConfig.image）。 */
  image?: string;
  /**
   * 追加 env（`ZAG_*`）：仅 harness 使用；基础两项 `ZAG_SERVER_ENDPOINT` /
   * `ZAG_CONTROLLER_KEY` 始终由本模块注入且顺序在前。
   */
  env?: Record<string, string>;
  /** 云存储挂载（可选；缺省不改变 manifest）。 */
  storage?: JobStorageSpec | null;
  /**
   * 容器规格资源（可选）：
   * - `undefined`（缺省）→ 现状 `JOB_RESOURCES` + `cfg.ephemeralStorage ?? '10Gi'`（逐字不变）；
   * - `null` → 全零规格，Job 不设置 `resources`（requests/limits 均省略）；
   * - 对象 → CPU/内存/临时存储按规格下发 limits，requests 保持现状小值。
   */
  resources?: JobSpecResources | null;
}

/** 规格资源（由容器服务按规格快照计算）。 */
export interface JobSpecResources {
  cpu: number;
  memoryGi: number;
  ephemeralStorageGi: number;
}

/** 云容器主目录固定挂载点（整块存储即 worker 主目录；提案实现点 3）。 */
export const STORAGE_HOME_MOUNT_PATH = '/home/worker';

/** 恢复 initContainer 脚本：解压归档到目标卷（`tar -xjf` = bzip2）。
 *  镜像入口 `MODE=restore` 为唯一生效实现；此常量保留用于文档/单测口径说明。 */
export const STORAGE_RESTORE_SCRIPT = [
  'set -euo pipefail',
  'tar -xjf "$RESTORE_FILE" -C /target',
  'echo "ZAG_RESTORE_DONE"',
].join('\n');

export class K8sJobManager {
  /** 规范化后的 worker 对外地址；构造时即校验，非法 PUBLIC_WS_ENDPOINT fail-fast（建议 F）。 */
  private readonly serverEndpoint: string;

  constructor(
    private readonly client: K8sClient,
    private readonly cfg: JobManagerConfig,
  ) {
    this.serverEndpoint = buildServerEndpoint(cfg.publicWsEndpoint);
  }

  /**
   * 资源段选择（契约 A.2.2）：
   * - `undefined` → 现状常量 + `cfg.ephemeralStorage ?? '10Gi'`（逐字不变）；
   * - `null` → 不设置 resources（全零「不限制」规格）；
   * - 普通 → limits 按规格、requests 保持现状小值（D1/D2）。
   */
  private buildResources(
    resources: JobSpecResources | null | undefined,
  ): { resources?: K8sResourceRequirements } {
    if (resources === undefined) {
      return {
        resources: {
          requests: { ...JOB_RESOURCES.requests },
          limits: {
            ...JOB_RESOURCES.limits,
            'ephemeral-storage': this.cfg.ephemeralStorage ?? '10Gi',
          },
        },
      };
    }
    if (resources === null) return {};
    return {
      resources: {
        requests: { ...JOB_RESOURCES.requests },
        limits: {
          cpu: String(resources.cpu),
          memory: `${resources.memoryGi}Gi`,
          'ephemeral-storage': `${resources.ephemeralStorageGi}Gi`,
        },
      },
    };
  }

  buildManifest(input: CreateJobInput): K8sJobManifest {
    const labels: Record<string, string> = {
      [WORKER_LABEL_KEY]: WORKER_LABEL_VALUE,
      [CONTAINER_ID_LABEL]: input.containerId,
    };
    const serverEndpoint = this.serverEndpoint;

    const spec: K8sJobManifest['spec'] = {
      backoffLimit: 0,
      // 最长运行时间无限制：不设置 activeDeadlineSeconds，避免活跃容器被 K8s 到期强杀；
      // 回收由销毁链路（post 批次 + shutdown + 删除 Job）与超时/心跳巡检负责。
      ttlSecondsAfterFinished: TTL_SECONDS_AFTER_FINISHED,
      template: {
        metadata: { labels },
        spec: {
          restartPolicy: 'Never',
          // 纵深防御：工作容器不需要集群 API 权限，禁止自动挂载 ServiceAccount token（C-6）。
          automountServiceAccountToken: false,
          containers: [
            {
              name: 'worker',
              image: input.image?.trim() || this.cfg.image,
              env: [
                { name: 'ZAG_SERVER_ENDPOINT', value: serverEndpoint },
                { name: 'ZAG_CONTROLLER_KEY', value: input.token },
                ...Object.entries(input.env ?? {}).map(([name, value]) => ({ name, value })),
              ],
              ...this.buildResources(input.resources),
            },
          ],
        },
      },
    };
    if (this.cfg.runtimeClassName) {
      spec.template.spec.runtimeClassName = this.cfg.runtimeClassName;
      // sysbox 要求 Pod 停用 host user namespace，否则 sandbox 创建失败
      // （见 K8sJobManifest.spec.template.spec.hostUsers 注释）。
      spec.template.spec.hostUsers = false;
    }

    // 云存储挂载（T-CC-J1/J2）：仅在携带 storage 时追加，未携带时 manifest 保持原样。
    const storage = input.storage;
    if (storage) {
      spec.template.spec.securityContext = {
        fsGroup: 1000,
        fsGroupChangePolicy: 'OnRootMismatch',
      };
      const volumes: NonNullable<K8sJobManifest['spec']['template']['spec']['volumes']> = [
        {
          name: 'storage',
          persistentVolumeClaim: { claimName: storage.pvcName },
        },
      ];
      spec.template.spec.containers[0]!.volumeMounts = [
        { name: 'storage', mountPath: STORAGE_HOME_MOUNT_PATH },
      ];
      const restorePath = storage.restorePath;
      if (restorePath) {
        const archiverImage = storage.archiverImage ?? this.cfg.archiverImage ?? '';
        volumes.push({
          name: 'archive',
          persistentVolumeClaim: {
            claimName: storage.archivePvcName ?? '',
            readOnly: true,
          },
        });
        spec.template.spec.initContainers = [
          {
            name: 'storage-restore',
            image: archiverImage,
            command: ['/usr/local/bin/archiver-entrypoint.sh'],
            env: [
              { name: 'MODE', value: 'restore' },
              { name: 'RESTORE_FILE', value: restorePath },
              { name: 'TARGET_DIR', value: '/target' },
            ],
            resources: { limits: { cpu: '2', memory: '2Gi' } },
            volumeMounts: [
              { name: 'storage', mountPath: '/target' },
              { name: 'archive', mountPath: '/archive', readOnly: true },
            ],
          },
        ];
      }
      spec.template.spec.volumes = volumes;
    }

    return {
      apiVersion: 'batch/v1',
      kind: 'Job',
      metadata: {
        name: input.jobName,
        namespace: this.cfg.namespace,
        labels,
      },
      spec,
    };
  }

  async createJob(input: CreateJobInput): Promise<K8sJobManifest> {
    const manifest = this.buildManifest(input);
    await this.client.createJob(manifest);
    return manifest;
  }

  async getJob(name: string): Promise<K8sJobInfo | null> {
    return this.client.getJob(name);
  }

  async listJobs(): Promise<K8sJobInfo[]> {
    return this.client.listJobs(WORKER_LABEL_SELECTOR);
  }

  /**
   * 默认 Foreground 删除，失败重试 2 次（共 3 次）后回退 Background，确保资源回收。
   */
  async deleteJob(name: string, options?: DeleteJobOptions): Promise<void> {
    const primary = options?.propagationPolicy ?? 'Foreground';
    const first = await this.tryDelete(name, primary);
    if (first.ok) return;

    if (primary === 'Foreground') {
      const fallback = await this.tryDelete(name, 'Background');
      if (fallback.ok) return;
      throw fallback.error;
    }
    throw first.error;
  }

  private async tryDelete(
    name: string,
    propagationPolicy: 'Foreground' | 'Background',
  ): Promise<{ ok: true } | { ok: false; error: unknown }> {
    let lastError: unknown;
    for (let attempt = 0; attempt < DELETE_MAX_ATTEMPTS; attempt += 1) {
      try {
        await this.client.deleteJob(name, { propagationPolicy });
        return { ok: true };
      } catch (err) {
        lastError = err;
      }
    }
    return { ok: false, error: lastError };
  }

  watchJobs(
    onEvent: (event: K8sJobEvent) => void,
    onClose?: (error?: unknown) => void,
  ): Promise<() => void> {
    return this.client.watchJobs(WORKER_LABEL_SELECTOR, onEvent, onClose);
  }
}
