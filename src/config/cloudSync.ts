/**
 * Support Buddy 阶段 3 · 离线优先双向云同步与账号客户端
 *
 * 零 DOM / React 依赖（除受保护的 localStorage 与可注入 fetch），可直接被 node 单测加载。
 * 断网或未登录时完全不影响本地 localStorage 使用；有网时复用 syncPack.ts 的
 * `id + updatedAt` 增量合并规则与服务端双向同步。
 */
import { upsertChildProfile } from './childProfiles';
import type { ExpressionSession } from './kidExpression';
import { loadKidMemory, MAX_INTERESTS, saveKidMemory, type KidMemory } from './kidMemory';
import {
  loadLearningMoments,
  normalizeLearningMoments,
  saveLearningMoments,
  type LearningMoment,
} from './learningMoments';
import {
  loadAllLocalBooks,
  mergeSingleBook,
  saveAllLocalBooks,
  type SyncModuleKey,
} from './syncPack';

export type CloudUserRole = 'teacher' | 'parent';
export type CloudMemberRole = 'owner' | 'teacher' | 'parent';

export interface CloudUser {
  id: string;
  account: string;
  displayName: string;
  role: CloudUserRole;
  isAdmin?: boolean;
  aiEnabled?: boolean;
  createdAt: number;
}

export interface CloudAuthState {
  token: string;
  user: CloudUser;
}

export interface CloudChildSummary {
  id: string;
  name: string;
  note?: string;
  kidMemory: KidMemory;
  memberRole: CloudMemberRole;
  memberCount: number;
  createdAt: number;
  updatedAt: number;
}

export interface CloudChildMember {
  userId: string;
  account: string;
  displayName: string;
  userRole: CloudUserRole;
  memberRole: CloudMemberRole;
  joinedAt: number;
}

export interface CloudChildInvite {
  code: string;
  childId: string;
  role: CloudUserRole;
  createdBy: string;
  expiresAt: number;
  maxUses: number;
  usedCount: number;
  revokedAt?: number;
  createdAt: number;
}

export interface ChildCloudBinding {
  childId: string;
  cloudName: string;
  memberRole: CloudMemberRole;
  lastCursor: number;
  lastSyncAt: number;
}

export interface CloudSyncOutcome {
  ok: boolean;
  offline?: boolean;
  error?: string;
  pushedSessions: number;
  pulledAdded: number;
  pulledUpdated: number;
  serverTime?: number;
}

export interface CloudAiQuotaBucket {
  used: number;
  limit: number;
  remaining: number;
}

export interface CloudAiStatus {
  chatEnabled: boolean;
  speechEnabled: boolean;
  imageEnabled: boolean;
  ossEnabled: boolean;
  quota: {
    chat: CloudAiQuotaBucket;
    speech: CloudAiQuotaBucket;
    image: CloudAiQuotaBucket;
  };
}

export interface CloudMediaAsset {
  id: string;
  childId: string;
  mimeType: string;
  sizeBytes: number;
  url: string;
  createdAt: number;
}

export interface AppRuntimeConfig {
  registrationRequired: boolean;
  announcement: { enabled: boolean; text: string; level: 'info' | 'warning' };
  release: {
    latestVersion: string;
    minVersion: string;
    downloadUrl: string;
    releaseNotes: string;
    forceUpdate: boolean;
  };
}

export interface AdminOverview {
  stats: {
    users: number;
    activeUsers: number;
    disabledUsers: number;
    children: number;
    sessions: number;
    mediaAssets: number;
  };
  aiConfigured: boolean;
  ossEnabled: boolean;
  defaultLimits: { chat: number; speech: number; image: number };
  aiToday: { chat: number; speech: number; image: number };
  settings: {
    registration: { enabled: boolean; code: string };
    announcement: { enabled: boolean; text: string; level: 'info' | 'warning' };
    release: {
      latestVersion: string;
      minVersion: string;
      downloadUrl: string;
      releaseNotes: string;
      forceUpdate: boolean;
    };
    lastBackup: {
      at: number;
      ossKey: string;
      sizeBytes: number;
      ok: boolean;
      error?: string;
    } | null;
  };
}

