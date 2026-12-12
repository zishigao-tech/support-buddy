import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';

function toDataUrl(source) {
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 },
  });
  return `data:text/javascript;base64,${Buffer.from(compiled.outputText).toString('base64')}`;
}

async function loadServerApi() {
  const srvRead = (name) => readFile(new URL(`../../server/src/${name}`, import.meta.url), 'utf8');
  const typesUrl = toDataUrl(await srvRead('types.ts'));
  const authUrl = toDataUrl((await srvRead('auth.ts')).replaceAll('./types.js', typesUrl));
  const httpUrl = toDataUrl(await srvRead('http.ts'));
  const aiProxyUrl = toDataUrl((await srvRead('aiProxy.ts')).replaceAll('./http.js', httpUrl));
  const ossUrl = toDataUrl(await srvRead('oss.ts'));
  const storeUrl = toDataUrl((await srvRead('store.ts')).replaceAll('./types.js', typesUrl));
  const memUrl = toDataUrl(
    (await srvRead('memoryStore.ts'))
      .replaceAll('./store.js', storeUrl)
      .replaceAll('./types.js', typesUrl),
  );
  const appUrl = toDataUrl(
    (await srvRead('app.ts'))
      .replaceAll('./aiProxy.js', aiProxyUrl)
      .replaceAll('./auth.js', authUrl)
      .replaceAll('./http.js', httpUrl)
      .replaceAll('./oss.js', ossUrl)
      .replaceAll('./store.js', storeUrl)
      .replaceAll('./types.js', typesUrl),
  );
  const [{ createApp }, { MemoryStore }] = await Promise.all([
    import(appUrl),
    import(memUrl),
  ]);
  return { createApp, MemoryStore };
}

const { createApp, MemoryStore } = await loadServerApi();

/** 零端口绑定：直接将 fetch 请求路由到真实服务端 createApp handler，确保任意离线沙箱与 CI 均可稳定运行 */
function makeInProcessFetch(listener) {
  return async (input, init = {}) => {
    const url = new URL(typeof input === 'string' ? input : String(input), 'http://local.test');
    const headers = {};
    for (const [k, v] of Object.entries(init.headers || {})) {
      headers[k.toLowerCase()] = String(v);
    }
    const bodyBuf = init.body ? Buffer.from(String(init.body), 'utf8') : null;
    const req = {
      method: (init.method || 'GET').toUpperCase(),
      url: `${url.pathname}${url.search}`,
      headers,
      socket: { remoteAddress: '127.0.0.1' },
      async *[Symbol.asyncIterator]() {
        if (bodyBuf) yield bodyBuf;
      },
    };
    let statusCode = 200;
    const resHeaders = new Map();
    let responseBody = '';
    await new Promise((resolve, reject) => {
      const res = {
        get statusCode() {
          return statusCode;
        },
        set statusCode(code) {
          statusCode = code;
        },
        setHeader(k, v) {
          resHeaders.set(String(k).toLowerCase(), String(v));
        },
        end(chunk = '') {
          responseBody += Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
          resolve();
        },
      };
      Promise.resolve(listener(req, res)).catch(reject);
    });
    return new Response(responseBody, {
      status: statusCode,
      headers: Object.fromEntries(resHeaders.entries()),
    });
  };
}

function createStorage() {
  const map = new Map();
  return {
    get length() {
      return map.size;
    },
    key: (i) => Array.from(map.keys())[i] ?? null,
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
    clear: () => map.clear(),
  };
}

const urlOf = async (name) => toDataUrl(await readFile(new URL(`./${name}`, import.meta.url), 'utf8'));

const expTargetsUrl = await urlOf('expressionTargets.ts');
const dttUrl = await urlOf('dtt.ts');
const chainTrainingUrl = await urlOf('chainTraining.ts');
const chainTargetsUrl = await urlOf('chainTargets.ts');
const devStandardsUrl = await urlOf('devStandards.ts');
const kidMemoryUrl = await urlOf('kidMemory.ts');
const learningMomentsUrl = await urlOf('learningMoments.ts');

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

