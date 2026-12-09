import { describe, it, expect } from 'vitest';
import { buildSystemdUnit } from './systemd-unit.js';
import { buildLaunchdPlist } from './launchd-plist.js';
import { buildTaskSchedulerXml } from './task-scheduler-xml.js';
import { buildLaunchHiddenVbs } from './launch-hidden-vbs.js';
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
      'ExecStart=/opt/node/bin/node /home/u/.npm-global/lib/node_modules/agent-gear/dist/index.js --service-managed',
    );
    expect(unit).toContain('Environment=PATH=/opt/node/bin:/home/u/.npm-global/bin:/usr/bin:/bin');
    expect(unit).toContain('Restart=always');
    expect(unit).toContain('RestartSec=5');
    expect(unit).toContain('WantedBy=default.target');
    expect(unit.trimEnd().split('\n').find((l) => l.startsWith('ExecStart='))?.endsWith('--service-managed')).toBe(true);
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

  it('Task Scheduler XML：AtLogOn + 失败重启 + wscript //B //Nologo wrapper', () => {
    const xml = buildTaskSchedulerXml({ wrapperPath: 'C:\\Users\\u\\.zag\\run\\launch-hidden.vbs', userId: 'u' });
    expect(xml).toContain('<LogonTrigger>');
    expect(xml).toContain('<RestartOnFailure>');
    expect(xml).toContain('<Count>3</Count>');
    expect(xml).toContain('<Interval>PT1M</Interval>');
    expect(xml).toContain('<Command>wscript</Command>');
    expect(xml).toContain('//B //Nologo');
    expect(xml).toContain('launch-hidden.vbs');
  });

  it('VBS：隐藏窗口启动 node+entry+--service-managed，日志重定向', () => {
    const vbs = buildLaunchHiddenVbs({
      nodePath: 'C:\\Program Files\\nodejs\\node.exe',
      entryPath: 'C:\\Users\\u\\AppData\\Roaming\\npm\\node_modules\\agent-gear\\dist\\index.js',
      logFile: 'C:\\Users\\u\\.zag\\logs\\agent-gear.log',
    });
    expect(vbs).toContain('WScript.Shell');
    expect(vbs).toContain('cmd /c');
    expect(vbs).toContain('--service-managed');
    expect(vbs).toContain('agent-gear.log');
    expect(vbs).toContain(' 0, False');
  });

  it('XML 特殊字符转义（路径含 & / <）', () => {
    const plist = buildLaunchdPlist({ ...input, entryPath: '/tmp/a&b/<c>/index.js' });
    expect(plist).toContain('/tmp/a&amp;b/&lt;c&gt;/index.js');
    const xml = buildTaskSchedulerXml({ wrapperPath: 'C:\\a&b\\<c>.vbs' });
    expect(xml).toContain('C:\\a&amp;b\\&lt;c&gt;.vbs');
  });
});
