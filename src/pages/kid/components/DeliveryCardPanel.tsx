import { useEffect, useMemo, useRef, useState } from 'react';
import {
  buildDeliveryCardData,
  deliveryImageFileName,
  loadTeacherSignature,
  saveTeacherSignature,
  type DeliveryCardTheme,
} from '@/config/deliveryCard';
import type { ExpressionSession } from '@/config/kidExpression';
import {
  canSharePngFile,
  copyCanvasImageToClipboard,
  downloadCanvasPng,
  hasAndroidNativeImageBridge,
  isMobileOrTablet,
  renderDeliveryCardCanvas,
  shareCanvasPng,
} from '@/lib/deliveryCardCanvas';

export function DeliveryCardPanel({
  session,
  history,
  accentTheme,
  moduleTitle,
  accentClass = 'bg-rose-500',
  onClose,
  onSwitchMarkdown,
  testId = 'delivery-card-panel',
}: {
  session: ExpressionSession;
  history?: ExpressionSession[];
  accentTheme?: DeliveryCardTheme;
  moduleTitle?: string;
  accentClass?: string;
  onClose: () => void;
  onSwitchMarkdown: () => void;
  testId?: string;
}) {
  const [signature, setSignature] = useState(() => loadTeacherSignature());
  const [showSignature, setShowSignature] = useState(() => Boolean(loadTeacherSignature()));
  const [previewUrl, setPreviewUrl] = useState<string>('');
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'unsupported'>('idle');
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState('');
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const mobile = useMemo(() => isMobileOrTablet(), []);
  const nativeAndroid = useMemo(() => hasAndroidNativeImageBridge(), []);
  const shareSupported = useMemo(() => canSharePngFile(), []);

  const cardData = useMemo(
    () =>
      buildDeliveryCardData(session, {
        history,
        accentTheme,
        moduleTitle,
        teacherSignature: signature,
        showSignature,
      }),
    [session, history, accentTheme, moduleTitle, signature, showSignature],
  );

  useEffect(() => {
    const canvas = renderDeliveryCardCanvas(cardData);
    canvasRef.current = canvas;
    setPreviewUrl(canvas.toDataURL('image/png'));
    setCopyState('idle');
    setSavedNotice('');
  }, [cardData]);

  const handleSignatureChange = (value: string) => {
    setSignature(value);
    saveTeacherSignature(value);
    if (value.trim() && !showSignature) setShowSignature(true);
  };

  const handleShare = async () => {
    if (!canvasRef.current) return;
    setSavedNotice('');
    const result = await shareCanvasPng(
      canvasRef.current,
      deliveryImageFileName(session),
      `${session.student} · 课后交付单`,
    );
    if (result === 'unsupported') {
      setSavedNotice('当前浏览器无法直接调起微信分享，请长按上方图片「保存图片」或点右侧「保存 PNG 长图」。');
    }
  };

  const handleCopy = async () => {
    if (!canvasRef.current) return;
    setSavedNotice('');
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
      await downloadCanvasPng(canvasRef.current, deliveryImageFileName(session));
      setSavedNotice(
        nativeAndroid
          ? '已保存到系统相册（Pictures/SupportBuddy），打开微信相册即可发送 ✓'
          : mobile
            ? '已开始下载 PNG；如微信相册未即时显示，可直接长按上方长图点「保存图片」。'
            : '已下载 PNG 长图。',
      );
    } catch {
      setSavedNotice(
        nativeAndroid
          ? '保存相册失败，请点左侧「分享到微信 / 存相册」。'
          : '自动下载受限，请直接长按上方长图点「保存图片」。',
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
            <h2 className="text-xl font-extrabold text-slate-800">微信课后交付长图</h2>
            <p className="mt-1 text-xs text-slate-500">
              家长一眼看懂目标、独立率与「今晚回家练哪步」，可直接粘贴发微信
            </p>
          </div>
          <button
            type="button"
            aria-label="关闭交付长图弹窗"
            onClick={onClose}
            className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-slate-100 text-xl font-bold text-slate-600"
          >
            ✕
          </button>
        </div>

        {/* 署名设置条 */}
        <div className="mt-3 flex flex-wrap items-center gap-2 rounded-2xl border border-slate-200/80 bg-slate-50 px-3 py-2">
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
            placeholder="可选：老师署名（如 林老师 · 影子带练）"
            className="h-9 min-w-[200px] flex-1 rounded-xl border border-slate-200 bg-white px-3 text-xs text-slate-700 outline-none focus:border-slate-400"
          />
          <button
            type="button"
            data-testid="delivery-switch-markdown"
            onClick={onSwitchMarkdown}
            className="h-12 rounded-xl border border-slate-200 bg-white px-3.5 text-xs font-bold text-slate-600 transition hover:bg-slate-100"
          >
            📝 Markdown 归档
          </button>
        </div>

        {/* 长图预览区 */}
        <div className="mt-3 min-h-0 flex-1 overflow-y-auto rounded-2xl border border-slate-200 bg-slate-100 p-3">
          {previewUrl ? (
            <img
              src={previewUrl}
              alt={`${session.student} 第${session.sessionNo}课时交付长图`}
              className="mx-auto w-full max-w-[460px] rounded-2xl shadow-md"
            />
          ) : (
            <div className="py-16 text-center text-xs font-bold text-slate-400">正在生成长图…</div>
          )}
        </div>

        {mobile && !nativeAndroid && (
          <p className="mt-2 rounded-xl bg-slate-100 px-3 py-1.5 text-center text-xs font-semibold text-slate-600">
            📱 平板/手机也可直接长按上方长图，选择「保存图片」或转发微信
          </p>
        )}

        {copyState === 'unsupported' && (
          <p className="mt-2 rounded-xl bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-800">
            当前环境不支持直接复制图片到剪贴板，请长按上方图片保存或点「保存 PNG 长图」后发送微信。
          </p>
        )}

        {savedNotice && (
          <p className="mt-2 rounded-xl bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-800">
            {savedNotice}
          </p>
        )}

        <div className="mt-4 flex flex-wrap gap-2">
          {mobile ? (
            shareSupported ? (
              <>
                <button
                  type="button"
                  data-testid="delivery-share-image"
                  onClick={() => void handleShare()}
                  className={`flex h-12 flex-[1.4] items-center justify-center rounded-2xl ${accentClass} px-4 text-sm font-extrabold text-white shadow-sm transition hover:opacity-95`}
                >
                  {nativeAndroid ? '💬 发送给微信' : '📤 分享到微信 / 存相册'}
                </button>
                <button
                  type="button"
                  data-testid="delivery-download-image"
                  onClick={() => void handleDownload()}
                  disabled={saving}
                  className="flex h-12 flex-1 items-center justify-center rounded-2xl bg-slate-800 px-4 text-sm font-bold text-white transition hover:bg-slate-700 disabled:opacity-50"
                >
                  {saving ? '保存中…' : nativeAndroid ? '⬇️ 保存到相册' : '⬇️ 保存 PNG 长图'}
                </button>
              </>
            ) : (
              <button
                type="button"
                data-testid="delivery-download-image"
                onClick={() => void handleDownload()}
                disabled={saving}
                className={`flex h-12 flex-1 items-center justify-center rounded-2xl ${accentClass} px-4 text-sm font-extrabold text-white shadow-sm transition hover:opacity-95 disabled:opacity-50`}
              >
                {saving ? '保存中…' : '⬇️ 保存 PNG 长图'}
              </button>
            )
          ) : (
            <>
              <button
                type="button"
                data-testid="delivery-copy-image"
                onClick={() => void handleCopy()}
                className={`flex h-12 flex-[1.4] items-center justify-center rounded-2xl ${accentClass} px-4 text-sm font-extrabold text-white shadow-sm transition hover:opacity-95`}
              >
                {copyState === 'copied' ? '已复制长图 ✓（去微信粘贴）' : '📋 复制长图（粘贴发微信）'}
              </button>
              <button
                type="button"
                data-testid="delivery-download-image"
                onClick={() => void handleDownload()}
                disabled={saving}
                className="flex h-12 flex-1 items-center justify-center rounded-2xl bg-slate-800 px-4 text-sm font-bold text-white transition hover:bg-slate-700 disabled:opacity-50"
              >
                {saving ? '保存中…' : '⬇️ 保存 PNG 长图'}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