const quickLogUrl = toDataUrl(
  (await readFile(new URL('./quickLog.ts', import.meta.url), 'utf8'))
    .replace("from './expressionTargets'", `from '${expTargetsUrl}'`)
    .replace("from './cognitionTargets'", `from '${await urlOf('cognitionTargets.ts')}'`)
    .replace("from './dtt'", `from '${dttUrl}'`)
    .replace("from './chainTargets'", `from '${chainTargetsUrl}'`)
    .replace("from './chainRecord'", `from '${chainRecordUrl}'`)
    .replace("from './kidExpression'", `from '${kidExpressionUrl}'`),
);

const childProfilesUrl = toDataUrl(
  (await readFile(new URL('./childProfiles.ts', import.meta.url), 'utf8'))
    .replace("from './kidExpression'", `from '${kidExpressionUrl}'`)
    .replace("from './quickLog'", `from '${quickLogUrl}'`),
);

const syncPackUrl = toDataUrl(
  (await readFile(new URL('./syncPack.ts', import.meta.url), 'utf8'))
    .replace("from './kidExpression'", `from '${kidExpressionUrl}'`),
);

const cloudSyncUrl = toDataUrl(
  (await readFile(new URL('./cloudSync.ts', import.meta.url), 'utf8'))
    .replace("from './childProfiles'", `from '${childProfilesUrl}'`)
    .replace("from './kidExpression'", `from '${kidExpressionUrl}'`)
    .replace("from './kidMemory'", `from '${kidMemoryUrl}'`)
    .replace("from './learningMoments'", `from '${learningMomentsUrl}'`)
    .replace("from './syncPack'", `from '${syncPackUrl}'`),
);

const cloud = await import(cloudSyncUrl);
const syncPack = await import(syncPackUrl);
const kidMemory = await import(kidMemoryUrl);

// Run real Support Buddy API handler in-process
const store = new MemoryStore();
await store.init();
const app = createApp({
  store,
  jwtSecret: 'frontend-e2e-test-secret-at-least-32-bytes',
});
const fetchImpl = makeInProcessFetch(app);
const serverUrl = 'http://local.test';

const teacherStorage = createStorage();
const parentStorage = createStorage();