export interface AdminUserItem extends CloudUser {
  disabledAt?: number;
  customDailyLimits?: { chat?: number; speech?: number; image?: number };
  childCount: number;
  todayQuota: {
    chat: CloudAiQuotaBucket;
    speech: CloudAiQuotaBucket;
    image: CloudAiQuotaBucket;
  };
}

const AUTH_KEY = 'supportbuddy.cloud.auth.v1';
const SERVER_URL_KEY = 'supportbuddy.cloud.serverUrl.v1';
const BINDINGS_KEY = 'supportbuddy.cloud.bindings.v1';
const MODULES: SyncModuleKey[] = ['expression', 'cognition', 'life'];

export class CloudApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly offline: boolean;

  constructor(status: number, code: string, message: string, offline = false) {
    super(message);
    this.status = status;
    this.code = code;
    this.offline = offline;
  }
}

export function normalizeServerUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  return trimmed.replace(/\/+$/, '');
}

/** 打包期内置的默认云服务器地址（如正式 APK 打包注入 VITE_CLOUD_SERVER_URL=https://xixingjiaoyu.cn） */
export function getDefaultCloudServerUrl(): string {
  try {
    const envUrl = (import.meta as { env?: { VITE_CLOUD_SERVER_URL?: string } })?.env
      ?.VITE_CLOUD_SERVER_URL;
    return typeof envUrl === 'string' ? normalizeServerUrl(envUrl) : '';
  } catch {
    return '';
  }
}

export function loadCloudServerUrl(): string {
  try {
    if (typeof localStorage !== 'undefined') {
      const saved = normalizeServerUrl(localStorage.getItem(SERVER_URL_KEY) || '');
      if (saved) return saved;
    }
  } catch {
    // ignore
  }
  return getDefaultCloudServerUrl();
}

export function saveCloudServerUrl(url: string): string {
  const cleaned = normalizeServerUrl(url);
  try {
    if (typeof localStorage !== 'undefined') {
      if (cleaned) localStorage.setItem(SERVER_URL_KEY, cleaned);
      else localStorage.removeItem(SERVER_URL_KEY);
    }
  } catch {
    // ignore storage errors
  }
  return cleaned;
}

export function loadCloudAuth(): CloudAuthState | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(AUTH_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CloudAuthState>;
    if (
      typeof parsed.token !== 'string' ||
      !parsed.token ||
      !parsed.user ||
      typeof parsed.user.id !== 'string' ||
      typeof parsed.user.account !== 'string'
    ) {
      return null;
    }
    return parsed as CloudAuthState;
  } catch {
    return null;
  }
}

export function saveCloudAuth(auth: CloudAuthState): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(AUTH_KEY, JSON.stringify(auth));
    }
  } catch {
    // ignore storage errors
  }
}

export function clearCloudAuth(): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(AUTH_KEY);
    }
  } catch {
    // ignore storage errors
  }
}

export function loadCloudBindings(): Record<string, ChildCloudBinding> {
  try {
    if (typeof localStorage === 'undefined') return {};
    const raw = localStorage.getItem(BINDINGS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<string, ChildCloudBinding> = {};
    for (const [student, item] of Object.entries(parsed as Record<string, unknown>)) {
      if (!student || !item || typeof item !== 'object') continue;
      const b = item as Partial<ChildCloudBinding>;
      if (typeof b.childId !== 'string' || !b.childId) continue;
      out[student] = {
        childId: b.childId,
        cloudName: typeof b.cloudName === 'string' && b.cloudName ? b.cloudName : student,
        memberRole:
          b.memberRole === 'owner' || b.memberRole === 'teacher' || b.memberRole === 'parent'
            ? b.memberRole
            : 'parent',
        lastCursor: Number(b.lastCursor) || 0,
        lastSyncAt: Number(b.lastSyncAt) || 0,
      };
    }
    return out;
  } catch {
    return {};
  }
}

function saveCloudBindings(map: Record<string, ChildCloudBinding>): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(BINDINGS_KEY, JSON.stringify(map));
    }
  } catch {
    // ignore storage errors
  }
}

