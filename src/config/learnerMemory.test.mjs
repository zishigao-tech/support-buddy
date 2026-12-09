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

const expTargetsUrl = await urlOf('expressionTargets.ts');
const dttUrl = await urlOf('dtt.ts');
const chainTrainingUrl = await urlOf('chainTraining.ts');
const chainTargetsUrl = await urlOf('chainTargets.ts');
const devStandardsUrl = await urlOf('devStandards.ts');
const ageUrl = await urlOf('ageProfile.ts');
const kidMemoryUrl = await urlOf('kidMemory.ts');
const childPromptUrl = await urlOf('childPrompt.ts');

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
const learnerMemoryUrl = toDataUrl(
  (await readFile(new URL('./learnerMemory.ts', import.meta.url), 'utf8'))
    .replace("from './chainTargets'", `from '${chainTargetsUrl}'`)
    .replace("from './cognitionTargets'", `from '${cogTargetsUrl}'`)
    .replace("from './expressionTargets'", `from '${expTargetsUrl}'`)
    .replace("from './kidExpression'", `from '${kidExpressionUrl}'`),
);

const kidMem = await import(kidMemoryUrl);
const learner = await import(learnerMemoryUrl);
const promptMod = await import(childPromptUrl);
const ageMod = await import(ageUrl);

// 1. Per-child kidMemory isolation
{
  kidMem.saveKidMemory({ nickname: '乐乐', interests: ['恐龙'] }, '乐乐');
  kidMem.saveKidMemory({ nickname: '朵朵', interests: ['画画'] }, '朵朵');
  assert.deepEqual(kidMem.loadKidMemory('乐乐').interests, ['恐龙']);
  assert.deepEqual(kidMem.loadKidMemory('朵朵').interests, ['画画']);
}

// 2. L1 -> L2 -> L3 derivation + parent toggles/hide/custom
{
  const makeSession = (over) => ({
    id: `s-${Math.random()}`,
    student: '乐乐',
    date: '2026-12-08',
    sessionNo: 1,
    topic: '练习',
    targetId: 'G2',
    by: '教师',
    rounds: [],
    score: 1,
    threeLines: { did: '', achieved: '', stuck: '' },
    highlight: '',
    nextStep: '',
    createdAt: 100,
    ...over,
  });

  const books = {
    expression: {
      sessions: [
        // G1: teacher 2 + parent 2 -> pending
        makeSession({ id: 'g1-1', date: '2026-12-01', sessionNo: 1, targetId: 'G1', by: '教师', score: 2, createdAt: 10 }),
        makeSession({ id: 'g1-2', date: '2026-12-02', sessionNo: 2, targetId: 'G1', by: '家长', score: 2, createdAt: 20 }),
        // G2: practicing with stuck
        makeSession({
          id: 'g2-1',
          date: '2026-12-08',
          sessionNo: 3,
          targetId: 'G2',
          by: '教师',
          score: 1,
          threeLines: { did: '', achieved: '', stuck: '容易漏动词' },
          createdAt: 30,
        }),
      ],
    },
    cognition: {
      sessions: [
        makeSession({ id: 'c4-1', date: '2026-12-03', sessionNo: 1, targetId: 'C4', by: '教师', score: 2, createdAt: 10 }),
        makeSession({ id: 'c4-2', date: '2026-12-05', sessionNo: 2, targetId: 'C4', by: '教师', score: 2, highlight: '认出红蓝黄', createdAt: 20 }),
      ],
    },
    life: { sessions: [] },
  };

  const facts = learner.deriveLearnerFacts('乐乐', { books });
  assert.ok(facts.some((f) => f.kind === 'pending' && f.targetId === 'G1'));
  const g2 = facts.find((f) => f.kind === 'focus' && f.targetId === 'G2');
  assert.ok(g2, 'G2 focus fact derived');
  assert.match(g2.detail, /容易漏动词/);
  assert.match(g2.sourceLabel, /说说小课堂/);
  assert.ok(facts.some((f) => f.kind === 'mastered' && f.targetId === 'C4'));

  // Toggle off G2 -> excluded from cues
  learner.toggleLearnerFactEnabled('乐乐', g2.id, false);
  const cuesAfterDisable = learner.getEnabledPromptCues('乐乐', 3, { books });
  assert.ok(cuesAfterDisable.every((c) => !c.includes('容易漏动词')));

  // Re-enable & add custom fact
  learner.toggleLearnerFactEnabled('乐乐', g2.id, true);
  learner.addCustomLearnerFact('乐乐', '最近怕黑', '讲故事避开黑夜场景');
  const cues = learner.getEnabledPromptCues('乐乐', 3, { books });
  assert.equal(cues.length, 3);
  assert.ok(cues[0].includes('黑夜'), 'custom parent fact takes top priority');

  // Hide derived fact and restore
  learner.hideLearnerFact('乐乐', g2.id);
  assert.ok(!learner.deriveLearnerFacts('乐乐', { books }).some((f) => f.id === g2.id));
  learner.restoreHiddenLearnerFacts('乐乐');
  assert.ok(learner.deriveLearnerFacts('乐乐', { books }).some((f) => f.id === g2.id));

  // Verify safety rules still lead system prompt even with learning cues
  const sys = promptMod.buildCompanionSystemPrompt({
    aiName: '画画兔',
    profile: ageMod.getAgeProfile('preschool'),
    memory: kidMem.loadKidMemory('乐乐'),
    learningCues: cues,
  });
  assert.ok(sys.startsWith('【必须遵守的守则】'));
  assert.match(sys, /【近期自然泛化线索/);
  assert.match(sys, /黑夜/);
}

console.log('PASS learnerMemory');
