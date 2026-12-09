/**
 * 轻量三层记忆桥（L1 课堂账本 → L2 结构化学习事实 → L3 家长可审计/开关控制的泛化提示）
 *
 * 借鉴 DeepTutor 的三层记忆与可审计 Memory Graph 思想，但坚持纯本地确定性派生（零向量库、零自动判分）：
 * - L1：说说小课堂 / 认知理解 / 生活小能手既有本地账本
 * - L2：按孩子派生最多 8 条带溯源的原子事实（待复核 / 当前主攻与卡点 / 刚稳固 + 家长手动条目）
 * - L3：家长中心可逐条开关、隐藏或补充，仅放行的条目注入伙伴聊天/语音/绘本
 *
 * 零 DOM / React 依赖，可直接被 node 单测加载。
 */
import { getChainTarget } from './chainTargets';
import { getCognitionTarget } from './cognitionTargets';
import { getExpressionTarget } from './expressionTargets';
import { loadBookFrom, sessionsOf, targetStat, type ExpressionBook, type ExpressionSession } from './kidExpression';

export type LearnerModuleId = 'expression' | 'cognition' | 'life';
export type LearnerFactKind = 'pending' | 'focus' | 'mastered' | 'custom';

export interface LearnerFact {
  id: string;
  kind: LearnerFactKind;
  label: string;
  detail?: string;
  /** 证据来源，例如「说说小课堂 · 第 6 课时 (2026-12-04)」 */
  sourceLabel: string;
  targetId?: string;
  targetName?: string;
  moduleId?: LearnerModuleId;
  /** 注入伙伴 prompt 的自然泛化线索 */
  promptCue: string;
  derived: boolean;
  enabled: boolean;
  latestStuck?: string;
}

export interface CustomLearnerFact {
  id: string;
  label: string;
  promptCue: string;
  updatedAt: number;
}

export interface LearnerMemoryPrefs {
  disabledIds: string[];
  hiddenIds: string[];
  customFacts: CustomLearnerFact[];
}

export interface ModuleBooksSnapshot {
  expression: ExpressionBook;
  cognition: ExpressionBook;
  life: ExpressionBook;
}

const PREFS_KEY_PREFIX = 'kidbuddy.learnerMemory.v1';
const BOOK_KEYS: Record<LearnerModuleId, { key: string; title: string }> = {
  expression: { key: 'kidbuddy.expression.book.v1', title: '说说小课堂' },
  cognition: { key: 'kidbuddy.cognition.book.v1', title: '认知理解' },
  life: { key: 'kidbuddy.life.book.v1', title: '生活小能手' },
};

const MAX_DERIVED_FACTS = 6;
const MAX_CUSTOM_FACTS = 8;

function cleanStudent(student: string): string {
  return (student || '').trim().slice(0, 16) || '小朋友';
}

export function learnerMemoryPrefsKey(student: string): string {
  return `${PREFS_KEY_PREFIX}:${cleanStudent(student)}`;
}

export function emptyLearnerMemoryPrefs(): LearnerMemoryPrefs {
  return { disabledIds: [], hiddenIds: [], customFacts: [] };
}

function normalizePrefs(raw: unknown): LearnerMemoryPrefs {
  if (!raw || typeof raw !== 'object') return emptyLearnerMemoryPrefs();
  const obj = raw as Partial<LearnerMemoryPrefs>;
  const strList = (v: unknown) =>
    Array.isArray(v) ? Array.from(new Set(v.filter((x): x is string => typeof x === 'string' && Boolean(x.trim())))) : [];
  const customFacts: CustomLearnerFact[] = Array.isArray(obj.customFacts)
    ? obj.customFacts
        .filter((f): f is CustomLearnerFact => Boolean(f && typeof f === 'object'))
        .map((f) => ({
          id: String(f.id || '').trim(),
          label: String(f.label || '').trim().slice(0, 48),
          promptCue: String(f.promptCue || f.label || '').trim().slice(0, 90),
          updatedAt: Number(f.updatedAt) || Date.now(),
        }))
        .filter((f) => f.id && f.label)
        .slice(0, MAX_CUSTOM_FACTS)
    : [];
  return {
    disabledIds: strList(obj.disabledIds),
    hiddenIds: strList(obj.hiddenIds),
    customFacts,
  };
}

export function loadLearnerMemoryPrefs(student: string): LearnerMemoryPrefs {
  try {
    if (typeof localStorage === 'undefined') return emptyLearnerMemoryPrefs();
    const raw = localStorage.getItem(learnerMemoryPrefsKey(student));
    return raw ? normalizePrefs(JSON.parse(raw)) : emptyLearnerMemoryPrefs();
  } catch {
    return emptyLearnerMemoryPrefs();
  }
}

export function saveLearnerMemoryPrefs(student: string, prefs: LearnerMemoryPrefs): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(learnerMemoryPrefsKey(student), JSON.stringify(normalizePrefs(prefs)));
  } catch {
    // ignore storage errors
  }
}