export function getChildCloudBinding(student: string): ChildCloudBinding | null {
  const key = student.trim();
  if (!key) return null;
  return loadCloudBindings()[key] ?? null;
}

export function setChildCloudBinding(student: string, binding: ChildCloudBinding): void {
  const key = student.trim();
  if (!key) return;
  const map = loadCloudBindings();
  map[key] = binding;
  saveCloudBindings(map);
}

export function removeChildCloudBinding(student: string): void {
  const key = student.trim();
  if (!key) return;
  const map = loadCloudBindings();
  delete map[key];
  saveCloudBindings(map);
}

interface RequestOptions {
  method?: string;
  body?: unknown;
  token?: string;
  serverUrl?: string;
  fetchImpl?: typeof fetch;
}

async function apiJson<T>(path: string, opts: RequestOptions = {}): Promise<T> {
  const fetchFn = opts.fetchImpl ?? globalThis.fetch;
  const base = normalizeServerUrl(opts.serverUrl ?? loadCloudServerUrl());
  const url = `${base}${path}`;

  let res: Response;
  try {
    res = await fetchFn(url, {
      method: opts.method ?? 'GET',
      headers: {
        ...(opts.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}),
      },
      ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
    });
  } catch {
    throw new CloudApiError(0, 'NETWORK_ERROR', '当前无法连接云服务器，本地记录已安全保留。', true);
  }

  let data: unknown = null;
  try {
    const text = await res.text();
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }

  if (!res.ok) {
    const errObj = (data as { error?: { code?: string; message?: string } } | null)?.error;
    throw new CloudApiError(
      res.status,
      errObj?.code || `HTTP_${res.status}`,
      errObj?.message || `请求失败（${res.status}）`,
      false,
    );
  }

  return data as T;
}

function requireToken(explicit?: string): string {
  const token = explicit ?? loadCloudAuth()?.token ?? '';
  if (!token) throw new CloudApiError(401, 'UNAUTHORIZED', '请先登录云账号。');
  return token;
}

export async function cloudRegister(
  params: {
    account: string;
    password: string;
    displayName: string;
    role: CloudUserRole;
    inviteCode?: string;
  },
  opts?: { serverUrl?: string; fetchImpl?: typeof fetch },
): Promise<CloudAuthState> {
  const data = await apiJson<CloudAuthState>('/api/auth/register', {
    method: 'POST',
    body: params,
    serverUrl: opts?.serverUrl,
    fetchImpl: opts?.fetchImpl,
  });
  saveCloudAuth(data);
  return data;
}

export async function cloudLogin(
  params: { account: string; password: string },
  opts?: { serverUrl?: string; fetchImpl?: typeof fetch },
): Promise<CloudAuthState> {
  const data = await apiJson<CloudAuthState>('/api/auth/login', {
    method: 'POST',
    body: params,
    serverUrl: opts?.serverUrl,
    fetchImpl: opts?.fetchImpl,
  });
  saveCloudAuth(data);
  return data;
}

export async function cloudFetchMe(
  opts?: { token?: string; serverUrl?: string; fetchImpl?: typeof fetch },
): Promise<CloudUser> {
  const data = await apiJson<{ user: CloudUser }>('/api/auth/me', {
    token: requireToken(opts?.token),
    serverUrl: opts?.serverUrl,
    fetchImpl: opts?.fetchImpl,
  });
  return data.user;
}

export async function cloudListChildren(
  opts?: { token?: string; serverUrl?: string; fetchImpl?: typeof fetch },
): Promise<CloudChildSummary[]> {
  const data = await apiJson<{ children: CloudChildSummary[] }>('/api/children', {
    token: requireToken(opts?.token),
    serverUrl: opts?.serverUrl,
    fetchImpl: opts?.fetchImpl,
  });
  return data.children;
}

