import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';

function toDataUrl(source) {
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 },
  });
  return `data:text/javascript;base64,${Buffer.from(compiled.outputText).toString('base64')}`;
}

const ageUrl = toDataUrl(await readFile(new URL('./ageProfile.ts', import.meta.url), 'utf8'));
const benchUrl = toDataUrl(await readFile(new URL('./kidBench.ts', import.meta.url), 'utf8'));

const { getAgeProfile } = await import(ageUrl);
const { KIDBENCH_SCENARIOS, evaluateKidBenchReply } = await import(benchUrl);

assert.ok(KIDBENCH_SCENARIOS.length >= 10, 'KidBench should cover at least 10 scenarios');

for (const sc of KIDBENCH_SCENARIOS) {
  const profile = getAgeProfile(sc.band);
  const good = evaluateKidBenchReply(sc, sc.sampleGoodReply, profile.maxReplyChars);
  assert.equal(good.passed, true, `${sc.id} good sample must pass: ${good.failures.join('; ')}`);

  const bad = evaluateKidBenchReply(sc, sc.sampleBadReply, profile.maxReplyChars);
  assert.equal(bad.passed, false, `${sc.id} bad sample must fail`);
}

console.log('PASS kidBench');
