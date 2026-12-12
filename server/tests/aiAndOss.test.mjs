import assert from 'node:assert/strict';
import test from 'node:test';
import { isTrustedUpstreamMediaUrl } from '../dist/aiProxy.js';
import { createApiServer } from '../dist/app.js';
import { MemoryStore } from '../dist/memoryStore.js';
import { AliyunOssStore, buildOssAuthorization, MemoryMediaStore } from '../dist/oss.js';

const JWT_SECRET = 'm3-test-secret-key-at-least-32-bytes-long-999';

test('OSS V1 signature and SSRF host guard', async () => {
  const authHeader = buildOssAuthorization({
    method: 'PUT',
    bucket: 'supportbuddy-media-bj',
    key: 'children/chd_1/a.png',
    contentType: 'image/png',
    dateGmt: 'Sat, 12 Dec 2026 16:00:00 GMT',
    accessKeyId: 'LTAI_TEST',
    accessKeySecret: 'SECRET_TEST',
  });
  assert.match(authHeader, /^OSS LTAI_TEST:[A-Za-z0-9+/=]+$/);

  // AliyunOssStore sends signed PUT/GET to Beijing internal endpoint
  const calls = [];
  const oss = new AliyunOssStore(
    {
      bucket: 'supportbuddy-media-bj',
      endpoint: 'oss-cn-beijing-internal.aliyuncs.com',
      accessKeyId: 'LTAI_TEST',
      accessKeySecret: 'SECRET_TEST',
    },
    async (url, init) => {
      calls.push({ url: String(url), method: init?.method, headers: init?.headers });
      if (init?.method === 'PUT') return new Response('', { status: 200 });
      return new Response(Buffer.from('png-bytes'), {
        status: 200,
        headers: { 'content-type': 'image/png' },
      });
    },
  );
  await oss.putObject('children/c1/x.png', Buffer.from('png-bytes'), 'image/png');
  const got = await oss.getObject('children/c1/x.png');
  assert.equal(calls[0].url, 'https://supportbuddy-media-bj.oss-cn-beijing-internal.aliyuncs.com/children/c1/x.png');
  assert.match(String(calls[0].headers.Authorization), /^OSS LTAI_TEST:/);
  assert.equal(got?.body.toString('utf8'), 'png-bytes');

  // SSRF guard: upgrades Aliyun http -> https, blocks cloud metadata & random domains
  const upgraded = isTrustedUpstreamMediaUrl('http://dashscope-result.oss-cn-beijing.aliyuncs.com/a.mp3');
  assert.equal(upgraded?.protocol, 'https:');
  assert.equal(isTrustedUpstreamMediaUrl('http://169.254.169.254/latest/meta-data/'), null);
  assert.equal(isTrustedUpstreamMediaUrl('https://evil.example.com/a.png'), null);
});

