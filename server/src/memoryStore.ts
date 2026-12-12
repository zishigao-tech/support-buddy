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
  MediaAssetRecord,
  MemberRole,
  SyncBlobInput,
  SyncBlobRecord,
  SyncPullResult,
  SyncPushResult,
  SyncSessionInput,
  SyncSessionRecord,
  SystemStats,
  UserRecord,
} from './types.js';

interface MemberRow {
  childId: string;
  userId: string;
  memberRole: MemberRole;
  joinedAt: number;
}

export class MemoryStore implements Store {
  readonly kind = 'memory' as const;
  private readonly users = new Map<string, UserRecord>();
  private readonly usersByAccount = new Map<string, string>();
  private readonly children = new Map<string, ChildRecord>();
  private readonly members = new Map<string, MemberRow>(); // key = `${childId}:${userId}`
  private readonly invites = new Map<string, ChildInviteRecord>();
  private readonly sessions = new Map<string, SyncSessionRecord>(); // key = `${childId}:${module}:${sessionId}`
  private readonly blobs = new Map<string, SyncBlobRecord>(); // key = `${childId}:${kind}`
  private readonly mediaAssets = new Map<string, MediaAssetRecord>();
  private readonly settings: AppSettingsMap = {};
  private lastSyncCursor = 0;

  async init(): Promise<void> {}
  async close(): Promise<void> {}
  async ping(): Promise<boolean> {
    return true;
  }

  async createUser(input: CreateUserInput): Promise<UserRecord> {
    if (this.usersByAccount.has(input.account)) {
      throw new StoreError('ACCOUNT_EXISTS', '该账号已被注册。');
    }
    const record: UserRecord = {
      id: input.id,
      account: input.account,
      displayName: input.displayName,
      role: input.role,
      passwordHash: input.passwordHash,
      isAdmin: Boolean(input.isAdmin),
      aiEnabled: true,
      createdAt: input.now,
      updatedAt: input.now,
    };
    this.users.set(record.id, record);
    this.usersByAccount.set(record.account, record.id);
    return { ...record };
  }

  async findUserByAccount(account: string): Promise<UserRecord | null> {
    const id = this.usersByAccount.get(account);
    if (!id) return null;
    const user = this.users.get(id);
    return user ? { ...user } : null;
  }

  async findUserById(id: string): Promise<UserRecord | null> {
    const user = this.users.get(id);
    return user ? { ...user } : null;
  }

  private countMembers(childId: string): number {
    let count = 0;
    for (const m of this.members.values()) {
      if (m.childId === childId) count += 1;
    }
    return count;
  }

  private toSummary(child: ChildRecord, memberRole: MemberRole): ChildSummary {
    return {
      id: child.id,
      name: child.name,
      ...(child.note ? { note: child.note } : {}),
      kidMemory: { ...child.kidMemory, interests: [...child.kidMemory.interests] },
      memberRole,
      memberCount: this.countMembers(child.id),
      createdAt: child.createdAt,
      updatedAt: child.updatedAt,
    };
  }

  async listChildrenForUser(userId: string): Promise<ChildSummary[]> {
    const out: ChildSummary[] = [];
    for (const m of this.members.values()) {
      if (m.userId !== userId) continue;
      const child = this.children.get(m.childId);
      if (!child || child.deletedAt) continue;
      out.push(this.toSummary(child, m.memberRole));
    }
    return out.sort((a, b) => b.updatedAt - a.updatedAt);
  }

  async createChild(userId: string, input: CreateChildInput): Promise<ChildSummary> {
    const child: ChildRecord = {
      id: input.id,
      name: input.name,
      ...(input.note ? { note: input.note } : {}),
      kidMemory: { ...input.kidMemory, interests: [...input.kidMemory.interests] },
      createdBy: userId,
      createdAt: input.now,
      updatedAt: input.now,
    };
    this.children.set(child.id, child);
    this.members.set(`${child.id}:${userId}`, {
      childId: child.id,
      userId,
      memberRole: 'owner',
      joinedAt: input.now,
    });
    return this.toSummary(child, 'owner');
  }

  async getChildMembership(
    childId: string,
    userId: string,
  ): Promise<{ child: ChildRecord; memberRole: MemberRole } | null> {
    const child = this.children.get(childId);
    if (!child || child.deletedAt) return null;
    const member = this.members.get(`${childId}:${userId}`);
    if (!member) return null;
    return {
      child: {
        ...child,
        kidMemory: { ...child.kidMemory, interests: [...child.kidMemory.interests] },
      },
      memberRole: member.memberRole,
    };
  }

  async updateChild(childId: string, patch: UpdateChildPatch): Promise<ChildRecord | null> {
    const child = this.children.get(childId);
    if (!child || child.deletedAt) return null;
    if (patch.name !== undefined) child.name = patch.name;
    if (patch.note !== undefined) {
      child.note = patch.note === null || patch.note === '' ? undefined : patch.note;
    }
    if (patch.kidMemory !== undefined) {
      child.kidMemory = { ...patch.kidMemory, interests: [...patch.kidMemory.interests] };
    }
    child.updatedAt = patch.now;
    return {
      ...child,
      kidMemory: { ...child.kidMemory, interests: [...child.kidMemory.interests] },
    };
  }

