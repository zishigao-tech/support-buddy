import { useEffect, useState } from 'react';
import {
  cloudFetchAppConfig,
  compareSemver,
  loadCloudAuth,
  loadCloudServerUrl,
  type AppRuntimeConfig,
} from '@/config/cloudSync';
import pkg from '../../../../package.json';

const CURRENT_APP_VERSION = pkg.version || '0.1.2';

export function AppRuntimeBanner() {
  const [cfg, setCfg] = useState<AppRuntimeConfig | null>(null);
  const [dismissedAnn, setDismissedAnn] = useState(false);
  const [dismissedUpdate, setDismissedUpdate] = useState(false);

  useEffect(() => {
    // 仅在网页同域或用户已配服务器/登录云账号时静默拉取公告与版本信息
    const hasServer = Boolean(loadCloudServerUrl() || loadCloudAuth());
    const isWeb = typeof window !== 'undefined' && !(window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    if (!hasServer && !isWeb) return;

    let cancelled = false;
    cloudFetchAppConfig()
      .then((res) => {
        if (!cancelled) setCfg(res);
      })
      .catch(() => {
        /* 离线或未部署后端时完全静默 */
      });
    return () => {
      cancelled = true;
    };
  }, []);

  if (!cfg) return null;

  const hasNewer =
    Boolean(cfg.release.latestVersion) &&
    compareSemver(cfg.release.latestVersion, CURRENT_APP_VERSION) > 0;
  const mustUpgrade =
    cfg.release.forceUpdate &&
    Boolean(cfg.release.minVersion) &&
    compareSemver(CURRENT_APP_VERSION, cfg.release.minVersion) < 0;

  if (mustUpgrade) {
    return (
      <div
        role="alertdialog"
        aria-modal="true"
        data-testid="force-update-overlay"
        className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/70 p-4 backdrop-blur-sm"
      >
        <div className="w-full max-w-md rounded-3xl bg-white p-6 text-center shadow-2xl">
          <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-amber-100 text-3xl">
            📦
          </div>
          <h2 className="mt-3 text-lg font-black text-slate-900">
            请升级到最新版本 v{cfg.release.latestVersion}
          </h2>
          <p className="mt-2 text-xs leading-relaxed text-slate-600">
            {cfg.release.releaseNotes || `当前版本 v${CURRENT_APP_VERSION} 已停止兼容，请安装最新版后继续使用。`}
          </p>
          {cfg.release.downloadUrl && (
            <a
              href={cfg.release.downloadUrl}
              target="_blank"
              rel="noreferrer"
              className="mt-4 inline-flex h-12 items-center justify-center rounded-2xl bg-amber-500 px-6 text-sm font-extrabold text-white shadow-sm hover:bg-amber-600"
            >
              立即下载新版
            </a>
          )}
        </div>
      </div>
    );
  }

  const showAnn = cfg.announcement.enabled && Boolean(cfg.announcement.text) && !dismissedAnn;
  const showUpdate = hasNewer && !dismissedUpdate;
  if (!showAnn && !showUpdate) return null;

  return (
    <div className="mx-auto w-full max-w-5xl shrink-0 space-y-1.5 px-3 pt-2" data-testid="app-runtime-banner">
      {showAnn && (
        <div
          className={`flex items-center justify-between gap-3 rounded-2xl border px-4 py-2 text-xs font-bold ${
            cfg.announcement.level === 'warning'
              ? 'border-amber-300 bg-amber-50 text-amber-900'
              : 'border-sky-200 bg-sky-50 text-sky-900'
          }`}
        >
          <span>📢 {cfg.announcement.text}</span>
          <button
            type="button"
            aria-label="关闭公告"
            onClick={() => setDismissedAnn(true)}
            className="h-12 shrink-0 rounded-xl px-3 text-xs font-extrabold opacity-75 hover:opacity-100"
          >
            知道了
          </button>
        </div>
      )}
      {showUpdate && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-emerald-200 bg-emerald-50 px-4 py-2 text-xs font-bold text-emerald-900">
          <span>
            ✨ 发现新版本 v{cfg.release.latestVersion}
            {cfg.release.releaseNotes ? `：${cfg.release.releaseNotes}` : ''}
          </span>
          <div className="flex items-center gap-2">
            {cfg.release.downloadUrl && (
              <a
                href={cfg.release.downloadUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex h-12 items-center rounded-xl bg-emerald-600 px-3.5 text-xs font-extrabold text-white"
              >
                去下载
              </a>
            )}
            <button
              type="button"
              aria-label="稍后更新"
              onClick={() => setDismissedUpdate(true)}
              className="h-12 rounded-xl px-3 text-xs font-bold text-emerald-700"
            >
              稍后
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
