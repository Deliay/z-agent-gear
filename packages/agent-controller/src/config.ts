import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'fs';
import { parse, stringify } from 'smol-toml';
import { resolvePaths } from './service/paths.js';
import { enforceConfigPermissions } from './service/permissions.js';

/**
 * `~/.zag/config.toml` 读写。
 *
 * 路径按调用时解析（`service/paths.ts`），便于测试注入临时 HOME；
 * 配置含 Key/resumeToken，写入后统一收紧权限（POSIX 0600）。
 */

export interface ConfigData {
  key?: { value: string };
  server?: { endpoint: string };
  controller?: { name: string };
  resumeToken?: { value: string };
}

export function readConfig(): ConfigData {
  const { configFile } = resolvePaths();
  if (!existsSync(configFile)) {
    return {};
  }
  const content = readFileSync(configFile, 'utf-8');
  return parse(content) as ConfigData;
}

export function writeConfig(data: ConfigData): void {
  const { zagDir, configFile } = resolvePaths();
  if (!existsSync(zagDir)) {
    mkdirSync(zagDir, { recursive: true, mode: 0o700 });
  }
  // 配置含 Key/resumeToken：仅属主可读写（避免 world-readable 凭据落盘）。
  writeFileSync(configFile, stringify(data), { encoding: 'utf-8', mode: 0o600 });
  enforceConfigPermissions(configFile);
}

export function clearConfigKey(): void {
  const config = readConfig();
  delete config.key;
  writeConfig(config);
}

export function getKeyFromConfig(): string | undefined {
  const config = readConfig();
  return config.key?.value;
}

export function getEndpointFromConfig(): string | undefined {
  const config = readConfig();
  return config.server?.endpoint;
}

export function getControllerNameFromConfig(): string | undefined {
  const config = readConfig();
  return config.controller?.name;
}

export function saveKeyToConfig(key: string): void {
  const config = readConfig();
  config.key = { value: key };
  writeConfig(config);
}

export function saveEndpointToConfig(endpoint: string): void {
  const config = readConfig();
  config.server = { endpoint };
  writeConfig(config);
}

/**
 * 落盘 `controller.name`；读取优先级 `--name > 配置 > hostname()`（契约 §2.1）。
 */
export function saveControllerNameToConfig(name: string): void {
  const config = readConfig();
  config.controller = { name };
  writeConfig(config);
}

/**
 * 解析当前控制器的注册名：`--name` > 配置 > 主机名。
 */
export function resolveControllerName(cliName?: string, fallback?: string): string {
  return cliName || getControllerNameFromConfig() || fallback || '';
}

export function resolveKey(cliKey?: string): string | undefined {
  if (cliKey) return cliKey;
  const envKey = process.env.ZAG_CONTROLLER_KEY;
  if (envKey) return envKey;
  return getKeyFromConfig();
}

export function resolveEndpoint(cliEndpoint?: string): string | undefined {
  if (cliEndpoint) return cliEndpoint;
  const envEndpoint = process.env.ZAG_SERVER_ENDPOINT;
  if (envEndpoint) return envEndpoint;
  return getEndpointFromConfig();
}

export function getResumeTokenFromConfig(): string | undefined {
  const config = readConfig();
  return config.resumeToken?.value;
}

export function saveResumeTokenToConfig(token: string): void {
  const config = readConfig();
  config.resumeToken = { value: token };
  writeConfig(config);
}

export function clearResumeTokenFromConfig(): void {
  const config = readConfig();
  delete config.resumeToken;
  writeConfig(config);
}