export async function cloudCreateChild(
  params: { name: string; note?: string; kidMemory?: KidMemory },
  opts?: { token?: string; serverUrl?: string; fetchImpl?: typeof fetch },
): Promise<CloudChildSummary> {
  const data = await apiJson<{ child: CloudChildSummary }>('/api/children', {
    method: 'POST',
    body: params,
    token: requireToken(opts?.token),
    serverUrl: opts?.serverUrl,
    fetchImpl: opts?.fetchImpl,
  });
  return data.child;
}

export async function cloudListMembers(
  childId: string,
  opts?: { token?: string; serverUrl?: string; fetchImpl?: typeof fetch },
): Promise<CloudChildMember[]> {
  const data = await apiJson<{ members: CloudChildMember[] }>(
    `/api/children/${encodeURIComponent(childId)}/members`,
    {
      token: requireToken(opts?.token),
      serverUrl: opts?.serverUrl,
      fetchImpl: opts?.fetchImpl,
    },
  );
  return data.members;
}

export async function cloudRemoveMember(
  childId: string,
  userId: string,
  opts?: { token?: string; serverUrl?: string; fetchImpl?: typeof fetch },
): Promise<void> {
  await apiJson(`/api/children/${encodeURIComponent(childId)}/members/${encodeURIComponent(userId)}`, {
    method: 'DELETE',
    token: requireToken(opts?.token),
    serverUrl: opts?.serverUrl,
    fetchImpl: opts?.fetchImpl,
  });
}

export async function cloudCreateInvite(
  childId: string,
  params: { role: CloudUserRole; expiresInHours?: number; maxUses?: number },
  opts?: { token?: string; serverUrl?: string; fetchImpl?: typeof fetch },
): Promise<CloudChildInvite> {
  const data = await apiJson<{ invite: CloudChildInvite }>(
    `/api/children/${encodeURIComponent(childId)}/invites`,
    {
      method: 'POST',
      body: params,
      token: requireToken(opts?.token),
      serverUrl: opts?.serverUrl,
      fetchImpl: opts?.fetchImpl,
    },
  );
  return data.invite;
}

export async function cloudJoinByCode(
  code: string,
  opts?: { token?: string; serverUrl?: string; fetchImpl?: typeof fetch },
): Promise<{ child: CloudChildSummary; alreadyMember: boolean }> {
  return apiJson<{ child: CloudChildSummary; alreadyMember: boolean }>('/api/children/join', {
    method: 'POST',
    body: { code },
    token: requireToken(opts?.token),
    serverUrl: opts?.serverUrl,
    fetchImpl: opts?.fetchImpl,
  });
}

function mergeKidMemory(local: KidMemory, remote: KidMemory | undefined, student: string): KidMemory {
  if (!remote) return local;
  const interests: string[] = [];
  const seen = new Set<string>();
  for (const item of [...local.interests, ...(remote.interests || [])]) {
    if (!item || seen.has(item)) continue;
    seen.add(item);
    interests.push(item);
    if (interests.length >= MAX_INTERESTS) break;
  }
  const localIsDefault = !local.nickname || local.nickname === student.slice(0, 6);
  const nickname = localIsDefault ? (remote.nickname || local.nickname) : local.nickname;
  return nickname ? { nickname, interests } : { interests };
}

function mergeLearningMomentsForStudent(
  student: string,
  incomingRaw: unknown,
): void {
  if (!Array.isArray(incomingRaw) || incomingRaw.length === 0) return;
  const existingAll = loadLearningMoments();
  const byId = new Map<string, LearningMoment>(existingAll.map((m) => [m.id, m]));
  const normalizedIncoming = normalizeLearningMoments(
    incomingRaw.map((item) =>
      item && typeof item === 'object' ? { ...(item as Record<string, unknown>), student } : item,
    ),
  );
  for (const m of normalizedIncoming) {
    if (!byId.has(m.id)) byId.set(m.id, m);
  }
  saveLearningMoments([...byId.values()]);
}

