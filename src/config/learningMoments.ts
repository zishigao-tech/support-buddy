/**
 * 跨模块日常泛化亮眼表现（LearningMoment）
 *
 * 借鉴 DeepTutor 的跨表面统一事件流，但用极简本机列表实现：
 * 聊天、绘本、小游戏、魔法画室里的自然泛化瞬间可一键记录，
 * 自动汇入 summaryReport.ts 的月报/季报亮点区。
 *
 * 零 DOM / React 依赖，可直接被 node 单测加载。
 */

export type MomentSource = 'chat' | 'storybook' | 'game' | 'draw';

export const MOMENT_SOURCE_LABEL: Record<MomentSource, string> = {
  chat: '伙伴聊天',
  storybook: '绘本魔法屋',
  game: '合作小游戏',
  draw: '魔法画室',
};

export interface LearningMoment {
  id: string;
  student: string;
  /** YYYY-MM-DD */
  date: string;
  createdAt: number;
  source: MomentSource;
  sourceTitle?: string;
  quote: string;
  targetId?: string;
}

const MOMENTS_KEY = 'kidbuddy.learningMoments.v1';
const MAX_MOMENTS = 200;
const VALID_SOURCES = new Set<MomentSource>(['chat', 'storybook', 'game', 'draw']);

function formatDateIso(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function normalizeLearningMoments(raw: unknown): LearningMoment[] {
  if (!Array.isArray(raw)) return [];
  const out: LearningMoment[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const m = item as Partial<LearningMoment>;
    const id = String(m.id || '').trim();
    const student = String(m.student || '').trim().slice(0, 16);
    const quote = String(m.quote || '').trim().slice(0, 120);
    const source = VALID_SOURCES.has(m.source as MomentSource) ? (m.source as MomentSource) : 'chat';
    if (!id || !student || !quote) continue;
    const createdAt = Number(m.createdAt) || Date.now();
    const date = typeof m.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(m.date) ? m.date : formatDateIso(new Date(createdAt));
    out.push({
      id,
      student,
      date,
      createdAt,
      source,
      ...(typeof m.sourceTitle === 'string' && m.sourceTitle.trim() ? { sourceTitle: m.sourceTitle.trim().slice(0, 32) } : {}),
      quote,
      ...(typeof m.targetId === 'string' && m.targetId.trim() ? { targetId: m.targetId.trim().slice(0, 16) } : {}),
    });
  }
  return out.sort((a, b) => b.createdAt - a.createdAt).slice(0, MAX_MOMENTS);
}

export function loadLearningMoments(): LearningMoment[] {
  try {
    if (typeof localStorage === 'undefined') return [];
    const raw = localStorage.getItem(MOMENTS_KEY);
    return raw ? normalizeLearningMoments(JSON.parse(raw)) : [];
  } catch {
    return [];
  }
}

export function saveLearningMoments(list: LearningMoment[]): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(MOMENTS_KEY, JSON.stringify(normalizeLearningMoments(list)));
  } catch {
    // ignore storage quota errors
  }
}

export function addLearningMoment(input: {
  student: string;
  source: MomentSource;
  quote: string;
  sourceTitle?: string;
  targetId?: string;
  now?: Date;
}): LearningMoment | null {
  const quote = input.quote.trim().slice(0, 120);
  if (!quote) return null;
  const student = input.student.trim().slice(0, 16) || '小朋友';
  const now = input.now ?? new Date();
  const list = loadLearningMoments();
  // 去重：同一孩子、同来源、同内容 24 小时内不重复写入
  const dup = list.find(
    (m) => m.student === student && m.source === input.source && m.quote === quote && Math.abs(now.getTime() - m.createdAt) < 86400_000,
  );
  if (dup) return dup;
  const entry: LearningMoment = {
    id: `moment-${now.getTime()}-${Math.random().toString(36).slice(2, 6)}`,
    student,
    date: formatDateIso(now),
    createdAt: now.getTime(),
    source: input.source,
    ...(input.sourceTitle?.trim() ? { sourceTitle: input.sourceTitle.trim().slice(0, 32) } : {}),
    quote,
    ...(input.targetId?.trim() ? { targetId: input.targetId.trim().slice(0, 16) } : {}),
  };
  saveLearningMoments([entry, ...list]);
  return entry;
}

export function removeLearningMoment(id: string): LearningMoment[] {
  const next = loadLearningMoments().filter((m) => m.id !== id);
  saveLearningMoments(next);
  return next;
}

export function momentsForStudentInRange(
  moments: LearningMoment[],
  student: string,
  range: '30d' | '90d' | 'all',
  now: Date = new Date(),
): LearningMoment[] {
  const who = student.trim() || '小朋友';
  const mine = moments.filter((m) => m.student === who);
  if (range === 'all') return mine;
  const days = range === '30d' ? 30 : 90;
  const cutoff = formatDateIso(new Date(now.getTime() - days * 86400 * 1000));
  return mine.filter((m) => m.date >= cutoff);
}

export function formatMomentHighlight(m: LearningMoment): string {
  const src = MOMENT_SOURCE_LABEL[m.source] ?? '日常互动';
  const prefix = m.targetId ? `日常泛化（${src}·${m.targetId}）` : `日常泛化（${src}）`;
  return `${prefix}：「${m.quote}」`;
}
