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
  SyncPullResult,
  SyncPushResult,
  SyncSessionInput,
  SystemStats,
  UserRecord,
  UserRole,
} from './types.js';

function sessionRevision(payload: Record<string, unknown>): number {
  const updated = Number(payload.updatedAt);
  if (Number.isFinite(updated) && updated > 0) return updated;
  const created = Number(payload.createdAt);
  return Number.isFinite(created) && created > 0 ? created : 0;
}

function sessionDensity(payload: Record<string, unknown>): number {
  const rounds = Array.isArray(payload.rounds) ? payload.rounds : [];
  const validRounds = rounds.filter((r) => {
    if (!r || typeof r !== 'object') return false;
    const item = r as { skipped?: unknown; achievement?: unknown };
    return !item.skipped && item.achievement !== null && item.achievement !== undefined;
  }).length;
  const runs = Array.isArray(payload.runs) ? payload.runs.length : 0;
  return validRounds + runs;
}

/** 与前端 syncPack.ts 保持一致：优先较新 updatedAt，相同时保留已记录试次/步数更多的一份 */
export function shouldReplaceSession(
  existing: Record<string, unknown> | null,
  incoming: Record<string, unknown>,
): boolean {
  if (!existing) return true;
  const incRev = sessionRevision(incoming);
  const curRev = sessionRevision(existing);
  return (
    incRev > curRev ||
    (incRev === curRev && sessionDensity(incoming) > sessionDensity(existing))
  );
}

export class StoreError extends Error {
  readonly code:
    | 'ACCOUNT_EXISTS'
    | 'INVITE_NOT_FOUND'
    | 'INVITE_REVOKED'
    | 'INVITE_EXPIRED'
    | 'INVITE_EXHAUSTED'
    | 'CHILD_NOT_FOUND';

  constructor(code: StoreError['code'], message: string) {
    super(message);
    this.code = code;
  }
}

export interface CreateUserInput {
  id: string;
  account: string;
  displayName: string;
  role: UserRole;
  passwordHash: string;
  isAdmin?: boolean;
  now: number;
}

export interface AdminUserPatch {
  disabled?: boolean;
  aiEnabled?: boolean;
  customDailyLimits?: DailyLimitOverrides | null;
  isAdmin?: boolean;
  now: number;
}

export interface CreateChildInput {
  id: string;
  name: string;
  note?: string;
  kidMemory: KidMemory;
  now: number;
}

export interface UpdateChildPatch {
  name?: string;
  note?: string | null;
  kidMemory?: KidMemory;
  now: number;
}

export interface CreateInviteInput {
  code: string;
  childId: string;
  role: UserRole;
  createdBy: string;
  expiresAt: number;
  maxUses: number;
  now: number;
}

export interface Store {
  readonly kind: 'pg' | 'memory';
  init(): Promise<void>;
  close(): Promise<void>;
  ping(): Promise<boolean>;

  createUser(input: CreateUserInput): Promise<UserRecord>;
  findUserByAccount(account: string): Promise<UserRecord | null>;
  findUserById(id: string): Promise<UserRecord | null>;

  listChildrenForUser(userId: string): Promise<ChildSummary[]>;
  createChild(userId: string, input: CreateChildInput): Promise<ChildSummary>;
  getChildMembership(
    childId: string,
    userId: string,
  ): Promise<{ child: ChildRecord; memberRole: MemberRole } | null>;
  updateChild(childId: string, patch: UpdateChildPatch): Promise<ChildRecord | null>;
  softDeleteChild(childId: string, now: number): Promise<boolean>;

  listChildMembers(childId: string): Promise<ChildMemberView[]>;
  removeChildMember(
    childId: string,
    targetUserId: string,
  ): Promise<'removed' | 'not_found' | 'last_owner'>;

  createInvite(input: CreateInviteInput): Promise<ChildInviteRecord>;
  listInvites(childId: string): Promise<ChildInviteRecord[]>;
  revokeInvite(childId: string, code: string, now: number): Promise<boolean>;
  redeemInvite(
    code: string,
    userId: string,
    now: number,
  ): Promise<{ child: ChildSummary; alreadyMember: boolean }>;

  pushSync(
    childId: string,
    userId: string,
    input: { sessions: SyncSessionInput[]; blobs: SyncBlobInput[] },
    now: number,
  ): Promise<SyncPushResult>;
  pullSync(childId: string, since: number): Promise<SyncPullResult>;

  createMediaAsset(input: MediaAssetRecord): Promise<MediaAssetRecord>;
  findMediaAssetById(id: string): Promise<MediaAssetRecord | null>;
  listMediaAssets(childId: string): Promise<MediaAssetRecord[]>;

  countUsers(): Promise<number>;
  listAllUsers(): Promise<AdminUserView[]>;
  updateUserAdmin(userId: string, patch: AdminUserPatch): Promise<UserRecord | null>;
  getSystemStats(): Promise<SystemStats>;
  getAppSettings(): Promise<AppSettingsMap>;
  setAppSetting<K extends keyof AppSettingsMap>(
    key: K,
    value: NonNullable<AppSettingsMap[K]>,
    updatedBy: string,
    now: number,
  ): Promise<void>;
}
