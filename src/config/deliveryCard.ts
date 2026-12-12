/**
 * 微信课后交付长图 · 数据模型与家庭实操映射
 *
 * 零 DOM / React 依赖（除受保护的 localStorage 读取），可直接被 node 单测加载。
 */
import {
  SCORE_LABEL,
  STABILITY_LABEL,
  composeThreeLines,
  pickHighlight,
  scoredRounds,
  targetStat,
  targetTrend,
  type ExpressionSession,
  type ExpressionSubject,
  type Score,
  type StabilityStatus,
} from './kidExpression';
import {
  getExpressionTarget,
  materialLine,
  settingMeta,
  usedMaterialsForRounds,
  type ExpressionTarget,
} from './expressionTargets';
import { getCognitionTarget } from './cognitionTargets';
import { getChainTarget, needsLine } from './chainTargets';
import { CHAIN_MODE_META, type ChainTarget } from './chainTraining';
import {
  composeChainThreeLines,
  promptShort as chainPromptShort,
  sessionChainStats,
} from './chainRecord';
import { computeDttStats } from './dtt';

export type DeliveryCardTheme = 'rose' | 'indigo' | 'sky';

export interface DeliveryCardOptions {
  teacherSignature?: string;
  showSignature?: boolean;
  history?: ExpressionSession[];
  accentTheme?: DeliveryCardTheme;
  moduleTitle?: string;
}

export interface DeliveryHistoryDot {
  sessionNo: number;
  date: string;
  score: Score | null;
  by: ExpressionSubject;
}

export type DeliveryDttTrialStatus =
  | 'independent'
  | 'verbal'
  | 'model'
  | 'physical'
  | 'failed'
  | 'skipped'
  | 'pending';

export interface DeliveryDttTrial {
  ask: string;
  results: Array<{ status: DeliveryDttTrialStatus; label: string }>;
}

export type DeliveryVisual =
  | {
      kind: 'dtt';
      total: number;
      skipped: number;
      independent: number;
      verbal: number;
      model: number;
      physical: number;
      failed: number;
      maxStreak: number;
      independentRate: number;
      trials: DeliveryDttTrial[];
    }
  | {
      kind: 'chain';
      modeLabel: string;
      runCount: number;
      independentSteps: number;
      totalSteps: number;
      skippedSteps: number;
      frontierOrder: number | null;
      frontierName: string | null;
      steps: Array<{
        order: number;
        name: string;
        status: 'help' | 'independent' | 'prompted' | 'failed' | 'skipped';
        promptShort: string;
      }>;
    };

export interface DeliveryCardData {
  theme: DeliveryCardTheme;
  header: {
    student: string;
    date: string;
    sessionNo: number;
    topic: string;
    targetId: string;
    targetName: string;
    moduleTitle: string;
    settingLabel: string | null;
    by: ExpressionSubject;
    signature: string | null;
  };
  scoreCard: {
    score: Score | null;
    scoreLabel: string;
    independentPct: number | null;
    stabilityStatus: StabilityStatus;
    stabilityLabel: string;
    trendLabel: string | null;
    historyDots: DeliveryHistoryDot[];
  };
  materialsLine: string | null;
  visual: DeliveryVisual;
  threeLines: { did: string; achieved: string; stuck: string };
  quotes: string[];
  homeAction: {
    title: string;
    stepTip: string;
    avoidTip: string;
    highlight: string | null;
  };
  footer: {
    brand: string;
    disclaimer: string;
  };
}

const SIGNATURE_KEY = 'kidbuddy.delivery.signature';
const MAX_SIGNATURE_LEN = 24;

export function loadTeacherSignature(): string {
  try {
    if (typeof localStorage === 'undefined') return '';
    return (localStorage.getItem(SIGNATURE_KEY) || '').trim().slice(0, MAX_SIGNATURE_LEN);
  } catch {
    return '';
  }
}

export function saveTeacherSignature(sig: string): void {
  try {
    if (typeof localStorage === 'undefined') return;
    const cleaned = sig.trim().slice(0, MAX_SIGNATURE_LEN);
    if (cleaned) localStorage.setItem(SIGNATURE_KEY, cleaned);
    else localStorage.removeItem(SIGNATURE_KEY);
  } catch {
    // ignore storage errors
  }
}

