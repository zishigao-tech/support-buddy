/**
 * 兴趣 + 卡点驱动的自适应题卡与 Living Book 泛化绘本规划器
 *
 * 借鉴 DeepTutor 的 Learner Profile <-> Quiz / Living Book 闭环，但坚守 KidBuddy 原则：
 * - 不替代人工判定，只生成贴合孩子强强化物（兴趣）与近期卡点的练习草稿和绘本线索
 * - 无网络或模型输出异常时，有纯确定性的本地模板兜底
 *
 * 零 DOM / React 依赖，可直接被 node 单测加载。
 */

export interface GeneratedTaskDraft {
  ask: string;
  hint: string;
  checks: string[];
}

export interface InterestTasksPromptInput {
  targetId: string;
  targetName: string;
  targetGoal: string;
  interests: string[];
  latestStuck?: string;
  sceneLabel: string;
  count?: number;
}

export interface LivingBookSuggestion {
  heroName: string;
  idea: string;
  goalHint: string;
  badgeLabel: string;
  targetId?: string;
}

export function buildInterestTasksPrompt(input: InterestTasksPromptInput): { system: string; user: string } {
  const count = Math.max(1, Math.min(5, input.count ?? 3));
  const interestsText = input.interests.length > 0 ? input.interests.join('、') : '小动物、积木、水果';
  const stuckLine = input.latestStuck?.trim()
    ? `上次课堂卡点：${input.latestStuck.trim()}（请刻意降低该卡点阻力或拆分引导）`
    : '暂无明确卡点，按目标由浅入深设计即可。';

  return {
    system: [
      '你是经验丰富的儿童语言/认知 DTT 带练设计助手，只负责帮老师或家长起草适合本节使用的练习题卡。',
      '规则：',
      '1. 每道题的题干（ask）必须是简短单一指令（SD），可带括号写动作/教具提示，不超过 36 字。',
      '2. 提示句（hint）是最小口头或示范提示，不超过 24 字。',
      '3. 判定项（checks）给 2–3 条老师肉眼可判定的客观观察项（不写主观推测）。',
      '4. 严格只返回 JSON 数组，不要多余解释：[{"ask":"...","hint":"...","checks":["...","..."]}]',
    ].join('\n'),
    user: [
      `训练目标：${input.targetId} ${input.targetName}`,
      `目标说明：${input.targetGoal}`,
      `训练场景：${input.sceneLabel}`,
      `孩子喜欢的强化物/兴趣：${interestsText}`,
      stuckLine,
      `请把孩子喜欢的兴趣自然融入教具或情境，生成 ${count} 道练习题卡。`,
    ].join('\n'),
  };
}

function buildFallbackTaskDrafts(input: InterestTasksPromptInput): GeneratedTaskDraft[] {
  const count = Math.max(1, Math.min(5, input.count ?? 3));
  const items = input.interests.length > 0 ? input.interests : ['小恐龙', '小汽车', '积木'];
  const stuckHint = input.latestStuck?.trim() ? `针对「${input.latestStuck.trim()}」先给轻提示` : `按「${input.targetName}」给最小口头提示`;
  const templates: GeneratedTaskDraft[] = [
    {
      ask: `（拿出${items[0]}）你看这是什么？用一句话告诉我你想怎么玩${items[0]}。`,
      hint: `示范前半句：「我要玩${items[0]}……」`,
      checks: ['能围绕目标独立回应', '表达清晰完整'],
    },
    {
      ask: `（摆出${items[1 % items.length]}和另一个玩具）挑出${items[1 % items.length]}，并说说它有什么用。`,
      hint: stuckHint,
      checks: ['选对目标物品', '说出对应特征或用途'],
    },
    {
      ask: `（在${input.sceneLabel}藏起${items[2 % items.length]}）找找${items[2 % items.length]}在哪里？找到了告诉我。`,
      hint: `指一指方向，引导说出位置或请求`,
      checks: ['听懂指令并响应', '无多余提示独立完成'],
    },
  ];
  return templates.slice(0, count);
}

