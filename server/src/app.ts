import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type RequestListener, type Server } from 'node:http';
import {
  generateInviteCode,
  hashPassword,
  LoginRateLimiter,
  normalizeInviteCode,
  signToken,
  verifyPassword,
  verifyToken,
} from './auth.js';
import {
  applySecurityHeaders,
  extractBearerToken,
  getClientIp,
  HttpError,
  matchPath,
  readJsonBody,
  sendJson,
} from './http.js';
import { StoreError, type Store } from './store.js';
import {
  toPublicUser,
  type KidMemory,
  type SyncBlobInput,
  type SyncBlobKind,
  type SyncModule,
  type SyncSessionInput,
  type UserRecord,
  type UserRole,
} from './types.js';

export interface AppConfig {
  store: Store;
  jwtSecret: string;
  corsOrigin?: string;
  /** 可选内测注册码：设置后注册账号必须填写匹配值 */
  registrationInviteCode?: string;
  tokenTtlSeconds?: number;
  now?: () => number;
}

const ACCOUNT_RE = /^[a-z0-9][a-z0-9_.-]{2,31}$/;
const MAX_CHILD_NAME_LEN = 16;
const MAX_CHILD_NOTE_LEN = 40;
const MAX_NICKNAME_LEN = 6;
const MAX_INTEREST_LEN = 8;
const MAX_INTERESTS = 8;
const MAX_SYNC_SESSIONS_PER_PUSH = 500;
const VALID_SYNC_MODULES = new Set<SyncModule>(['expression', 'cognition', 'life']);
const VALID_BLOB_KINDS = new Set<SyncBlobKind>([
  'custom_tasks',
  'target_tunings',
  'learning_moments',
]);

function requireString(value: unknown, field: string): string {
  if (typeof value !== 'string') {
    throw new HttpError(400, 'INVALID_INPUT', `${field} 必须是字符串。`);
  }
  return value;
}

function parseAccount(raw: unknown): string {
  const account = requireString(raw, '账号').trim().toLowerCase();
  if (!ACCOUNT_RE.test(account)) {
    throw new HttpError(
      400,
      'INVALID_ACCOUNT',
      '账号需为 3-32 位字母、数字、下划线或点号（可直接用手机号）。',
    );
  }
  return account;
}

function parsePassword(raw: unknown): string {
  const password = requireString(raw, '密码');
  if (password.length < 8 || password.length > 128) {
    throw new HttpError(400, 'INVALID_PASSWORD', '密码长度需在 8-128 位之间。');
  }
  return password;
}

function parseDisplayName(raw: unknown): string {
  const name = requireString(raw, '姓名/称呼').trim();
  if (!name || name.length > 24) {
    throw new HttpError(400, 'INVALID_DISPLAY_NAME', '称呼需为 1-24 个字符。');
  }
  return name;
}

function parseRole(raw: unknown): UserRole {
  if (raw === 'teacher' || raw === 'parent') return raw;
  throw new HttpError(400, 'INVALID_ROLE', '角色仅支持 teacher（教师）或 parent（家长）。');
}

function parseChildName(raw: unknown): string {
  const name = requireString(raw, '孩子姓名').trim();
  if (!name || name.length > MAX_CHILD_NAME_LEN) {
    throw new HttpError(400, 'INVALID_CHILD_NAME', `孩子姓名需为 1-${MAX_CHILD_NAME_LEN} 个字符。`);
  }
  return name;
}

function parseChildNote(raw: unknown): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  const note = requireString(raw, '备注').trim();
  if (!note) return undefined;
  if (note.length > MAX_CHILD_NOTE_LEN) {
    throw new HttpError(400, 'INVALID_CHILD_NOTE', `备注不能超过 ${MAX_CHILD_NOTE_LEN} 个字符。`);
  }
  return note;
}

function parseKidMemory(raw: unknown): KidMemory {
  if (raw === undefined || raw === null) return { interests: [] };
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new HttpError(400, 'INVALID_KID_MEMORY', '孩子记忆格式无效。');
  }
  const obj = raw as { nickname?: unknown; interests?: unknown };
  let nickname: string | undefined;
  if (obj.nickname !== undefined && obj.nickname !== null && obj.nickname !== '') {
    nickname = requireString(obj.nickname, '昵称').trim().slice(0, MAX_NICKNAME_LEN) || undefined;
  }
  const interests: string[] = [];
  if (obj.interests !== undefined) {
    if (!Array.isArray(obj.interests)) {
      throw new HttpError(400, 'INVALID_KID_MEMORY', '兴趣列表必须是数组。');
    }
    const seen = new Set<string>();
    for (const item of obj.interests) {
      if (typeof item !== 'string') continue;
      const cleaned = item.trim().slice(0, MAX_INTEREST_LEN);
      if (cleaned && !seen.has(cleaned)) {
        seen.add(cleaned);
        interests.push(cleaned);
        if (interests.length >= MAX_INTERESTS) break;
      }
    }
  }
  return nickname ? { nickname, interests } : { interests };
}

