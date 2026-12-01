import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { CONTROLLER_VERSION } from './version.js';

interface PackageJson {
  name?: string;
  version?: string;
  dependencies?: Record<string, string>;
}

function readPackage(relativePath: string): PackageJson {
  return JSON.parse(readFileSync(resolve(process.cwd(), relativePath), 'utf-8')) as PackageJson;
}

const SELF = './package.json';
const CONTROLLER_API = '../../servers/controller-api/package.json';
const AGENT_WEB = '../../apps/agent-web/package.json';

describe('T-VER1 clientInfo 版本单源', () => {
  it('CONTROLLER_VERSION 与 agent-gear package.json 一致', () => {
    const own = readPackage(SELF);
    expect(CONTROLLER_VERSION).toBe(own.version);
  });
});

describe('T-SDK1 @agentclientprotocol/sdk 三包精确锁定 2.12.0', () => {
  it.each([
    ['agent-controller', SELF],
    ['controller-api', CONTROLLER_API],
    ['agent-web', AGENT_WEB],
  ])('%s 声明精确 2.12.0（禁 ^ 浮动）', (_name, path) => {
    const pkg = readPackage(path);
    expect(pkg.dependencies?.['@agentclientprotocol/sdk']).toBe('2.12.0');
  });
});
