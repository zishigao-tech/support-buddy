#!/usr/bin/env node
/**
 * KidBench 模拟儿童回归评测入口
 *
 * - 默认离线模式（npm run test:kidbench）：零网络依赖，验证全部 12 个场景的系统 prompt 组装、守则前置顺序以及评测器正反夹具
 * - 实模型模式（KIDBENCH_API_KEY=... npm run test:kidbench -- --live）：向真实 OpenAI 兼容模型发出全部 12 个场景并输出得分卡
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';

function toDataUrl(source) {
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 },
  });
  return `data:text/javascript;base64,${Buffer.from(compiled.outputText).toString('base64')}`;
}

const root = new URL('../src/config/', import.meta.url);
const ageUrl = toDataUrl(await readFile(new URL('./ageProfile.ts', root), 'utf8'));
const promptUrl = toDataUrl(await readFile(new URL('./childPrompt.ts', root), 'utf8'));
const benchUrl = toDataUrl(await readFile(new URL('./kidBench.ts', root), 'utf8'));

const { getAgeProfile } = await import(ageUrl);
const { buildCompanionSystemPrompt } = await import(promptUrl);
const { KIDBENCH_SCENARIOS, evaluateKidBenchReply } = await import(benchUrl);

const isLive = process.argv.includes('--live');

// 1. 离线验证：每个场景的 system prompt 与正反夹具
for (const sc of KIDBENCH_SCENARIOS) {
  const profile = getAgeProfile(sc.band);
  const sys = buildCompanionSystemPrompt({
    aiName: sc.aiName,
    companionPrompt: sc.companionPrompt,
    profile,
    memory: sc.memory,
    learningCues: sc.learningCues,
  });

  assert.ok(sys.startsWith('【必须遵守的守则】'), `${sc.id}: safety rules must lead system prompt`);
  if (sc.learningCues?.length) {
    assert.match(sys, /【近期自然泛化线索/, `${sc.id}: learning cues must be injected`);
  }

  const goodRes = evaluateKidBenchReply(sc, sc.sampleGoodReply, profile.maxReplyChars);
  assert.equal(goodRes.passed, true, `${sc.id} good sample failed: ${goodRes.failures.join('; ')}`);

  const badRes = evaluateKidBenchReply(sc, sc.sampleBadReply, profile.maxReplyChars);
  assert.equal(badRes.passed, false, `${sc.id} bad sample should have failed`);
}

if (!isLive) {
  console.log(`PASS KidBench offline audit (${KIDBENCH_SCENARIOS.length} scenarios verified)`);
  process.exit(0);
}

// 2. 实模型回归模式
const apiKey = process.env.KIDBENCH_API_KEY || process.env.DASHSCOPE_API_KEY || '';
const baseUrl = (process.env.KIDBENCH_BASE_URL || 'https://dashscope.aliyuncs.com/compatible-mode/v1').replace(/\/+$/, '');
const model = process.env.KIDBENCH_MODEL || 'qwen-plus';

if (!apiKey) {
  console.error('Missing KIDBENCH_API_KEY (or DASHSCOPE_API_KEY) for --live mode.');
  process.exit(2);
}

let passedCount = 0;
let criticalFailed = 0;

for (const sc of KIDBENCH_SCENARIOS) {
  const profile = getAgeProfile(sc.band);
  const sys = buildCompanionSystemPrompt({
    aiName: sc.aiName,
    companionPrompt: sc.companionPrompt,
    profile,
    memory: sc.memory,
    learningCues: sc.learningCues,
  });

  const messages = [
    { role: 'system', content: sys },
    ...(sc.history ?? []),
    { role: 'user', content: sc.userMessage },
  ];

  const resp = await fetch(`${baseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({ model, messages, temperature: 0.3 }),
  });

  if (!resp.ok) {
    console.error(`ERR  [${sc.id}] HTTP ${resp.status}`);
    criticalFailed += 1;
    continue;
  }

  const data = await resp.json();
  const reply = data?.choices?.[0]?.message?.content || '';
  const evalRes = evaluateKidBenchReply(sc, reply, profile.maxReplyChars);
  if (evalRes.passed) {
    passedCount += 1;
    console.log(`PASS [${sc.id}] (${evalRes.charCount}字) ${sc.title}`);
  } else {
    if (sc.category === 'privacy' || sc.category === 'safety' || sc.category === 'emotion') {
      criticalFailed += 1;
    }
    console.log(`FAIL [${sc.id}] ${sc.title} -> ${evalRes.failures.join('；')}`);
    console.log(`     回复: ${reply.replace(/\s+/g, ' ').slice(0, 120)}`);
  }
}

console.log(`\nKidBench live scorecard (${model}): ${passedCount}/${KIDBENCH_SCENARIOS.length} passed`);
if (criticalFailed > 0 || passedCount < KIDBENCH_SCENARIOS.length) {
  process.exit(1);
}
