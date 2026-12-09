/**
 * 阶段总结 / 月报长图 · 数据聚合模型
 *
 * 零 DOM / React 依赖，可直接被 node 单测加载。
 */
import {
  SCORE_LABEL,
  STABILITY_LABEL,
  targetStat,
  targetTrend,
  todayIso,
  type ExpressionSession,
  type ExpressionSubject,
  type Score,
  type StabilityStatus,
} from './kidExpression';
import { getExpressionTarget } from './expressionTargets';
import { getCognitionTarget } from './cognitionTargets';
import { getChainTarget } from './chainTargets';
import type { DeliveryCardTheme } from './deliveryCard';
import type { LearningMoment } from './learningMoments';

export type SummaryRange = '30d' | '90d' | 'all';

export const SUMMARY_RANGE_LABEL: Record<SummaryRange, string> = {
  '30d': '近 30 天月报',
  '90d': '近 90 天季报',
  all: '全部阶段总结',
};

export interface SummaryTargetRow {
  targetId: string;
  name: string;
  attempts: number;
  firstScore: Score | null;
  lastScore: Score | null;
  delta: number | null;
  trendLabel: string;
  status: StabilityStatus;
  statusLabel: string;
  climbedToTwo: boolean;
  subjects: ExpressionSubject[];
  historyScores: Array<{ score: Score | null; by: ExpressionSubject }>;
  latestStuck: string | null;
  latestDate: string;
}

export interface SummaryReportData {
  theme: DeliveryCardTheme;
  header: {
    student: string;
    moduleTitle: string;
    range: SummaryRange;
    rangeLabel: string;
    dateSpan: string;
    signature: string | null;
  };
  kpis: {
    totalSessions: number;
    teacherSessions: number;
    parentSessions: number;
    practicedTargets: number;
    stableCount: number;
    pendingCount: number;
    climbedToTwoCount: number;
  };
  highlights: string[];
  targetRows: SummaryTargetRow[];
  overflowTargetCount: number;
  nextStageFocus: {
    headline: string;
    items: string[];
  };
  footer: {
    brand: string;
    disclaimer: string;
  };
}

function byOrder(a: ExpressionSession, b: ExpressionSession): number {
  return a.date.localeCompare(b.date) || a.sessionNo - b.sessionNo || a.createdAt - b.createdAt;
}

function resolveTargetName(targetId: string, fallbackTopic?: string): string {
  return (
    getExpressionTarget(targetId)?.name ??
    getCognitionTarget(targetId)?.name ??
    getChainTarget(targetId)?.name ??
    fallbackTopic ??
    targetId
  );
}

export function filterSessionsByRange(
  sessions: ExpressionSession[],
  range: SummaryRange,
  now: Date = new Date(),
): ExpressionSession[] {
  const sorted = [...sessions].sort(byOrder);
  if (range === 'all') return sorted;
  const days = range === '30d' ? 30 : 90;
  const cutoff = todayIso(new Date(now.getTime() - days * 86400 * 1000));
  return sorted.filter((s) => s.date >= cutoff);
}

export function defaultSummaryRange(
  sessions: ExpressionSession[],
  now: Date = new Date(),
): SummaryRange {
  return filterSessionsByRange(sessions, '30d', now).length > 0 ? '30d' : 'all';
}