interface ServerPullResponse {
  child: {
    id: string;
    name: string;
    note?: string;
    kidMemory?: KidMemory;
    updatedAt: number;
  };
  sessions: {
    module: SyncModuleKey;
    sessionId: string;
    payload: ExpressionSession;
    updatedAt: number;
    deletedAt?: number;
  }[];
  blobs: {
    kind: 'custom_tasks' | 'target_tunings' | 'learning_moments';
    value: unknown;
    clientUpdatedAt: number;
    updatedAt: number;
  }[];
  serverTime: number;
}

interface ServerPushResponse {
  acceptedSessions: number;
  skippedSessions: number;
  acceptedBlobs: number;
  skippedBlobs: number;
  serverTime: number;
}

/**
 * 单个孩子的离线优先双向同步：
 * 1) 推送本地该孩子三本账的课时 + 兴趣记忆 + 日常亮点
 * 2) 按上次游标拉取云端增量，用 syncPack.mergeSingleBook 无冲突合并回 localStorage
 */
export async function cloudSyncChild(
  studentName: string,
  opts?: { token?: string; serverUrl?: string; fetchImpl?: typeof fetch },
): Promise<CloudSyncOutcome> {
  const student = studentName.trim();
  const auth = loadCloudAuth();
  const token = opts?.token ?? auth?.token ?? '';
  if (!token) {
    return {
      ok: false,
      error: '请先登录云账号。',
      pushedSessions: 0,
      pulledAdded: 0,
      pulledUpdated: 0,
    };
  }
  const binding = getChildCloudBinding(student);
  if (!binding) {
    return {
      ok: false,
      error: `「${student}」尚未绑定云端孩子档案。`,
      pushedSessions: 0,
      pulledAdded: 0,
      pulledUpdated: 0,
    };
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return {
      ok: false,
      offline: true,
      error: '当前离线，本地记录已保存，联网后自动同步。',
      pushedSessions: 0,
      pulledAdded: 0,
      pulledUpdated: 0,
    };
  }

  try {
    const localBooks = loadAllLocalBooks();
    const sessionsToPush: { module: SyncModuleKey; payload: ExpressionSession }[] = [];
    for (const mod of MODULES) {
      for (const s of localBooks[mod].sessions) {
        if (s.student === student) {
          sessionsToPush.push({ module: mod, payload: s });
        }
      }
    }

    const localMemory = loadKidMemory(student);
    const localMoments = loadLearningMoments().filter((m) => m.student === student);
    const momentsTs = localMoments.reduce((max, m) => Math.max(max, m.createdAt), 0);

    const pushRes = await apiJson<ServerPushResponse>(
      `/api/children/${encodeURIComponent(binding.childId)}/sync/push`,
      {
        method: 'POST',
        token,
        serverUrl: opts?.serverUrl,
        fetchImpl: opts?.fetchImpl,
        body: {
          sessions: sessionsToPush,
          kidMemory: localMemory,
          blobs:
            localMoments.length > 0
              ? [{ kind: 'learning_moments', value: localMoments, clientUpdatedAt: momentsTs }]
              : [],
        },
      },
    );

    const pullRes = await apiJson<ServerPullResponse>(
      `/api/children/${encodeURIComponent(binding.childId)}/sync/pull?since=${binding.lastCursor}`,
      {
        method: 'GET',
        token,
        serverUrl: opts?.serverUrl,
        fetchImpl: opts?.fetchImpl,
      },
    );

    const incomingByMod: Record<SyncModuleKey, ExpressionSession[]> = {
      expression: [],
      cognition: [],
      life: [],
    };
    for (const row of pullRes.sessions) {
      if (row.deletedAt) continue;
      if (!row.payload || !MODULES.includes(row.module)) continue;
      incomingByMod[row.module].push({ ...row.payload, student });
    }

    const refreshedLocal = loadAllLocalBooks();
    let pulledAdded = 0;
    let pulledUpdated = 0;
    const mergedBooks = {
      expression: refreshedLocal.expression,
      cognition: refreshedLocal.cognition,
      life: refreshedLocal.life,
    };

    for (const mod of MODULES) {
      if (incomingByMod[mod].length === 0) continue;
      const res = mergeSingleBook(refreshedLocal[mod], incomingByMod[mod]);
      mergedBooks[mod] = res.book;
      pulledAdded += res.added;
      pulledUpdated += res.updated;
    }

    if (pulledAdded > 0 || pulledUpdated > 0) {
      saveAllLocalBooks(mergedBooks);
    }

    if (pullRes.child?.kidMemory) {
      saveKidMemory(mergeKidMemory(localMemory, pullRes.child.kidMemory, student), student);
    }
    for (const blob of pullRes.blobs) {
      if (blob.kind === 'learning_moments') {
        mergeLearningMomentsForStudent(student, blob.value);
      }
    }

    upsertChildProfile(student, pullRes.child?.note);
    const nextCursor = Math.max(binding.lastCursor, pullRes.serverTime || 0, pushRes.serverTime || 0);
    setChildCloudBinding(student, {
      ...binding,
      cloudName: pullRes.child?.name || binding.cloudName,
      lastCursor: nextCursor,
      lastSyncAt: Date.now(),
    });

    return {
      ok: true,
      pushedSessions: pushRes.acceptedSessions,
      pulledAdded,
      pulledUpdated,
      serverTime: nextCursor,
    };
  } catch (err) {
    const apiErr = err instanceof CloudApiError ? err : null;
    return {
      ok: false,
      offline: apiErr?.offline ?? false,
      error: apiErr?.message || (err instanceof Error ? err.message : '云同步失败，请稍后重试。'),
      pushedSessions: 0,
      pulledAdded: 0,
      pulledUpdated: 0,
    };
  }
}

