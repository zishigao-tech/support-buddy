export type UserRole = 'teacher' | 'parent';
export type MemberRole = 'owner' | 'teacher' | 'parent';
export type SyncModule = 'expression' | 'cognition' | 'life';
export type SyncBlobKind = 'custom_tasks' | 'target_tunings' | 'learning_moments';
export type SyncSubject = '教师' | '家长';

export interface KidMemory {
  nickname?: string;
  interests: string[];
}

export interface UserRecord {
  id: string;
  account: string;
  displayName: string;
  role: UserRole;
  passwordHash: string;
  createdAt: number;
  updatedAt: number;
}

export interface PublicUser {
  id: string;
  account: string;
  displayName: string;
  role: UserRole;
  createdAt: number;
}

export interface ChildRecord {
  id: string;
  name: string;
  note?: string;
  kidMemory: KidMemory;
  createdBy: string;
  createdAt: number;
  updatedAt: number;
  deletedAt?: number;
}

export interface ChildSummary {
  id: string;
  name: string;
  note?: string;
  kidMemory: KidMemory;
  memberRole: MemberRole;
  memberCount: number;
  createdAt: number;
  updatedAt: number;
}

export interface ChildMemberView {
  userId: string;
  account: string;
  displayName: string;
  userRole: UserRole;
  memberRole: MemberRole;
  joinedAt: number;
}

export interface ChildInviteRecord {
  code: string;
  childId: string;
  role: UserRole;
  createdBy: string;
  expiresAt: number;
  maxUses: number;
  usedCount: number;
  revokedAt?: number;
  createdAt: number;
}

export interface SyncSessionInput {
  module: SyncModule;
  sessionId: string;
  targetId: string;
  sessionDate: string;
  bySubject: SyncSubject;
  payload: Record<string, unknown>;
  deletedAt?: number;
}

export interface SyncSessionRecord {
  module: SyncModule;
  sessionId: string;
  targetId: string;
  sessionDate: string;
  bySubject: SyncSubject;
  payload: Record<string, unknown>;
  updatedAt: number;
  updatedBy: string;
  deletedAt?: number;
}

export interface SyncBlobInput {
  kind: SyncBlobKind;
  value: unknown;
  clientUpdatedAt: number;
}

export interface SyncBlobRecord {
  kind: SyncBlobKind;
  value: unknown;
  clientUpdatedAt: number;
  updatedAt: number;
  updatedBy: string;
}

export interface SyncPushResult {
  acceptedSessions: number;
  skippedSessions: number;
  acceptedBlobs: number;
  skippedBlobs: number;
  serverTime: number;
}

export interface SyncPullResult {
  sessions: SyncSessionRecord[];
  blobs: SyncBlobRecord[];
  serverTime: number;
}

export interface MediaAssetRecord {
  id: string;
  childId: string;
  userId: string;
  ossKey: string;
  mimeType: string;
  sizeBytes: number;
  createdAt: number;
}

export function toPublicUser(user: UserRecord): PublicUser {
  return {
    id: user.id,
    account: user.account,
    displayName: user.displayName,
    role: user.role,
    createdAt: user.createdAt,
  };
}
