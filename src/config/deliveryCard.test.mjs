import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';

function toDataUrl(source) {
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 },
  });
  return `data:text/javascript;base64,${Buffer.from(compiled.outputText).toString('base64')}`;
}

function installLocalStorage() {
  const store = new Map();
  globalThis.localStorage = {
    get length() {
      return store.size;
    },
    key: (i) => Array.from(store.keys())[i] ?? null,
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
    clear: () => store.clear(),
  };
}

installLocalStorage();

const urlOf = async (name) => toDataUrl(await readFile(new URL(`./${name}`, import.meta.url), 'utf8'));

const expTargetsUrl = await urlOf('expressionTargets.ts');
const dttUrl = await urlOf('dtt.ts');
const chainTrainingUrl = await urlOf('chainTraining.ts');
const chainTargetsUrl = await urlOf('chainTargets.ts');
const devStandardsUrl = await urlOf('devStandards.ts');

const cogTargetsUrl = toDataUrl(
  (await readFile(new URL('./cognitionTargets.ts', import.meta.url), 'utf8')).replace(
    "from './expressionTargets'",
    `from '${expTargetsUrl}'`,
  ),
);

const chainRecordUrl = toDataUrl(
  (await readFile(new URL('./chainRecord.ts', import.meta.url), 'utf8'))
    .replace("from './chainTraining'", `from '${chainTrainingUrl}'`)
    .replace("from './chainTargets'", `from '${chainTargetsUrl}'`),
);

const kidExpressionUrl = toDataUrl(
  (await readFile(new URL('./kidExpression.ts', import.meta.url), 'utf8'))
    .replace("from './expressionTargets'", `from '${expTargetsUrl}'`)
    .replace("from './dtt'", `from '${dttUrl}'`)
    .replace("from './chainRecord'", `from '${chainRecordUrl}'`)
    .replace("from './devStandards'", `from '${devStandardsUrl}'`),
);

const deliveryCardUrl = toDataUrl(
  (await readFile(new URL('./deliveryCard.ts', import.meta.url), 'utf8'))
    .replace("from './kidExpression'", `from '${kidExpressionUrl}'`)
    .replace("from './expressionTargets'", `from '${expTargetsUrl}'`)
    .replace("from './cognitionTargets'", `from '${cogTargetsUrl}'`)
    .replace("from './chainTargets'", `from '${chainTargetsUrl}'`)
    .replace("from './chainTraining'", `from '${chainTrainingUrl}'`)
    .replace("from './chainRecord'", `from '${chainRecordUrl}'`)
    .replace("from './dtt'", `from '${dttUrl}'`),
);

const mod = await import(deliveryCardUrl);

const dttSession = (over = {}) => ({
  id: 's-1',
  student: '小远',
  date: '2026-12-05',
  sessionNo: 4,
  topic: '开口要东西',
  targetId: 'B5',
  by: '教师',
  setting: 'desk',
  materials: { want: '泡泡水' },
  rounds: [
    { taskId: 'B5-t1', ask: '要什么', answer: '我要泡泡', checks: [], checksHit: [], achievement: 'independent', outcome: 'correct', promptLevel: 'independent' },
    { taskId: 'B5-t2', ask: '要什么', answer: '泡泡', checks: [], checksHit: [], achievement: 'independent', outcome: 'correct', promptLevel: 'independent' },
    { taskId: 'B5-t3', ask: '要什么', answer: '我要', checks: [], checksHit: [], achievement: 'prompted', outcome: 'correct', promptLevel: 'verbal' },
    { taskId: 'B5-t4', ask: '要什么', answer: '', checks: [], checksHit: [], achievement: 'failed', outcome: 'no_response', promptLevel: null },
    { taskId: 'B5-t5', ask: '没带教具', answer: '这句不进', checks: [], checksHit: [], achievement: 'failed', skipped: true },
  ],
  score: 1,
  threeLines: { did: '练了 B5', achieved: '独立 2 次', stuck: '第 4 题无反应' },
  highlight: '',
  nextStep: '继续等 3 秒再给口头提示',
  createdAt: 100,
  ...over,
});

