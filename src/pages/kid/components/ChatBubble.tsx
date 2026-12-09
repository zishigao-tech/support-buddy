import { useState } from 'react';
import Markdown from '@/components/Markdown';
import {
  buildJianpuPrompt,
  matchKnownSongNotes,
  notesToJianpuText,
  parseJianpuToNotes,
  splitReadingBubble,
  type MelodyNote,
} from '@/config/pciPlayStage';
import { resolveArtworkSrc } from '@/lib/kidImage';
import { resolveCompanionCredentials } from '@/utils/companionCredentials';
import { llmChatComplete } from '@/utils/llmClient';
import type { KidCompanion } from '../KidContext';

const melodyCache = new Map<string, MelodyNote[]>();
const MELODY_TIMEOUT_MS = 12_000;

let sharedAudioCtx: AudioContext | null = null;
let activeOscillators: OscillatorNode[] = [];

/** 在点击事件同步栈里提前解锁共享 AudioContext，避免 WKWebView 异步查谱后音频被挂起静音 */
function unlockMelodyAudio(): AudioContext | null {
  try {
    const AudioCtx =
      window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return null;
    if (!sharedAudioCtx || sharedAudioCtx.state === 'closed') {
      sharedAudioCtx = new AudioCtx();
    }
    if (sharedAudioCtx.state === 'suspended') {
      void sharedAudioCtx.resume().catch(() => undefined);
    }
    return sharedAudioCtx;
  } catch {
    return null;
  }
}

function stopActiveMelody() {
  for (const osc of activeOscillators) {
    try {
      osc.stop();
      osc.disconnect();
    } catch {
      /* already stopped */
    }
  }
  activeOscillators = [];
}

async function playBubbleMelody(notes: MelodyNote[]) {
  try {
    const ctx = unlockMelodyAudio();
    if (!ctx) return;
    if (ctx.state === 'suspended') {
      await ctx.resume().catch(() => undefined);
    }
    stopActiveMelody();
    let cursor = ctx.currentTime + 0.03;
    const beatSec = 0.28;
    for (const note of notes) {
      const dur = beatSec * Math.max(0.5, note.beats);
      if (note.freq > 0) {
        const gain = ctx.createGain();
        gain.gain.setValueAtTime(0.001, cursor);
        gain.gain.linearRampToValueAtTime(0.18, cursor + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.001, cursor + Math.max(0.14, dur - 0.02));
        gain.connect(ctx.destination);

        const osc = ctx.createOscillator();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(note.freq, cursor);
        osc.connect(gain);
        osc.start(cursor);
        osc.stop(cursor + dur);

        const sub = ctx.createOscillator();
        sub.type = 'sine';
        sub.frequency.setValueAtTime(note.freq, cursor);
        sub.connect(gain);
        sub.start(cursor);
        sub.stop(cursor + dur);

        activeOscillators.push(osc, sub);
      }
      cursor += dur;
    }
  } catch {
    /* 静默忽略 */
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('melody lookup timeout')), ms);
    promise.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        clearTimeout(timer);
        reject(e);
      },
    );
  });
}

export function CompanionAvatar({ companion, size = 56 }: { companion?: KidCompanion; size?: number }) {
  if (!companion || !companion.member.avatar) {
    return (
      <div
        className="flex shrink-0 items-center justify-center rounded-full text-2xl shadow-sm"
        style={{
          width: size,
          height: size,
          backgroundColor: companion ? `${companion.meta.color}22` : '#FEF3C7',
          boxShadow: companion ? `0 0 0 3px ${companion.meta.color}33` : undefined,
        }}
        aria-hidden
      >
        {companion?.meta.emoji || '🌈'}
      </div>
    );
  }
  return (
    <img
      src={companion.member.avatar}
      alt={companion.member.name}
      className="shrink-0 rounded-full bg-white object-cover shadow-sm"
      style={{ width: size, height: size, boxShadow: `0 0 0 3px ${companion.meta.color}33` }}
      draggable={false}
    />
  );
}

