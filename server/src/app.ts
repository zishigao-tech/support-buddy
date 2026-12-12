import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type RequestListener, type Server } from 'node:http';
import {
  createAiConfigFromEnv,
  DailyQuotaLimiter,
  generateImage,
  streamChatCompletion,
  synthesizeSpeech,
  transcribeSpeech,
  type AiProxyConfig,
} from './aiProxy.js';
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
import { MemoryMediaStore, type MediaObjectStore } from './oss.js';
import { StoreError, type Store } from './store.js';
import {
  toPublicUser,
  type AnnouncementSetting,
  type AppReleaseSetting,
  type DailyLimitOverrides,
  type KidMemory,
  type RegistrationSetting,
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
  /** 可选内测注册码：设置后注册账号必须填写匹配值（可在超管后台动态覆盖） */
  registrationInviteCode?: string;
  /** 逗号分隔或数组形式的超管账号列表（如手机号/用户名） */
  adminAccounts?: string[];
  /** 本地内存预览模式可设为 true，让首个注册账号自动成为超管便于体验 */
  bootstrapFirstAdmin?: boolean;
  tokenTtlSeconds?: number;
  now?: () => number;
  ai?: AiProxyConfig;
  mediaStore?: MediaObjectStore;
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
const MAX_MEDIA_BYTES = 6 * 1024 * 1024;
const ALLOWED_MEDIA_EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'audio/mpeg': 'mp3',
  'audio/wav': 'wav',
};

function parseMediaDataUrl(raw: unknown): { mimeType: string; ext: string; body: Buffer } {
  const str = requireString(raw, 'dataUrl').trim();
  const match = /^data:([a-z0-9/+.-]+);base64,([A-Za-z0-9+/=\s]+)$/i.exec(str);
  if (!match) {
    throw new HttpError(400, 'INVALID_MEDIA', '媒体文件必须是有效的 base64 data URL。');
  }
  const mimeType = match[1].toLowerCase();
  const ext = ALLOWED_MEDIA_EXT[mimeType];
  if (!ext) {
    throw new HttpError(400, 'UNSUPPORTED_MEDIA_TYPE', `不支持的媒体类型：${mimeType}`);
  }
  const body = Buffer.from(match[2].replace(/\s+/g, ''), 'base64');
  if (body.length === 0 || body.length > MAX_MEDIA_BYTES) {
    throw new HttpError(413, 'MEDIA_TOO_LARGE', '媒体文件大小需在 1B 到 6MB 之间。');
  }
  return { mimeType, ext, body };
}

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

function parseDailyLimitOverrides(raw: unknown): DailyLimitOverrides | null {
  if (raw === null) return null;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new HttpError(400, 'INVALID_INPUT', 'customDailyLimits 必须是对象或 null。');
  }
  const obj = raw as Record<string, unknown>;
  const out: DailyLimitOverrides = {};
  for (const key of ['chat', 'speech', 'image'] as const) {
    if (obj[key] === undefined || obj[key] === null || obj[key] === '') continue;
    const n = Number(obj[key]);
    if (!Number.isInteger(n) || n < 0 || n > 10000) {
      throw new HttpError(400, 'INVALID_INPUT', `${key} 每日额度需为 0-10000 的整数。`);
    }
    out[key] = n;
  }
  return Object.keys(out).length > 0 ? out : null;
}

function parseRegistrationSetting(raw: unknown): RegistrationSetting {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new HttpError(400, 'INVALID_INPUT', 'registration 配置无效。');
  }
  const obj = raw as { enabled?: unknown; code?: unknown };
  const enabled = Boolean(obj.enabled);
  const code = typeof obj.code === 'string' ? obj.code.trim().slice(0, 32) : '';
  if (enabled && code.length < 4) {
    throw new HttpError(400, 'INVALID_INPUT', '开启注册口令时，口令长度需在 4-32 位之间。');
  }
  return { enabled, code };
}

function parseAnnouncementSetting(raw: unknown): AnnouncementSetting {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new HttpError(400, 'INVALID_INPUT', 'announcement 配置无效。');
  }
  const obj = raw as { enabled?: unknown; text?: unknown; level?: unknown };
  const text = typeof obj.text === 'string' ? obj.text.trim().slice(0, 200) : '';
  const level = obj.level === 'warning' ? 'warning' : 'info';
  return { enabled: Boolean(obj.enabled) && Boolean(text), text, level };
}

