import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  adminFetchOverview,
  adminListUsers,
  adminUpdateSettings,
  adminUpdateUser,
  clearCloudAuth,
  cloudLogin,
  loadCloudAuth,
  loadCloudServerUrl,
  saveCloudServerUrl,
  type AdminOverview,
  type AdminUserItem,
  type CloudAuthState,
} from '@/config/cloudSync';

function fmtTime(ts?: number): string {
  if (!ts) return '—';
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function randomGateCode(): string {
  const chars = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  let out = 'XX';
  for (let i = 0; i < 6; i += 1) {
    out += chars[Math.floor(Math.random() * chars.length)];
  }
  return out;
}

export default function AdminPage() {
  const [serverUrl, setServerUrl] = useState(() => loadCloudServerUrl());
  const [auth, setAuth] = useState<CloudAuthState | null>(() => loadCloudAuth());
  const [account, setAccount] = useState('');
  const [password, setPassword] = useState('');
  const [loginBusy, setLoginBusy] = useState(false);

  const [overview, setOverview] = useState<AdminOverview | null>(null);
  const [users, setUsers] = useState<AdminUserItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  // Editable runtime settings
  const [regEnabled, setRegEnabled] = useState(false);
  const [regCode, setRegCode] = useState('');
  const [annEnabled, setAnnEnabled] = useState(false);
  const [annText, setAnnText] = useState('');
  const [annLevel, setAnnLevel] = useState<'info' | 'warning'>('info');
  const [latestVersion, setLatestVersion] = useState('');
  const [minVersion, setMinVersion] = useState('');
  const [downloadUrl, setDownloadUrl] = useState('');
  const [releaseNotes, setReleaseNotes] = useState('');
  const [forceUpdate, setForceUpdate] = useState(false);
  const [savingSettings, setSavingSettings] = useState(false);

  // Per-user quota inline drafts
  const [quotaDrafts, setQuotaDrafts] = useState<
    Record<string, { chat: string; speech: string; image: string }>
  >({});

  const loadAll = useCallback(async () => {
    if (!loadCloudAuth()) return;
    setLoading(true);
    setError('');
    try {
      const [ov, list] = await Promise.all([adminFetchOverview(), adminListUsers()]);
      setOverview(ov);
      setUsers(list);
      setRegEnabled(ov.settings.registration.enabled);
      setRegCode(ov.settings.registration.code);
      setAnnEnabled(ov.settings.announcement.enabled);
      setAnnText(ov.settings.announcement.text);
      setAnnLevel(ov.settings.announcement.level);
      setLatestVersion(ov.settings.release.latestVersion);
      setMinVersion(ov.settings.release.minVersion);
      setDownloadUrl(ov.settings.release.downloadUrl);
      setReleaseNotes(ov.settings.release.releaseNotes);
      setForceUpdate(ov.settings.release.forceUpdate);

      const drafts: Record<string, { chat: string; speech: string; image: string }> = {};
      for (const u of list) {
        drafts[u.id] = {
          chat: u.customDailyLimits?.chat !== undefined ? String(u.customDailyLimits.chat) : '',
          speech: u.customDailyLimits?.speech !== undefined ? String(u.customDailyLimits.speech) : '',
          image: u.customDailyLimits?.image !== undefined ? String(u.customDailyLimits.image) : '',
        };
      }
      setQuotaDrafts(drafts);
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载超管数据失败。');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (auth) void loadAll();
  }, [auth, loadAll]);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginBusy(true);
    setError('');
    saveCloudServerUrl(serverUrl);
    try {
      const next = await cloudLogin({ account, password });
      setAuth(next);
      setPassword('');
    } catch (err) {
      setError(err instanceof Error ? err.message : '登录失败。');
    } finally {
      setLoginBusy(false);
    }
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingSettings(true);
    setError('');
    setNotice('');
    try {
      await adminUpdateSettings({
        registration: { enabled: regEnabled, code: regCode.trim() },
        announcement: { enabled: annEnabled, text: annText.trim(), level: annLevel },
        release: {
          latestVersion: latestVersion.trim(),
          minVersion: minVersion.trim(),
          downloadUrl: downloadUrl.trim(),
          releaseNotes: releaseNotes.trim(),
          forceUpdate,
        },
      });
      setNotice('全局配置已保存并立即生效。');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存配置失败。');
    } finally {
      setSavingSettings(false);
    }
  };

  const handleToggleDisabled = async (u: AdminUserItem) => {
    setError('');
    setNotice('');
    try {
      await adminUpdateUser(u.id, { disabled: !u.disabledAt });
      setNotice(u.disabledAt ? `已恢复账号「${u.displayName}」` : `已停用账号「${u.displayName}」`);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : '操作失败。');
    }
  };

  const handleToggleAi = async (u: AdminUserItem) => {
    setError('');
    setNotice('');
    try {
      await adminUpdateUser(u.id, { aiEnabled: !u.aiEnabled });
      setNotice(`已${u.aiEnabled ? '关闭' : '开启'}「${u.displayName}」的云 AI 权限。`);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : '操作失败。');
    }
  };

  const handleSaveQuota = async (u: AdminUserItem) => {
    const d = quotaDrafts[u.id] || { chat: '', speech: '', image: '' };
    const custom: Record<string, number> = {};
    for (const k of ['chat', 'speech', 'image'] as const) {
      if (d[k].trim() !== '') {
        const n = Number(d[k]);
        if (!Number.isInteger(n) || n < 0) {
          setError('自定义额度必须是非负整数（留空则恢复默认）。');
          return;
        }
        custom[k] = n;
      }
    }
    setError('');
    setNotice('');
    try {
      await adminUpdateUser(u.id, {
        customDailyLimits: Object.keys(custom).length > 0 ? custom : null,
      });
      setNotice(`已更新「${u.displayName}」的每日 AI 额度。`);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : '更新额度失败。');
    }
  };

  return (
    <div
      className="min-h-[100dvh] bg-slate-50 text-slate-800"
      style={{ fontFamily: '"PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif' }}
      data-testid="admin-console"
    >
      <header className="sticky top-0 z-20 border-b border-slate-200 bg-white/95 px-5 py-3 shadow-sm backdrop-blur">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <span className="flex h-10 w-10 items-center justify-center rounded-2xl bg-amber-100 text-xl">
              👑
            </span>
            <div>
              <h1 className="text-base font-black text-slate-900">Support Buddy · 超管总控台</h1>
              <p className="text-xs text-slate-500">账号准入 · AI 额度防刷 · 公告与版本 · OSS 备份监控</p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            {auth && (
              <>
                <button
                  type="button"
                  onClick={() => void loadAll()}
                  disabled={loading}
                  className="h-9 rounded-xl border border-slate-200 bg-white px-3 text-xs font-bold text-slate-700 hover:bg-slate-50"
                >
                  {loading ? '刷新中...' : '刷新'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    clearCloudAuth();
                    setAuth(null);
                    setOverview(null);
                    setUsers([]);
                  }}
                  className="h-9 rounded-xl border border-rose-200 bg-white px-3 text-xs font-bold text-rose-600 hover:bg-rose-50"
                >
                  退出
                </button>
              </>
            )}
            <Link
              to="/"
              className="flex h-9 items-center rounded-xl bg-slate-900 px-3.5 text-xs font-extrabold text-white hover:bg-slate-800"
            >
              返回应用
            </Link>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-6xl space-y-6 p-4 md:p-6">
        {notice && (
          <div className="rounded-2xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs font-bold text-emerald-800">
            ✅ {notice}
          </div>
        )}
        {error && (
          <div className="rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs font-bold text-rose-700">
            ⚠️ {error}
          </div>
        )}

        {!auth ? (
          <section className="mx-auto max-w-md rounded-3xl border border-slate-200 bg-white p-6 shadow-sm">
            <h2 className="text-lg font-extrabold text-slate-800">管理员登录</h2>
            <p className="mt-1 text-xs text-slate-500">
              仅服务器 `ADMIN_ACCOUNTS` 指定的管理员账号可进入总控台。
            </p>
            <form onSubmit={handleLogin} className="mt-4 space-y-3">
              <label className="block">
                <span className="text-xs font-bold text-slate-600">服务器地址（网页版可留空）</span>
                <input
                  type="url"
                  value={serverUrl}
                  onChange={(e) => setServerUrl(e.target.value)}
                  placeholder="留空默认当前域名 /api"
                  className="mt-1 h-10 w-full rounded-xl border border-slate-200 px-3 text-sm"
                />
              </label>
              <label className="block">
                <span className="text-xs font-bold text-slate-600">管理员账号</span>
                <input
                  type="text"
                  required
                  value={account}
                  onChange={(e) => setAccount(e.target.value)}
                  className="mt-1 h-10 w-full rounded-xl border border-slate-200 px-3 text-sm"
                />
              </label>
              <label className="block">
                <span className="text-xs font-bold text-slate-600">密码</span>
                <input
                  type="password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="mt-1 h-10 w-full rounded-xl border border-slate-200 px-3 text-sm"
                />
              </label>
              <button
                type="submit"
                disabled={loginBusy}
                className="h-10 w-full rounded-xl bg-amber-500 text-sm font-extrabold text-white hover:bg-amber-600 disabled:opacity-60"
              >
                {loginBusy ? '登录中...' : '登录超管后台'}
              </button>
            </form>
          </section>
        ) : !overview ? (
          <div className="rounded-3xl border border-slate-200 bg-white p-6 text-sm text-slate-600">
            {loading ? '正在加载后台数据...' : '当前账号无超管权限或后端未连接，请确认 `ADMIN_ACCOUNTS` 配置。'}
          </div>
        ) : (
          <>
            {/* 1. 全站概览与备份状态 */}
            <section className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
                <div className="text-xs font-bold text-slate-500">账号总数</div>
                <div className="mt-1 text-2xl font-black text-slate-900">{overview.stats.users}</div>
                <div className="mt-1 text-[11px] text-slate-500">
                  启用 {overview.stats.activeUsers} · 已停用 {overview.stats.disabledUsers}
                </div>
              </div>
              <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
                <div className="text-xs font-bold text-slate-500">孩子档案 / 课时</div>
                <div className="mt-1 text-2xl font-black text-slate-900">
                  {overview.stats.children} / {overview.stats.sessions}
                </div>
                <div className="mt-1 text-[11px] text-slate-500">
                  OSS 媒体文件：{overview.stats.mediaAssets}
                </div>
              </div>
              <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
                <div className="text-xs font-bold text-slate-500">今日全站 AI 调用</div>
                <div className="mt-1 text-lg font-black text-slate-900">
                  对话 {overview.aiToday.chat} · 语音 {overview.aiToday.speech} · 生图 {overview.aiToday.image}
                </div>
                <div className="mt-1 text-[11px] text-slate-500">
                  云 AI：{overview.aiConfigured ? '已配置' : '未配置'} · OSS：{overview.ossEnabled ? '已连' : '未连'}
                </div>
              </div>
              <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
                <div className="text-xs font-bold text-slate-500">数据库自动备份</div>
                {overview.settings.lastBackup ? (
                  <>
                    <div
                      className={`mt-1 text-sm font-black ${
                        overview.settings.lastBackup.ok ? 'text-emerald-700' : 'text-rose-600'
                      }`}
                    >
                      {overview.settings.lastBackup.ok ? '✅ 最近备份成功' : '❌ 最近备份失败'}
                    </div>
                    <div className="mt-1 truncate text-[11px] text-slate-500">
                      {fmtTime(overview.settings.lastBackup.at)}
                      {overview.settings.lastBackup.sizeBytes > 0
                        ? ` · ${Math.max(1, Math.round(overview.settings.lastBackup.sizeBytes / 1024))} KB`
                        : ''}
                    </div>
                  </>
                ) : (
                  <div className="mt-1 text-xs text-slate-400">
                    暂无记录（部署后运行 `backup-pg-to-oss.sh --install-cron` 开启每日 03:00 备份）
                  </div>
                )}
              </div>
            </section>

            {/* 2. 注册准入 + 全局公告 + APK 版本控制 */}
            <form
              onSubmit={handleSaveSettings}
              className="rounded-3xl border border-slate-200 bg-white p-6 shadow-sm"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-base font-extrabold text-slate-900">全局总控：准入、公告与版本更新</h2>
                <button
                  type="submit"
                  disabled={savingSettings}
                  data-testid="admin-save-settings"
                  className="h-9 rounded-xl bg-amber-500 px-5 text-xs font-extrabold text-white shadow-sm hover:bg-amber-600 disabled:opacity-60"
                >
                  {savingSettings ? '保存中...' : '保存并立即生效'}
                </button>
              </div>

              <div className="mt-4 grid gap-5 lg:grid-cols-3">
                {/* 注册准入 */}
                <div className="space-y-2.5 rounded-2xl bg-slate-50 p-4">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-extrabold text-slate-700">🔐 注册口令准入</span>
                    <label className="flex items-center gap-1.5 text-xs font-bold">
                      <input
                        type="checkbox"
                        checked={regEnabled}
                        onChange={(e) => setRegEnabled(e.target.checked)}
                      />
                      <span>开启</span>
                    </label>
                  </div>
                  <div className="flex gap-1.5">
                    <input
                      type="text"
                      value={regCode}
                      onChange={(e) => setRegCode(e.target.value)}
                      placeholder="4-32 位注册口令"
                      className="h-9 flex-1 rounded-lg border border-slate-200 bg-white px-2.5 font-mono text-xs"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        setRegCode(randomGateCode());
                        setRegEnabled(true);
                      }}
                      className="h-9 rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-bold text-slate-700 hover:bg-slate-100"
                    >
                      随机
                    </button>
                  </div>
                  <p className="text-[11px] text-slate-500">
                    开启后，只有拿到此口令的老师/家长才能注册新账号，可随时更换。
                  </p>
                </div>

                {/* 全局公告 */}
                <div className="space-y-2.5 rounded-2xl bg-slate-50 p-4">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-extrabold text-slate-700">📢 全局顶部公告</span>
                    <label className="flex items-center gap-1.5 text-xs font-bold">
                      <input
                        type="checkbox"
                        checked={annEnabled}
                        onChange={(e) => setAnnEnabled(e.target.checked)}
                      />
                      <span>展示</span>
                    </label>
                  </div>
                  <textarea
                    rows={2}
                    maxLength={200}
                    value={annText}
                    onChange={(e) => {
                      const next = e.target.value;
                      if (!annText && next.trim()) setAnnEnabled(true);
                      setAnnText(next);
                    }}
                    placeholder="如：今晚 22:00 服务器例行维护 5 分钟"
                    className="w-full rounded-lg border border-slate-200 bg-white p-2 text-xs"
                  />
                  <select
                    value={annLevel}
                    onChange={(e) => setAnnLevel(e.target.value as 'info' | 'warning')}
                    className="h-8 rounded-lg border border-slate-200 bg-white px-2 text-xs font-bold"
                  >
                    <option value="info">普通蓝条提示</option>
                    <option value="warning">醒目橙色提醒</option>
                  </select>
                </div>

                {/* 版本与更新 */}
                <div className="space-y-2 rounded-2xl bg-slate-50 p-4">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-extrabold text-slate-700">📦 客户端版本控制</span>
                    <label className="flex items-center gap-1.5 text-xs font-bold text-rose-700">
                      <input
                        type="checkbox"
                        checked={forceUpdate}
                        onChange={(e) => setForceUpdate(e.target.checked)}
                      />
                      <span>强制更新</span>
                    </label>
                  </div>
                  <div className="grid grid-cols-2 gap-1.5">
                    <input
                      type="text"
                      value={latestVersion}
                      onChange={(e) => setLatestVersion(e.target.value)}
                      placeholder="最新版如 0.1.3"
                      className="h-8 rounded-lg border border-slate-200 bg-white px-2 text-xs"
                    />
                    <input
                      type="text"
                      value={minVersion}
                      onChange={(e) => setMinVersion(e.target.value)}
                      placeholder="最低版如 0.1.2"
                      className="h-8 rounded-lg border border-slate-200 bg-white px-2 text-xs"
                    />
                  </div>
                  <input
                    type="url"
                    value={downloadUrl}
                    onChange={(e) => setDownloadUrl(e.target.value)}
                    placeholder="APK 下载链接 (https://...)"
                    className="h-8 w-full rounded-lg border border-slate-200 bg-white px-2 text-xs"
                  />
                  <input
                    type="text"
                    value={releaseNotes}
                    onChange={(e) => setReleaseNotes(e.target.value)}
                    placeholder="更新说明（如：新增云同步与自选题库）"
                    className="h-8 w-full rounded-lg border border-slate-200 bg-white px-2 text-xs"
                  />
                </div>
              </div>
            </form>

            {/* 3. 用户与 AI 额度总控表 */}
            <section className="rounded-3xl border border-slate-200 bg-white p-6 shadow-sm">
              <h2 className="text-base font-extrabold text-slate-900">
                账号与 AI 额度管理（{users.length}）
              </h2>
              <p className="mt-1 text-xs text-slate-500">
                停用账号后对方立即无法同步或调 AI，机构内的孩子档案与历史课时不受影响；自定义额度留空表示跟随全局默认（对话 {overview.defaultLimits.chat} / 语音 {overview.defaultLimits.speech} / 生图 {overview.defaultLimits.image}）。
              </p>

              <div className="mt-4 space-y-3">
                {users.map((u) => {
                  const draft = quotaDrafts[u.id] || { chat: '', speech: '', image: '' };
                  return (
                    <div
                      key={u.id}
                      className={`rounded-2xl border p-4 ${
                        u.disabledAt ? 'border-rose-200 bg-rose-50/40' : 'border-slate-200 bg-slate-50/60'
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-sm font-extrabold text-slate-900">{u.displayName}</span>
                            <span className="font-mono text-xs text-slate-500">{u.account}</span>
                            <span className="rounded-full bg-slate-200 px-2 py-0.5 text-[11px] font-bold text-slate-700">
                              {u.role === 'teacher' ? '教师' : '家长'}
                            </span>
                            {u.isAdmin && (
                              <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-extrabold text-amber-800">
                                👑 超管
                              </span>
                            )}
                            {u.disabledAt && (
                              <span className="rounded-full bg-rose-100 px-2 py-0.5 text-[11px] font-extrabold text-rose-700">
                                已停用
                              </span>
                            )}
                          </div>
                          <div className="mt-1 text-[11px] text-slate-500">
                            绑定孩子 {u.childCount} 个 · 今日已用：对话 {u.todayQuota.chat.used}/{u.todayQuota.chat.limit} · 语音 {u.todayQuota.speech.used}/{u.todayQuota.speech.limit} · 生图 {u.todayQuota.image.used}/{u.todayQuota.image.limit} · 注册于 {fmtTime(u.createdAt)}
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            onClick={() => void handleToggleAi(u)}
                            className={`h-8 rounded-lg px-3 text-xs font-extrabold ${
                              u.aiEnabled
                                ? 'bg-sky-100 text-sky-800 hover:bg-sky-200'
                                : 'bg-slate-200 text-slate-600 hover:bg-slate-300'
                            }`}
                          >
                            云 AI：{u.aiEnabled ? '开' : '关'}
                          </button>
                          {u.id !== auth.user.id && (
                            <button
                              type="button"
                              onClick={() => void handleToggleDisabled(u)}
                              className={`h-8 rounded-lg px-3 text-xs font-extrabold ${
                                u.disabledAt
                                  ? 'bg-emerald-600 text-white hover:bg-emerald-700'
                                  : 'bg-rose-600 text-white hover:bg-rose-700'
                              }`}
                            >
                              {u.disabledAt ? '恢复启用' : '停用账号'}
                            </button>
                          )}
                        </div>
                      </div>

                      <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-slate-200/70 pt-2.5 text-xs">
                        <span className="font-bold text-slate-500">自定义日额度：</span>
                        {(['chat', 'speech', 'image'] as const).map((k) => (
                          <label key={k} className="flex items-center gap-1">
                            <span className="text-slate-500">
                              {k === 'chat' ? '对话' : k === 'speech' ? '语音' : '生图'}
                            </span>
                            <input
                              type="number"
                              min={0}
                              max={10000}
                              placeholder="默认"
                              value={draft[k]}
                              onChange={(e) =>
                                setQuotaDrafts((prev) => ({
                                  ...prev,
                                  [u.id]: { ...draft, [k]: e.target.value },
                                }))
                              }
                              className="h-7 w-16 rounded-md border border-slate-200 bg-white px-1.5 text-xs"
                            />
                          </label>
                        ))}
                        <button
                          type="button"
                          onClick={() => void handleSaveQuota(u)}
                          className="h-7 rounded-md border border-slate-300 bg-white px-2.5 text-xs font-bold text-slate-700 hover:bg-slate-100"
                        >
                          保存额度
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          </>
        )}
      </main>
    </div>
  );
}
