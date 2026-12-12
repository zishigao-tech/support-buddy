import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Pool, type QueryResult, type QueryResultRow } from 'pg';
import {
  shouldReplaceSession,
  StoreError,
  type AdminUserPatch,
  type CreateChildInput,
  type CreateInviteInput,
  type CreateUserInput,
  type Store,
  type UpdateChildPatch,
} from './store.js';
import type {
  AdminUserView,
  AppSettingsMap,
  ChildInviteRecord,
  ChildMemberView,
  ChildRecord,
  ChildSummary,
  DailyLimitOverrides,
  KidMemory,
  MediaAssetRecord,
  MemberRole,
  SyncBlobInput,
  SyncBlobKind,
  SyncBlobRecord,
  SyncModule,
  SyncPullResult,
  SyncPushResult,
  SyncSessionInput,
  SyncSessionRecord,
  SyncSubject,
  SystemStats,
  UserRecord,
  UserRole,
} from './types.js';

export interface PgClientLike {
  query<T extends QueryResultRow = QueryResultRow>(
    text: string,
    values?: unknown[],
  ): Promise<QueryResult<T>>;
  release(): void;
}

export interface PgPoolLike {
  query<T extends QueryResultRow = QueryResultRow>(
    text: string,
    values?: unknown[],
  ): Promise<QueryResult<T>>;
  connect(): Promise<PgClientLike>;
  end(): Promise<void>;
}

const MIGRATIONS_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'migrations');
const MIGRATION_FILES = ['001_init.sql', '002_admin_controls.sql'];

function parseKidMemory(raw: unknown): KidMemory {
  if (!raw || typeof raw !== 'object') return { interests: [] };
  const obj = raw as { nickname?: unknown; interests?: unknown };
  const nickname =
    typeof obj.nickname === 'string' && obj.nickname.trim()
      ? obj.nickname.trim().slice(0, 6)
      : undefined;
  const interests = Array.isArray(obj.interests)
    ? obj.interests
        .filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
        .map((x) => x.trim().slice(0, 8))
        .slice(0, 8)
    : [];
  return nickname ? { nickname, interests } : { interests };
}