function parseReleaseSetting(raw: unknown): AppReleaseSetting {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new HttpError(400, 'INVALID_INPUT', 'release 配置无效。');
  }
  const obj = raw as Record<string, unknown>;
  const cleanVer = (v: unknown) => (typeof v === 'string' ? v.trim().slice(0, 24) : '');
  const downloadUrl = typeof obj.downloadUrl === 'string' ? obj.downloadUrl.trim().slice(0, 300) : '';
  if (downloadUrl && !/^https?:\/\//i.test(downloadUrl)) {
    throw new HttpError(400, 'INVALID_INPUT', '下载地址必须以 http:// 或 https:// 开头。');
  }
  return {
    latestVersion: cleanVer(obj.latestVersion),
    minVersion: cleanVer(obj.minVersion),
    downloadUrl,
    releaseNotes: typeof obj.releaseNotes === 'string' ? obj.releaseNotes.trim().slice(0, 300) : '',
    forceUpdate: Boolean(obj.forceUpdate),
  };
}

export function createApp(config: AppConfig): RequestListener {
  const {
    store,
    jwtSecret,
    corsOrigin = '',
    registrationInviteCode = '',
    bootstrapFirstAdmin = false,
    tokenTtlSeconds = 30 * 24 * 3600,
  } = config;
  const adminAccountSet = new Set(
    (config.adminAccounts ?? []).map((a) => a.trim().toLowerCase()).filter(Boolean),
  );
  const getNow = config.now ?? (() => Date.now());
  const loginLimiter = new LoginRateLimiter();
  const aiConfig = config.ai ?? createAiConfigFromEnv({});
  const quotaLimiter = new DailyQuotaLimiter(aiConfig.dailyLimits);
  const mediaStore = config.mediaStore ?? new MemoryMediaStore(false);

  const isUserAdmin = (user: UserRecord) => user.isAdmin || adminAccountSet.has(user.account);

  async function effectiveRegistrationPolicy(): Promise<RegistrationSetting> {
    const settings = await store.getAppSettings();
    if (settings.registration) return settings.registration;
    return {
      enabled: Boolean(registrationInviteCode),
      code: registrationInviteCode,
    };
  }

  async function requireAuth(req: IncomingMessage): Promise<UserRecord> {
    const token = extractBearerToken(req);
    if (!token) throw new HttpError(401, 'UNAUTHORIZED', '请先登录。');
    const payload = verifyToken(token, jwtSecret, getNow());
    if (!payload) throw new HttpError(401, 'INVALID_TOKEN', '登录已过期或凭证无效，请重新登录。');
    const user = await store.findUserById(payload.sub);
    if (!user) throw new HttpError(401, 'UNAUTHORIZED', '账号不存在，请重新登录。');
    if (user.disabledAt) {
      throw new HttpError(403, 'ACCOUNT_DISABLED', '该账号已被管理员停用，请联系机构负责人。');
    }
    return user;
  }

  async function requireAdmin(req: IncomingMessage): Promise<UserRecord> {
    const user = await requireAuth(req);
    if (!isUserAdmin(user)) {
      throw new HttpError(403, 'ADMIN_REQUIRED', '仅超级管理员可访问后台管控。');
    }
    return user;
  }

  function ensureAiAllowed(user: UserRecord): void {
    if (!user.aiEnabled) {
      throw new HttpError(403, 'AI_DISABLED_FOR_USER', '当前账号的云端 AI 权限已被管理员关闭。');
    }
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

      if (method === 'GET' && pathname === '/api/app/config') {
        const settings = await store.getAppSettings();
        const reg = await effectiveRegistrationPolicy();
        sendJson(res, 200, {
          registrationRequired: reg.enabled,
          announcement: settings.announcement ?? { enabled: false, text: '', level: 'info' },
          release: settings.release ?? {
            latestVersion: '',
            minVersion: '',
            downloadUrl: '',
            releaseNotes: '',
            forceUpdate: false,
          },
        });
        return;
      }

      if (method === 'POST' && pathname === '/api/auth/register') {
        const body = await readJsonBody(req);
        const regPolicy = await effectiveRegistrationPolicy();
        if (regPolicy.enabled && regPolicy.code) {
          const provided = typeof body.inviteCode === 'string' ? body.inviteCode.trim() : '';
          if (provided !== regPolicy.code) {
            throw new HttpError(403, 'REGISTRATION_CLOSED', '内测注册码无效，请联系机构获取。');
          }
        }
        const account = parseAccount(body.account);
        const password = parsePassword(body.password);
        const displayName = parseDisplayName(body.displayName);
        const role = parseRole(body.role);
        const now = getNow();
        const grantAdmin =
          adminAccountSet.has(account) ||
          (bootstrapFirstAdmin && (await store.countUsers()) === 0);

        const user = await store.createUser({
          id: `usr_${randomUUID()}`,
          account,
          displayName,
          role,
          passwordHash: hashPassword(password),
          isAdmin: grantAdmin,
          now,
        });
        const token = signToken(user.id, user.role, jwtSecret, tokenTtlSeconds, now);
        sendJson(res, 201, { token, user: toPublicUser(user, isUserAdmin(user)) });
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
        if (user.disabledAt) {
          throw new HttpError(403, 'ACCOUNT_DISABLED', '该账号已被管理员停用，请联系机构负责人。');
        }

        loginLimiter.clear(rateKey);
        const token = signToken(user.id, user.role, jwtSecret, tokenTtlSeconds, now);
        sendJson(res, 200, { token, user: toPublicUser(user, isUserAdmin(user)) });
        return;
      }

      if (method === 'GET' && pathname === '/api/auth/me') {
        const user = await requireAuth(req);
        sendJson(res, 200, { user: toPublicUser(user, isUserAdmin(user)) });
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

      // ============ M3: 服务端 AI 代理（对话 / 语音 / 生图）与每日配额 ============

      if (method === 'GET' && pathname === '/api/ai/status') {
        const user = await requireAuth(req);
        const enabled = Boolean(aiConfig.apiKey) && user.aiEnabled;
        sendJson(res, 200, {
          chatEnabled: enabled,
          speechEnabled: enabled,
          imageEnabled: enabled,
          ossEnabled: mediaStore.enabled,
          quota: quotaLimiter.status(user.id, getNow(), user.customDailyLimits),
        });
        return;
      }

      if (method === 'POST' && pathname === '/api/ai/chat') {
        const user = await requireAuth(req);
        ensureAiAllowed(user);
        const body = await readJsonBody(req, 8 * 1024 * 1024);
        if (!Array.isArray(body.messages) || body.messages.length === 0 || body.messages.length > 40) {
          throw new HttpError(400, 'INVALID_INPUT', 'messages 需为 1-40 条消息数组。');
        }
        quotaLimiter.consume(user.id, 'chat', getNow(), user.customDailyLimits);
        await streamChatCompletion(
          aiConfig,
          {
            messages: body.messages,
            model: typeof body.model === 'string' ? body.model : undefined,
            temperature: typeof body.temperature === 'number' ? body.temperature : undefined,
          },
          res,
        );
        return;
      }

      if (method === 'POST' && pathname === '/api/ai/speech/tts') {
        const user = await requireAuth(req);
        ensureAiAllowed(user);
        const body = await readJsonBody(req);
        const text = requireString(body.text, '朗读文本').trim();
        if (!text || text.length > 500) {
          throw new HttpError(400, 'INVALID_INPUT', '朗读文本需在 1-500 字之间。');
        }
        quotaLimiter.consume(user.id, 'speech', getNow(), user.customDailyLimits);
        const mp3 = await synthesizeSpeech(aiConfig, {
          text,
          voice: typeof body.voice === 'string' ? body.voice : undefined,
          rate: typeof body.rate === 'number' ? body.rate : undefined,
          instruction: typeof body.instruction === 'string' ? body.instruction : undefined,
          model: typeof body.model === 'string' ? body.model : undefined,
        });
        res.statusCode = 200;
        res.setHeader('Content-Type', 'audio/mpeg');
        res.setHeader('Content-Length', mp3.length);
        res.end(mp3);
        return;
      }

      if (method === 'POST' && pathname === '/api/ai/speech/asr') {
        const user = await requireAuth(req);
        ensureAiAllowed(user);
        const body = await readJsonBody(req, 12 * 1024 * 1024);
        const audioBase64 = requireString(body.audioBase64, '音频数据').trim();
        if (!audioBase64) {
          throw new HttpError(400, 'INVALID_INPUT', '缺少音频数据。');
        }
        quotaLimiter.consume(user.id, 'speech', getNow(), user.customDailyLimits);
        const text = await transcribeSpeech(aiConfig, {
          audioBase64,
          mimeType: typeof body.mimeType === 'string' ? body.mimeType : undefined,
          languageHints: Array.isArray(body.languageHints)
            ? body.languageHints.filter((x): x is string => typeof x === 'string')
            : undefined,
          model: typeof body.model === 'string' ? body.model : undefined,
        });
        sendJson(res, 200, { text });
        return;
      }

      if (method === 'POST' && pathname === '/api/ai/image') {
        const user = await requireAuth(req);
        ensureAiAllowed(user);
        const body = await readJsonBody(req, 8 * 1024 * 1024);
        const prompt = requireString(body.prompt, '画面描述').trim();
        if (!prompt || prompt.length > 1200) {
          throw new HttpError(400, 'INVALID_INPUT', '画面描述需在 1-1200 字之间。');
        }
        const childId = typeof body.childId === 'string' ? body.childId.trim() : '';
        if (childId) {
          await requireChildAccess(childId, user.id);
        }
        quotaLimiter.consume(user.id, 'image', getNow(), user.customDailyLimits);
        const generated = await generateImage(aiConfig, {
          prompt,
          size: typeof body.size === 'string' ? body.size : undefined,
          referenceImageDataUrl:
            typeof body.referenceImageDataUrl === 'string' ? body.referenceImageDataUrl : undefined,
          model: typeof body.model === 'string' ? body.model : undefined,
        });

        if (childId && mediaStore.enabled) {
          const assetId = `med_${randomUUID()}`;
          const ext = ALLOWED_MEDIA_EXT[generated.mimeType] || 'png';
          const ossKey = `children/${childId}/${assetId}.${ext}`;
          await mediaStore.putObject(ossKey, generated.body, generated.mimeType);
          await store.createMediaAsset({
            id: assetId,
            childId,
            userId: user.id,
            ossKey,
            mimeType: generated.mimeType,
            sizeBytes: generated.body.length,
            createdAt: getNow(),
          });
          sendJson(res, 200, {
            assetId,
            url: `/api/media/${assetId}`,
            mimeType: generated.mimeType,
          });
          return;
        }

        sendJson(res, 200, {
          dataUrl: `data:${generated.mimeType};base64,${generated.body.toString('base64')}`,
          mimeType: generated.mimeType,
        });
        return;
      }

      // ============ M3: 孩子私有媒体托管（OSS 内网读写 + 按成员鉴权） ============

      const childMediaParams = matchPath('/api/children/:childId/media', pathname);
      if (childMediaParams) {
        const user = await requireAuth(req);
        await requireChildAccess(childMediaParams.childId, user.id);

        if (method === 'GET') {
          const assets = await store.listMediaAssets(childMediaParams.childId);
          sendJson(res, 200, {
            assets: assets.map((a) => ({
              id: a.id,
              childId: a.childId,
              mimeType: a.mimeType,
              sizeBytes: a.sizeBytes,
              url: `/api/media/${a.id}`,
              createdAt: a.createdAt,
            })),
          });
          return;
        }

        if (method === 'POST') {
          if (!mediaStore.enabled) {
            throw new HttpError(503, 'OSS_NOT_CONFIGURED', '服务端尚未配置 OSS 对象存储。');
          }
          const body = await readJsonBody(req, 9 * 1024 * 1024);
          const parsed = parseMediaDataUrl(body.dataUrl);
          const assetId = `med_${randomUUID()}`;
          const ossKey = `children/${childMediaParams.childId}/${assetId}.${parsed.ext}`;
          await mediaStore.putObject(ossKey, parsed.body, parsed.mimeType);
          const created = await store.createMediaAsset({
            id: assetId,
            childId: childMediaParams.childId,
            userId: user.id,
            ossKey,
            mimeType: parsed.mimeType,
            sizeBytes: parsed.body.length,
            createdAt: getNow(),
          });
          sendJson(res, 201, {
            asset: {
              id: created.id,
              childId: created.childId,
              mimeType: created.mimeType,
              sizeBytes: created.sizeBytes,
              url: `/api/media/${created.id}`,
              createdAt: created.createdAt,
            },
          });
          return;
        }
      }

      const mediaItemParams = matchPath('/api/media/:assetId', pathname);
      if (mediaItemParams && method === 'GET') {
        const user = await requireAuth(req);
        const asset = await store.findMediaAssetById(mediaItemParams.assetId);
        if (!asset) {
          throw new HttpError(404, 'MEDIA_NOT_FOUND', '未找到该媒体资源。');
        }
        await requireChildAccess(asset.childId, user.id);
        const obj = await mediaStore.getObject(asset.ossKey);
        if (!obj) {
          throw new HttpError(404, 'MEDIA_NOT_FOUND', '云端媒体文件不存在。');
        }
        res.statusCode = 200;
        res.setHeader('Content-Type', asset.mimeType || obj.contentType);
        res.setHeader('Content-Length', obj.body.length);
        res.setHeader('Cache-Control', 'private, max-age=3600');
        res.end(obj.body);
        return;
      }

      // ============ M4: 超级管理员总控后台（账号 / AI 额度 / 公告 / 版本 / 备份） ============

      if (method === 'GET' && pathname === '/api/admin/overview') {
        await requireAdmin(req);
        const [stats, settings, reg] = await Promise.all([
          store.getSystemStats(),
          store.getAppSettings(),
          effectiveRegistrationPolicy(),
        ]);
        sendJson(res, 200, {
          stats,
          aiConfigured: Boolean(aiConfig.apiKey),
          ossEnabled: mediaStore.enabled,
          defaultLimits: aiConfig.dailyLimits,
          aiToday: quotaLimiter.globalSummary(getNow()),
          settings: {
            registration: reg,
            announcement: settings.announcement ?? { enabled: false, text: '', level: 'info' },
            release: settings.release ?? {
              latestVersion: '',
              minVersion: '',
              downloadUrl: '',
              releaseNotes: '',
              forceUpdate: false,
            },
            lastBackup: settings.lastBackup ?? null,
          },
        });
        return;
      }

      if (method === 'GET' && pathname === '/api/admin/users') {
        await requireAdmin(req);
        const users = await store.listAllUsers();
        const now = getNow();
        sendJson(res, 200, {
          users: users.map((u) => ({
            ...u,
            isAdmin: u.isAdmin || adminAccountSet.has(u.account),
            todayQuota: quotaLimiter.status(u.id, now, u.customDailyLimits),
          })),
        });
        return;
      }

      const adminUserParams = matchPath('/api/admin/users/:userId', pathname);
      if (adminUserParams && method === 'PATCH') {
        const admin = await requireAdmin(req);
        const body = await readJsonBody(req);
        const targetId = adminUserParams.userId;
        if (targetId === admin.id && body.disabled === true) {
          throw new HttpError(400, 'CANNOT_DISABLE_SELF', '不能停用当前正在登录的管理员账号。');
        }
        const patch: {
          disabled?: boolean;
          aiEnabled?: boolean;
          customDailyLimits?: DailyLimitOverrides | null;
          now: number;
        } = { now: getNow() };
        if (typeof body.disabled === 'boolean') patch.disabled = body.disabled;
        if (typeof body.aiEnabled === 'boolean') patch.aiEnabled = body.aiEnabled;
        if (body.customDailyLimits !== undefined) {
          patch.customDailyLimits = parseDailyLimitOverrides(body.customDailyLimits);
        }
        const updated = await store.updateUserAdmin(targetId, patch);
        if (!updated) throw new HttpError(404, 'USER_NOT_FOUND', '未找到该用户。');
        sendJson(res, 200, {
          user: {
            ...toPublicUser(updated, isUserAdmin(updated)),
            ...(updated.disabledAt ? { disabledAt: updated.disabledAt } : {}),
            ...(updated.customDailyLimits ? { customDailyLimits: updated.customDailyLimits } : {}),
            todayQuota: quotaLimiter.status(updated.id, getNow(), updated.customDailyLimits),
          },
        });
        return;
      }

      if (method === 'PUT' && pathname === '/api/admin/settings') {
        const admin = await requireAdmin(req);
        const body = await readJsonBody(req);
        const now = getNow();
        if (body.registration !== undefined) {
          await store.setAppSetting(
            'registration',
            parseRegistrationSetting(body.registration),
            admin.id,
            now,
          );
        }
        if (body.announcement !== undefined) {
          await store.setAppSetting(
            'announcement',
            parseAnnouncementSetting(body.announcement),
            admin.id,
            now,
          );
        }
        if (body.release !== undefined) {
          await store.setAppSetting(
            'release',
            parseReleaseSetting(body.release),
            admin.id,
            now,
          );
        }
        const settings = await store.getAppSettings();
        const reg = await effectiveRegistrationPolicy();
        sendJson(res, 200, {
          settings: {
            registration: reg,
            announcement: settings.announcement ?? { enabled: false, text: '', level: 'info' },
            release: settings.release ?? {
              latestVersion: '',
              minVersion: '',
              downloadUrl: '',
              releaseNotes: '',
              forceUpdate: false,
            },
            lastBackup: settings.lastBackup ?? null,
          },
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
