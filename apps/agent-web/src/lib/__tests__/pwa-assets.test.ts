/// <reference types="node" />
import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const publicDir = resolve(dirname(fileURLToPath(import.meta.url)), '../../../public');

function readPublic(path: string): string {
  return readFileSync(resolve(publicDir, path), 'utf8');
}

function readJson<T>(path: string): T {
  return JSON.parse(readPublic(path)) as T;
}

interface ManifestIcon {
  src: string;
  sizes: string;
  type: string;
  purpose?: string;
}

interface Manifest {
  name: string;
  short_name: string;
  start_url: string;
  scope: string;
  display: string;
  background_color: string;
  theme_color: string;
  icons: ManifestIcon[];
}

describe('T-NTF1 PWA 静态资源', () => {
  it('manifest.webmanifest 声明独立应用、主题色与三张图标', () => {
    const manifest = readJson<Manifest>('manifest.webmanifest');

    expect(manifest.name).toBe('ZeroAsh Agent Gear');
    expect(manifest.short_name).toBe('ZAG');
    expect(manifest.start_url).toBe('/');
    expect(manifest.scope).toBe('/');
    expect(manifest.display).toBe('standalone');
    expect(manifest.background_color).toMatch(/^#[0-9a-fA-F]{6}$/);
    expect(manifest.theme_color).toMatch(/^#[0-9a-fA-F]{6}$/);

    const sizes = manifest.icons.map((icon) => icon.sizes);
    expect(sizes).toEqual(expect.arrayContaining(['192x192', '512x512', '512x512']));
    expect(manifest.icons.some((icon) => icon.purpose?.includes('maskable'))).toBe(true);
    expect(manifest.icons.every((icon) => icon.type === 'image/png')).toBe(true);
    for (const icon of manifest.icons) {
      expect(existsSync(resolve(publicDir, icon.src.replace(/^\//, '')))).toBe(true);
    }
  });

  it('三尺寸图标与 apple-touch-icon 均为有效 PNG 且尺寸符合声明', () => {
    const expected: Array<[string, number]> = [
      ['/pwa/icon-192.png', 192],
      ['/pwa/icon-512.png', 512],
      ['/pwa/icon-maskable-512.png', 512],
      ['/pwa/apple-touch-icon-180.png', 180],
    ];

    for (const [path, size] of expected) {
      const absolute = resolve(publicDir, path.replace(/^\//, ''));
      expect(existsSync(absolute), `${path} should exist`).toBe(true);
      expect(statSync(absolute).size).toBeGreaterThan(0);

      const buffer = readFileSync(absolute);
      // PNG 魔数
      expect(Array.from(buffer.subarray(0, 8))).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
      // IHDR 宽高（大端 uint32，偏移 16/20）
      expect(buffer.readUInt32BE(16)).toBe(size);
      expect(buffer.readUInt32BE(20)).toBe(size);
    }
  });

  it('sw.js 监听 push/notificationclick 且不注册 fetch 缓存劫持', () => {
    const source = readPublic('sw.js');

    expect(source).toContain("addEventListener('push'");
    expect(source).toContain("addEventListener('notificationclick'");
    expect(source).toContain('showNotification');
    expect(source).toContain('skipWaiting');
    expect(source).toContain('clients.claim');
    expect(source).toContain('openWindow');
    expect(source).toContain('needsYouKey');
    expect(source).toContain('workspaceId');
    expect(source).toContain('/needs-you?focus=');
    expect(source).toContain('new URL(candidate');
    expect(source).toContain('parsed.origin !== self.location.origin');
    expect(source).not.toContain("addEventListener('fetch'");
  });
});