// 1. Expression DTT + skipped exclusion + quotes + cross-subject pending vs same-subject stable
{
  const sPrevTeacher = dttSession({ id: 's-0', sessionNo: 3, date: '2026-12-03', score: 2, by: '教师', createdAt: 50 });
  const sCurTeacher = dttSession({ id: 's-1', sessionNo: 4, date: '2026-12-05', score: 2, by: '教师', createdAt: 100 });
  const cardStable = mod.buildDeliveryCardData(sCurTeacher, {
    history: [sPrevTeacher],
    teacherSignature: '林老师',
  });
  assert.equal(cardStable.theme, 'rose');
  assert.equal(cardStable.header.signature, '林老师');
  assert.equal(cardStable.header.settingLabel, '🪑 桌面');
  assert.equal(cardStable.scoreCard.stabilityStatus, 'stable');
  assert.equal(cardStable.scoreCard.stabilityLabel, '已稳定');
  assert.equal(cardStable.scoreCard.independentPct, 50);
  assert.equal(cardStable.visual.kind, 'dtt');
  assert.equal(cardStable.visual.total, 4);
  assert.equal(cardStable.visual.skipped, 1);
  assert.equal(cardStable.visual.independent, 2);
  assert.equal(cardStable.visual.verbal, 1);
  assert.equal(cardStable.visual.failed, 1);
  assert.deepEqual(cardStable.quotes, ['我要泡泡', '泡泡', '我要']);
  assert.ok(cardStable.materialsLine.includes('泡泡水'));

  const sCurParent = dttSession({ id: 's-2', sessionNo: 4, date: '2026-12-05', score: 2, by: '家长', createdAt: 100 });
  const cardPending = mod.buildDeliveryCardData(sCurParent, { history: [sPrevTeacher] });
  assert.equal(cardPending.scoreCard.stabilityStatus, 'pending');
  assert.equal(cardPending.scoreCard.stabilityLabel, '待复核');
}

// 2. Cognition target C1
{
  const cog = dttSession({
    id: 'c-1',
    targetId: 'C1',
    topic: '相同物品配对',
    materials: { pair: '红色积木', distract: '一个小球和一个勺子' },
    score: 2,
    rounds: [
      { taskId: 'C1-t1', ask: '找一样的', answer: '', checks: [], checksHit: [], achievement: 'independent', outcome: 'correct', promptLevel: 'independent' },
      { taskId: 'C1-t2', ask: '找一样的', answer: '', checks: [], checksHit: [], achievement: 'independent', outcome: 'correct', promptLevel: 'independent' },
      { taskId: 'C1-t3', ask: '找一样的', answer: '', checks: [], checksHit: [], achievement: 'independent', outcome: 'correct', promptLevel: 'independent' },
    ],
  });
  const card = mod.buildDeliveryCardData(cog);
  assert.equal(card.theme, 'indigo');
  assert.equal(card.header.moduleTitle, '认知理解');
  assert.equal(card.header.targetName, '相同物品配对');
  assert.ok(card.materialsLine.includes('红色积木'));
  assert.ok(card.homeAction.stepTip.includes('退一级辅助'));
}

// 3. Life Chain A1 with runs + frontier detection
{
  const chainSession = {
    id: 'l-1',
    student: '小远',
    date: '2026-12-05',
    sessionNo: 5,
    topic: '用杯喝水',
    targetId: 'A1',
    by: '教师',
    rounds: [],
    runs: [
      {
        mode: 'backward',
        mastered: 1,
        steps: [
          { order: 3, promptLevel: 'verbal', done: true },
          { order: 4, promptLevel: 'independent', done: true },
        ],
      },
    ],
    score: null,
    threeLines: { did: '', achieved: '', stuck: '' },
    highlight: '',
    nextStep: '',
    createdAt: 200,
  };
  const card = mod.buildDeliveryCardData(chainSession);
  assert.equal(card.theme, 'sky');
  assert.equal(card.header.moduleTitle, '生活小能手');
  assert.equal(card.scoreCard.scoreLabel, '本课未打分');
  assert.equal(card.visual.kind, 'chain');
  assert.equal(card.visual.frontierOrder, 3);
  assert.equal(card.visual.frontierName, '倾斜喝一口');
  assert.equal(card.visual.steps[0].status, 'help');
  assert.equal(card.visual.steps[2].status, 'prompted');
  assert.equal(card.visual.steps[3].status, 'independent');
  assert.ok(card.threeLines.did.length > 0 && card.threeLines.achieved.length > 0 && card.threeLines.stuck.length > 0);
  assert.ok(card.homeAction.stepTip.includes('第 3 步'));
}