export function deliveryImageFileName(
  session: Pick<ExpressionSession, 'student' | 'date' | 'sessionNo' | 'topic'>,
): string {
  const safe = (t: string) => t.replace(/[\\/:*?"<>|\s]/g, '').slice(0, 24) || '课堂记录';
  return `${safe(session.student)}_${session.date}_第${session.sessionNo}课时_${safe(session.topic)}_交付卡.png`;
}

function resolveTarget(targetId: string): {
  dttTarget?: ExpressionTarget;
  chainTarget?: ChainTarget;
} {
  const exp = getExpressionTarget(targetId);
  if (exp) return { dttTarget: exp };
  const cog = getCognitionTarget(targetId);
  if (cog) return { dttTarget: cog };
  const chain = getChainTarget(targetId);
  if (chain) return { chainTarget: chain };
  return {};
}

function defaultTheme(
  session: ExpressionSession,
  dttTarget?: ExpressionTarget,
  chainTarget?: ChainTarget,
): DeliveryCardTheme {
  if (session.runs?.length || chainTarget) return 'sky';
  if (dttTarget?.domain === '认知理解' || getCognitionTarget(session.targetId)) return 'indigo';
  return 'rose';
}

function defaultModuleTitle(theme: DeliveryCardTheme): string {
  if (theme === 'sky') return '生活小能手';
  if (theme === 'indigo') return '认知理解';
  return '说说小课堂';
}

function mergeHistory(session: ExpressionSession, history?: ExpressionSession[]): ExpressionSession[] {
  const map = new Map<string, ExpressionSession>();
  for (const item of history ?? []) {
    if (item.student === session.student && item.targetId === session.targetId) {
      map.set(item.id, item);
    }
  }
  map.set(session.id, session);
  return [...map.values()].sort(
    (a, b) => a.date.localeCompare(b.date) || a.sessionNo - b.sessionNo || a.createdAt - b.createdAt,
  );
}

function roundTrialResult(round: ExpressionSession['rounds'][number]): {
  status: DeliveryDttTrialStatus;
  label: string;
} {
  if (round.skipped) return { status: 'skipped', label: '跳过' };
  if (round.outcome === 'correct') {
    if (round.promptLevel === 'independent') return { status: 'independent', label: '独立' };
    if (round.promptLevel === 'verbal') return { status: 'verbal', label: '口头' };
    if (round.promptLevel === 'model') return { status: 'model', label: '示范' };
    if (round.promptLevel === 'physical') return { status: 'physical', label: '手把手' };
    return { status: 'verbal', label: '提示' };
  }
  if (round.outcome === 'incorrect' || round.outcome === 'no_response') {
    return { status: 'failed', label: '错/未答' };
  }
  if (round.achievement === 'independent') return { status: 'independent', label: '独立' };
  if (round.achievement === 'prompted') return { status: 'verbal', label: '口头' };
  if (round.achievement === 'failed') return { status: 'failed', label: '错/未答' };
  return { status: 'pending', label: '未判' };
}

function buildDttTrials(rounds: ExpressionSession['rounds']): DeliveryDttTrial[] {
  const map = new Map<string, DeliveryDttTrial>();
  for (const r of rounds) {
    const ask = r.ask.trim();
    if (!ask) continue;
    const res = roundTrialResult(r);
    const existing = map.get(ask);
    if (existing) existing.results.push(res);
    else map.set(ask, { ask, results: [res] });
  }
  return [...map.values()];
}

function buildDttVisual(session: ExpressionSession): Extract<DeliveryVisual, { kind: 'dtt' }> {
  const countedRounds = session.rounds.filter((r) => !r.skipped);
  const skipped = session.rounds.length - countedRounds.length;
  const judged = scoredRounds(session.rounds);
  const hasDtt = countedRounds.some((r) => Boolean(r.outcome));
  const trials = buildDttTrials(session.rounds);

  if (hasDtt) {
    const stats = computeDttStats(
      judged.map((r) => ({ outcome: r.outcome ?? null, promptLevel: r.promptLevel ?? null })),
    );
    return {
      kind: 'dtt',
      total: stats.total,
      skipped,
      independent: stats.independentCorrect,
      verbal: stats.correctByPrompt.verbal,
      model: stats.correctByPrompt.model,
      physical: stats.correctByPrompt.physical,
      failed: stats.incorrect + stats.noResponse,
      maxStreak: stats.maxIndependentStreak,
      independentRate: stats.independentRate,
      trials,
    };
  }

  let independent = 0;
  let verbal = 0;
  let failed = 0;
  let run = 0;
  let maxStreak = 0;
  for (const r of judged) {
    if (r.achievement === 'independent') {
      independent += 1;
      run += 1;
      maxStreak = Math.max(maxStreak, run);
    } else if (r.achievement === 'prompted') {
      verbal += 1;
      run = 0;
    } else {
      failed += 1;
      run = 0;
    }
  }
  const total = judged.length;
  return {
    kind: 'dtt',
    total,
    skipped,
    independent,
    verbal,
    model: 0,
    physical: 0,
    failed,
    maxStreak,
    independentRate: total === 0 ? 0 : independent / total,
    trials,
  };
}

function buildChainVisual(
  session: ExpressionSession,
  chainTarget: ChainTarget,
): Extract<DeliveryVisual, { kind: 'chain' }> {
  const runs = session.runs ?? [];
  const stats = sessionChainStats(chainTarget, runs);
  const lastStat = stats.last;
  const lastRun = runs[runs.length - 1];

  const steps = chainTarget.steps.map((step) => {
    if (!lastStat || !lastRun) {
      return { order: step.order, name: step.name, status: 'help' as const, promptShort: '未记' };
    }
    if (lastStat.plan.helpSteps.includes(step.order)) {
      return { order: step.order, name: step.name, status: 'help' as const, promptShort: '代做' };
    }
    const rec = lastRun.steps.find((r) => r.order === step.order);
    if (rec?.skipped) {
      return { order: step.order, name: step.name, status: 'skipped' as const, promptShort: '跳过' };
    }
    if (!rec || !rec.done) {
      return { order: step.order, name: step.name, status: 'failed' as const, promptShort: '未做到' };
    }
    if (rec.promptLevel === 'independent') {
      return { order: step.order, name: step.name, status: 'independent' as const, promptShort: '独立' };
    }
    return {
      order: step.order,
      name: step.name,
      status: 'prompted' as const,
      promptShort: chainPromptShort(rec.promptLevel),
    };
  });

  return {
    kind: 'chain',
    modeLabel: lastStat ? CHAIN_MODE_META[lastStat.mode].label : CHAIN_MODE_META[chainTarget.defaultMode].label,
    runCount: runs.length,
    independentSteps: lastStat?.stats.independent ?? 0,
    totalSteps: lastStat?.stats.total ?? 0,
    skippedSteps: lastStat?.stats.skipped ?? 0,
    frontierOrder: stats.frontier,
    frontierName: stats.frontierName,
    steps,
  };
}

function buildHomeAction(
  session: ExpressionSession,
  visual: DeliveryVisual,
  dttTarget?: ExpressionTarget,
  chainTarget?: ChainTarget,
): DeliveryCardData['homeAction'] {
  const customNext = session.nextStep.trim();
  const rawHighlight = session.highlight.trim() || (visual.kind === 'dtt' ? pickHighlight(session.rounds) : '');
  const highlight = rawHighlight || null;

  if (visual.kind === 'chain' && chainTarget) {
    const frontierTip =
      visual.frontierOrder !== null && visual.frontierName
        ? `重点守住第 ${visual.frontierOrder} 步「${visual.frontierName}」，前面步由大人代做；同一重点步连续 3 遍独立后再往前扩 1 步。`
        : '本条链末遍已全程独立完成，可以换到家里真实日常时段自然触发练泛化。';
    const parts = [customNext, frontierTip, chainTarget.familyGuide.how].filter(Boolean);
    return {
      title: '今晚回家只练这 1 步',
      stepTip: parts.join(' '),
      avoidTip: chainTarget.familyGuide.avoid,
      highlight,
    };
  }

  if (dttTarget) {
    const canFade = visual.kind === 'dtt' && (visual.maxStreak >= 3 || session.score === 2);
    const guideTip = canFade
      ? `本节独立表现稳，今晚可用「${dttTarget.familyGuide.start}」尝试退一级辅助，或换到客厅/户外新场景练 4 试次。`
      : `${dttTarget.familyGuide.start}（说完等 3 秒再辅助；做不到时：${dttTarget.familyGuide.fallback}）`;
    return {
      title: '今晚回家只练这 1 步',
      stepTip: customNext ? `${customNext}。${guideTip}` : guideTip,
      avoidTip: dttTarget.familyGuide.avoid,
      highlight,
    };
  }

  return {
    title: '今晚回家只练这 1 步',
    stepTip: customNext || '保持同一教具与 3 秒等待窗，每天短练 4–5 分钟即可。',
    avoidTip: '避免在孩子犹豫时连续催问或直接代为作答，先给足 3 秒反应时间。',
    highlight,
  };
}

export function buildDeliveryCardData(
  session: ExpressionSession,
  opts: DeliveryCardOptions = {},
): DeliveryCardData {
  const { dttTarget, chainTarget } = resolveTarget(session.targetId);
  const theme = opts.accentTheme ?? defaultTheme(session, dttTarget, chainTarget);
  const moduleTitle = opts.moduleTitle ?? defaultModuleTitle(theme);
  const targetName = dttTarget?.name ?? chainTarget?.name ?? session.topic;

  const settingLabel = session.setting
    ? `${settingMeta(session.setting).emoji} ${settingMeta(session.setting).label}`
    : null;

  const rawSig = opts.teacherSignature?.trim().slice(0, MAX_SIGNATURE_LEN) || '';
  const showSig = opts.showSignature ?? Boolean(rawSig);
  const signature = showSig && rawSig ? rawSig : null;

  const merged = mergeHistory(session, opts.history);
  const stat = targetStat({ sessions: merged }, session.student, session.targetId);
  const trend = targetTrend(merged);
  const historyDots: DeliveryHistoryDot[] = merged.slice(-8).map((s) => ({
    sessionNo: s.sessionNo,
    date: s.date,
    score: s.score,
    by: s.by,
  }));

  const visual: DeliveryVisual =
    session.runs?.length && chainTarget
      ? buildChainVisual(session, chainTarget)
      : buildDttVisual(session);

  const independentPct =
    visual.kind === 'dtt'
      ? visual.total > 0
        ? Math.round(visual.independentRate * 100)
        : null
      : visual.totalSteps > 0
        ? Math.round((visual.independentSteps / visual.totalSteps) * 100)
        : null;

  const usedMaterials = dttTarget ? usedMaterialsForRounds(dttTarget, session.rounds) : [];
  const materialsLine = dttTarget
    ? usedMaterials.length > 0
      ? materialLine(usedMaterials, session.materials ?? {})
      : null
    : chainTarget
      ? needsLine(chainTarget)
      : null;

  // 三行记录兜底：如果保存时某行留空，由纯函数补全
  let threeLines = {
    did: session.threeLines.did.trim(),
    achieved: session.threeLines.achieved.trim(),
    stuck: session.threeLines.stuck.trim(),
  };
  if (!threeLines.did || !threeLines.achieved || !threeLines.stuck) {
    const fallback =
      session.runs?.length && chainTarget
        ? composeChainThreeLines(chainTarget, session.runs)
        : dttTarget
          ? composeThreeLines(session, dttTarget)
          : { did: `${session.targetId} ${session.topic}`, achieved: '已完成本节带练。', stuck: '暂无卡点记录。' };
    threeLines = {
      did: threeLines.did || fallback.did,
      achieved: threeLines.achieved || fallback.achieved,
      stuck: threeLines.stuck || fallback.stuck,
    };
  }

  const quotes = session.rounds
    .filter((r) => !r.skipped && r.answer.trim())
    .map((r) => r.answer.trim())
    .slice(0, 3);

  const scoreLabel = session.score === null ? '本课未打分' : `${session.score} 分 · ${SCORE_LABEL[session.score]}`;

  return {
    theme,
    header: {
      student: session.student,
      date: session.date,
      sessionNo: session.sessionNo,
      topic: session.topic,
      targetId: session.targetId,
      targetName,
      moduleTitle,
      settingLabel,
      by: session.by,
      signature,
    },
    scoreCard: {
      score: session.score,
      scoreLabel,
      independentPct,
      stabilityStatus: stat.status,
      stabilityLabel: STABILITY_LABEL[stat.status],
      trendLabel: trend?.label ?? null,
      historyDots,
    },
    materialsLine: materialsLine || null,
    visual,
    threeLines,
    quotes,
    homeAction: buildHomeAction(session, visual, dttTarget, chainTarget),
    footer: {
      brand: 'Support Buddy · 结构化带练记录',
      disclaimer: '本卡仅作教育训练过程记录与家校沟通参考，不替代专业医疗诊断。',
    },
  };
}