  async softDeleteChild(childId: string, now: number): Promise<boolean> {
    const child = this.children.get(childId);
    if (!child || child.deletedAt) return false;
    child.deletedAt = now;
    child.updatedAt = now;
    return true;
  }

  async listChildMembers(childId: string): Promise<ChildMemberView[]> {
    const out: ChildMemberView[] = [];
    for (const m of this.members.values()) {
      if (m.childId !== childId) continue;
      const user = this.users.get(m.userId);
      if (!user) continue;
      out.push({
        userId: user.id,
        account: user.account,
        displayName: user.displayName,
        userRole: user.role,
        memberRole: m.memberRole,
        joinedAt: m.joinedAt,
      });
    }
    return out.sort((a, b) => a.joinedAt - b.joinedAt);
  }

  async removeChildMember(
    childId: string,
    targetUserId: string,
  ): Promise<'removed' | 'not_found' | 'last_owner'> {
    const key = `${childId}:${targetUserId}`;
    const target = this.members.get(key);
    if (!target) return 'not_found';
    if (target.memberRole === 'owner') {
      let ownerCount = 0;
      for (const m of this.members.values()) {
        if (m.childId === childId && m.memberRole === 'owner') ownerCount += 1;
      }
      if (ownerCount <= 1) return 'last_owner';
    }
    this.members.delete(key);
    return 'removed';
  }

  async createInvite(input: CreateInviteInput): Promise<ChildInviteRecord> {
    const record: ChildInviteRecord = {
      code: input.code,
      childId: input.childId,
      role: input.role,
      createdBy: input.createdBy,
      expiresAt: input.expiresAt,
      maxUses: input.maxUses,
      usedCount: 0,
      createdAt: input.now,
    };
    this.invites.set(record.code, record);
    return { ...record };
  }

  async listInvites(childId: string): Promise<ChildInviteRecord[]> {
    const out: ChildInviteRecord[] = [];
    for (const inv of this.invites.values()) {
      if (inv.childId === childId) out.push({ ...inv });
    }
    return out.sort((a, b) => b.createdAt - a.createdAt);
  }

  async revokeInvite(childId: string, code: string, now: number): Promise<boolean> {
    const inv = this.invites.get(code);
    if (!inv || inv.childId !== childId || inv.revokedAt) return false;
    inv.revokedAt = now;
    return true;
  }

  async redeemInvite(
    code: string,
    userId: string,
    now: number,
  ): Promise<{ child: ChildSummary; alreadyMember: boolean }> {
    const inv = this.invites.get(code);
    if (!inv) throw new StoreError('INVITE_NOT_FOUND', '邀请码不存在或已失效。');
    const child = this.children.get(inv.childId);
    if (!child || child.deletedAt) {
      throw new StoreError('CHILD_NOT_FOUND', '该孩子档案已不存在。');
    }

    const existing = this.members.get(`${inv.childId}:${userId}`);
    if (existing) {
      return { child: this.toSummary(child, existing.memberRole), alreadyMember: true };
    }
    if (inv.revokedAt) throw new StoreError('INVITE_REVOKED', '该邀请码已被撤销。');
    if (inv.expiresAt <= now) throw new StoreError('INVITE_EXPIRED', '该邀请码已过期。');
    if (inv.usedCount >= inv.maxUses) {
      throw new StoreError('INVITE_EXHAUSTED', '该邀请码已达到使用次数上限。');
    }

    this.members.set(`${inv.childId}:${userId}`, {
      childId: inv.childId,
      userId,
      memberRole: inv.role,
      joinedAt: now,
    });
    inv.usedCount += 1;
    return { child: this.toSummary(child, inv.role), alreadyMember: false };
  }

  async pushSync(
    childId: string,
    userId: string,
    input: { sessions: SyncSessionInput[]; blobs: SyncBlobInput[] },
    now: number,
  ): Promise<SyncPushResult> {
    const serverTime = Math.max(now, this.lastSyncCursor + 1);
    let acceptedSessions = 0;
    let skippedSessions = 0;
    let acceptedBlobs = 0;
    let skippedBlobs = 0;

    for (const item of input.sessions) {
      const key = `${childId}:${item.module}:${item.sessionId}`;
      const existing = this.sessions.get(key);
      if (shouldReplaceSession(existing?.payload ?? null, item.payload)) {
        this.sessions.set(key, {
          module: item.module,
          sessionId: item.sessionId,
          targetId: item.targetId,
          sessionDate: item.sessionDate,
          bySubject: item.bySubject,
          payload: structuredClone(item.payload),
          updatedAt: serverTime,
          updatedBy: userId,
          ...(item.deletedAt ? { deletedAt: item.deletedAt } : {}),
        });
        acceptedSessions += 1;
      } else {
        skippedSessions += 1;
      }
    }

    for (const blob of input.blobs) {
      const key = `${childId}:${blob.kind}`;
      const existing = this.blobs.get(key);
      if (!existing || blob.clientUpdatedAt >= existing.clientUpdatedAt) {
        this.blobs.set(key, {
          kind: blob.kind,
          value: structuredClone(blob.value),
          clientUpdatedAt: blob.clientUpdatedAt,
          updatedAt: serverTime,
          updatedBy: userId,
        });
        acceptedBlobs += 1;
      } else {
        skippedBlobs += 1;
      }
    }

    if (acceptedSessions > 0 || acceptedBlobs > 0) {
      this.lastSyncCursor = serverTime;
    }

    return {
      acceptedSessions,
      skippedSessions,
      acceptedBlobs,
      skippedBlobs,
      serverTime: acceptedSessions > 0 || acceptedBlobs > 0 ? serverTime : Math.max(now, this.lastSyncCursor),
    };
  }