function parseSyncSessions(raw: unknown): SyncSessionInput[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) {
    throw new HttpError(400, 'INVALID_SYNC_PAYLOAD', 'sessions 必须是数组。');
  }
  if (raw.length > MAX_SYNC_SESSIONS_PER_PUSH) {
    throw new HttpError(
      400,
      'SYNC_BATCH_TOO_LARGE',
      `单次最多推送 ${MAX_SYNC_SESSIONS_PER_PUSH} 条课时记录。`,
    );
  }
  const out: SyncSessionInput[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new HttpError(400, 'INVALID_SYNC_PAYLOAD', '存在格式无效的课时记录。');
    }
    const obj = item as { module?: unknown; payload?: unknown; deletedAt?: unknown };
    if (typeof obj.module !== 'string' || !VALID_SYNC_MODULES.has(obj.module as SyncModule)) {
      throw new HttpError(400, 'INVALID_SYNC_PAYLOAD', 'module 仅支持 expression / cognition / life。');
    }
    if (!obj.payload || typeof obj.payload !== 'object' || Array.isArray(obj.payload)) {
      throw new HttpError(400, 'INVALID_SYNC_PAYLOAD', 'session.payload 必须是对象。');
    }
    const payload = obj.payload as Record<string, unknown>;
    const sessionId = typeof payload.id === 'string' ? payload.id.trim().slice(0, 80) : '';
    const targetId = typeof payload.targetId === 'string' ? payload.targetId.trim().slice(0, 32) : '';
    const sessionDate = typeof payload.date === 'string' ? payload.date.trim().slice(0, 16) : '';
    const bySubject = payload.by === '家长' ? '家长' : '教师';
    if (!sessionId || !targetId || !sessionDate) {
      throw new HttpError(400, 'INVALID_SYNC_PAYLOAD', '每条课时记录都必须包含 id、targetId、date。');
    }
    const deletedAt =
      obj.deletedAt !== undefined && obj.deletedAt !== null ? Number(obj.deletedAt) : undefined;
    out.push({
      module: obj.module as SyncModule,
      sessionId,
      targetId,
      sessionDate,
      bySubject,
      payload,
      ...(deletedAt && Number.isFinite(deletedAt) ? { deletedAt } : {}),
    });
  }
  return out;
}

function parseSyncBlobs(raw: unknown): SyncBlobInput[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) {
    throw new HttpError(400, 'INVALID_SYNC_PAYLOAD', 'blobs 必须是数组。');
  }
  const out: SyncBlobInput[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new HttpError(400, 'INVALID_SYNC_PAYLOAD', '存在格式无效的附属数据块。');
    }
    const obj = item as { kind?: unknown; value?: unknown; clientUpdatedAt?: unknown };
    if (typeof obj.kind !== 'string' || !VALID_BLOB_KINDS.has(obj.kind as SyncBlobKind)) {
      throw new HttpError(
        400,
        'INVALID_SYNC_PAYLOAD',
        'blob.kind 仅支持 custom_tasks / target_tunings / learning_moments。',
      );
    }
    const clientUpdatedAt = Number(obj.clientUpdatedAt);
    if (!Number.isFinite(clientUpdatedAt) || clientUpdatedAt < 0) {
      throw new HttpError(400, 'INVALID_SYNC_PAYLOAD', 'blob.clientUpdatedAt 必须是非负数字。');
    }
    out.push({
      kind: obj.kind as SyncBlobKind,
      value: obj.value,
      clientUpdatedAt,
    });
  }
  return out;
}

function mapStoreError(err: StoreError): HttpError {
  switch (err.code) {
    case 'ACCOUNT_EXISTS':
      return new HttpError(409, err.code, err.message);
    case 'CHILD_NOT_FOUND':
    case 'INVITE_NOT_FOUND':
      return new HttpError(404, err.code, err.message);
    case 'INVITE_REVOKED':
    case 'INVITE_EXPIRED':
    case 'INVITE_EXHAUSTED':
      return new HttpError(410, err.code, err.message);
  }
}