export async function cloudSyncAllBoundChildren(
  opts?: { token?: string; serverUrl?: string; fetchImpl?: typeof fetch },
): Promise<{ synced: number; failed: number; offline: boolean }> {
  const auth = loadCloudAuth();
  if (!opts?.token && !auth?.token) return { synced: 0, failed: 0, offline: false };
  const bindings = loadCloudBindings();
  let synced = 0;
  let failed = 0;
  let offline = false;

  for (const student of Object.keys(bindings)) {
    const res = await cloudSyncChild(student, opts);
    if (res.ok) {
      synced += 1;
    } else {
      failed += 1;
      if (res.offline) {
        offline = true;
        break;
      }
    }
  }
  return { synced, failed, offline };
}

// ============ M3: 服务端 AI 代理与私有 OSS 媒体客户端 ============

export function cloudApiUrl(path: string, serverUrl?: string): string {
  const base = normalizeServerUrl(serverUrl ?? loadCloudServerUrl());
  return `${base}${path}`;
}

export async function cloudFetchAiStatus(
  opts?: { token?: string; serverUrl?: string; fetchImpl?: typeof fetch },
): Promise<CloudAiStatus> {
  return apiJson<CloudAiStatus>('/api/ai/status', {
    token: requireToken(opts?.token),
    serverUrl: opts?.serverUrl,
    fetchImpl: opts?.fetchImpl,
  });
}

export async function cloudChatStream(
  params: { messages: unknown[]; model?: string; temperature?: number },
  opts?: { token?: string; serverUrl?: string; fetchImpl?: typeof fetch },
): Promise<ReadableStream<Uint8Array>> {
  const fetchFn = opts?.fetchImpl ?? globalThis.fetch;
  const token = requireToken(opts?.token);
  let res: Response;
  try {
    res = await fetchFn(cloudApiUrl('/api/ai/chat', opts?.serverUrl), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(params),
    });
  } catch {
    throw new CloudApiError(0, 'NETWORK_ERROR', '当前无法连接云端对话服务。', true);
  }
  if (!res.ok || !res.body) {
    let msg = `云端对话失败（${res.status}）`;
    try {
      const errJson = (await res.json()) as { error?: { message?: string } };
      if (errJson?.error?.message) msg = errJson.error.message;
    } catch {
      // ignore
    }
    throw new CloudApiError(res.status, `HTTP_${res.status}`, msg);
  }
  return res.body;
}

