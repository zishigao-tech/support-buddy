import { useEffect, useMemo, useRef, useState } from 'react';
import {
  loadTeacherSignature,
  saveTeacherSignature,
  type DeliveryCardTheme,
} from '@/config/deliveryCard';
import type { ExpressionSession } from '@/config/kidExpression';
import { loadLearningMoments } from '@/config/learningMoments';
import {
  SUMMARY_RANGE_LABEL,
  buildSummaryReportData,
  defaultSummaryRange,
  summaryImageFileName,
  type SummaryRange,
} from '@/config/summaryReport';
import {
  copyCanvasImageToClipboard,
  downloadCanvasPng,
} from '@/lib/deliveryCardCanvas';
import { renderSummaryReportCanvas } from '@/lib/summaryReportCanvas';
import { MarkdownExportSheet } from './MarkdownExportSheet';

const RANGE_OPTIONS: Array<{ id: SummaryRange; label: string }> = [
  { id: '30d', label: '📅 近 30 天月报' },
  { id: '90d', label: '🗓️ 近 90 天季报' },
  { id: 'all', label: '📚 全部阶段' },
];

export function BookSummaryExportSheet({
  sessions,
  student,
  moduleTitle,
  accentTheme,
  accentClass = 'bg-rose-500',
  md,
  fileName,
  markdownTitle,
  markdownNote,
  testId,
  onClose,
}: {
  sessions: ExpressionSession[];
  student: string;
  moduleTitle: string;
  accentTheme: DeliveryCardTheme;
  accentClass?: string;
  md: string;
  fileName: string;
  markdownTitle: string;
  markdownNote: string;
  testId: string;
  onClose: () => void;
}) {
  const [mode, setMode] = useState<'card' | 'markdown'>('card');
  const [range, setRange] = useState<SummaryRange>(() => defaultSummaryRange(sessions));
  const [signature, setSignature] = useState(() => loadTeacherSignature());
  const [showSignature, setShowSignature] = useState(() => Boolean(loadTeacherSignature()));
  const [previewUrl, setPreviewUrl] = useState('');
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'unsupported'>('idle');
  const [saving, setSaving] = useState(false);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const reportData = useMemo(
    () =>
      buildSummaryReportData(sessions, {
        student,
        moduleTitle,
        accentTheme,
        range,
        teacherSignature: signature,
        showSignature,
        moments: loadLearningMoments(),
      }),
    [sessions, student, moduleTitle, accentTheme, range, signature, showSignature],
  );

  useEffect(() => {
    if (mode !== 'card') return;
    const canvas = renderSummaryReportCanvas(reportData);
    canvasRef.current = canvas;
    setPreviewUrl(canvas.toDataURL('image/png'));
    setCopyState('idle');
  }, [reportData, mode]);

  if (mode === 'markdown') {
    return (
      <MarkdownExportSheet
        title={markdownTitle}
        note={markdownNote}
        fileName={fileName}
        md={md}
        accentClass={accentClass}
        extraAction={
          <button
            type="button"
            onClick={() => setMode('card')}
            className="flex h-12 items-center justify-center rounded-2xl border border-slate-200 bg-white px-4 text-sm font-bold text-slate-700 hover:bg-slate-50"
          >
            🖼️ 切回月报长图
          </button>
        }
        onClose={onClose}
        testId={testId}
      />
    );
  }

  const handleSignatureChange = (value: string) => {
    setSignature(value);
    saveTeacherSignature(value);
    if (value.trim() && !showSignature) setShowSignature(true);
  };

  const handleCopy = async () => {
    if (!canvasRef.current) return;
    const ok = await copyCanvasImageToClipboard(canvasRef.current);
    if (ok) {
      setCopyState('copied');
      window.setTimeout(() => setCopyState('idle'), 2400);
    } else {
      setCopyState('unsupported');
    }
  };

  const handleDownload = async () => {
    if (!canvasRef.current || saving) return;
    setSaving(true);
    try {
      const lastDate = reportData.header.dateSpan.includes('—')
        ? reportData.header.dateSpan.split('—')[1]?.trim()
        : undefined;
      await downloadCanvasPng(
        canvasRef.current,
        summaryImageFileName(student, moduleTitle, range, lastDate),
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 pb-[max(16px,env(safe-area-inset-bottom))]"
      data-testid={testId}
    >
      <div className="flex max-h-[90vh] w-full max-w-2xl flex-col rounded-[28px] bg-white p-5 pb-[max(20px,env(safe-area-inset-bottom))] shadow-2xl">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="text-xl font-extrabold text-slate-800">
              {SUMMARY_RANGE_LABEL[range]}长图
            </h2>
            <p className="mt-1 text-xs text-slate-500">
              月初/月末与家长复盘进步与续费：含课时统计、0/1→2 跃升、已稳定目标与下阶段重点
            </p>
          </div>
          <button
            type="button"
            aria-label="关闭阶段汇总弹窗"
            onClick={onClose}
            className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-slate-100 text-xl font-bold text-slate-600"
          >
            ✕
          </button>
        </div>

        {/* 周期切换 */}
        <div className="mt-3 grid grid-cols-3 gap-1.5 rounded-2xl bg-slate-100 p-1">
          {RANGE_OPTIONS.map((opt) => {
            const active = range === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                data-testid={`summary-range-${opt.id}`}
                onClick={() => setRange(opt.id)}
                className={`h-12 rounded-xl text-xs font-extrabold transition ${
                  active ? `${accentClass} text-white shadow-sm` : 'text-slate-600 hover:text-slate-800'
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>

        {/* 署名 + 切 Markdown */}
        <div className="mt-2.5 flex flex-wrap items-center gap-2 rounded-2xl border border-slate-200/80 bg-slate-50 px-3 py-2">
          <label className="flex cursor-pointer items-center gap-1.5 text-xs font-bold text-slate-700">
            <input
              type="checkbox"
              checked={showSignature}
              onChange={(e) => setShowSignature(e.target.checked)}
              className="h-4 w-4 rounded accent-slate-800"
            />
            <span>显示署名</span>
          </label>
          <input
            type="text"
            maxLength={24}
            value={signature}
            onChange={(e) => handleSignatureChange(e.target.value)}
            placeholder="可选：老师署名（如 林老师）"
            className="h-9 min-w-[180px] flex-1 rounded-xl border border-slate-200 bg-white px-3 text-xs text-slate-700 outline-none focus:border-slate-400"
          />
          <button
            type="button"
            data-testid="summary-switch-markdown"
            onClick={() => setMode('markdown')}
            className="h-12 rounded-xl border border-slate-200 bg-white px-3.5 text-xs font-bold text-slate-600 transition hover:bg-slate-100"
          >
            📝 Markdown 汇总
          </button>
        </div>

        {/* 长图预览 */}
        <div className="mt-3 min-h-0 flex-1 overflow-y-auto rounded-2xl border border-slate-200 bg-slate-100 p-3">
          {previewUrl ? (
            <img
              src={previewUrl}
              alt={`${student} ${SUMMARY_RANGE_LABEL[range]}长图`}
              className="mx-auto w-full max-w-[460px] rounded-2xl shadow-md"
            />
          ) : (
            <div className="py-16 text-center text-xs font-bold text-slate-400">正在生成月报长图…</div>
          )}
        </div>

        {copyState === 'unsupported' && (
          <p className="mt-2 rounded-xl bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-800">
            当前环境不支持直接复制图片到剪贴板，请点右侧「保存 PNG 长图」后发送微信。
          </p>
        )}

        <div className="mt-4 flex flex-wrap gap-2">
          <button
            type="button"
            data-testid="summary-copy-image"
            onClick={() => void handleCopy()}
            className={`flex h-12 flex-[1.4] items-center justify-center rounded-2xl ${accentClass} px-4 text-sm font-extrabold text-white shadow-sm transition hover:opacity-95`}
          >
            {copyState === 'copied' ? '已复制月报 ✓（去微信粘贴）' : '📋 复制月报长图（粘贴发微信）'}
          </button>
          <button
            type="button"
            data-testid="summary-download-image"
            onClick={() => void handleDownload()}
            disabled={saving}
            className="flex h-12 flex-1 items-center justify-center rounded-2xl bg-slate-800 px-4 text-sm font-bold text-white transition hover:bg-slate-700 disabled:opacity-50"
          >
            {saving ? '保存中…' : '⬇️ 保存 PNG 长图'}
          </button>
        </div>
      </div>
    </div>
  );
}