export function toggleLearnerFactEnabled(student: string, factId: string, enabled: boolean): LearnerMemoryPrefs {
  const prefs = loadLearnerMemoryPrefs(student);
  const nextDisabled = enabled
    ? prefs.disabledIds.filter((id) => id !== factId)
    : Array.from(new Set([...prefs.disabledIds, factId]));
  const next = { ...prefs, disabledIds: nextDisabled };
  saveLearnerMemoryPrefs(student, next);
  return next;
}

export function hideLearnerFact(student: string, factId: string): LearnerMemoryPrefs {
  const prefs = loadLearnerMemoryPrefs(student);
  const next = {
    ...prefs,
    hiddenIds: Array.from(new Set([...prefs.hiddenIds, factId])),
    disabledIds: prefs.disabledIds.filter((id) => id !== factId),
  };
  saveLearnerMemoryPrefs(student, next);
  return next;
}

export function restoreHiddenLearnerFacts(student: string): LearnerMemoryPrefs {
  const prefs = loadLearnerMemoryPrefs(student);
  const next = { ...prefs, hiddenIds: [] };
  saveLearnerMemoryPrefs(student, next);
  return next;
}

export function addCustomLearnerFact(
  student: string,
  label: string,
  promptCue?: string,
): LearnerMemoryPrefs {
  const cleanLabel = label.trim().slice(0, 48);
  if (!cleanLabel) return loadLearnerMemoryPrefs(student);
  const prefs = loadLearnerMemoryPrefs(student);
  const item: CustomLearnerFact = {
    id: `custom:${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    label: cleanLabel,
    promptCue: (promptCue?.trim() || cleanLabel).slice(0, 90),
    updatedAt: Date.now(),
  };
  const next: LearnerMemoryPrefs = {
    ...prefs,
    customFacts: [item, ...prefs.customFacts].slice(0, MAX_CUSTOM_FACTS),
  };
  saveLearnerMemoryPrefs(student, next);
  return next;
}

export function removeCustomLearnerFact(student: string, factId: string): LearnerMemoryPrefs {
  const prefs = loadLearnerMemoryPrefs(student);
  const next: LearnerMemoryPrefs = {
    ...prefs,
    disabledIds: prefs.disabledIds.filter((id) => id !== factId),
    customFacts: prefs.customFacts.filter((f) => f.id !== factId),
  };
  saveLearnerMemoryPrefs(student, next);
  return next;
}

function resolveTargetName(moduleId: LearnerModuleId, targetId: string, fallbackTopic?: string): string {
  if (moduleId === 'expression') return getExpressionTarget(targetId)?.name ?? fallbackTopic ?? targetId;
  if (moduleId === 'cognition') return getCognitionTarget(targetId)?.name ?? fallbackTopic ?? targetId;
  return getChainTarget(targetId)?.name ?? fallbackTopic ?? targetId;
}

function formatSource(moduleId: LearnerModuleId, session: ExpressionSession): string {
  return `${BOOK_KEYS[moduleId].title} · 第 ${session.sessionNo} 课时 (${session.date})`;
}

function isLifeStable(sessions: ExpressionSession[]): boolean {
  const last = sessions[sessions.length - 1];
  return Boolean(last && last.score === 2);
}

function loadDefaultBooks(): ModuleBooksSnapshot {
  return {
    expression: loadBookFrom(BOOK_KEYS.expression.key),
    cognition: loadBookFrom(BOOK_KEYS.cognition.key),
    life: loadBookFrom(BOOK_KEYS.life.key),
  };
}

/**
 * 从三本课堂账本 + 家长偏好派生当前孩子的 L2 学习事实（按优先级排序：自定义 → 待复核 → 主攻与卡点 → 刚稳固）。
 */
export function deriveLearnerFacts(
  student: string,
  options?: { books?: Partial<ModuleBooksSnapshot>; prefs?: LearnerMemoryPrefs },
): LearnerFact[] {
  const who = cleanStudent(student);
  const defaults = options?.books ? undefined : loadDefaultBooks();
  const books: ModuleBooksSnapshot = {
    expression: options?.books?.expression ?? defaults?.expression ?? { sessions: [] },
    cognition: options?.books?.cognition ?? defaults?.cognition ?? { sessions: [] },
    life: options?.books?.life ?? defaults?.life ?? { sessions: [] },
  };
  const prefs = options?.prefs ?? loadLearnerMemoryPrefs(who);
  const disabled = new Set(prefs.disabledIds);
  const hidden = new Set(prefs.hiddenIds);

  const pendingFacts: LearnerFact[] = [];
  const focusFacts: LearnerFact[] = [];
  const masteredFacts: LearnerFact[] = [];

  for (const moduleId of ['expression', 'cognition', 'life'] as const) {
    const book = books[moduleId];
    const mine = sessionsOf(book, who);
    if (mine.length === 0) continue;

    // 按 targetId 分组，记录最后一次练习时间顺序
    const byTarget = new Map<string, ExpressionSession[]>();
    for (const s of mine) {
      const list = byTarget.get(s.targetId);
      if (list) list.push(s);
      else byTarget.set(s.targetId, [s]);
    }

    const targetsLatestFirst = Array.from(byTarget.entries()).sort(([, a], [, b]) => {
      const la = a[a.length - 1];
      const lb = b[b.length - 1];
      return lb.date.localeCompare(la.date) || lb.sessionNo - la.sessionNo || lb.createdAt - la.createdAt;
    });

    let pickedFocus = false;
    let pickedMastered = false;

    for (const [targetId, list] of targetsLatestFirst) {
      const last = list[list.length - 1];
      const name = resolveTargetName(moduleId, targetId, last.topic);
      const stuck = last.threeLines?.stuck?.trim() || '';
      const status = moduleId === 'life' ? (isLifeStable(list) ? 'stable' : 'practicing') : targetStat(book, who, targetId).status;

      if (status === 'pending') {
        const id = `derived:${moduleId}:pending:${targetId}`;
        if (!hidden.has(id)) {
          pendingFacts.push({
            id,
            kind: 'pending',
            label: `待复核：${targetId} ${name}`,
            detail: '老师与家长各拿过 2 分，可在日常场景自然巩固一次',
            sourceLabel: formatSource(moduleId, last),
            targetId,
            targetName: name,
            moduleId,
            promptCue: `最近「${name}」快要稳固了，聊天时可顺势营造一次自然使用机会，但绝不要像上课一样考他。`,
            derived: true,
            enabled: !disabled.has(id),
            latestStuck: stuck || undefined,
          });
        }
      } else if (status === 'stable') {
        if (!pickedMastered) {
          const id = `derived:${moduleId}:mastered:${targetId}`;
          if (!hidden.has(id)) {
            masteredFacts.push({
              id,
              kind: 'mastered',
              label: `刚稳固：${targetId} ${name}`,
              detail: last.highlight?.trim() ? `亮眼表现：「${last.highlight.trim()}」` : undefined,
              sourceLabel: formatSource(moduleId, last),
              targetId,
              targetName: name,
              moduleId,
              promptCue: `刚掌握「${name}」，聊到相关话题时可以顺口具体夸夸他，帮他在生活里多用起来。`,
              derived: true,
              enabled: !disabled.has(id),
            });
            pickedMastered = true;
          }
        }
      } else if (!pickedFocus) {
        const id = `derived:${moduleId}:focus:${targetId}`;
        if (!hidden.has(id)) {
          focusFacts.push({
            id,
            kind: 'focus',
            label: `当前主攻：${targetId} ${name}`,
            detail: stuck ? `上次卡点：${stuck}` : undefined,
            sourceLabel: formatSource(moduleId, last),
            targetId,
            targetName: name,
            moduleId,
            promptCue: stuck
              ? `最近在练「${name}」（易卡在：${stuck}），聊天时用简短自然的话顺势示范，不批评也不像上课那样考问。`
              : `最近在练「${name}」，聊到相关主题时自然示范这种说法或思路，不生硬考问。`,
            derived: true,
            enabled: !disabled.has(id),
            latestStuck: stuck || undefined,
          });
          pickedFocus = true;
        }
      }
    }
  }

  const derived = [...pendingFacts, ...focusFacts, ...masteredFacts].slice(0, MAX_DERIVED_FACTS);
  const custom: LearnerFact[] = prefs.customFacts.map((f) => ({
    id: f.id,
    kind: 'custom',
    label: f.label,
    sourceLabel: '家长手动添加',
    promptCue: f.promptCue,
    derived: false,
    enabled: !disabled.has(f.id),
  }));

  return [...custom, ...derived];
}

/** 供伙伴聊天/实时语音调用：只取家长放行的前 N 条泛化线索 */
export function getEnabledPromptCues(
  student: string,
  maxCount = 3,
  options?: { books?: Partial<ModuleBooksSnapshot>; prefs?: LearnerMemoryPrefs },
): string[] {
  return deriveLearnerFacts(student, options)
    .filter((f) => f.enabled && f.promptCue.trim())
    .slice(0, Math.max(0, maxCount))
    .map((f) => f.promptCue.trim());
}

/** 取当前最值得用于泛化绘本/定制题的焦点事实（优先主攻/待复核，其次自定义） */
export function getPrimaryFocusFact(
  student: string,
  options?: { books?: Partial<ModuleBooksSnapshot>; prefs?: LearnerMemoryPrefs },
): LearnerFact | null {
  const facts = deriveLearnerFacts(student, options).filter((f) => f.enabled);
  return (
    facts.find((f) => f.kind === 'focus') ??
    facts.find((f) => f.kind === 'pending') ??
    facts.find((f) => f.kind === 'mastered') ??
    facts[0] ??
    null
  );
}
