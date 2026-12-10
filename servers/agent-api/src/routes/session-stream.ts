import { Router, type Request, type Response } from 'express';
import { User } from '../models/user.js';
import { verifyToken } from '../services/auth.js';
import { type AuthenticatedUser } from '../middleware/auth.js';
import { runWithWorkspace } from '../services/workspace-context.js';
import { resolveSessionWorkspace } from '../services/session-workspace.js';
import { sessionSSEService } from '../services/session-sse.js';
import { logger as rootLogger } from '../observability/logger.js';

const router = Router();

async function authenticateExpressUser(req: Request): Promise<AuthenticatedUser | null> {
  // Support both Authorization header and ?token= query param (for EventSource which cannot set headers)
  let token: string | undefined;
  const header = req.headers.authorization;
  if (header && header.startsWith('Bearer ')) {
    token = header.slice(7);
  } else if (req.query.token && typeof req.query.token === 'string') {
    token = req.query.token;
  }

  if (!token) {
    return null;
  }

  try {
    const payload = verifyToken(token);
    const user = await User.findById(payload.userId).select('name tenantId');
    if (!user) {
      return null;
    }
    const id = user._id.toString();
    return {
      id,
      // 半迁移兜底与 `authenticateUser` 同口径：缺失 tenantId 时个人租户恒等 userId
      tenantId: user.tenantId ? user.tenantId.toString() : id,
      name: user.name ?? '',
    };
  } catch {
    return null;
  }
}

router.get('/session/:id/stream', async (req: Request, res: Response) => {
  try {
    const currentUser = await authenticateExpressUser(req);
    if (!currentUser) {
      res.status(401).json({ error: 'Not authenticated' });
      return;
    }

    const sessionId = req.params.id as string;
    const workspace = await resolveSessionWorkspace(sessionId, currentUser);
    if (workspace === null) {
      res.status(404).json({ error: 'Session not found' });
      return;
    }

    await runWithWorkspace(workspace, () =>
      sessionSSEService.addConnection(sessionId, currentUser.id, res),
    );
  } catch (err) {
    rootLogger.error(
      { err, path: '/session/:id/stream' },
      'session stream setup failed',
    );
    if (!res.headersSent) {
      res.status(500).json({ error: 'Failed to open session stream' });
    } else {
      res.end();
    }
  }
});

// 用户级事件流（不绑定会话）：登录引导等全局事件即时下发；HOME_OVERVIEW 轮询仍为兜底
router.get('/user/stream', async (req: Request, res: Response) => {
  const currentUser = await authenticateExpressUser(req);
  if (!currentUser) {
    res.status(401).json({ error: 'Not authenticated' });
    return;
  }

  sessionSSEService.addUserConnection(currentUser.id, res);
});

export const sessionStreamRouter = router;