interface ChatBubbleProps {
  isKid: boolean;
  speakerName: string;
  content: string;
  imageUrl?: string;
  companion?: KidCompanion;
  fontSize: number;
  pending?: boolean;
  isError?: boolean;
  /** 读书角或音乐对唱屋：把引导语缩小淡化，把正文句/接唱句用大字高亮框突出 */
  highlightMode?: 'reading' | 'music';
  /** 音乐对唱屋传入孩子刚唱的前一句，帮助模型识别歌曲名与乐句 */
  songContext?: string;
  onReadAloud?: () => void;
  /** 记入跨模块日常泛化亮眼表现（仅孩子气泡显示） */
  onSaveMoment?: () => void;
  momentSaved?: boolean;
}

export function ChatBubble({
  isKid,
  speakerName,
  content,
  imageUrl,
  companion,
  fontSize,
  pending,
  isError,
  highlightMode,
  songContext,
  onReadAloud,
  onSaveMoment,
  momentSaved,
}: ChatBubbleProps) {
  const [zoomed, setZoomed] = useState(false);
  const [loadingMelody, setLoadingMelody] = useState(false);
  const [melodyJianpu, setMelodyJianpu] = useState<string | null>(null);
  const [melodyHint, setMelodyHint] = useState<string | null>(null);

  const handlePlaySongMelody = async (lyric: string, lead: string) => {
    if (loadingMelody) return;
    // 必须在点击手势同步栈内立即解锁 AudioContext
    unlockMelodyAudio();
    setMelodyHint(null);

    const known = matchKnownSongNotes(lyric);
    if (known) {
      setMelodyJianpu(notesToJianpuText(known));
      void playBubbleMelody(known);
      return;
    }

    const fullContext = [songContext, lead].filter(Boolean).join(' / ').trim();
    const cacheKey = `${fullContext}::${lyric.trim()}`;
    const cached = melodyCache.get(cacheKey);
    if (cached) {
      setMelodyJianpu(notesToJianpuText(cached));
      void playBubbleMelody(cached);
      return;
    }

    setLoadingMelody(true);
    try {
      const creds = await resolveCompanionCredentials();
      const raw = await withTimeout(
        llmChatComplete({
          ...creds,
          messages: [{ role: 'user', content: buildJianpuPrompt(lyric, fullContext) }],
        }),
        MELODY_TIMEOUT_MS,
      );
      const parsed = parseJianpuToNotes(raw);
      if (parsed.length > 0) {
        melodyCache.set(cacheKey, parsed);
        setMelodyJianpu(notesToJianpuText(parsed));
        void playBubbleMelody(parsed);
      } else {
        console.warn('[music] failed to parse jianpu response:', raw);
        setMelodyHint('没识别出这句简谱，点我再试一次');
      }
    } catch (error) {
      console.warn('[music] melody lookup failed:', error);
      setMelodyHint('配曲调失败，请检查模型配置后重试');
    } finally {
      setLoadingMelody(false);
    }
  };

  if (isKid) {
    return (
      <>
        <div className="flex items-end justify-end gap-1.5" data-testid="kid-bubble">
          {onSaveMoment && content.trim() && (
            <button
              type="button"
              onClick={onSaveMoment}
              title={momentSaved ? '已记入日常泛化亮点' : '记为日常泛化亮眼表现'}
              aria-label={momentSaved ? '已记入亮点' : '记入日常泛化亮点'}
              className={`mb-1 flex h-12 min-w-12 shrink-0 items-center justify-center gap-1 rounded-full px-3 text-xs font-bold transition ${
                momentSaved
                  ? 'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200'
                  : 'bg-white/80 text-slate-400 hover:bg-amber-50 hover:text-amber-600'
              }`}
            >
              <span aria-hidden>{momentSaved ? '✓' : '⭐'}</span>
              {momentSaved && <span>已记入</span>}
            </button>
          )}
          <div
            className="max-w-[78%] whitespace-pre-wrap break-words rounded-[28px] rounded-br-lg bg-amber-400 px-5 py-3 font-medium text-white shadow-sm"
            style={{ fontSize, lineHeight: 1.6 }}
          >
            {imageUrl && (
              <img
                src={resolveArtworkSrc(imageUrl)}
                alt="发送的图片"
                onClick={() => setZoomed(true)}
                className="mb-2 block max-h-60 w-auto cursor-zoom-in rounded-2xl bg-white/20 object-contain"
              />
            )}
            {content}
          </div>
        </div>
        {zoomed && imageUrl && (
          <div
            role="dialog"
            aria-modal="true"
            className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/70 p-6"
            onClick={() => setZoomed(false)}
          >
            <div
              className="flex max-h-[90vh] max-w-3xl flex-col items-end gap-3 rounded-3xl bg-white p-4 shadow-2xl"
              onClick={(e) => e.stopPropagation()}
            >
              <button
                type="button"
                onClick={() => setZoomed(false)}
                className="flex h-12 items-center rounded-2xl bg-slate-100 px-5 text-sm font-bold text-slate-600"
              >
                关闭
              </button>
              <img
                src={resolveArtworkSrc(imageUrl)}
                alt="发送的图片大图"
                className="max-h-[75vh] w-auto rounded-2xl object-contain"
              />
            </div>
          </div>
        )}
      </>
    );
  }
  const color = companion?.meta.color || '#F59E0B';
  return (
    <div className="flex items-end gap-3" data-testid="companion-bubble" data-speaker={speakerName}>
      <CompanionAvatar companion={companion} size={52} />
      <div className="flex min-w-0 max-w-[78%] flex-col gap-1">
        <span className="pl-2 text-sm font-semibold" style={{ color }}>{speakerName}</span>
        <div
          className={`rounded-[28px] rounded-bl-lg border-2 bg-white px-5 py-3 text-slate-700 shadow-sm ${isError ? 'border-rose-200 bg-rose-50' : ''}`}
          style={{ borderColor: isError ? undefined : `${color}40` }}
        >
          {pending && !content ? (
            <span className="inline-flex gap-1 py-2" aria-label="正在想">
              {[0, 1, 2].map((i) => (
                <span key={i} className="h-3 w-3 animate-bounce rounded-full" style={{ background: color, animationDelay: `${i * 150}ms` }} />
              ))}
            </span>
          ) : (() => {
            const parts = highlightMode && !isError ? splitReadingBubble(content) : null;
            if (!parts) return <Markdown content={content} fontSize={fontSize} />;
            const isMusic = highlightMode === 'music';
            return (
              <div className="space-y-2" data-testid="reading-highlight-bubble">
                {parts.lead && <div className="text-xs font-medium text-slate-400 sm:text-sm">{parts.lead}</div>}
                <div
                  className={`rounded-2xl border-2 px-4 py-3 ${
                    isMusic ? 'border-emerald-200 bg-emerald-50/90' : 'border-sky-200 bg-sky-50/90'
                  }`}
                >
                  <div className={`mb-1 flex items-center justify-between gap-2 text-[11px] font-extrabold ${isMusic ? 'text-emerald-600' : 'text-sky-600'}`}>
                    <span>{isMusic ? '🎵 我接下一句' : '📖 读这一句'}</span>
                    {isMusic && (
                      <button
                        type="button"
                        disabled={loadingMelody}
                        onClick={() => void handlePlaySongMelody(parts.readText, parts.lead)}
                        className="h-12 rounded-full bg-white px-3 text-xs font-extrabold text-emerald-700 shadow-sm hover:bg-emerald-100/60 disabled:opacity-60"
                      >
                        {loadingMelody ? '🎹 配曲调…' : '🎹 听曲调'}
                      </button>
                    )}
                  </div>
                  <div className="text-2xl font-extrabold leading-relaxed tracking-wider text-slate-900 sm:text-[26px]">
                    {parts.readText}
                  </div>
                  {isMusic && melodyJianpu && (
                    <div className="mt-1.5 font-mono text-xs font-semibold text-emerald-700/80">
                      🎼 {melodyJianpu}
                    </div>
                  )}
                  {isMusic && melodyHint && (
                    <div className="mt-1.5 text-xs font-semibold text-amber-600">{melodyHint}</div>
                  )}
                </div>
                {parts.tail && (
                  <div className={`text-xs font-bold sm:text-sm ${isMusic ? 'text-emerald-600' : 'text-sky-600'}`}>
                    🎤 {parts.tail}
                  </div>
                )}
              </div>
            );
          })()}
        </div>
      </div>
      {onReadAloud && content && !pending && !isError && (
        <button
          type="button"
          onClick={onReadAloud}
          aria-label="再读一遍"
          className="mb-1 flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-white text-xl shadow-sm"
        >
          🔊
        </button>
      )}
    </div>
  );
}
