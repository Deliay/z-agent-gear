import { describe, it, expect } from 'vitest';
import { buildSystemdUnit } from './systemd-unit.js';
import { buildLaunchdPlist } from './launchd-plist.js';
import { buildTaskSchedulerXml } from './task-scheduler-xml.js';
import { buildLaunchHiddenVbs, extractVbsRunLine, hasBalancedDoubleQuotes } from './launch-hidden-vbs.js';
import type { TemplateInput } from '../types.js';

const input: TemplateInput = {
  nodePath: '/opt/node/bin/node',
  entryPath: '/home/u/.npm-global/lib/node_modules/agent-gear/dist/index.js',
  pathEnv: '/opt/node/bin:/home/u/.npm-global/bin:/usr/bin:/bin',
  workingDirectory: '/home/u',
  logFile: '/home/u/.zag/logs/agent-gear.log',
  windowsWrapperFile: 'C:\\Users\\u\\.zag\\run\\launch-hidden.vbs',
};

describe('三平台守护模板（T-SVC2 / D21）', () => {
  it('systemd unit：绝对路径 ExecStart + --service-managed + PATH + Restart', () => {
    const unit = buildSystemdUnit(input);
    expect(unit).toContain(
      'ExecStart="/opt/node/bin/node" "/home/u/.npm-global/lib/node_modules/agent-gear/dist/index.js" --service-managed',
    );
    expect(unit).toContain('Environment="PATH=/opt/node/bin:/home/u/.npm-global/bin:/usr/bin:/bin"');
    expect(unit).toContain('Restart=always');
    expect(unit).toContain('RestartSec=5');
    expect(unit).toContain('WantedBy=default.target');
    expect(unit.trimEnd().split('\n').find((l) => l.startsWith('ExecStart='))?.endsWith('--service-managed')).toBe(true);
  });

  it('systemd：含空格的 node/入口/工作目录全部加引号（不被拆词）', () => {
    const unit = buildSystemdUnit({
      ...input,
      nodePath: '/opt/my node/bin/node',
      entryPath: '/home/u/agent gear/dist/index.js',
      workingDirectory: '/home/u/my work',
    });
    expect(unit).toContain('ExecStart="/opt/my node/bin/node" "/home/u/agent gear/dist/index.js" --service-managed');
    expect(unit).toContain('WorkingDirectory="/home/u/my work"');
  });

  it('launchd plist：ProgramArguments 含绝对路径 + --service-managed；KeepAlive/RunAtLoad/日志路径', () => {
    const plist = buildLaunchdPlist(input);
    expect(plist).toContain('<string>/opt/node/bin/node</string>');
    expect(plist).toContain('<string>/home/u/.npm-global/lib/node_modules/agent-gear/dist/index.js</string>');
    expect(plist).toContain('<string>--service-managed</string>');
    expect(plist).toContain('<key>KeepAlive</key>');
    expect(plist).toContain('<key>RunAtLoad</key>');
    expect(plist).toContain('<string>/home/u/.zag/logs/agent-gear.log</string>');
    expect(plist).toContain('<key>PATH</key>');
    expect(plist).toContain('com.zeroash.agent-gear');
  });

  it('Task Scheduler XML：声明 UTF-8 且可被 UTF-8 严格解码', () => {
    const xml = buildTaskSchedulerXml({ wrapperPath: 'C:\\Users\\u\\.zag\\run\\launch-hidden.vbs', userId: 'u' });
    expect(xml).toContain('<?xml version="1.0" encoding="UTF-8"?>');
    expect(xml).not.toContain('UTF-16');
    // 严格解码：非法 UTF-8 会抛错
    const decoder = new TextDecoder('utf-8', { fatal: true });
    expect(() => decoder.decode(Buffer.from(xml, 'utf-8'))).not.toThrow();
    expect(xml).toContain('<LogonTrigger>');
    expect(xml).toContain('<RestartOnFailure>');
    expect(xml).toContain('<Count>3</Count>');
    expect(xml).toContain('<Interval>PT1M</Interval>');
    expect(xml).toContain('<Command>wscript</Command>');
    expect(xml).toContain('//B //Nologo');
    expect(xml).toContain('launch-hidden.vbs');
  });

  it('VBS：引号配平、Chr(34) 拼装、隐藏窗口启动 node+entry+--service-managed', () => {
    const vbs = buildLaunchHiddenVbs({
      nodePath: 'C:\\Program Files\\nodejs\\node.exe',
      entryPath: 'C:\\Users\\u\\AppData\\Roaming\\npm\\node_modules\\agent-gear\\dist\\index.js',
      logFile: 'C:\\Users\\u\\.zag\\logs\\agent-gear.log',
    });
    // 每一行双引号必须成对（VBS 字符串字面量）
    for (const line of vbs.split(/\r?\n/)) {
      expect(hasBalancedDoubleQuotes(line), `unbalanced quotes: ${line}`).toBe(true);
    }
    const runLine = extractVbsRunLine(vbs);
    expect(runLine).toBe('shell.Run cmd, 0, False');
    // 不再把整条命令拼进 shell.Run 字符串（避免 15 个引号的歧义）
    expect(runLine).not.toContain('"');
    expect(vbs).toContain('q = Chr(34)');
    expect(vbs).toContain('& q & q &');
    expect(vbs).toContain('--service-managed');
    expect(vbs).toContain('2>&1');
    expect(vbs).toContain('agent-gear.log');
    expect(vbs).toContain(' 0, False');
  });

  it('VBS：路径含双引号时仍保持引号配平（双写转义）', () => {
    const vbs = buildLaunchHiddenVbs({
      nodePath: 'C:\\odd"path\\node.exe',
      entryPath: 'C:\\entry"x.js',
      logFile: 'C:\\log"x.log',
    });
    for (const line of vbs.split(/\r?\n/)) {
      expect(hasBalancedDoubleQuotes(line)).toBe(true);
    }
  });

  it('XML 特殊字符转义（路径含 & / <）', () => {
    const plist = buildLaunchdPlist({ ...input, entryPath: '/tmp/a&b/<c>/index.js' });
    expect(plist).toContain('/tmp/a&amp;b/&lt;c&gt;/index.js');
    const xml = buildTaskSchedulerXml({ wrapperPath: 'C:\\a&b\\<c>.vbs' });
    expect(xml).toContain('C:\\a&amp;b\\&lt;c&gt;.vbs');
  });
});
