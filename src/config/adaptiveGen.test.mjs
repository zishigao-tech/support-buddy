import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';

function toDataUrl(source) {
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 },
  });
  return `data:text/javascript;base64,${Buffer.from(compiled.outputText).toString('base64')}`;
}

const adaptiveUrl = toDataUrl(await readFile(new URL('./adaptiveGen.ts', import.meta.url), 'utf8'));
const kidArtUrl = toDataUrl(await readFile(new URL('./kidArt.ts', import.meta.url), 'utf8'));
const mod = await import(adaptiveUrl);
const kidArt = await import(kidArtUrl);

const input = {
  targetId: 'G2',
  targetName: '把词连成完整短句',
  targetGoal: '用主谓宾完整短句表达需求',
  interests: ['恐龙', '挖掘机'],
  latestStuck: '容易漏动词',
  sceneLabel: '桌面',
  count: 3,
};

// 1. Prompt contains interests and stuck point
{
  const { system, user } = mod.buildInterestTasksPrompt(input);
  assert.match(system, /JSON 数组/);
  assert.match(user, /恐龙、挖掘机/);
  assert.match(user, /容易漏动词/);
}

// 2. Valid JSON and fenced JSON parsing
{
  const raw = '```json\n[{"ask":"（递出恐龙）你想怎么玩？","hint":"示范：我要玩恐龙","checks":["带动词","独立说"]}]\n```';
  const parsed = mod.parseGeneratedTasksResponse(raw, input);
  assert.equal(parsed.length, 1);
  assert.match(parsed[0].ask, /恐龙/);
  assert.deepEqual(parsed[0].checks, ['带动词', '独立说']);
}

// 3. Fallback templates weave in child interests when LLM fails
{
  const fallback = mod.parseGeneratedTasksResponse('not json', input);
  assert.equal(fallback.length, 3);
  assert.ok(fallback.some((t) => t.ask.includes('恐龙')));
}

// 4. Living Book suggestion & storybook prompt integration
{
  const suggestion = mod.buildLivingBookSuggestion({
    interests: ['恐龙'],
    focusTargetId: 'G2',
    focusTargetName: '完整短句',
    latestStuck: '容易漏动词',
  });
  assert.ok(suggestion);
  assert.match(suggestion.heroName, /恐龙/);
  assert.match(suggestion.goalHint, /完整短句/);

  const cover = kidArt.buildCoverPlanPrompt({
    idea: suggestion.idea,
    heroName: suggestion.heroName,
    style: 'watercolor',
    band: 'preschool',
    learningGoalHint: suggestion.goalHint,
  });
  assert.match(cover.user, /自然泛化线索/);

  const page = kidArt.buildStoryPagePrompt({
    title: '小恐龙去公园',
    heroName: suggestion.heroName,
    heroDesc: '绿色小恐龙',
    pageNumber: 1,
    totalPages: 4,
    priorPages: [],
    kidIdea: '去找小兔玩',
    band: 'preschool',
    learningGoalHint: suggestion.goalHint,
  });
  assert.match(page.user, /自然泛化线索/);
}

console.log('PASS adaptiveGen');