// 4. K4 non-slot batch hides unrelated default notices & includes actual practiced trials
{
  const k4Batch3 = dttSession({
    id: 'k4-1',
    targetId: 'K4',
    topic: '复述通知',
    materials: {
      notice1: '明天带水杯',
      notice2: '下午去操场玩，带上帽子',
      notice3: '妈妈五点在门口接你，别乱跑',
    },
    score: 0,
    rounds: [
      { taskId: 'K4-t9#1', ask: '听好：今天体育课改在室内，不用带跳绳。你说一遍。', answer: '', checks: [], checksHit: [], achievement: 'failed', outcome: 'incorrect', promptLevel: null },
      { taskId: 'K4-t10#1', ask: '听好：周五要穿校服，还要带一盒彩笔。你说一遍。', answer: '', checks: [], checksHit: [], achievement: 'failed', outcome: 'incorrect', promptLevel: null },
      { taskId: 'K4-t11#1', ask: '听好：等会儿下课先去洗手，再到门口排队。你说一遍。', answer: '', checks: [], checksHit: [], achievement: 'failed', outcome: 'incorrect', promptLevel: null },
      { taskId: 'K4-t12#1', ask: '听好这句话，等会儿转告爸爸：晚饭推迟到七点吃。', answer: '', checks: [], checksHit: [], achievement: 'failed', outcome: 'no_response', promptLevel: null },
    ],
  });
  const card = mod.buildDeliveryCardData(k4Batch3);
  assert.equal(card.materialsLine, null);
  assert.equal(card.visual.kind, 'dtt');
  assert.equal(card.visual.trials.length, 4);
  assert.equal(card.visual.trials[0].ask, '听好：今天体育课改在室内，不用带跳绳。你说一遍。');
  assert.deepEqual(card.visual.trials[0].results, [{ status: 'failed', label: '错/未答' }]);
  assert.equal(card.visual.trials[3].ask, '听好这句话，等会儿转告爸爸：晚饭推迟到七点吃。');

  const k4WithSlot = dttSession({
    id: 'k4-2',
    targetId: 'K4',
    topic: '复述通知',
    materials: { notice1: '明天带跳绳' },
    rounds: [
      { taskId: 'K4-t1#1', ask: '听好：明天带跳绳。你说一遍。', answer: '', checks: [], checksHit: [], achievement: 'prompted', outcome: 'correct', promptLevel: 'verbal' },
      { taskId: 'K4-t1#2', ask: '听好：明天带跳绳。你说一遍。', answer: '', checks: [], checksHit: [], achievement: 'independent', outcome: 'correct', promptLevel: 'independent' },
    ],
  });
  const cardSlot = mod.buildDeliveryCardData(k4WithSlot);
  assert.ok(cardSlot.materialsLine?.includes('明天带跳绳'));
  assert.ok(!cardSlot.materialsLine?.includes('下午去操场玩'));
  assert.equal(cardSlot.visual.trials.length, 1);
  assert.deepEqual(cardSlot.visual.trials[0].results, [
    { status: 'verbal', label: '口头' },
    { status: 'independent', label: '独立' },
  ]);
}

// 5. Signature persistence & file name
{
  mod.saveTeacherSignature('  王老师 · 影子带练  ');
  assert.equal(mod.loadTeacherSignature(), '王老师 · 影子带练');
  const fileName = mod.deliveryImageFileName({
    student: '小 远',
    date: '2026-12-05',
    sessionNo: 6,
    topic: '用杯喝水',
  });
  assert.equal(fileName, '小远_2026-12-05_第6课时_用杯喝水_交付卡.png');
}

console.log('PASS deliveryCard');
