export type UserRole = 'teacher' | 'parent';
export type MemberRole = 'owner' | 'teacher' | 'parent';
export type SyncModule = 'expression' | 'cognition' | 'life';
export type SyncBlobKind = 'custom_tasks' | 'target_tunings' | 'learning_moments';
export type SyncSubject = '教师' | '家长';

export interface KidMemory {
  nickname?: string;
  interests: string[];
}

export interface DailyLimitOverrides {
  chat?: number;
  speech?: number;
  image?: number;
}

export interface UserRecord {
  id: string;
  account: string;
  displayName: string;
  role: UserRole;
  passwordHash: string;
  isAdmin: boolean;
  disabledAt?: number;
  aiEnabled: boolean;
  customDailyLimits?: DailyLimitOverrides;
  createdAt: number;
  updatedAt: number;
}

export interface PublicUser {
  id: string;
  account: string;
  displayName: string;
  role: UserRole;
  isAdmin: boolean;
  aiEnabled: boolean;
  createdAt: number;
}

export interface AdminUserView extends PublicUser {
  disabledAt?: number;
  customDailyLimits?: DailyLimitOverrides;
  childCount: number;
}

export interface RegistrationSetting {
  enabled: boolean;
  code: string;
}

export interface AnnouncementSetting {
  enabled: boolean;
  text: string;
  level: 'info' | 'warning';
}

export interface AppReleaseSetting {
  latestVersion: string;
  minVersion: string;
  downloadUrl: string;
  releaseNotes: string;
  forceUpdate: boolean;
}

export interface LastBackupSetting {
  at: number;
  ossKey: string;
  sizeBytes: number;
  ok: boolean;
  error?: string;
}

export interface AppSettingsMap {
  registration?: RegistrationSetting;
  announcement?: AnnouncementSetting;
  release?: AppReleaseSetting;
  lastBackup?: LastBackupSetting;
}

export interface SystemStats {
  users: number;
  activeUsers: number;
  disabledUsers: number;
  children: number;
  sessions: number;
  mediaAssets: number;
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

export function toPublicUser(user: UserRecord, forceAdmin = false): PublicUser {
  return {
    id: user.id,
    account: user.account,
    displayName: user.displayName,
    role: user.role,
    isAdmin: user.isAdmin || forceAdmin,
    aiEnabled: user.aiEnabled,
    createdAt: user.createdAt,
  };
}