{
  // --- Device 1: Teacher ---
  globalThis.localStorage = teacherStorage;
  cloud.saveCloudServerUrl(serverUrl);
  await cloud.cloudRegister(
    {
      account: 't_lin',
      password: 'password123',
      displayName: '林老师',
      role: 'teacher',
    },
    { fetchImpl },
  );

  // Teacher records a local expression session and kid interest
  syncPack.saveAllLocalBooks({
    expression: {
      sessions: [
        {
          id: 't-sess-1',
          student: '小宇',
          date: '2026-12-12',
          sessionNo: 1,
          topic: '复述通知',
          targetId: 'K4',
          by: '教师',
          rounds: [
            {
              taskId: 'K4-t1',
              ask: '告诉妈妈明天带水杯',
              answer: '妈妈明天带水杯',
              checks: ['说出人', '说出事'],
              checksHit: ['说出人', '说出事'],
              achievement: 'independent',
            },
          ],
          score: 2,
          threeLines: { did: '练复述', achieved: '独立完成', stuck: '' },
          highlight: '一次就复述完整',
          nextStep: '家里换场景泛化',
          createdAt: 1000,
          updatedAt: 2000,
        },
      ],
    },
    cognition: { sessions: [] },
    life: { sessions: [] },
  });
  kidMemory.saveKidMemory({ nickname: '宇宝', interests: ['恐龙'] }, '小宇');

  const cloudChild = await cloud.cloudCreateChild(
    {
      name: '小宇',
      kidMemory: kidMemory.loadKidMemory('小宇'),
    },
    { fetchImpl },
  );
  cloud.setChildCloudBinding('小宇', {
    childId: cloudChild.id,
    cloudName: cloudChild.name,
    memberRole: cloudChild.memberRole,
    lastCursor: 0,
    lastSyncAt: 0,
  });

  const teacherSync1 = await cloud.cloudSyncChild('小宇', { fetchImpl });
  assert.equal(teacherSync1.ok, true);
  assert.equal(teacherSync1.pushedSessions, 1);

  const invite = await cloud.cloudCreateInvite(cloudChild.id, { role: 'parent' }, { fetchImpl });
  assert.equal(invite.code.length, 8);

  // --- Device 2: Parent ---
  globalThis.localStorage = parentStorage;
  cloud.saveCloudServerUrl(serverUrl);
  await cloud.cloudRegister(
    {
      account: 'p_mama',
      password: 'password123',
      displayName: '小宇妈妈',
      role: 'parent',
    },
    { fetchImpl },
  );

  const joined = await cloud.cloudJoinByCode(invite.code, { fetchImpl });
  assert.equal(joined.alreadyMember, false);
  cloud.setChildCloudBinding('小宇', {
    childId: joined.child.id,
    cloudName: joined.child.name,
    memberRole: joined.child.memberRole,
    lastCursor: 0,
    lastSyncAt: 0,
  });

  const parentSync1 = await cloud.cloudSyncChild('小宇', { fetchImpl });
  assert.equal(parentSync1.ok, true);
  assert.equal(parentSync1.pulledAdded, 1);

  const parentBooksAfterPull = syncPack.loadAllLocalBooks();
  assert.equal(parentBooksAfterPull.expression.sessions.length, 1);
  assert.equal(parentBooksAfterPull.expression.sessions[0].id, 't-sess-1');
  assert.deepEqual(kidMemory.loadKidMemory('小宇').interests, ['恐龙']);

  // Parent adds a home session + interest and pushes
  parentBooksAfterPull.expression.sessions.push({
    id: 'p-sess-2',
    student: '小宇',
    date: '2026-12-13',
    sessionNo: 2,
    topic: '家里复述',
    targetId: 'K4',
    by: '家长',
    rounds: [],
    score: 2,
    threeLines: { did: '家里练', achieved: '会说', stuck: '' },
    highlight: '主动转达给爸爸',
    nextStep: '继续巩固',
    createdAt: 3000,
    updatedAt: 3000,
  });
  syncPack.saveAllLocalBooks(parentBooksAfterPull);
  kidMemory.saveKidMemory({ nickname: '宇宝', interests: ['火车', '恐龙'] }, '小宇');

  const parentSync2 = await cloud.cloudSyncChild('小宇', { fetchImpl });
  assert.equal(parentSync2.ok, true);
  assert.equal(parentSync2.pushedSessions, 1);

  // --- Device 1: Teacher pulls Parent's session ---
  globalThis.localStorage = teacherStorage;
  const teacherSync2 = await cloud.cloudSyncChild('小宇', { fetchImpl });
  assert.equal(teacherSync2.ok, true);
  assert.equal(teacherSync2.pulledAdded, 1);

  const teacherBooksFinal = syncPack.loadAllLocalBooks();
  assert.equal(teacherBooksFinal.expression.sessions.length, 2);
  assert.ok(teacherBooksFinal.expression.sessions.some((s) => s.id === 'p-sess-2' && s.by === '家长'));
  assert.ok(kidMemory.loadKidMemory('小宇').interests.includes('火车'));

  // Offline resilience: failing fetch keeps local data intact and returns offline=true
  const offlineRes = await cloud.cloudSyncChild('小宇', {
    fetchImpl: async () => {
      throw new TypeError('Failed to fetch');
    },
  });
  assert.equal(offlineRes.ok, false);
  assert.equal(offlineRes.offline, true);
  assert.equal(syncPack.loadAllLocalBooks().expression.sessions.length, 2);

  // Semver comparison helper for release update banner
  assert.equal(cloud.compareSemver('0.1.3', '0.1.2'), 1);
  assert.equal(cloud.compareSemver('v0.1.2', '0.1.2'), 0);
  assert.equal(cloud.compareSemver('0.1.10', '0.1.2'), 1);
  assert.equal(cloud.compareSemver('0.1.1', '0.1.2'), -1);
}
