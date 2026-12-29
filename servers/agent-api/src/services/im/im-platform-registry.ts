import type { ImPlatform } from '../../models/im-app-connection.js';
import type { ImPlatformClient } from './im-platform-client-types.js';
import { slackPlatformClient } from './platforms/slack-platform-client.js';
import { feishuPlatformClient } from './platforms/feishu-platform-client.js';
import { qqPlatformClient } from './platforms/qq-platform-client.js';
import { wecomPlatformClient } from './platforms/wecom-platform-client.js';
import { wechatPlatformClient } from './platforms/wechat-platform-client.js';

export const IM_PLATFORM_CLIENTS: Record<ImPlatform, ImPlatformClient> = {
  SLACK: slackPlatformClient,
  FEISHU: feishuPlatformClient,
  QQ: qqPlatformClient,
  WECOM: wecomPlatformClient,
  WECHAT: wechatPlatformClient,
};

export function getImPlatformClient(platform: ImPlatform): ImPlatformClient {
  return IM_PLATFORM_CLIENTS[platform];
}
