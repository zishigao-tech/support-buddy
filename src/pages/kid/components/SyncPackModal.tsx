import { useMemo, useRef, useState, type ChangeEvent } from 'react';
import { setActiveChildName, upsertChildProfile } from '@/config/childProfiles';
import {
  cloudSyncChild,
  getChildCloudBinding,
  loadCloudAuth,
  type CloudSyncOutcome,
} from '@/config/cloudSync';
import { loadTeacherSignature } from '@/config/deliveryCard';
import { STABILITY_LABEL, todayIso, type ExpressionSubject } from '@/config/kidExpression';
import {
  buildSyncPack,
  loadAllLocalBooks,
  parseSyncPack,
  previewMergeSyncPack,
  saveAllLocalBooks,
  serializeSyncPack,
  syncPackFileName,
  type SupportBuddySyncPack,
  type SyncMergePreview,
} from '@/config/syncPack';

export function SyncPackModal({
  student,
  subject,
  accentClass = 'bg-rose-500',
  onMerged,
  onClose,
}: {
  student: string;
  subject: ExpressionSubject;
  accentClass?: string;
  onMerged: (importedStudent: string) => void;
  onClose: () => void;
}) {
  const [tab, setTab] = useState<'export' | 'import'>('export');
  const [range, setRange] = useState<'all' | '30d'>('all');
  const [exportDone, setExportDone] = useState(false);

  const fileRef = useRef<HTMLInputElement>(null);
  const [parseError, setParseError] = useState('');
  const [pendingPack, setPendingPack] = useState<{
    pack: SupportBuddySyncPack;
    preview: SyncMergePreview;
    merged: ReturnType<typeof loadAllLocalBooks>;
  } | null>(null);
  const [mergeDone, setMergeDone] = useState(false);
  const [cloudSyncing, setCloudSyncing] = useState(false);
  const [cloudResult, setCloudResult] = useState<CloudSyncOutcome | null>(null);

  const cloudAuth = useMemo(() => loadCloudAuth(), []);
  const cloudBinding = useMemo(() => getChildCloudBinding(student), [student, cloudResult]);

  const handleCloudSyncNow = async () => {
    setCloudSyncing(true);
    setCloudResult(null);
    try {
      const outcome = await cloudSyncChild(student);
      setCloudResult(outcome);
      if (outcome.ok && (outcome.pulledAdded > 0 || outcome.pulledUpdated > 0)) {
        onMerged(student);
      }
    } finally {
      setCloudSyncing(false);
    }
  };

  const localBooks = useMemo(() => loadAllLocalBooks(), []);

  const sinceDate = useMemo(() => {
    if (range === 'all') return undefined;
    return todayIso(new Date(Date.now() - 30 * 86400 * 1000));
  }, [range]);

  const exportPreviewPack = useMemo(
    () =>
      buildSyncPack({
        student,
        exportedBy: subject,
        books: localBooks,
        sinceDate,
        teacherSignature: loadTeacherSignature(),
      }),
    [student, subject, localBooks, sinceDate],
  );

  const totalExportCount =
    exportPreviewPack.books.expression.length +
    exportPreviewPack.books.cognition.length +
    exportPreviewPack.books.life.length;

  const handleDownloadPack = () => {
    const content = serializeSyncPack(exportPreviewPack);
    const blob = new Blob([content], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = syncPackFileName(student);
    a.click();
    URL.revokeObjectURL(url);
    setExportDone(true);
  };

  const handleFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setParseError('');
    setMergeDone(false);
    setPendingPack(null);

    try {
      const raw = await file.text();
      const parsed = parseSyncPack(raw);
      if (!parsed.ok) {
        setParseError(parsed.error);
        return;
      }
      const currentBooks = loadAllLocalBooks();
      const result = previewMergeSyncPack(parsed.pack, currentBooks);
      setPendingPack({
        pack: parsed.pack,
        preview: result.preview,
        merged: result.merged,
      });
    } catch {
      setParseError('读取文件失败，请确认文件没有损坏。');
    }
  };

  const handleConfirmMerge = () => {
    if (!pendingPack) return;
    saveAllLocalBooks(pendingPack.merged);
    upsertChildProfile(pendingPack.pack.student);
    setActiveChildName(pendingPack.pack.student);
    setMergeDone(true);
    onMerged(pendingPack.pack.student);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 pb-[max(16px,env(safe-area-inset-bottom))]"
      data-testid="sync-pack-modal"
    >
      <div className="flex max-h-[88vh] w-full max-w-xl flex-col rounded-[28px] bg-white p-5 pb-[max(20px,env(safe-area-inset-bottom))] shadow-2xl">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-xl font-extrabold text-slate-800">单娃同步记录包（.supportbuddy）</h2>
            <p className="mt-1 text-xs text-slate-500">
              老师与家长微信互传此文件并导入，自动合并到同一条课时线，激活「待复核 / 已稳定」联动判定
            </p>
          </div>
          <button
            type="button"
            aria-label="关闭同步包弹窗"
            onClick={onClose}
            className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-slate-100 text-xl font-bold text-slate-600"
          >
            ✕
          </button>
        </div>

        {/* 云端一键同步快捷条（已绑定云档案时直接一键同步，断网仍走下方离线包） */}
        {cloudAuth && cloudBinding ? (
          <div className="mt-3 rounded-2xl border border-sky-200 bg-sky-50/70 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs font-bold text-sky-900">
                ☁️ 已绑定云端档案「{cloudBinding.cloudName}」（{cloudAuth.user.displayName}）
              </div>
              <button
                type="button"
                data-testid="cloud-sync-now"
                disabled={cloudSyncing}
                onClick={() => void handleCloudSyncNow()}
                className="h-12 rounded-xl bg-sky-600 px-4 text-xs font-extrabold text-white shadow-sm hover:bg-sky-700 disabled:opacity-60"
              >
                {cloudSyncing ? '云同步中...' : '☁️ 立即双向同步'}
              </button>
            </div>
            {cloudResult && (
              <p
                className={`mt-2 text-xs font-bold ${
                  cloudResult.ok ? 'text-emerald-700' : 'text-rose-700'
                }`}
              >
                {cloudResult.ok
                  ? `✅ 同步完成：上传 ${cloudResult.pushedSessions} 条，拉取新增 ${cloudResult.pulledAdded} 条、更新 ${cloudResult.pulledUpdated} 条。`
                  : `⚠️ ${cloudResult.error}`}
              </p>
            )}
          </div>
        ) : (
          <div className="mt-3 rounded-xl bg-slate-50 px-3 py-2 text-[11px] font-semibold text-slate-500">
            💡 提示：前往「家长中心 → ☁️ 云账号与同步」登录绑定孩子后，可开启多设备自动云同步，无需手动互传文件。
          </div>
        )}

        {/* 切页按钮 */}
        <div className="mt-3 grid grid-cols-2 gap-2 rounded-2xl bg-slate-100 p-1">
          <button
            type="button"
            onClick={() => setTab('export')}
            className={`h-12 rounded-xl text-xs font-extrabold transition ${
              tab === 'export' ? `${accentClass} text-white shadow-sm` : 'text-slate-600'
            }`}
          >
            📤 导出发给对方
          </button>
          <button
            type="button"
            onClick={() => setTab('import')}
            className={`h-12 rounded-xl text-xs font-extrabold transition ${
              tab === 'import' ? `${accentClass} text-white shadow-sm` : 'text-slate-600'
            }`}
          >
            📥 导入并合并
          </button>
        </div>

        <div className="mt-4 min-h-0 flex-1 space-y-3 overflow-y-auto">
          {tab === 'export' ? (
            <>
              <div className="rounded-2xl border border-emerald-200 bg-emerald-50/70 p-3 text-xs font-semibold leading-relaxed text-emerald-900">
                🔒 隐私隔离：仅打包 <b>「{student}」</b> 的训练记录，绝不包含其他孩子档案与本地 API 密钥。
              </div>

              <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4">
                <div className="text-xs font-bold text-slate-500">导出范围</div>
                <div className="mt-2 grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setRange('all');
                      setExportDone(false);
                    }}
                    className={`h-12 rounded-xl text-xs font-extrabold ${
                      range === 'all' ? 'bg-slate-800 text-white' : 'border border-slate-200 bg-white text-slate-600'
                    }`}
                  >
                    全部历史课时
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setRange('30d');
                      setExportDone(false);
                    }}
                    className={`h-12 rounded-xl text-xs font-extrabold ${
                      range === '30d' ? 'bg-slate-800 text-white' : 'border border-slate-200 bg-white text-slate-600'
                    }`}
                  >
                    最近 30 天增量
                  </button>
                </div>

                <div className="mt-3 grid grid-cols-3 gap-2 text-center">
                  <div className="rounded-xl bg-white p-2.5 ring-1 ring-slate-200">
                    <div className="text-lg font-black text-rose-600">{exportPreviewPack.books.expression.length}</div>
                    <div className="text-[11px] font-bold text-slate-500">说说小课堂</div>
                  </div>
                  <div className="rounded-xl bg-white p-2.5 ring-1 ring-slate-200">
                    <div className="text-lg font-black text-indigo-600">{exportPreviewPack.books.cognition.length}</div>
                    <div className="text-[11px] font-bold text-slate-500">认知理解</div>
                  </div>
                  <div className="rounded-xl bg-white p-2.5 ring-1 ring-slate-200">
                    <div className="text-lg font-black text-sky-600">{exportPreviewPack.books.life.length}</div>
                    <div className="text-[11px] font-bold text-slate-500">生活小能手</div>
                  </div>
                </div>
              </div>

              {exportDone && (
                <div className="rounded-2xl bg-emerald-50 p-3 text-xs font-bold text-emerald-800">
                  ✅ 已生成 <code className="rounded bg-white px-1.5 py-0.5">{syncPackFileName(student)}</code>，把文件通过微信发给对方即可合并。
                </div>
              )}

              <button
                type="button"
                data-testid="sync-export-download"
                disabled={totalExportCount === 0}
                onClick={handleDownloadPack}
                className={`flex h-12 w-full items-center justify-center rounded-2xl ${accentClass} text-sm font-extrabold text-white shadow-sm disabled:opacity-40`}
              >
                {totalExportCount === 0 ? '该范围内暂无可导出的记录' : `⬇️ 下载 .supportbuddy 同步包（共 ${totalExportCount} 节）`}
              </button>
            </>
          ) : (
            <>
              <input
                ref={fileRef}
                type="file"
                accept=".supportbuddy,.kidbuddy,.json"
                onChange={(e) => void handleFileChange(e)}
                className="hidden"
              />
              <button
                type="button"
                data-testid="sync-import-pick"
                onClick={() => fileRef.current?.click()}
                className="flex h-12 w-full items-center justify-center rounded-2xl border-2 border-dashed border-slate-300 bg-slate-50 text-sm font-extrabold text-slate-700 hover:bg-slate-100"
              >
                📂 选择对方发来的 .supportbuddy 文件
              </button>

              {parseError && (
                <div className="rounded-2xl border border-rose-200 bg-rose-50 p-3 text-xs font-bold text-rose-800">
                  ❌ {parseError}
                </div>
              )}

              {pendingPack && (
                <div className="space-y-3 rounded-2xl border border-slate-200 bg-slate-50 p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-sm font-black text-slate-800">
                      孩子：{pendingPack.preview.student}
                    </span>
                    <span className="rounded-full bg-white px-2.5 py-1 text-xs font-bold text-slate-600 ring-1 ring-slate-200">
                      来自：{pendingPack.preview.exportedBy}端
                    </span>
                  </div>

                  <div className="grid grid-cols-3 gap-2 text-center text-xs">
                    <div className="rounded-xl bg-emerald-50 p-2 font-extrabold text-emerald-800">
                      新增 {pendingPack.preview.added} 节
                    </div>
                    <div className="rounded-xl bg-amber-50 p-2 font-extrabold text-amber-800">
                      更新 {pendingPack.preview.updated} 节
                    </div>
                    <div className="rounded-xl bg-white p-2 font-bold text-slate-500 ring-1 ring-slate-200">
                      已存在跳过 {pendingPack.preview.skipped} 节
                    </div>
                  </div>

                  {pendingPack.preview.stabilityChanges.length > 0 && (
                    <div className="space-y-1.5 rounded-xl bg-white p-3 ring-1 ring-slate-200">
                      <div className="text-xs font-extrabold text-slate-700">合并后目标状态变化</div>
                      {pendingPack.preview.stabilityChanges.map((ch) => (
                        <div
                          key={`${ch.moduleId}-${ch.targetId}`}
                          className="flex items-center justify-between text-xs font-bold"
                        >
                          <span className="text-slate-700">{ch.targetId}</span>
                          <span
                            className={
                              ch.after === 'stable'
                                ? 'text-emerald-700'
                                : ch.after === 'pending'
                                  ? 'text-amber-700'
                                  : 'text-slate-600'
                            }
                          >
                            {STABILITY_LABEL[ch.before]} → {STABILITY_LABEL[ch.after]}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}

                  {mergeDone ? (
                    <div className="rounded-xl bg-emerald-100 p-3 text-center text-xs font-extrabold text-emerald-800">
                      ✅ 合并完成！已自动切换至「{pendingPack.preview.student}」的档案
                    </div>
                  ) : (
                    <button
                      type="button"
                      data-testid="sync-confirm-merge"
                      disabled={pendingPack.preview.added + pendingPack.preview.updated === 0}
                      onClick={handleConfirmMerge}
                      className={`flex h-12 w-full items-center justify-center rounded-2xl ${accentClass} text-sm font-extrabold text-white shadow-sm disabled:opacity-40`}
                    >
                      {pendingPack.preview.added + pendingPack.preview.updated === 0
                        ? '本地已包含全部记录，无需重复合并'
                        : '✅ 确认合并到本地'}
                    </button>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