export async function cloudChatComplete(
  params: { messages: unknown[]; model?: string; temperature?: number },
  opts?: { token?: string; serverUrl?: string; fetchImpl?: typeof fetch },
): Promise<string> {
  const stream = await cloudChatStream(params, opts);
  const reader = stream.getReader();
  const dec = new TextDecoder();
  let buf = '';
  let out = '';
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let idx = buf.indexOf('\n');
    while (idx >= 0) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (line.startsWith('data:')) {
        const raw = line.slice(5).trim();
        if (raw && raw !== '[DONE]') {
          try {
            const parsed = JSON.parse(raw) as { content?: string };
            if (typeof parsed.content === 'string') out += parsed.content;
          } catch {
            // ignore
          }
        }
      }
      idx = buf.indexOf('\n');
    }
  }
  return out;
}

export async function cloudSpeechTts(
  params: { text: string; voice?: string; rate?: number; instruction?: string; model?: string },
  opts?: { token?: string; serverUrl?: string; fetchImpl?: typeof fetch },
): Promise<ArrayBuffer> {
  const fetchFn = opts?.fetchImpl ?? globalThis.fetch;
  const token = requireToken(opts?.token);
  let res: Response;
  try {
    res = await fetchFn(cloudApiUrl('/api/ai/speech/tts', opts?.serverUrl), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(params),
    });
  } catch {
    throw new CloudApiError(0, 'NETWORK_ERROR', '当前无法连接云端语音服务。', true);
  }
  if (!res.ok) {
    throw new CloudApiError(res.status, `HTTP_${res.status}`, `云端语音合成失败（${res.status}）`);
  }
  return res.arrayBuffer();
}

export async function cloudSpeechAsr(
  params: { audioBase64: string; mimeType?: string; languageHints?: string[]; model?: string },
  opts?: { token?: string; serverUrl?: string; fetchImpl?: typeof fetch },
): Promise<string> {
  const data = await apiJson<{ text: string }>('/api/ai/speech/asr', {
    method: 'POST',
    body: params,
    token: requireToken(opts?.token),
    serverUrl: opts?.serverUrl,
    fetchImpl: opts?.fetchImpl,
  });
  return (data.text || '').trim();
}

export async function cloudGenerateImage(
  params: {
    prompt: string;
    size?: string;
    referenceImageDataUrl?: string;
    student?: string;
  },
  opts?: { token?: string; serverUrl?: string; fetchImpl?: typeof fetch },
): Promise<{ path: string; mimeType: string; assetId?: string }> {
  const binding = params.student ? getChildCloudBinding(params.student) : null;
  const data = await apiJson<{
    url?: string;
    dataUrl?: string;
    assetId?: string;
    mimeType: string;
  }>('/api/ai/image', {
    method: 'POST',
    body: {
      prompt: params.prompt,
      size: params.size,
      referenceImageDataUrl: params.referenceImageDataUrl,
      ...(binding ? { childId: binding.childId } : {}),
    },
    token: requireToken(opts?.token),
    serverUrl: opts?.serverUrl,
    fetchImpl: opts?.fetchImpl,
  });

  // 私有 OSS 媒体接口需要 Bearer 鉴权，直接拉成 dataUrl/objectUrl 或保留 dataUrl 便于 <img> 渲染
  if (data.dataUrl) {
    return { path: data.dataUrl, mimeType: data.mimeType };
  }
  if (data.url) {
    const fetchFn = opts?.fetchImpl ?? globalThis.fetch;
    const imgRes = await fetchFn(cloudApiUrl(data.url, opts?.serverUrl), {
      headers: { Authorization: `Bearer ${requireToken(opts?.token)}` },
    });
    if (imgRes.ok) {
      const bytes = new Uint8Array(await imgRes.arrayBuffer());
      let bin = '';
      for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i]);
      return {
        path: `data:${data.mimeType};base64,${btoa(bin)}`,
        mimeType: data.mimeType,
        assetId: data.assetId,
      };
    }
  }
  throw new CloudApiError(502, 'IMAGE_LOAD_FAILED', '未能读取云端生成的图片。');
}