export function createApp(config: AppConfig): RequestListener {
  const {
    store,
    jwtSecret,
    corsOrigin = '',
    registrationInviteCode = '',
    tokenTtlSeconds = 30 * 24 * 3600,
  } = config;
  const getNow = config.now ?? (() => Date.now());
  const loginLimiter = new LoginRateLimiter();

  async function requireAuth(req: IncomingMessage): Promise<UserRecord> {
    const token = extractBearerToken(req);
    if (!token) throw new HttpError(401, 'UNAUTHORIZED', '请先登录。');
    const payload = verifyToken(token, jwtSecret, getNow());
    if (!payload) throw new HttpError(401, 'INVALID_TOKEN', '登录已过期或凭证无效，请重新登录。');
    const user = await store.findUserById(payload.sub);
    if (!user) throw new HttpError(401, 'UNAUTHORIZED', '账号不存在，请重新登录。');
    return user;
  }

  async function requireChildAccess(childId: string, userId: string) {
    const membership = await store.getChildMembership(childId, userId);
    if (!membership) {
      throw new HttpError(404, 'CHILD_NOT_FOUND', '未找到该孩子档案或无访问权限。');
    }
    return membership;
  }

  return async (req, res) => {
    applySecurityHeaders(req, res, corsOrigin);
    const method = req.method || 'GET';
    if (method === 'OPTIONS') {
      res.statusCode = 204;
      res.end();
      return;
    }

    const url = new URL(req.url || '/', 'http://localhost');
    const pathname = url.pathname;

    try {
      if (method === 'GET' && pathname === '/api/health') {
        const dbOk = await store.ping();
        sendJson(res, dbOk ? 200 : 503, {
          ok: dbOk,
          service: 'support-buddy-api',
          db: store.kind,
          now: getNow(),
        });
        return;
      }

      if (method === 'POST' && pathname === '/api/auth/register') {
        const body = await readJsonBody(req);
        if (registrationInviteCode) {
          const provided = typeof body.inviteCode === 'string' ? body.inviteCode.trim() : '';
          if (provided !== registrationInviteCode) {
            throw new HttpError(403, 'REGISTRATION_CLOSED', '内测注册码无效，请联系机构获取。');
          }
        }
        const account = parseAccount(body.account);
        const password = parsePassword(body.password);
        const displayName = parseDisplayName(body.displayName);
        const role = parseRole(body.role);
        const now = getNow();

        const user = await store.createUser({
          id: `usr_${randomUUID()}`,
          account,
          displayName,
          role,
          passwordHash: hashPassword(password),
          now,
        });
        const token = signToken(user.id, user.role, jwtSecret, tokenTtlSeconds, now);
        sendJson(res, 201, { token, user: toPublicUser(user) });
        return;
      }

      if (method === 'POST' && pathname === '/api/auth/login') {
        const body = await readJsonBody(req);
        const account = typeof body.account === 'string' ? body.account.trim().toLowerCase() : '';
        const password = typeof body.password === 'string' ? body.password : '';
        if (!account || !password) {
          throw new HttpError(400, 'INVALID_INPUT', '请填写账号和密码。');
        }

        const now = getNow();
        const rateKey = `${getClientIp(req)}:${account}`;
        if (loginLimiter.isBlocked(rateKey, now)) {
          throw new HttpError(429, 'TOO_MANY_ATTEMPTS', '密码错误次数过多，请 15 分钟后再试。');
        }

        const user = await store.findUserByAccount(account);
        if (!user || !verifyPassword(password, user.passwordHash)) {
          loginLimiter.recordFailure(rateKey, now);
          throw new HttpError(401, 'INVALID_CREDENTIALS', '账号或密码错误。');
        }

        loginLimiter.clear(rateKey);
        const token = signToken(user.id, user.role, jwtSecret, tokenTtlSeconds, now);
        sendJson(res, 200, { token, user: toPublicUser(user) });
        return;
      }

      if (method === 'GET' && pathname === '/api/auth/me') {
        const user = await requireAuth(req);
        sendJson(res, 200, { user: toPublicUser(user) });
        return;
      }

      if (method === 'GET' && pathname === '/api/children') {
        const user = await requireAuth(req);
        const children = await store.listChildrenForUser(user.id);
        sendJson(res, 200, { children });
        return;
      }

      if (method === 'POST' && pathname === '/api/children') {
        const user = await requireAuth(req);
        const body = await readJsonBody(req);
        const name = parseChildName(body.name);
        const note = parseChildNote(body.note);
        const kidMemory = parseKidMemory(body.kidMemory);
        const child = await store.createChild(user.id, {
          id: `chd_${randomUUID()}`,
          name,
          ...(note ? { note } : {}),
          kidMemory,
          now: getNow(),
        });
        sendJson(res, 201, { child });
        return;
      }

      if (method === 'POST' && pathname === '/api/children/join') {
        const user = await requireAuth(req);
        const body = await readJsonBody(req);
        const code = normalizeInviteCode(requireString(body.code, '邀请码'));
        if (code.length < 6 || code.length > 16) {
          throw new HttpError(400, 'INVALID_INVITE_CODE', '邀请码格式无效。');
        }
        const result = await store.redeemInvite(code, user.id, getNow());
        sendJson(res, 200, result);
        return;
      }

      const childParams = matchPath('/api/children/:childId', pathname);
      if (childParams) {
        const user = await requireAuth(req);
        const membership = await requireChildAccess(childParams.childId, user.id);

        if (method === 'PATCH') {
          const body = await readJsonBody(req);
          const patch: { name?: string; note?: string | null; kidMemory?: KidMemory; now: number } =
            { now: getNow() };
          if (body.name !== undefined) patch.name = parseChildName(body.name);
          if (body.note !== undefined) {
            patch.note = body.note === null || body.note === '' ? null : (parseChildNote(body.note) ?? null);
          }
          if (body.kidMemory !== undefined) patch.kidMemory = parseKidMemory(body.kidMemory);

          const updated = await store.updateChild(childParams.childId, patch);
          if (!updated) throw new HttpError(404, 'CHILD_NOT_FOUND', '未找到该孩子档案。');
          sendJson(res, 200, {
            child: {
              id: updated.id,
              name: updated.name,
              ...(updated.note ? { note: updated.note } : {}),
              kidMemory: updated.kidMemory,
              memberRole: membership.memberRole,
              createdAt: updated.createdAt,
              updatedAt: updated.updatedAt,
            },
          });
          return;
        }

        if (method === 'DELETE') {
          if (membership.memberRole !== 'owner') {
            throw new HttpError(403, 'FORBIDDEN', '仅档案创建者可删除孩子档案。');
          }
          await store.softDeleteChild(childParams.childId, getNow());
          sendJson(res, 200, { ok: true });
          return;
        }
      }

      const membersParams = matchPath('/api/children/:childId/members', pathname);
      if (membersParams && method === 'GET') {
        const user = await requireAuth(req);
        await requireChildAccess(membersParams.childId, user.id);
        const members = await store.listChildMembers(membersParams.childId);
        sendJson(res, 200, { members });
        return;
      }

      const memberItemParams = matchPath('/api/children/:childId/members/:userId', pathname);
      if (memberItemParams && method === 'DELETE') {
        const user = await requireAuth(req);
        const membership = await requireChildAccess(memberItemParams.childId, user.id);
        const isSelf = memberItemParams.userId === user.id;
        if (!isSelf && membership.memberRole !== 'owner') {
          throw new HttpError(403, 'FORBIDDEN', '仅档案创建者可移出其他成员。');
        }
        const outcome = await store.removeChildMember(
          memberItemParams.childId,
          memberItemParams.userId,
        );
        if (outcome === 'not_found') {
          throw new HttpError(404, 'MEMBER_NOT_FOUND', '该成员不在当前孩子档案中。');
        }
        if (outcome === 'last_owner') {
          throw new HttpError(400, 'LAST_OWNER', '不能移出唯一的档案创建者，请先删除档案或转移权限。');
        }
        sendJson(res, 200, { ok: true });
        return;
      }

      const invitesParams = matchPath('/api/children/:childId/invites', pathname);
      if (invitesParams) {
        const user = await requireAuth(req);
        const membership = await requireChildAccess(invitesParams.childId, user.id);
        if (membership.memberRole !== 'owner' && membership.memberRole !== 'teacher') {
          throw new HttpError(403, 'FORBIDDEN', '仅档案创建者或教师可管理邀请码。');
        }

        if (method === 'GET') {
          const invites = await store.listInvites(invitesParams.childId);
          sendJson(res, 200, { invites });
          return;
        }

        if (method === 'POST') {
          const body = await readJsonBody(req);
          const role = body.role !== undefined ? parseRole(body.role) : 'parent';
          const expiresInHours =
            body.expiresInHours !== undefined ? Number(body.expiresInHours) : 72;
          const maxUses = body.maxUses !== undefined ? Number(body.maxUses) : 5;
          if (!Number.isFinite(expiresInHours) || expiresInHours < 1 || expiresInHours > 720) {
            throw new HttpError(400, 'INVALID_INPUT', '有效期需在 1-720 小时之间。');
          }
          if (!Number.isInteger(maxUses) || maxUses < 1 || maxUses > 50) {
            throw new HttpError(400, 'INVALID_INPUT', '最大使用次数需在 1-50 之间。');
          }
          const now = getNow();
          const invite = await store.createInvite({
            code: generateInviteCode(8),
            childId: invitesParams.childId,
            role,
            createdBy: user.id,
            expiresAt: now + Math.round(expiresInHours * 3600 * 1000),
            maxUses,
            now,
          });
          sendJson(res, 201, { invite });
          return;
        }
      }

      const inviteItemParams = matchPath('/api/children/:childId/invites/:code', pathname);
      if (inviteItemParams && method === 'DELETE') {
        const user = await requireAuth(req);
        const membership = await requireChildAccess(inviteItemParams.childId, user.id);
        if (membership.memberRole !== 'owner' && membership.memberRole !== 'teacher') {
          throw new HttpError(403, 'FORBIDDEN', '仅档案创建者或教师可撤销邀请码。');
        }
        const ok = await store.revokeInvite(
          inviteItemParams.childId,
          normalizeInviteCode(inviteItemParams.code),
          getNow(),
        );
        if (!ok) throw new HttpError(404, 'INVITE_NOT_FOUND', '邀请码不存在或已撤销。');
        sendJson(res, 200, { ok: true });
        return;
      }

      const syncPushParams = matchPath('/api/children/:childId/sync/push', pathname);
      if (syncPushParams && method === 'POST') {
        const user = await requireAuth(req);
        const membership = await requireChildAccess(syncPushParams.childId, user.id);
        const body = await readJsonBody(req);
        const sessions = parseSyncSessions(body.sessions);
        const blobs = parseSyncBlobs(body.blobs);
        const now = getNow();
        if (body.kidMemory !== undefined) {
          const incoming = parseKidMemory(body.kidMemory);
          const existing = membership.child.kidMemory;
          const mergedInterests: string[] = [];
          const seen = new Set<string>();
          for (const item of [...incoming.interests, ...existing.interests]) {
            if (!item || seen.has(item)) continue;
            seen.add(item);
            mergedInterests.push(item);
            if (mergedInterests.length >= MAX_INTERESTS) break;
          }
          // 首次空设备同步常把孩子大名当作默认昵称，避免覆盖已有昵称
          const useExistingNick =
            existing.nickname &&
            (!incoming.nickname || incoming.nickname === membership.child.name);
          const mergedNickname = useExistingNick
            ? existing.nickname
            : (incoming.nickname || existing.nickname);
          await store.updateChild(syncPushParams.childId, {
            kidMemory: mergedNickname
              ? { nickname: mergedNickname, interests: mergedInterests }
              : { interests: mergedInterests },
            now,
          });
        }
        const result = await store.pushSync(
          syncPushParams.childId,
          user.id,
          { sessions, blobs },
          now,
        );
        sendJson(res, 200, result);
        return;
      }

      const syncPullParams = matchPath('/api/children/:childId/sync/pull', pathname);
      if (syncPullParams && method === 'GET') {
        const user = await requireAuth(req);
        const membership = await requireChildAccess(syncPullParams.childId, user.id);
        const rawSince = url.searchParams.get('since');
        const since = rawSince ? Number(rawSince) : 0;
        if (!Number.isFinite(since) || since < 0) {
          throw new HttpError(400, 'INVALID_INPUT', 'since 必须是非负时间戳。');
        }
        const pulled = await store.pullSync(syncPullParams.childId, since);
        sendJson(res, 200, {
          child: {
            id: membership.child.id,
            name: membership.child.name,
            ...(membership.child.note ? { note: membership.child.note } : {}),
            kidMemory: membership.child.kidMemory,
            updatedAt: membership.child.updatedAt,
          },
          sessions: pulled.sessions,
          blobs: pulled.blobs,
          serverTime: pulled.serverTime,
        });
        return;
      }

      sendJson(res, 404, { error: { code: 'NOT_FOUND', message: '接口不存在。' } });
    } catch (err) {
      if (err instanceof StoreError) {
        const httpErr = mapStoreError(err);
        sendJson(res, httpErr.status, { error: { code: httpErr.code, message: httpErr.message } });
        return;
      }
      if (err instanceof HttpError) {
        sendJson(res, err.status, { error: { code: err.code, message: err.message } });
        return;
      }
      console.error('[api] unhandled error:', err);
      sendJson(res, 500, { error: { code: 'INTERNAL_ERROR', message: '服务器内部错误，请稍后重试。' } });
    }
  };
}

export function createApiServer(config: AppConfig): Server {
  return createServer(createApp(config));
}
