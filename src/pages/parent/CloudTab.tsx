import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  clearCloudAuth,
  cloudCreateChild,
  cloudCreateInvite,
  cloudFetchAiStatus,
  cloudJoinByCode,
  cloudListChildren,
  cloudListMembers,
  cloudLogin,
  cloudRegister,
  cloudRemoveMember,
  cloudSyncAllBoundChildren,
  cloudSyncChild,
  getDefaultCloudServerUrl,
  loadCloudAuth,
  loadCloudBindings,
  loadCloudServerUrl,
  removeChildCloudBinding,
  saveCloudServerUrl,
  setChildCloudBinding,
  type ChildCloudBinding,
  type CloudAiStatus,
  type CloudAuthState,
  type CloudChildInvite,
  type CloudChildMember,
  type CloudChildSummary,
  type CloudUserRole,
} from '@/config/cloudSync';
import { loadChildProfiles, setActiveChildName, upsertChildProfile } from '@/config/childProfiles';
import { loadKidMemory } from '@/config/kidMemory';

function formatSyncTime(ts: number): string {
  if (!ts) return '尚未同步';
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

const ROLE_LABEL: Record<string, string> = {
  owner: '创建者',
  teacher: '教师',
  parent: '家长',
};

export default function CloudTab() {
  const [serverUrl, setServerUrl] = useState(() => loadCloudServerUrl());
  const [auth, setAuth] = useState<CloudAuthState | null>(() => loadCloudAuth());
  const [mode, setMode] = useState<'login' | 'register'>('login');

  // Auth form
  const [account, setAccount] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [role, setRole] = useState<CloudUserRole>('teacher');
  const [regInviteCode, setRegInviteCode] = useState('');
  const [authLoading, setAuthLoading] = useState(false);
  const [authError, setAuthError] = useState('');

  // Cloud children & bindings
  const [children, setChildren] = useState<CloudChildSummary[]>([]);
  const [aiStatus, setAiStatus] = useState<CloudAiStatus | null>(null);
  const [bindings, setBindings] = useState<Record<string, ChildCloudBinding>>(() => loadCloudBindings());
  const [localProfiles, setLocalProfiles] = useState(() => loadChildProfiles());
  const [loadingChildren, setLoadingChildren] = useState(false);
  const [statusMsg, setStatusMsg] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  // Create child / Join code
  const [newChildName, setNewChildName] = useState('');
  const [newChildNote, setNewChildNote] = useState('');
  const [joinCode, setJoinCode] = useState('');
  const [busyAction, setBusyAction] = useState('');

  // Per-child invite & members preview
  const [inviteByChild, setInviteByChild] = useState<Record<string, CloudChildInvite>>({});
  const [inviteRoleByChild, setInviteRoleByChild] = useState<Record<string, CloudUserRole>>({});
  const [membersByChild, setMembersByChild] = useState<Record<string, CloudChildMember[]>>({});
  const [openMembersChildId, setOpenMembersChildId] = useState<string | null>(null);

  const refreshChildren = useCallback(async () => {
    if (!loadCloudAuth()) return;
    setLoadingChildren(true);
    setErrorMsg('');
    try {
      const [list, status] = await Promise.all([
        cloudListChildren(),
        cloudFetchAiStatus().catch(() => null),
      ]);
      setChildren(list);
      setAiStatus(status);
      setBindings(loadCloudBindings());
      setLocalProfiles(loadChildProfiles());
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '加载云端孩子列表失败。');
    } finally {
      setLoadingChildren(false);
    }
  }, []);

  useEffect(() => {
    if (auth) void refreshChildren();
  }, [auth, refreshChildren]);

  const findLocalNameForChild = (childId: string): string | null => {
    for (const [student, b] of Object.entries(bindings)) {
      if (b.childId === childId) return student;
    }
    return null;
  };

  const handleSaveServerUrl = () => {
    const cleaned = saveCloudServerUrl(serverUrl);
    setServerUrl(cleaned);
    setStatusMsg(cleaned ? `服务器地址已设为 ${cleaned}` : '已切换为当前站点同域地址（/api）');
  };

  const handleAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError('');
    setAuthLoading(true);
    saveCloudServerUrl(serverUrl);
    try {
      const nextAuth =
        mode === 'login'
          ? await cloudLogin({ account, password })
          : await cloudRegister({
              account,
              password,
              displayName,
              role,
              ...(regInviteCode.trim() ? { inviteCode: regInviteCode.trim() } : {}),
            });
      setAuth(nextAuth);
      setPassword('');
      setStatusMsg(`欢迎回来，${nextAuth.user.displayName}！`);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : '登录失败，请检查账号或服务器地址。');
    } finally {
      setAuthLoading(false);
    }
  };

  const handleLogout = () => {
    clearCloudAuth();
    setAuth(null);
    setChildren([]);
    setStatusMsg('已退出云账号（本机训练记录均已保留）。');
  };

  const bindAndSync = async (localStudent: string, cloudChild: CloudChildSummary) => {
    upsertChildProfile(localStudent, cloudChild.note);
    setChildCloudBinding(localStudent, {
      childId: cloudChild.id,
      cloudName: cloudChild.name,
      memberRole: cloudChild.memberRole,
      lastCursor: loadCloudBindings()[localStudent]?.lastCursor ?? 0,
      lastSyncAt: loadCloudBindings()[localStudent]?.lastSyncAt ?? 0,
    });
    setBindings(loadCloudBindings());
    setLocalProfiles(loadChildProfiles());

    const outcome = await cloudSyncChild(localStudent);
    setBindings(loadCloudBindings());
    if (outcome.ok) {
      setStatusMsg(
        `「${localStudent}」同步完成：上传 ${outcome.pushedSessions} 条，拉取新增 ${outcome.pulledAdded} 条、更新 ${outcome.pulledUpdated} 条。`,
      );
    } else {
      setErrorMsg(outcome.error || '同步失败。');
    }
  };

  const handleCreateCloudChild = async (name: string, note?: string) => {
    const trimmed = name.trim().slice(0, 16);
    if (!trimmed) return;
    setBusyAction(`create:${trimmed}`);
    setErrorMsg('');
    setStatusMsg('');
    try {
      const child = await cloudCreateChild({
        name: trimmed,
        ...(note?.trim() ? { note: note.trim().slice(0, 40) } : {}),
        kidMemory: loadKidMemory(trimmed),
      });
      await bindAndSync(trimmed, child);
      setNewChildName('');
      setNewChildNote('');
      await refreshChildren();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '创建云端孩子档案失败。');
    } finally {
      setBusyAction('');
    }
  };

  const handleJoinByCode = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!joinCode.trim()) return;
    setBusyAction('join');
    setErrorMsg('');
    setStatusMsg('');
    try {
      const res = await cloudJoinByCode(joinCode.trim());
      setJoinCode('');
      setActiveChildName(res.child.name);
      await bindAndSync(res.child.name, res.child);
      await refreshChildren();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '邀请码绑定失败。');
    } finally {
      setBusyAction('');
    }
  };

  const handleSyncOne = async (cloudChild: CloudChildSummary) => {
    setBusyAction(`sync:${cloudChild.id}`);
    setErrorMsg('');
    setStatusMsg('');
    try {
      const localName = findLocalNameForChild(cloudChild.id) ?? cloudChild.name;
      await bindAndSync(localName, cloudChild);
    } finally {
      setBusyAction('');
    }
  };

  const handleSyncAll = async () => {
    setBusyAction('sync-all');
    setErrorMsg('');
    setStatusMsg('');
    try {
      const res = await cloudSyncAllBoundChildren();
      setBindings(loadCloudBindings());
      if (res.offline) {
        setErrorMsg('当前离线，本地记录已安全保存，联网后自动同步。');
      } else {
        setStatusMsg(`已完成同步：成功 ${res.synced} 个孩子${res.failed ? `，失败 ${res.failed} 个` : ''}。`);
      }
    } finally {
      setBusyAction('');
    }
  };

  const handleCreateInvite = async (childId: string) => {
    const targetRole = inviteRoleByChild[childId] ?? 'parent';
    setBusyAction(`invite:${childId}`);
    setErrorMsg('');
    try {
      const inv = await cloudCreateInvite(childId, { role: targetRole, expiresInHours: 72, maxUses: 5 });
      setInviteByChild((prev) => ({ ...prev, [childId]: inv }));
      setStatusMsg(`已生成 ${ROLE_LABEL[targetRole]} 邀请码：${inv.code}（72 小时内有效）`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '生成邀请码失败。');
    } finally {
      setBusyAction('');
    }
  };

  const handleCopyCode = async (code: string) => {
    try {
      await navigator.clipboard.writeText(code);
      setStatusMsg(`邀请码 ${code} 已复制，可直接发到微信给对方绑定。`);
    } catch {
      setStatusMsg(`请手动复制邀请码：${code}`);
    }
  };

  const handleToggleMembers = async (childId: string) => {
    if (openMembersChildId === childId) {
      setOpenMembersChildId(null);
      return;
    }
    setOpenMembersChildId(childId);
    try {
      const list = await cloudListMembers(childId);
      setMembersByChild((prev) => ({ ...prev, [childId]: list }));
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '获取成员列表失败。');
    }
  };

  const handleRemoveMember = async (childId: string, userId: string) => {
    try {
      await cloudRemoveMember(childId, userId);
      const list = await cloudListMembers(childId);
      setMembersByChild((prev) => ({ ...prev, [childId]: list }));
      setStatusMsg('已移出该成员。');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '移出成员失败。');
    }
  };

  const unboundLocalProfiles = localProfiles.filter((p) => !bindings[p.name]);

  return (
    <div className="space-y-6" data-testid="cloud-tab">
      {/* 服务器地址配置 */}
      <section className="rounded-3xl border border-slate-200 bg-white p-6 shadow-sm">
        <h2 className="text-lg font-extrabold text-slate-800">云服务器地址</h2>
        <p className="mt-1 text-xs text-slate-500">
          {getDefaultCloudServerUrl()
            ? `当前安装包已内置默认地址（${getDefaultCloudServerUrl()}），普通用户无需填写；如需切换到测试服可在此覆盖。`
            : '网页版留空即可自动走当前域名（/api）；安卓平板 APK 或桌面客户端填写机构服务器地址（如 https://xixingjiaoyu.cn 或测试 IP）。'}
        </p>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <input
            type="url"
            value={serverUrl}
            onChange={(e) => setServerUrl(e.target.value)}
            placeholder="留空默认同域 /api，或填 https://xixingjiaoyu.cn"
            className="h-10 min-w-[260px] flex-1 rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-700 outline-none focus:border-orange-400 focus:ring-2 focus:ring-orange-100"
          />
          <button
            type="button"
            onClick={handleSaveServerUrl}
            className="h-10 rounded-xl border border-slate-200 bg-slate-50 px-4 text-xs font-extrabold text-slate-700 hover:bg-slate-100"
          >
            保存地址
          </button>
        </div>
      </section>

      {statusMsg && (
        <div className="rounded-2xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs font-bold text-emerald-800">
          ✅ {statusMsg}
        </div>
      )}
      {errorMsg && (
        <div className="rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs font-bold text-rose-700">
          ⚠️ {errorMsg}
        </div>
      )}

      {!auth ? (
        <section className="rounded-3xl border border-slate-200 bg-white p-6 shadow-sm">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h2 className="text-lg font-extrabold text-slate-800">
                {mode === 'login' ? '登录云账号' : '注册教师 / 家长账号'}
              </h2>
              <p className="mt-1 text-xs text-slate-500">
                不登录也能继续离线练课；登录后可将平板、手机、电脑上的同一孩子课时线双向自动同步。
              </p>
            </div>
            <div className="flex rounded-xl bg-slate-100 p-1">
              <button
                type="button"
                onClick={() => {
                  setMode('login');
                  setAuthError('');
                }}
                className={`h-8 rounded-lg px-3 text-xs font-extrabold ${
                  mode === 'login' ? 'bg-white text-orange-600 shadow-sm' : 'text-slate-600'
                }`}
              >
                登录
              </button>
              <button
                type="button"
                onClick={() => {
                  setMode('register');
                  setAuthError('');
                }}
                className={`h-8 rounded-lg px-3 text-xs font-extrabold ${
                  mode === 'register' ? 'bg-white text-orange-600 shadow-sm' : 'text-slate-600'
                }`}
              >
                注册
              </button>
            </div>
          </div>

          <form onSubmit={handleAuthSubmit} className="mt-4 space-y-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block">
                <span className="text-xs font-bold text-slate-600">账号 / 手机号</span>
                <input
                  type="text"
                  required
                  value={account}
                  onChange={(e) => setAccount(e.target.value)}
                  placeholder="手机号或 3-32 位字母数字"
                  className="mt-1 h-10 w-full rounded-xl border border-slate-200 px-3 text-sm outline-none focus:border-orange-400"
                />
              </label>
              <label className="block">
                <span className="text-xs font-bold text-slate-600">密码（至少 8 位）</span>
                <input
                  type="password"
                  required
                  minLength={8}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="至少 8 位密码"
                  className="mt-1 h-10 w-full rounded-xl border border-slate-200 px-3 text-sm outline-none focus:border-orange-400"
                />
              </label>
            </div>

            {mode === 'register' && (
              <div className="grid gap-3 sm:grid-cols-3">
                <label className="block">
                  <span className="text-xs font-bold text-slate-600">称呼 / 姓名</span>
                  <input
                    type="text"
                    required
                    maxLength={24}
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    placeholder="如：林老师 / 小宇妈妈"
                    className="mt-1 h-10 w-full rounded-xl border border-slate-200 px-3 text-sm outline-none focus:border-orange-400"
                  />
                </label>
                <label className="block">
                  <span className="text-xs font-bold text-slate-600">身份</span>
                  <select
                    value={role}
                    onChange={(e) => setRole(e.target.value as CloudUserRole)}
                    className="mt-1 h-10 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm outline-none focus:border-orange-400"
                  >
                    <option value="teacher">康复教师</option>
                    <option value="parent">家长</option>
                  </select>
                </label>
                <label className="block">
                  <span className="text-xs font-bold text-slate-600">内测注册码（可选）</span>
                  <input
                    type="text"
                    value={regInviteCode}
                    onChange={(e) => setRegInviteCode(e.target.value)}
                    placeholder="机构未开启可留空"
                    className="mt-1 h-10 w-full rounded-xl border border-slate-200 px-3 text-sm outline-none focus:border-orange-400"
                  />
                </label>
              </div>
            )}

            {authError && <p className="text-xs font-bold text-rose-600">⚠️ {authError}</p>}

            <button
              type="submit"
              disabled={authLoading}
              data-testid="cloud-auth-submit"
              className="h-10 rounded-xl bg-gradient-to-r from-amber-500 to-orange-500 px-6 text-sm font-extrabold text-white shadow-sm hover:brightness-105 disabled:opacity-60"
            >
              {authLoading ? '提交中...' : mode === 'login' ? '登录并开启云同步' : '注册并登录'}
            </button>
          </form>
        </section>
      ) : (
        <>
          {/* 已登录账号条 */}
          <section className="rounded-3xl border border-emerald-200 bg-emerald-50/50 p-5 shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <span className="text-base font-extrabold text-slate-800">{auth.user.displayName}</span>
                  <span className="rounded-full bg-emerald-100 px-2.5 py-0.5 text-xs font-extrabold text-emerald-800">
                    {ROLE_LABEL[auth.user.role] || auth.user.role}
                  </span>
                </div>
                <div className="mt-0.5 text-xs text-slate-500">账号：{auth.user.account}</div>
                {aiStatus && (
                  <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11px] font-bold">
                    <span
                      className={`rounded-full px-2 py-0.5 ${
                        aiStatus.chatEnabled ? 'bg-sky-100 text-sky-800' : 'bg-slate-100 text-slate-500'
                      }`}
                    >
                      云 AI：{aiStatus.chatEnabled ? '已开启' : '未配置'}
                    </span>
                    <span
                      className={`rounded-full px-2 py-0.5 ${
                        aiStatus.ossEnabled ? 'bg-indigo-100 text-indigo-800' : 'bg-slate-100 text-slate-500'
                      }`}
                    >
                      OSS 媒体：{aiStatus.ossEnabled ? '已连接' : '未配置'}
                    </span>
                    {aiStatus.chatEnabled && (
                      <span className="text-slate-500">
                        今日剩余额度：对话 {aiStatus.quota.chat.remaining}/{aiStatus.quota.chat.limit} · 语音{' '}
                        {aiStatus.quota.speech.remaining}/{aiStatus.quota.speech.limit} · 生图{' '}
                        {aiStatus.quota.image.remaining}/{aiStatus.quota.image.limit}
                      </span>
                    )}
                  </div>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {auth.user.isAdmin && (
                  <Link
                    to="/admin"
                    data-testid="open-admin-console"
                    className="flex h-9 items-center rounded-xl bg-amber-500 px-3.5 text-xs font-extrabold text-white shadow-sm hover:bg-amber-600"
                  >
                    👑 超管后台
                  </Link>
                )}
                <button
                  type="button"
                  disabled={busyAction === 'sync-all'}
                  onClick={handleSyncAll}
                  className="h-9 rounded-xl bg-emerald-600 px-4 text-xs font-extrabold text-white hover:bg-emerald-700 disabled:opacity-60"
                >
                  {busyAction === 'sync-all' ? '同步中...' : '🔄 全部立即同步'}
                </button>
                <button
                  type="button"
                  onClick={() => void refreshChildren()}
                  disabled={loadingChildren}
                  className="h-9 rounded-xl border border-slate-200 bg-white px-3 text-xs font-bold text-slate-700 hover:bg-slate-50"
                >
                  刷新列表
                </button>
                <button
                  type="button"
                  onClick={handleLogout}
                  className="h-9 rounded-xl border border-rose-200 bg-white px-3 text-xs font-bold text-rose-600 hover:bg-rose-50"
                >
                  退出登录
                </button>
              </div>
            </div>
          </section>

          {/* 邀请码绑定孩子 */}
          <section className="rounded-3xl border border-slate-200 bg-white p-6 shadow-sm">
            <h2 className="text-base font-extrabold text-slate-800">输入邀请码绑定孩子档案</h2>
            <p className="mt-1 text-xs text-slate-500">
              老师在下方生成 8 位邀请码发到微信后，家长或协作老师在此输入即可绑定同一个孩子并自动拉取全部训练记录。
            </p>
            <form onSubmit={handleJoinByCode} className="mt-3 flex flex-wrap items-center gap-2">
              <input
                type="text"
                value={joinCode}
                onChange={(e) => setJoinCode(e.target.value)}
                placeholder="输入 8 位邀请码（如 AB12CD34）"
                className="h-10 w-64 rounded-xl border border-slate-200 px-3 text-sm font-mono uppercase outline-none focus:border-orange-400"
              />
              <button
                type="submit"
                disabled={busyAction === 'join'}
                className="h-10 rounded-xl bg-sky-600 px-4 text-xs font-extrabold text-white hover:bg-sky-700 disabled:opacity-60"
              >
                {busyAction === 'join' ? '绑定并同步中...' : '绑定并同步'}
              </button>
            </form>
          </section>

          {/* 本机未绑定孩子一键上云 */}
          {unboundLocalProfiles.length > 0 && (
            <section className="rounded-3xl border border-amber-200 bg-amber-50/40 p-5 shadow-sm">
              <h3 className="text-sm font-extrabold text-amber-900">本机尚未绑定云端的孩子档案</h3>
              <p className="mt-0.5 text-xs text-amber-800/80">
                点击即可在云端建档并把本机已有课时记录一次性上传同步。
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                {unboundLocalProfiles.map((p) => (
                  <button
                    key={p.name}
                    type="button"
                    disabled={busyAction === `create:${p.name}`}
                    onClick={() => void handleCreateCloudChild(p.name, p.note)}
                    className="h-9 rounded-xl border border-amber-300 bg-white px-3.5 text-xs font-extrabold text-amber-900 hover:bg-amber-100/60 disabled:opacity-60"
                  >
                    ☁️ 上传并绑定「{p.name}」
                  </button>
                ))}
              </div>
            </section>
          )}

          {/* 云端孩子列表 */}
          <section className="rounded-3xl border border-slate-200 bg-white p-6 shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-base font-extrabold text-slate-800">
                我的云端孩子档案（{children.length}）
              </h2>
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                void handleCreateCloudChild(newChildName, newChildNote);
              }}
              className="mt-3 flex flex-wrap items-center gap-2"
            >
              <input
                type="text"
                maxLength={16}
                value={newChildName}
                onChange={(e) => setNewChildName(e.target.value)}
                placeholder="新建孩子小名（如：小宇）"
                className="h-10 w-44 rounded-xl border border-slate-200 px-3 text-sm outline-none focus:border-orange-400"
              />
              <input
                type="text"
                maxLength={40}
                value={newChildNote}
                onChange={(e) => setNewChildNote(e.target.value)}
                placeholder="备注（可选，如周二下午课）"
                className="h-10 min-w-[180px] flex-1 rounded-xl border border-slate-200 px-3 text-sm outline-none focus:border-orange-400"
              />
              <button
                type="submit"
                disabled={!newChildName.trim() || busyAction.startsWith('create:')}
                className="h-10 rounded-xl bg-orange-500 px-4 text-xs font-extrabold text-white hover:bg-orange-600 disabled:opacity-50"
              >
                + 新建云端孩子
              </button>
            </form>

            <div className="mt-4 space-y-3">
              {children.length === 0 ? (
                <p className="rounded-2xl bg-slate-50 p-4 text-xs text-slate-500">
                  暂无云端孩子档案。可以在上方新建，或输入老师发来的 8 位邀请码加入。
                </p>
              ) : (
                children.map((c) => {
                  const localName = findLocalNameForChild(c.id);
                  const binding = localName ? bindings[localName] : null;
                  const canInvite = c.memberRole === 'owner' || c.memberRole === 'teacher';
                  const invite = inviteByChild[c.id];
                  const members = membersByChild[c.id];

                  return (
                    <div
                      key={c.id}
                      className="rounded-2xl border border-slate-200 bg-slate-50/60 p-4"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div>
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-base font-extrabold text-slate-800">{c.name}</span>
                            <span className="rounded-full bg-orange-100 px-2 py-0.5 text-[11px] font-extrabold text-orange-800">
                              {ROLE_LABEL[c.memberRole] || c.memberRole}
                            </span>
                            <span className="text-xs text-slate-500">{c.memberCount} 人协作</span>
                          </div>
                          {c.note && <div className="mt-0.5 text-xs text-slate-500">{c.note}</div>}
                          <div className="mt-1 text-[11px] text-slate-400">
                            {binding
                              ? `已绑定本机「${localName}」 · 上次同步：${formatSyncTime(binding.lastSyncAt)}`
                              : '尚未同步到本机（点「立即同步」即可拉取到本机）'}
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            disabled={busyAction === `sync:${c.id}`}
                            onClick={() => void handleSyncOne(c)}
                            className="h-9 rounded-xl bg-emerald-600 px-3.5 text-xs font-extrabold text-white hover:bg-emerald-700 disabled:opacity-60"
                          >
                            {busyAction === `sync:${c.id}` ? '同步中...' : '🔄 立即同步'}
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleToggleMembers(c.id)}
                            className="h-9 rounded-xl border border-slate-200 bg-white px-3 text-xs font-bold text-slate-700 hover:bg-slate-100"
                          >
                            👥 成员
                          </button>
                          {binding && localName && (
                            <button
                              type="button"
                              onClick={() => {
                                removeChildCloudBinding(localName);
                                setBindings(loadCloudBindings());
                                setStatusMsg(`已解除本机「${localName}」的云端关联（不删除云端与本地数据）。`);
                              }}
                              className="h-9 rounded-xl border border-slate-200 bg-white px-3 text-xs font-bold text-slate-500 hover:bg-slate-100"
                            >
                              解绑本机
                            </button>
                          )}
                        </div>
                      </div>

                      {canInvite && (
                        <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-slate-200/70 pt-3">
                          <select
                            value={inviteRoleByChild[c.id] ?? 'parent'}
                            onChange={(e) =>
                              setInviteRoleByChild((prev) => ({
                                ...prev,
                                [c.id]: e.target.value as CloudUserRole,
                              }))
                            }
                            className="h-8 rounded-lg border border-slate-200 bg-white px-2 text-xs font-bold text-slate-700"
                          >
                            <option value="parent">邀请家长</option>
                            <option value="teacher">邀请协作教师</option>
                          </select>
                          <button
                            type="button"
                            disabled={busyAction === `invite:${c.id}`}
                            onClick={() => void handleCreateInvite(c.id)}
                            className="h-8 rounded-lg border border-sky-200 bg-sky-50 px-3 text-xs font-extrabold text-sky-700 hover:bg-sky-100"
                          >
                            🎫 生成邀请码
                          </button>
                          {invite && (
                            <div className="flex items-center gap-2 rounded-lg bg-white px-3 py-1 ring-1 ring-sky-200">
                              <span className="font-mono text-sm font-black tracking-wider text-sky-800">
                                {invite.code}
                              </span>
                              <button
                                type="button"
                                onClick={() => void handleCopyCode(invite.code)}
                                className="text-xs font-extrabold text-sky-600 hover:underline"
                              >
                                复制
                              </button>
                            </div>
                          )}
                        </div>
                      )}

                      {openMembersChildId === c.id && members && (
                        <div className="mt-3 space-y-1.5 border-t border-slate-200/70 pt-3">
                          {members.map((m) => (
                            <div
                              key={m.userId}
                              className="flex items-center justify-between rounded-xl bg-white px-3 py-2 text-xs"
                            >
                              <div>
                                <span className="font-bold text-slate-800">{m.displayName}</span>
                                <span className="ml-2 text-slate-400">({m.account})</span>
                                <span className="ml-2 rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-bold text-slate-600">
                                  {ROLE_LABEL[m.memberRole] || m.memberRole}
                                </span>
                              </div>
                              {c.memberRole === 'owner' && m.userId !== auth.user.id && (
                                <button
                                  type="button"
                                  onClick={() => void handleRemoveMember(c.id, m.userId)}
                                  className="text-xs font-bold text-rose-600 hover:underline"
                                >
                                  移出
                                </button>
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </section>
        </>
      )}
    </div>
  );
}