export async function cloudUploadChildMedia(
  student: string,
  dataUrl: string,
  opts?: { token?: string; serverUrl?: string; fetchImpl?: typeof fetch },
): Promise<CloudMediaAsset> {
  const binding = getChildCloudBinding(student);
  if (!binding) {
    throw new CloudApiError(400, 'CHILD_NOT_BOUND', `「${student}」尚未绑定云端孩子档案。`);
  }
  const data = await apiJson<{ asset: CloudMediaAsset }>(
    `/api/children/${encodeURIComponent(binding.childId)}/media`,
    {
      method: 'POST',
      body: { dataUrl },
      token: requireToken(opts?.token),
      serverUrl: opts?.serverUrl,
      fetchImpl: opts?.fetchImpl,
    },
  );
  return data.asset;
}

// ============ M4: 公开公告/版本检查与超管后台 API ============

export function compareSemver(a: string, b: string): number {
  const pa = a.replace(/^v/i, '').split('.').map((n) => Number.parseInt(n, 10) || 0);
  const pb = b.replace(/^v/i, '').split('.').map((n) => Number.parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length, 3);
  for (let i = 0; i < len; i += 1) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff > 0 ? 1 : -1;
  }
  return 0;
}

export async function cloudFetchAppConfig(
  opts?: { serverUrl?: string; fetchImpl?: typeof fetch },
): Promise<AppRuntimeConfig> {
  return apiJson<AppRuntimeConfig>('/api/app/config', {
    serverUrl: opts?.serverUrl,
    fetchImpl: opts?.fetchImpl,
  });
}

export async function adminFetchOverview(
  opts?: { token?: string; serverUrl?: string; fetchImpl?: typeof fetch },
): Promise<AdminOverview> {
  return apiJson<AdminOverview>('/api/admin/overview', {
    token: requireToken(opts?.token),
    serverUrl: opts?.serverUrl,
    fetchImpl: opts?.fetchImpl,
  });
}

export async function adminListUsers(
  opts?: { token?: string; serverUrl?: string; fetchImpl?: typeof fetch },
): Promise<AdminUserItem[]> {
  const data = await apiJson<{ users: AdminUserItem[] }>('/api/admin/users', {
    token: requireToken(opts?.token),
    serverUrl: opts?.serverUrl,
    fetchImpl: opts?.fetchImpl,
  });
  return data.users;
}

export async function adminUpdateUser(
  userId: string,
  patch: {
    disabled?: boolean;
    aiEnabled?: boolean;
    customDailyLimits?: { chat?: number; speech?: number; image?: number } | null;
  },
  opts?: { token?: string; serverUrl?: string; fetchImpl?: typeof fetch },
): Promise<void> {
  await apiJson(`/api/admin/users/${encodeURIComponent(userId)}`, {
    method: 'PATCH',
    body: patch,
    token: requireToken(opts?.token),
    serverUrl: opts?.serverUrl,
    fetchImpl: opts?.fetchImpl,
  });
}

export async function adminUpdateSettings(
  settings: {
    registration?: { enabled: boolean; code: string };
    announcement?: { enabled: boolean; text: string; level: 'info' | 'warning' };
    release?: {
      latestVersion: string;
      minVersion: string;
      downloadUrl: string;
      releaseNotes: string;
      forceUpdate: boolean;
    };
  },
  opts?: { token?: string; serverUrl?: string; fetchImpl?: typeof fetch },
): Promise<void> {
  await apiJson('/api/admin/settings', {
    method: 'PUT',
    body: settings,
    token: requireToken(opts?.token),
    serverUrl: opts?.serverUrl,
    fetchImpl: opts?.fetchImpl,
  });
}