function parseDailyLimits(raw: unknown): DailyLimitOverrides | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  const out: DailyLimitOverrides = {};
  for (const k of ['chat', 'speech', 'image'] as const) {
    const v = Number(obj[k]);
    if (Number.isInteger(v) && v >= 0) out[k] = v;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function mapUser(row: QueryResultRow): UserRecord {
  const customDailyLimits = parseDailyLimits(row.custom_daily_limits);
  return {
    id: String(row.id),
    account: String(row.account),
    displayName: String(row.display_name),
    role: row.role as UserRole,
    passwordHash: String(row.password_hash),
    isAdmin: Boolean(row.is_admin),
    ...(row.disabled_at != null ? { disabledAt: Number(row.disabled_at) } : {}),
    aiEnabled: row.ai_enabled !== false,
    ...(customDailyLimits ? { customDailyLimits } : {}),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

function mapChild(row: QueryResultRow): ChildRecord {
  return {
    id: String(row.id),
    name: String(row.name),
    ...(row.note ? { note: String(row.note) } : {}),
    kidMemory: parseKidMemory(row.kid_memory),
    createdBy: String(row.created_by),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
    ...(row.deleted_at != null ? { deletedAt: Number(row.deleted_at) } : {}),
  };
}

function mapSummary(row: QueryResultRow): ChildSummary {
  return {
    id: String(row.id),
    name: String(row.name),
    ...(row.note ? { note: String(row.note) } : {}),
    kidMemory: parseKidMemory(row.kid_memory),
    memberRole: row.member_role as MemberRole,
    memberCount: Number(row.member_count),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

function mapInvite(row: QueryResultRow): ChildInviteRecord {
  return {
    code: String(row.code),
    childId: String(row.child_id),
    role: row.role as UserRole,
    createdBy: String(row.created_by),
    expiresAt: Number(row.expires_at),
    maxUses: Number(row.max_uses),
    usedCount: Number(row.used_count),
    ...(row.revoked_at != null ? { revokedAt: Number(row.revoked_at) } : {}),
    createdAt: Number(row.created_at),
  };
}

export class PgStore implements Store {
  readonly kind = 'pg' as const;
  private readonly pool: PgPoolLike;

  constructor(poolOrUrl: string | PgPoolLike) {
    this.pool =
      typeof poolOrUrl === 'string'
        ? new Pool({
            connectionString: poolOrUrl,
            max: 10,
            idleTimeoutMillis: 30_000,
            connectionTimeoutMillis: 5_000,
          })
        : poolOrUrl;
  }

  private async withTx<T>(fn: (client: PgClientLike) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  async init(): Promise<void> {
    for (const file of MIGRATION_FILES) {
      const sql = readFileSync(join(MIGRATIONS_DIR, file), 'utf8');
      await this.pool.query(sql);
      await this.pool.query(
        `INSERT INTO schema_migrations (version, applied_at)
         VALUES ($1, $2)
         ON CONFLICT (version) DO NOTHING`,
        [file.replace(/\.sql$/, ''), Date.now()],
      );
    }
  }

  async close(): Promise<void> {
    await this.pool.end();
  }

  async ping(): Promise<boolean> {
    try {
      await this.pool.query('SELECT 1');
      return true;
    } catch {
      return false;
    }
  }

  async createUser(input: CreateUserInput): Promise<UserRecord> {
    try {
      const res = await this.pool.query(
        `INSERT INTO users (id, account, display_name, role, password_hash, is_admin, ai_enabled, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, TRUE, $7, $7)
         RETURNING *`,
        [
          input.id,
          input.account,
          input.displayName,
          input.role,
          input.passwordHash,
          Boolean(input.isAdmin),
          input.now,
        ],
      );
      return mapUser(res.rows[0]);
    } catch (err) {
      if ((err as { code?: string })?.code === '23505') {
        throw new StoreError('ACCOUNT_EXISTS', '该账号已被注册。');
      }
      throw err;
    }
  }

  async findUserByAccount(account: string): Promise<UserRecord | null> {
    const res = await this.pool.query('SELECT * FROM users WHERE account = $1', [account]);
    return res.rows[0] ? mapUser(res.rows[0]) : null;
  }

  async findUserById(id: string): Promise<UserRecord | null> {
    const res = await this.pool.query('SELECT * FROM users WHERE id = $1', [id]);
    return res.rows[0] ? mapUser(res.rows[0]) : null;
  }

  async listChildrenForUser(userId: string): Promise<ChildSummary[]> {
    const res = await this.pool.query(
      `SELECT c.id, c.name, c.note, c.kid_memory, c.created_at, c.updated_at,
              m.member_role,
              (SELECT COUNT(*) FROM child_members cm WHERE cm.child_id = c.id) AS member_count
       FROM children c
       JOIN child_members m ON m.child_id = c.id
       WHERE m.user_id = $1 AND c.deleted_at IS NULL
       ORDER BY c.updated_at DESC`,
      [userId],
    );
    return res.rows.map(mapSummary);
  }

  async createChild(userId: string, input: CreateChildInput): Promise<ChildSummary> {
    return this.withTx(async (client) => {
      await client.query(
        `INSERT INTO children (id, name, note, kid_memory, created_by, created_at, updated_at)
         VALUES ($1, $2, $3, $4::jsonb, $5, $6, $6)`,
        [
          input.id,
          input.name,
          input.note ?? null,
          JSON.stringify(input.kidMemory),
          userId,
          input.now,
        ],
      );
      await client.query(
        `INSERT INTO child_members (child_id, user_id, member_role, joined_at)
         VALUES ($1, $2, 'owner', $3)`,
        [input.id, userId, input.now],
      );
      return {
        id: input.id,
        name: input.name,
        ...(input.note ? { note: input.note } : {}),
        kidMemory: input.kidMemory,
        memberRole: 'owner',
        memberCount: 1,
        createdAt: input.now,
        updatedAt: input.now,
      };
    });
  }

  async getChildMembership(
    childId: string,
    userId: string,
  ): Promise<{ child: ChildRecord; memberRole: MemberRole } | null> {
    const res = await this.pool.query(
      `SELECT c.*, m.member_role
       FROM children c
       JOIN child_members m ON m.child_id = c.id
       WHERE c.id = $1 AND m.user_id = $2 AND c.deleted_at IS NULL`,
      [childId, userId],
    );
    const row = res.rows[0];
    if (!row) return null;
    return { child: mapChild(row), memberRole: row.member_role as MemberRole };
  }

  async updateChild(childId: string, patch: UpdateChildPatch): Promise<ChildRecord | null> {
    const sets: string[] = [];
    const values: unknown[] = [];

    if (patch.name !== undefined) {
      values.push(patch.name);
      sets.push(`name = $${values.length}`);
    }
    if (patch.note !== undefined) {
      values.push(patch.note === null || patch.note === '' ? null : patch.note);
      sets.push(`note = $${values.length}`);
    }
    if (patch.kidMemory !== undefined) {
      values.push(JSON.stringify(patch.kidMemory));
      sets.push(`kid_memory = $${values.length}::jsonb`);
    }
    values.push(patch.now);
    sets.push(`updated_at = $${values.length}`);
    values.push(childId);

    const res = await this.pool.query(
      `UPDATE children
       SET ${sets.join(', ')}
       WHERE id = $${values.length} AND deleted_at IS NULL
       RETURNING *`,
      values,
    );
    return res.rows[0] ? mapChild(res.rows[0]) : null;
  }

  async softDeleteChild(childId: string, now: number): Promise<boolean> {
    const res = await this.pool.query(
      `UPDATE children
       SET deleted_at = $1, updated_at = $1
       WHERE id = $2 AND deleted_at IS NULL`,
      [now, childId],
    );
    return (res.rowCount ?? 0) > 0;
  }

  async listChildMembers(childId: string): Promise<ChildMemberView[]> {
    const res = await this.pool.query(
      `SELECT u.id AS user_id, u.account, u.display_name, u.role AS user_role,
              m.member_role, m.joined_at
       FROM child_members m
       JOIN users u ON u.id = m.user_id
       WHERE m.child_id = $1
       ORDER BY m.joined_at ASC`,
      [childId],
    );
    return res.rows.map((row) => ({
      userId: String(row.user_id),
      account: String(row.account),
      displayName: String(row.display_name),
      userRole: row.user_role as UserRole,
      memberRole: row.member_role as MemberRole,
      joinedAt: Number(row.joined_at),
    }));
  }

  async removeChildMember(
    childId: string,
    targetUserId: string,
  ): Promise<'removed' | 'not_found' | 'last_owner'> {
    return this.withTx(async (client) => {
      const res = await client.query(
        `SELECT user_id, member_role
         FROM child_members
         WHERE child_id = $1
         FOR UPDATE`,
        [childId],
      );
      const target = res.rows.find((r) => String(r.user_id) === targetUserId);
      if (!target) return 'not_found';
      if (target.member_role === 'owner') {
        const owners = res.rows.filter((r) => r.member_role === 'owner');
        if (owners.length <= 1) return 'last_owner';
      }
      await client.query(
        'DELETE FROM child_members WHERE child_id = $1 AND user_id = $2',
        [childId, targetUserId],
      );
      return 'removed';
    });
  }

  async createInvite(input: CreateInviteInput): Promise<ChildInviteRecord> {
    const res = await this.pool.query(
      `INSERT INTO child_invites (code, child_id, role, created_by, expires_at, max_uses, used_count, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, 0, $7)
       RETURNING *`,
      [
        input.code,
        input.childId,
        input.role,
        input.createdBy,
        input.expiresAt,
        input.maxUses,
        input.now,
      ],
    );
    return mapInvite(res.rows[0]);
  }

  async listInvites(childId: string): Promise<ChildInviteRecord[]> {
    const res = await this.pool.query(
      `SELECT * FROM child_invites
       WHERE child_id = $1
       ORDER BY created_at DESC`,
      [childId],
    );
    return res.rows.map(mapInvite);
  }

  async revokeInvite(childId: string, code: string, now: number): Promise<boolean> {
    const res = await this.pool.query(
      `UPDATE child_invites
       SET revoked_at = $1
       WHERE child_id = $2 AND code = $3 AND revoked_at IS NULL`,
      [now, childId, code],
    );
    return (res.rowCount ?? 0) > 0;
  }

  async redeemInvite(
    code: string,
    userId: string,
    now: number,
  ): Promise<{ child: ChildSummary; alreadyMember: boolean }> {
    return this.withTx(async (client) => {
      const invRes = await client.query(
        'SELECT * FROM child_invites WHERE code = $1 FOR UPDATE',
        [code],
      );
      const invRow = invRes.rows[0];
      if (!invRow) throw new StoreError('INVITE_NOT_FOUND', '邀请码不存在或已失效。');
      const inv = mapInvite(invRow);

      const childRes = await client.query(
        'SELECT * FROM children WHERE id = $1 AND deleted_at IS NULL',
        [inv.childId],
      );
      const childRow = childRes.rows[0];
      if (!childRow) throw new StoreError('CHILD_NOT_FOUND', '该孩子档案已不存在。');

      const memRes = await client.query(
        'SELECT member_role FROM child_members WHERE child_id = $1 AND user_id = $2',
        [inv.childId, userId],
      );
      if (memRes.rows[0]) {
        const countRes = await client.query(
          'SELECT COUNT(*) AS cnt FROM child_members WHERE child_id = $1',
          [inv.childId],
        );
        return {
          child: mapSummary({
            ...childRow,
            member_role: memRes.rows[0].member_role,
            member_count: countRes.rows[0].cnt,
          }),
          alreadyMember: true,
        };
      }

      if (inv.revokedAt) throw new StoreError('INVITE_REVOKED', '该邀请码已被撤销。');
      if (inv.expiresAt <= now) throw new StoreError('INVITE_EXPIRED', '该邀请码已过期。');
      if (inv.usedCount >= inv.maxUses) {
        throw new StoreError('INVITE_EXHAUSTED', '该邀请码已达到使用次数上限。');
      }

      await client.query(
        `INSERT INTO child_members (child_id, user_id, member_role, joined_at)
         VALUES ($1, $2, $3, $4)`,
        [inv.childId, userId, inv.role, now],
      );
      await client.query(
        'UPDATE child_invites SET used_count = used_count + 1 WHERE code = $1',
        [code],
      );
      const countRes = await client.query(
        'SELECT COUNT(*) AS cnt FROM child_members WHERE child_id = $1',
        [inv.childId],
      );
      return {
        child: mapSummary({
          ...childRow,
          member_role: inv.role,
          member_count: countRes.rows[0].cnt,
        }),
        alreadyMember: false,
      };
    });
  }

  async pushSync(
    childId: string,
    userId: string,
    input: { sessions: SyncSessionInput[]; blobs: SyncBlobInput[] },
    now: number,
  ): Promise<SyncPushResult> {
    return this.withTx(async (client) => {
      let acceptedSessions = 0;
      let skippedSessions = 0;
      let acceptedBlobs = 0;
      let skippedBlobs = 0;

      // 保证游标严格单调，避免同一毫秒内连续推送被 pull(since) 漏掉
      const maxRes = await client.query(
        `SELECT GREATEST(
           COALESCE((SELECT MAX(updated_at) FROM sessions WHERE child_id = $1), 0),
           COALESCE((SELECT MAX(updated_at) FROM child_blobs WHERE child_id = $1), 0)
         ) AS max_ts`,
        [childId],
      );
      const prevMax = Number(maxRes.rows[0]?.max_ts ?? 0);
      const serverTime = Math.max(now, prevMax + 1);

      for (const item of input.sessions) {
        const curRes = await client.query(
          `SELECT payload FROM sessions
           WHERE child_id = $1 AND module = $2 AND session_id = $3
           FOR UPDATE`,
          [childId, item.module, item.sessionId],
        );
        const existingPayload =
          (curRes.rows[0]?.payload as Record<string, unknown> | undefined) ?? null;

        if (!shouldReplaceSession(existingPayload, item.payload)) {
          skippedSessions += 1;
          continue;
        }

        await client.query(
          `INSERT INTO sessions (
             child_id, module, session_id, target_id, session_date, by_subject,
             payload, updated_at, updated_by, deleted_at
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10)
           ON CONFLICT (child_id, module, session_id) DO UPDATE SET
             target_id = EXCLUDED.target_id,
             session_date = EXCLUDED.session_date,
             by_subject = EXCLUDED.by_subject,
             payload = EXCLUDED.payload,
             updated_at = EXCLUDED.updated_at,
             updated_by = EXCLUDED.updated_by,
             deleted_at = EXCLUDED.deleted_at`,
          [
            childId,
            item.module,
            item.sessionId,
            item.targetId,
            item.sessionDate,
            item.bySubject,
            JSON.stringify(item.payload),
            serverTime,
            userId,
            item.deletedAt ?? null,
          ],
        );
        acceptedSessions += 1;
      }

      for (const blob of input.blobs) {
        const curRes = await client.query(
          `SELECT payload FROM child_blobs
           WHERE child_id = $1 AND kind = $2
           FOR UPDATE`,
          [childId, blob.kind],
        );
        const existing = curRes.rows[0]?.payload as
          | { clientUpdatedAt?: number }
          | undefined;
        const existingClientTs = Number(existing?.clientUpdatedAt ?? 0);
        if (existing && blob.clientUpdatedAt < existingClientTs) {
          skippedBlobs += 1;
          continue;
        }

        await client.query(
          `INSERT INTO child_blobs (child_id, kind, payload, updated_at, updated_by)
           VALUES ($1, $2, $3::jsonb, $4, $5)
           ON CONFLICT (child_id, kind) DO UPDATE SET
             payload = EXCLUDED.payload,
             updated_at = EXCLUDED.updated_at,
             updated_by = EXCLUDED.updated_by`,
          [
            childId,
            blob.kind,
            JSON.stringify({ value: blob.value, clientUpdatedAt: blob.clientUpdatedAt }),
            serverTime,
            userId,
          ],
        );
        acceptedBlobs += 1;
      }

      return {
        acceptedSessions,
        skippedSessions,
        acceptedBlobs,
        skippedBlobs,
        serverTime: acceptedSessions > 0 || acceptedBlobs > 0 ? serverTime : Math.max(now, prevMax),
      };
    });
  }

  async pullSync(childId: string, since: number): Promise<SyncPullResult> {
    const sessRes = await this.pool.query(
      `SELECT module, session_id, target_id, session_date, by_subject,
              payload, updated_at, updated_by, deleted_at
       FROM sessions
       WHERE child_id = $1 AND updated_at > $2
       ORDER BY updated_at ASC`,
      [childId, since],
    );
    const blobRes = await this.pool.query(
      `SELECT kind, payload, updated_at, updated_by
       FROM child_blobs
       WHERE child_id = $1 AND updated_at > $2
       ORDER BY updated_at ASC`,
      [childId, since],
    );

    let maxUpdated = since;
    const sessions: SyncSessionRecord[] = sessRes.rows.map((row) => {
      const updatedAt = Number(row.updated_at);
      if (updatedAt > maxUpdated) maxUpdated = updatedAt;
      return {
        module: row.module as SyncModule,
        sessionId: String(row.session_id),
        targetId: String(row.target_id),
        sessionDate: String(row.session_date),
        bySubject: row.by_subject as SyncSubject,
        payload: (row.payload as Record<string, unknown>) ?? {},
        updatedAt,
        updatedBy: String(row.updated_by),
        ...(row.deleted_at != null ? { deletedAt: Number(row.deleted_at) } : {}),
      };
    });

    const blobs: SyncBlobRecord[] = blobRes.rows.map((row) => {
      const updatedAt = Number(row.updated_at);
      if (updatedAt > maxUpdated) maxUpdated = updatedAt;
      const wrapped = (row.payload as { value?: unknown; clientUpdatedAt?: number }) ?? {};
      return {
        kind: row.kind as SyncBlobKind,
        value: wrapped.value,
        clientUpdatedAt: Number(wrapped.clientUpdatedAt ?? updatedAt),
        updatedAt,
        updatedBy: String(row.updated_by),
      };
    });

    return { sessions, blobs, serverTime: maxUpdated };
  }

  async createMediaAsset(input: MediaAssetRecord): Promise<MediaAssetRecord> {
    const res = await this.pool.query(
      `INSERT INTO media_assets (id, child_id, user_id, oss_key, mime_type, size_bytes, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING *`,
      [
        input.id,
        input.childId,
        input.userId,
        input.ossKey,
        input.mimeType,
        input.sizeBytes,
        input.createdAt,
      ],
    );
    const row = res.rows[0];
    return {
      id: String(row.id),
      childId: String(row.child_id),
      userId: String(row.user_id),
      ossKey: String(row.oss_key),
      mimeType: String(row.mime_type),
      sizeBytes: Number(row.size_bytes),
      createdAt: Number(row.created_at),
    };
  }

  async findMediaAssetById(id: string): Promise<MediaAssetRecord | null> {
    const res = await this.pool.query('SELECT * FROM media_assets WHERE id = $1', [id]);
    const row = res.rows[0];
    if (!row) return null;
    return {
      id: String(row.id),
      childId: String(row.child_id),
      userId: String(row.user_id),
      ossKey: String(row.oss_key),
      mimeType: String(row.mime_type),
      sizeBytes: Number(row.size_bytes),
      createdAt: Number(row.created_at),
    };
  }

  async listMediaAssets(childId: string): Promise<MediaAssetRecord[]> {
    const res = await this.pool.query(
      `SELECT * FROM media_assets
       WHERE child_id = $1
       ORDER BY created_at DESC
       LIMIT 200`,
      [childId],
    );
    return res.rows.map((row) => ({
      id: String(row.id),
      childId: String(row.child_id),
      userId: String(row.user_id),
      ossKey: String(row.oss_key),
      mimeType: String(row.mime_type),
      sizeBytes: Number(row.size_bytes),
      createdAt: Number(row.created_at),
    }));
  }

  async countUsers(): Promise<number> {
    const res = await this.pool.query('SELECT COUNT(*) AS cnt FROM users');
    return Number(res.rows[0]?.cnt ?? 0);
  }

  async listAllUsers(): Promise<AdminUserView[]> {
    const res = await this.pool.query(
      `SELECT u.*,
              (SELECT COUNT(*)
               FROM child_members cm
               JOIN children c ON c.id = cm.child_id
               WHERE cm.user_id = u.id AND c.deleted_at IS NULL) AS child_count
       FROM users u
       ORDER BY u.created_at DESC
       LIMIT 500`,
    );
    return res.rows.map((row) => {
      const u = mapUser(row);
      return {
        id: u.id,
        account: u.account,
        displayName: u.displayName,
        role: u.role,
        isAdmin: u.isAdmin,
        aiEnabled: u.aiEnabled,
        ...(u.disabledAt ? { disabledAt: u.disabledAt } : {}),
        ...(u.customDailyLimits ? { customDailyLimits: u.customDailyLimits } : {}),
        childCount: Number(row.child_count ?? 0),
        createdAt: u.createdAt,
      };
    });
  }

  async updateUserAdmin(userId: string, patch: AdminUserPatch): Promise<UserRecord | null> {
    const sets: string[] = [];
    const values: unknown[] = [];

    if (patch.disabled !== undefined) {
      values.push(patch.disabled ? patch.now : null);
      sets.push(`disabled_at = $${values.length}`);
    }
    if (patch.aiEnabled !== undefined) {
      values.push(patch.aiEnabled);
      sets.push(`ai_enabled = $${values.length}`);
    }
    if (patch.isAdmin !== undefined) {
      values.push(patch.isAdmin);
      sets.push(`is_admin = $${values.length}`);
    }
    if (patch.customDailyLimits !== undefined) {
      values.push(patch.customDailyLimits ? JSON.stringify(patch.customDailyLimits) : null);
      sets.push(`custom_daily_limits = $${values.length}::jsonb`);
    }
    values.push(patch.now);
    sets.push(`updated_at = $${values.length}`);
    values.push(userId);

    const res = await this.pool.query(
      `UPDATE users SET ${sets.join(', ')} WHERE id = $${values.length} RETURNING *`,
      values,
    );
    return res.rows[0] ? mapUser(res.rows[0]) : null;
  }

  async getSystemStats(): Promise<SystemStats> {
    const res = await this.pool.query(
      `SELECT
         (SELECT COUNT(*) FROM users) AS users,
         (SELECT COUNT(*) FROM users WHERE disabled_at IS NOT NULL) AS disabled_users,
         (SELECT COUNT(*) FROM children WHERE deleted_at IS NULL) AS children,
         (SELECT COUNT(*) FROM sessions WHERE deleted_at IS NULL) AS sessions,
         (SELECT COUNT(*) FROM media_assets) AS media_assets`,
    );
    const r = res.rows[0] ?? {};
    const users = Number(r.users ?? 0);
    const disabledUsers = Number(r.disabled_users ?? 0);
    return {
      users,
      activeUsers: Math.max(0, users - disabledUsers),
      disabledUsers,
      children: Number(r.children ?? 0),
      sessions: Number(r.sessions ?? 0),
      mediaAssets: Number(r.media_assets ?? 0),
    };
  }

  async getAppSettings(): Promise<AppSettingsMap> {
    const res = await this.pool.query('SELECT key, value FROM app_settings');
    const map: AppSettingsMap = {};
    for (const row of res.rows) {
      const k = String(row.key) as keyof AppSettingsMap;
      if (k === 'registration' || k === 'announcement' || k === 'release' || k === 'lastBackup') {
        map[k] = row.value as never;
      }
    }
    return map;
  }

  async setAppSetting<K extends keyof AppSettingsMap>(
    key: K,
    value: NonNullable<AppSettingsMap[K]>,
    updatedBy: string,
    now: number,
  ): Promise<void> {
    await this.pool.query(
      `INSERT INTO app_settings (key, value, updated_at, updated_by)
       VALUES ($1, $2::jsonb, $3, $4)
       ON CONFLICT (key) DO UPDATE SET
         value = EXCLUDED.value,
         updated_at = EXCLUDED.updated_at,
         updated_by = EXCLUDED.updated_by`,
      [key, JSON.stringify(value), now, updatedBy],
    );
  }
}