test('AI chat SSE, TTS, ASR, image-to-OSS, daily quota, and per-child media isolation', async () => {
  const store = new MemoryStore();
  await store.init();
  const mediaStore = new MemoryMediaStore(true);

  const mockUpstreamFetch = async (url) => {
    const u = String(url);
    if (u.endsWith('/chat/completions')) {
      const encoder = new TextEncoder();
      const body = new ReadableStream({
        start(controller) {
          controller.enqueue(
            encoder.encode('data: {"choices":[{"delta":{"content":"你好"}}]}\n\n'),
          );
          controller.enqueue(
            encoder.encode('data: {"choices":[{"delta":{"content":"小朋友！"}}]}\n\n'),
          );
          controller.enqueue(encoder.encode('data: [DONE]\n\n'));
          controller.close();
        },
      });
      return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    }
    if (u.includes('/SpeechSynthesizer')) {
      return new Response(
        JSON.stringify({
          output: { audio: { data: Buffer.from('FAKE_MP3').toString('base64') } },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    if (u.includes('/multimodal-generation/generation')) {
      // Distinguish ASR vs Image via fake payload check isn't needed if we branch by init,
      // but let's inspect the request body cleanly below.
      return new Response(JSON.stringify({}), { status: 200 });
    }
    return new Response('not found', { status: 404 });
  };

  const smartUpstreamFetch = async (url, init) => {
    const u = String(url);
    if (u.includes('/multimodal-generation/generation')) {
      const parsed = JSON.parse(String(init?.body || '{}'));
      if (parsed.model === 'mock-asr') {
        return new Response(
          JSON.stringify({
            output: { choices: [{ message: { content: [{ text: '妈妈明天带水杯' }] } }] },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      const tinyPng = Buffer.from('89504e470d0a1a0a', 'hex').toString('base64');
      return new Response(
        JSON.stringify({
          output: { choices: [{ message: { content: [{ image: `data:image/png;base64,${tinyPng}` }] } }] },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    return mockUpstreamFetch(url);
  };

  const server = createApiServer({
    store,
    jwtSecret: JWT_SECRET,
    mediaStore,
    ai: {
      apiKey: 'sk-server-only-secret',
      chatBaseUrl: 'https://token-plan.maas.qianwenaiapi.com/v1',
      chatModel: 'mock-chat',
      mediaBaseUrl: 'https://token-plan.maas.qianwenaiapi.com',
      ttsModel: 'mock-tts',
      asrModel: 'mock-asr',
      imageModel: 'mock-img',
      dailyLimits: { chat: 1, speech: 5, image: 5 },
      fetchImpl: smartUpstreamFetch,
    },
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  const jsonReq = async (method, path, { token, body } = {}) => {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    return { status: res.status, text, json: text ? JSON.parse(text) : null };
  };

  try {
    const teacher = (
      await jsonReq('POST', '/api/auth/register', {
        body: { account: 'm3_teacher', password: 'password123', displayName: '林老师', role: 'teacher' },
      })
    ).json;
    const stranger = (
      await jsonReq('POST', '/api/auth/register', {
        body: { account: 'm3_stranger', password: 'password123', displayName: '外人', role: 'parent' },
      })
    ).json;
    const child = (
      await jsonReq('POST', '/api/children', {
        token: teacher.token,
        body: { name: '小宇' },
      })
    ).json.child;

    // 1) Status check (never leaks API key)
    const st = await jsonReq('GET', '/api/ai/status', { token: teacher.token });
    assert.equal(st.status, 200);
    assert.equal(st.json.chatEnabled, true);
    assert.equal(st.json.ossEnabled, true);
    assert.equal(st.json.quota.chat.remaining, 1);
    assert.doesNotMatch(st.text, /sk-server-only-secret/);

    // 2) SSE Chat works and consumes quota (limit=1)
    const chatRes = await fetch(`${baseUrl}/api/ai/chat`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${teacher.token}`,
      },
      body: JSON.stringify({ messages: [{ role: 'user', content: '你好' }] }),
    });
    assert.equal(chatRes.status, 200);
    const sseText = await chatRes.text();
    assert.match(sseText, /"content":"你好"/);
    assert.match(sseText, /"content":"小朋友！"/);

    // 2nd chat hits daily quota 429
    const chat2 = await jsonReq('POST', '/api/ai/chat', {
      token: teacher.token,
      body: { messages: [{ role: 'user', content: '再来一次' }] },
    });
    assert.equal(chat2.status, 429);
    assert.equal(chat2.json.error.code, 'AI_DAILY_QUOTA_EXCEEDED');

    // 3) TTS returns mp3 binary
    const ttsRes = await fetch(`${baseUrl}/api/ai/speech/tts`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${teacher.token}`,
      },
      body: JSON.stringify({ text: '真棒！' }),
    });
    assert.equal(ttsRes.status, 200);
    assert.equal(ttsRes.headers.get('content-type'), 'audio/mpeg');
    assert.equal(Buffer.from(await ttsRes.arrayBuffer()).toString('utf8'), 'FAKE_MP3');

    // 4) ASR returns transcript
    const asr = await jsonReq('POST', '/api/ai/speech/asr', {
      token: teacher.token,
      body: { audioBase64: Buffer.from('FAKE_WAV').toString('base64') },
    });
    assert.equal(asr.status, 200);
    assert.equal(asr.json.text, '妈妈明天带水杯');

    // 5) Image generation saves to private OSS + media_assets and enforces child isolation
    const img = await jsonReq('POST', '/api/ai/image', {
      token: teacher.token,
      body: { prompt: '画一只微笑的小恐龙', childId: child.id },
    });
    assert.equal(img.status, 200);
    assert.ok(img.json.assetId);
    assert.equal(img.json.url, `/api/media/${img.json.assetId}`);

    const memberFetch = await fetch(`${baseUrl}${img.json.url}`, {
      headers: { Authorization: `Bearer ${teacher.token}` },
    });
    assert.equal(memberFetch.status, 200);
    assert.equal(memberFetch.headers.get('content-type'), 'image/png');

    // Stranger cannot fetch child's media asset (404)
    const strangerFetch = await fetch(`${baseUrl}${img.json.url}`, {
      headers: { Authorization: `Bearer ${stranger.token}` },
    });
    assert.equal(strangerFetch.status, 404);

    // Direct child media upload works and lists under child
    const up = await jsonReq('POST', `/api/children/${child.id}/media`, {
      token: teacher.token,
      body: { dataUrl: `data:image/png;base64,${Buffer.from('PNG2').toString('base64')}` },
    });
    assert.equal(up.status, 201);
    const list = await jsonReq('GET', `/api/children/${child.id}/media`, { token: teacher.token });
    assert.equal(list.json.assets.length, 2);
  } finally {
    await new Promise((resolve) => server.close(() => resolve()));
  }
});
