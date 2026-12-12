/**
 * 工作流黑板服务（纯函数优先，便于单测）。
 *
 * - 产物 key：`{nodeId}-{nodeName}-产物-{title}`
 * - 打回记录 key：`打回-{nodeId}-{序号}`，value 为 JSON（reason/fromNodeId/at）
 * - removeKey 将 entry 挪入 blackboardTrash（垃圾桶）
 * - blackboardUpdatedAt 记录每个 key 的最后更新时间（供 BlackboardEntry.updatedAt 使用）
 *
 * 存储层 key 编码：Mongoose `Map` 不允许 key 含 `.` 或以 `$` 开头
 * （否则 `Mongoose maps do not support keys that contain "."` 直接抛错）。
 * 节点名/产物标题来自用户输入（如 `1. 需求评审`、`README.md`、`$ref`），
 * 因此所有落库 key 统一做可逆百分号编码，对外 API 仍使用可读的逻辑 key。
 */

/** 支持黑板操作的最小实例结构（Mongoose 文档或测试 mock 均可满足） */
export interface BlackboardInstance {
  blackboard: Map<string, string>;
  blackboardTrash: Map<string, string>;
  blackboardUpdatedAt: Map<string, Date>;
  save?: () => Promise<unknown>;
}

const ARTIFACT_MARKER = '-产物';
const REJECT_KEY_PREFIX = '打回-';

const PERCENT = '%';
const ENCODED_PERCENT = '%25';
const DOT = '.';
const ENCODED_DOT = '%2E';
const DOLLAR = '$';
const ENCODED_DOLLAR = '%24';

/**
 * 逻辑 key → 存储 key：转义 `%`、`.` 与 `$`。
 * `%` 一并转义保证编码可逆（含字面量 `%2E` 的标题不会在解码时被误还原）。
 */
export function encodeBlackboardKey(key: string): string {
  return key
    .replace(/%/g, ENCODED_PERCENT)
    .replace(/\./g, ENCODED_DOT)
    .replace(/\$/g, ENCODED_DOLLAR);
}

/** 存储 key → 逻辑 key（encodeBlackboardKey 的逆运算） */
export function decodeBlackboardKey(key: string): string {
  return key.replace(/%(25|2E|24)/g, (_match: string, code: string) => {
    if (code === '25') return PERCENT;
    if (code === '2E') return DOT;
    return DOLLAR;
  });
}

/** 构造产物 key（逻辑 key，落库前由 putValue 编码）：`{nodeId}-{nodeName}-产物-{title}` */
export function artifactKey(nodeId: string, nodeName: string, title: string): string {
  return `${nodeId}-${nodeName}${ARTIFACT_MARKER}-${title}`;
}

/**
 * 兼容「逻辑 key」与「已编码存储 key」两种入参：
 * 优先命中原始 key（历史数据 / 内部直接读取），否则按逻辑 key 编码后查找。
 */
function resolveStoredKey(instance: BlackboardInstance, key: string): string {
  if (instance.blackboard.has(key) || instance.blackboardTrash.has(key)) return key;
  return encodeBlackboardKey(key);
}

export function getValue(instance: BlackboardInstance, key: string): string | null {
  return instance.blackboard.get(resolveStoredKey(instance, key)) ?? null;
}

/**
 * 写入黑板（逻辑 key），返回实际落库 key（编码后）。
 * 不触发 save，供引擎在同一次转移落库时复用。
 */
export function putValue(instance: BlackboardInstance, key: string, value: string): string {
  const storedKey = encodeBlackboardKey(key);
  instance.blackboard.set(storedKey, value);
  instance.blackboardUpdatedAt.set(storedKey, new Date());
  return storedKey;
}

export async function setValue(instance: BlackboardInstance, key: string, value: string): Promise<void> {
  putValue(instance, key, value);
  await instance.save?.();
}

/** 移除 key：entry 从黑板挪入垃圾桶，并更新时间 */
export async function removeKey(instance: BlackboardInstance, key: string): Promise<void> {
  const storedKey = resolveStoredKey(instance, key);
  if (!instance.blackboard.has(storedKey)) {
    throw new Error(`黑板中不存在 key「${key}」`);
  }
  const value = instance.blackboard.get(storedKey)!;
  instance.blackboard.delete(storedKey);
  instance.blackboardTrash.set(storedKey, value);
  instance.blackboardUpdatedAt.set(storedKey, new Date());
  await instance.save?.();
}

/** 当前黑板 keys（不含垃圾桶；返回可读逻辑 key） */
export function listKeys(instance: BlackboardInstance): string[] {
  return [...instance.blackboard.keys()].map((key) => decodeBlackboardKey(key));
}

/** 产物 key 前缀匹配：`{nodeId}-{nodeName}-产物`，仅返回当前黑板中该节点的产物 keys（逻辑 key） */
export function getArtifactKeys(instance: BlackboardInstance, nodeId: string, nodeName: string): string[] {
  const prefix = encodeBlackboardKey(`${nodeId}-${nodeName}${ARTIFACT_MARKER}`);
  return [...instance.blackboard.keys()]
    .filter((key) => key.startsWith(prefix))
    .map((key) => decodeBlackboardKey(key));
}

/**
 * 追加打回记录：key = `打回-{nodeId}-{序号}`（序号递增，含垃圾桶中的历史序号），
 * value 为 JSON { reason, fromNodeId, at }。
 * @returns 写入的逻辑 key
 */
export async function addRejectRecord(
  instance: BlackboardInstance,
  nodeId: string,
  reason: string,
  fromNodeId?: string | null,
): Promise<string> {
  const prefix = `${REJECT_KEY_PREFIX}${nodeId}-`;
  const storedPrefix = encodeBlackboardKey(prefix);
  let maxSeq = 0;
  for (const source of [instance.blackboard, instance.blackboardTrash]) {
    for (const key of source.keys()) {
      if (!key.startsWith(storedPrefix)) continue;
      const seq = Number(key.slice(storedPrefix.length));
      if (Number.isInteger(seq) && seq > maxSeq) maxSeq = seq;
    }
  }
  const key = `${prefix}${maxSeq + 1}`;
  const value = JSON.stringify({
    reason,
    fromNodeId: fromNodeId ?? null,
    at: new Date().toISOString(),
  });
  putValue(instance, key, value);
  await instance.save?.();
  return key;
}