  async pullSync(childId: string, since: number): Promise<SyncPullResult> {
    const sessions: SyncSessionRecord[] = [];
    const blobs: SyncBlobRecord[] = [];
    let maxUpdated = since;

    const sessionPrefix = `${childId}:`;
    for (const [key, rec] of this.sessions.entries()) {
      if (!key.startsWith(sessionPrefix) || rec.updatedAt <= since) continue;
      sessions.push({ ...rec, payload: structuredClone(rec.payload) });
      if (rec.updatedAt > maxUpdated) maxUpdated = rec.updatedAt;
    }
    sessions.sort((a, b) => a.updatedAt - b.updatedAt);

    for (const [key, rec] of this.blobs.entries()) {
      if (!key.startsWith(sessionPrefix) || rec.updatedAt <= since) continue;
      blobs.push({ ...rec, value: structuredClone(rec.value) });
      if (rec.updatedAt > maxUpdated) maxUpdated = rec.updatedAt;
    }
    blobs.sort((a, b) => a.updatedAt - b.updatedAt);

    return { sessions, blobs, serverTime: maxUpdated };
  }

  async createMediaAsset(input: MediaAssetRecord): Promise<MediaAssetRecord> {
    this.mediaAssets.set(input.id, { ...input });
    return { ...input };
  }

  async findMediaAssetById(id: string): Promise<MediaAssetRecord | null> {
    const rec = this.mediaAssets.get(id);
    return rec ? { ...rec } : null;
  }

  async listMediaAssets(childId: string): Promise<MediaAssetRecord[]> {
    const out: MediaAssetRecord[] = [];
    for (const rec of this.mediaAssets.values()) {
      if (rec.childId === childId) out.push({ ...rec });
    }
    return out.sort((a, b) => b.createdAt - a.createdAt);
  }

  async countUsers(): Promise<number> {
    return this.users.size;
  }

  async listAllUsers(): Promise<AdminUserView[]> {
    const childCountByUser = new Map<string, number>();
    for (const m of this.members.values()) {
      const ch = this.children.get(m.childId);
      if (!ch || ch.deletedAt) continue;
      childCountByUser.set(m.userId, (childCountByUser.get(m.userId) ?? 0) + 1);
    }
    return [...this.users.values()]
      .sort((a, b) => b.createdAt - a.createdAt)
      .map((u) => ({
        id: u.id,
        account: u.account,
        displayName: u.displayName,
        role: u.role,
        isAdmin: u.isAdmin,
        aiEnabled: u.aiEnabled,
        ...(u.disabledAt ? { disabledAt: u.disabledAt } : {}),
        ...(u.customDailyLimits ? { customDailyLimits: { ...u.customDailyLimits } } : {}),
        childCount: childCountByUser.get(u.id) ?? 0,
        createdAt: u.createdAt,
      }));
  }

  async updateUserAdmin(userId: string, patch: AdminUserPatch): Promise<UserRecord | null> {
    const user = this.users.get(userId);
    if (!user) return null;
    if (patch.disabled !== undefined) {
      user.disabledAt = patch.disabled ? patch.now : undefined;
    }
    if (patch.aiEnabled !== undefined) user.aiEnabled = patch.aiEnabled;
    if (patch.isAdmin !== undefined) user.isAdmin = patch.isAdmin;
    if (patch.customDailyLimits !== undefined) {
      user.customDailyLimits =
        patch.customDailyLimits === null ? undefined : { ...patch.customDailyLimits };
    }
    user.updatedAt = patch.now;
    return { ...user };
  }

  async getSystemStats(): Promise<SystemStats> {
    let disabledUsers = 0;
    for (const u of this.users.values()) {
      if (u.disabledAt) disabledUsers += 1;
    }
    let children = 0;
    for (const c of this.children.values()) {
      if (!c.deletedAt) children += 1;
    }
    return {
      users: this.users.size,
      activeUsers: this.users.size - disabledUsers,
      disabledUsers,
      children,
      sessions: this.sessions.size,
      mediaAssets: this.mediaAssets.size,
    };
  }

  async getAppSettings(): Promise<AppSettingsMap> {
    return structuredClone(this.settings);
  }

  async setAppSetting<K extends keyof AppSettingsMap>(
    key: K,
    value: NonNullable<AppSettingsMap[K]>,
  ): Promise<void> {
    this.settings[key] = structuredClone(value);
  }
}