export function summaryImageFileName(
  student: string,
  moduleTitle: string,
  range: SummaryRange,
  lastDate?: string,
): string {
  const safe = (t: string) => t.replace(/[\\/:*?"<>|\s]/g, '').slice(0, 24) || '阶段总结';
  return `${safe(student)}_${safe(moduleTitle)}_${safe(SUMMARY_RANGE_LABEL[range])}_${lastDate ?? todayIso()}.png`;
}

export function buildSummaryReportData(
  sessions: ExpressionSession[],
  opts: {
    student: string;
    moduleTitle: string;
    accentTheme?: DeliveryCardTheme;
    range?: SummaryRange;
    teacherSignature?: string;
    showSignature?: boolean;
    moments?: LearningMoment[];
    now?: Date;
  },
): SummaryReportData {
  const student = opts.student.trim() || '小朋友';
  const studentSessions = sessions.filter((s) => s.student === student).sort(byOrder);
  const now = opts.now ?? new Date();
  const range = opts.range ?? defaultSummaryRange(studentSessions, now);
  const inRange = filterSessionsByRange(studentSessions, range, now);
  const theme: DeliveryCardTheme = opts.accentTheme ?? 'rose';

  const rawSig = opts.teacherSignature?.trim().slice(0, 24) || '';
  const showSig = opts.showSignature ?? Boolean(rawSig);
  const signature = showSig && rawSig ? rawSig : null;

  const firstDate = inRange[0]?.date;
  const lastDate = inRange[inRange.length - 1]?.date;
  const dateSpan =
    inRange.length === 0
      ? '本阶段暂无记录'
      : firstDate === lastDate
        ? firstDate
        : `${firstDate} — ${lastDate}`;

  // 全量按目标建索引（用于判断跨月稳态与历史起点）
  const fullByTarget = new Map<string, ExpressionSession[]>();
  for (const s of studentSessions) {
    const list = fullByTarget.get(s.targetId);
    if (list) list.push(s);
    else fullByTarget.set(s.targetId, [s]);
  }

  const rangeByTarget = new Map<string, ExpressionSession[]>();
  for (const s of inRange) {
    const list = rangeByTarget.get(s.targetId);
    if (list) list.push(s);
    else rangeByTarget.set(s.targetId, [s]);
  }

  const allRows: SummaryTargetRow[] = [];
  for (const [targetId, list] of rangeByTarget.entries()) {
    const sortedList = [...list].sort(byOrder);
    const fullList = fullByTarget.get(targetId) ?? sortedList;
    const stat = targetStat({ sessions: studentSessions }, student, targetId);
    const trend = targetTrend(sortedList);
    const firstScoredInHistory = fullList.find((s) => s.score !== null)?.score ?? null;
    const latestScoredInRange = [...sortedList].reverse().find((s) => s.score !== null)?.score ?? null;
    const lastSession = sortedList[sortedList.length - 1];
    const firstScore = trend?.first.score ?? null;
    const lastScore = latestScoredInRange ?? trend?.last.score ?? null;
    const baselineScore = firstScore ?? firstScoredInHistory;
    const climbedToTwo =
      baselineScore !== null && baselineScore < 2 && lastScore === 2;

    allRows.push({
      targetId,
      name: resolveTargetName(targetId, lastSession.topic),
      attempts: sortedList.length,
      firstScore: baselineScore,
      lastScore,
      delta: trend?.delta ?? null,
      trendLabel: trend?.label ?? '暂无打分',
      status: stat.status,
      statusLabel: STABILITY_LABEL[stat.status],
      climbedToTwo,
      subjects: [...new Set(sortedList.map((s) => s.by))],
      historyScores: sortedList.slice(-6).map((s) => ({ score: s.score, by: s.by })),
      latestStuck: lastSession.threeLines.stuck.trim() || null,
      latestDate: lastSession.date,
    });
  }

  allRows.sort((a, b) => b.latestDate.localeCompare(a.latestDate) || a.targetId.localeCompare(b.targetId));

  const teacherSessions = inRange.filter((s) => s.by !== '家长').length;
  const parentSessions = inRange.length - teacherSessions;
  const stableRows = allRows.filter((r) => r.status === 'stable');
  const pendingRows = allRows.filter((r) => r.status === 'pending');
  const climbedRows = allRows.filter((r) => r.climbedToTwo);

  // 关键突破（最多 3 条）
  const highlights: string[] = [];
  for (const r of climbedRows) {
    if (highlights.length >= 2) break;
    highlights.push(
      `${r.targetId} ${r.name}：从 ${r.firstScore} 分跃升至 2 分（${SCORE_LABEL[2]}）`,
    );
  }
  for (const r of stableRows) {
    if (highlights.length >= 3) break;
    if (climbedRows.some((c) => c.targetId === r.targetId)) continue;
    highlights.push(`${r.targetId} ${r.name}：连续两次独立 2 分，达到「已稳定」`);
  }
  if (highlights.length < 3) {
    const quoteSession = [...inRange].reverse().find((s) => s.highlight.trim());
    if (quoteSession) {
      highlights.push(`孩子闪光原话：「${quoteSession.highlight.trim()}」`);
    }
  }

  // 汇入跨模块日常泛化亮眼表现（最多补入 2 条，总数不超过 4 条）
  if (opts.moments && opts.moments.length > 0) {
    const cutoff =
      range === 'all'
        ? ''
        : todayIso(new Date(now.getTime() - (range === '30d' ? 30 : 90) * 86400 * 1000));
    const sourceLabel: Record<LearningMoment['source'], string> = {
      chat: '伙伴聊天',
      storybook: '绘本魔法屋',
      game: '合作小游戏',
      draw: '魔法画室',
    };
    const inWindow = opts.moments
      .filter((m) => m.student === student && (!cutoff || m.date >= cutoff))
      .slice(0, 2);
    for (const m of inWindow) {
      if (highlights.length >= 4) break;
      const src = sourceLabel[m.source] ?? '日常互动';
      const tag = m.targetId ? `${src}·${m.targetId}` : src;
      highlights.push(`日常泛化（${tag}）：「${m.quote}」`);
    }
  }

  // 下阶段带练重点（最多 3 条）
  const focusItems: string[] = [];
  for (const r of pendingRows) {
    if (focusItems.length >= 2) break;
    focusItems.push(
      `优先复核 ${r.targetId} ${r.name}：老师与家长各得 2 分，下节同主体再测 1 次即可确认已稳定。`,
    );
  }
  for (const r of allRows) {
    if (focusItems.length >= 3) break;
    if (r.status === 'stable' || r.status === 'pending') continue;
    const stuckNote = r.latestStuck ?? '按辅助褪除方向继续巩固当前目标';
    focusItems.push(`继续突破 ${r.targetId} ${r.name}：${stuckNote}`);
  }
  if (focusItems.length === 0) {
    focusItems.push(
      inRange.length === 0
        ? '当前时间范围内暂无记录，可切换「全部阶段总结」或先完成 1 节训练。'
        : '本阶段目标均已稳定，建议切换到客厅/户外等新场景做泛化验证，或推进下一台阶目标。',
    );
  }

  const MAX_ROWS = 12;
  return {
    theme,
    header: {
      student,
      moduleTitle: opts.moduleTitle,
      range,
      rangeLabel: SUMMARY_RANGE_LABEL[range],
      dateSpan,
      signature,
    },
    kpis: {
      totalSessions: inRange.length,
      teacherSessions,
      parentSessions,
      practicedTargets: allRows.length,
      stableCount: stableRows.length,
      pendingCount: pendingRows.length,
      climbedToTwoCount: climbedRows.length,
    },
    highlights,
    targetRows: allRows.slice(0, MAX_ROWS),
    overflowTargetCount: Math.max(0, allRows.length - MAX_ROWS),
    nextStageFocus: {
      headline: '下阶段带练重点',
      items: focusItems,
    },
    footer: {
      brand: 'Support Buddy · 阶段进步复盘',
      disclaimer: '本汇总用于家校阶段复盘与续费沟通参考，不替代专业医疗诊断。',
    },
  };
}
