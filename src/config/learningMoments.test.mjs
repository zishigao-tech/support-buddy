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
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(key, String(value)),
    removeItem: (key) => store.delete(key),
    clear: () => store.clear(),
  };
  return store;
}

installLocalStorage();
const urlOf = async (name) => toDataUrl(await readFile(new URL(`./${name}`, import.meta.url), 'utf8'));

const momentsUrl = await urlOf('learningMoments.ts');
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
const summaryUrl = toDataUrl(
  (await readFile(new URL('./summaryReport.ts', import.meta.url), 'utf8'))
    .replace("from './kidExpression'", `from '${kidExpressionUrl}'`)
    .replace("from './expressionTargets'", `from '${expTargetsUrl}'`)
    .replace("from './cognitionTargets'", `from '${cogTargetsUrl}'`)
    .replace("from './chainTargets'", `from '${chainTargetsUrl}'`),
);

const mod = await import(momentsUrl);
const summary = await import(summaryUrl);

const now = new Date('2026-12-09T10:00:00Z');
const m1 = mod.addLearningMoment({
  student: '乐乐',
  source: 'chat',
  sourceTitle: '好奇博士',
  quote: '我想搭一个恐龙城堡',
  targetId: 'G2',
  now,
});
assert.ok(m1);

// 24h dedup
const dup = mod.addLearningMoment({
  student: '乐乐',
  source: 'chat',
  quote: '我想搭一个恐龙城堡',
  now,
});
assert.equal(dup.id, m1.id);
assert.equal(mod.loadLearningMoments().length, 1);

const m2 = mod.addLearningMoment({
  student: '乐乐',
  source: 'storybook',
  quote: '共创并朗读《小恐龙找朋友》',
  now,
});
assert.ok(m2);
assert.equal(mod.loadLearningMoments().length, 2);

// Flows into summaryReport highlights
const report = summary.buildSummaryReportData([], {
  student: '乐乐',
  moduleTitle: '说说小课堂',
  range: '30d',
  moments: mod.loadLearningMoments(),
  now,
});
assert.ok(report.highlights.some((h) => h.includes('伙伴聊天·G2') && h.includes('我想搭一个恐龙城堡')));
assert.ok(report.highlights.some((h) => h.includes('绘本魔法屋') && h.includes('小恐龙找朋友')));

// Remove works
mod.removeLearningMoment(m1.id);
assert.equal(mod.loadLearningMoments().length, 1);

console.log('PASS learningMoments');