function extractJsonArray(raw: string): unknown[] | null {
  const text = (raw || '').trim();
  if (!text) return null;
  const cleaned = text.replace(/^```(?:json)?\s*/i, '').replace(/```$/i, '').trim();
  try {
    const parsed = JSON.parse(cleaned);
    if (Array.isArray(parsed)) return parsed;
    if (parsed && typeof parsed === 'object' && Array.isArray((parsed as { tasks?: unknown[] }).tasks)) {
      return (parsed as { tasks: unknown[] }).tasks;
    }
  } catch {
    // try bracket extraction below
  }
  const start = cleaned.indexOf('[');
  const end = cleaned.lastIndexOf(']');
  if (start >= 0 && end > start) {
    try {
      const parsed = JSON.parse(cleaned.slice(start, end + 1));
      if (Array.isArray(parsed)) return parsed;
    } catch {
      return null;
    }
  }
  return null;
}

export function parseGeneratedTasksResponse(raw: string, fallbackInput: InterestTasksPromptInput): GeneratedTaskDraft[] {
  const count = Math.max(1, Math.min(5, fallbackInput.count ?? 3));
  const arr = extractJsonArray(raw);
  if (!arr) return buildFallbackTaskDrafts(fallbackInput);

  const valid: GeneratedTaskDraft[] = [];
  for (const item of arr) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as { ask?: unknown; hint?: unknown; checks?: unknown };
    const ask = typeof obj.ask === 'string' ? obj.ask.trim().slice(0, 60) : '';
    if (ask.length < 2) continue;
    const hint = typeof obj.hint === 'string' && obj.hint.trim() ? obj.hint.trim().slice(0, 40) : '按目标口径给最小提示';
    const checks = Array.isArray(obj.checks)
      ? obj.checks.map((c) => String(c).trim()).filter(Boolean).slice(0, 4)
      : [];
    valid.push({
      ask,
      hint,
      checks: checks.length >= 2 ? checks : ['独立做到', '表达清楚'],
    });
    if (valid.length >= count) break;
  }

  return valid.length > 0 ? valid : buildFallbackTaskDrafts(fallbackInput);
}

export function buildLivingBookSuggestion(input: {
  interests: string[];
  focusTargetId?: string;
  focusTargetName?: string;
  latestStuck?: string;
}): LivingBookSuggestion | null {
  const topInterest = input.interests[0]?.trim();
  const targetName = input.focusTargetName?.trim();
  if (!topInterest && !targetName) return null;

  const heroBase = topInterest ? `小${topInterest.replace(/^小/, '')}` : '小熊波波';
  const heroName = heroBase.slice(0, 10);

  if (targetName) {
    const stuckClause = input.latestStuck?.trim() ? `（特别温柔示范：${input.latestStuck.trim()}）` : '';
    const topicPart = topInterest ? `${heroName}带着最喜欢的${topInterest}去冒险` : `${heroName}在日常生活里遇到好玩的小任务`;
    return {
      heroName,
      idea: `${topicPart}，一路上和好朋友自然练习「${targetName}」`,
      goalHint: `本绘本是孩子的日常泛化故事：请把「${targetName}」自然融进对话与情节示范${stuckClause}，用温暖重复的节奏让孩子愿意跟着说，绝不要生硬考问。`,
      badgeLabel: topInterest
        ? `兴趣「${topInterest}」× 目标「${input.focusTargetId ? `${input.focusTargetId} ` : ''}${targetName}」`
        : `目标泛化「${input.focusTargetId ? `${input.focusTargetId} ` : ''}${targetName}」`,
      targetId: input.focusTargetId,
    };
  }

  return {
    heroName,
    idea: `${heroName}今天发生了一件超级有趣的新奇冒险`,
    goalHint: `本绘本围绕孩子最喜欢的「${topInterest}」创作，多留开口接话和描述画面的小悬念。`,
    badgeLabel: `宝贝最爱「${topInterest}」专属主题`,
  };
}
