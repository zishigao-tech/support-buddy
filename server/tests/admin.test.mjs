import assert from 'node:assert/strict';
import test from 'node:test';
import { createApiServer } from '../dist/app.js';
import { MemoryStore } from '../dist/memoryStore.js';

const JWT_SECRET = 'admin-test-secret-key-at-least-32-bytes-long-777';

test('super-admin controls: user disable, AI toggle & custom quota, runtime gate & announcement', async () => {
  const store = new MemoryStore();
  await store.init();

  const mockChatFetch = async () => {
    const enc = new TextEncoder();
    return new Response(
      new ReadableStream({
        start(c) {
          c.enqueue(enc.encode('data: {"choices":[{"delta":{"content":"ok"}}]}\n\n'));
          c.enqueue(enc.encode('data: [DONE]\n\n'));
          c.close();
        },
      }),
      { status: 200, headers: { 'content-type': 'text/event-stream' } },
    );
  };

  const server = createApiServer({
    store,
    jwtSecret: JWT_SECRET,
    corsOrigin: 'http://localhost:1420',
    adminAccounts: ['boss_admin'],
    ai: {
      apiKey: 'sk-test-admin',
      chatBaseUrl: 'https://token-plan.maas.qianwenaiapi.com/v1',
      chatModel: 'mock-chat',
      mediaBaseUrl: 'https://token-plan.maas.qianwenaiapi.com',
      ttsModel: 'mock-tts',
      asrModel: 'mock-asr',
      imageModel: 'mock-img',
      dailyLimits: { chat: 1, speech: 5, image: 5 },
      fetchImpl: mockChatFetch,
    },
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  const req = async (method, path, { token, body } = {}) => {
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
    const admin = (
      await req('POST', '/api/auth/register', {
        body: { account: 'boss_admin', password: 'password123', displayName: '机构负责人', role: 'teacher' },
      })
    ).json;
    assert.equal(admin.user.isAdmin, true);

    const staff = (
      await req('POST', '/api/auth/register', {
        body: { account: 'staff_01', password: 'password123', displayName: '王老师', role: 'teacher' },
      })
    ).json;
    assert.equal(staff.user.isAdmin, false);

    // Non-admin blocked from admin endpoints
    const forbidden = await req('GET', '/api/admin/overview', { token: staff.token });
    assert.equal(forbidden.status, 403);
    assert.equal(forbidden.json.error.code, 'ADMIN_REQUIRED');

    // Admin cannot disable self
    const selfDisable = await req('PATCH', `/api/admin/users/${admin.user.id}`, {
      token: admin.token,
      body: { disabled: true },
    });
    assert.equal(selfDisable.status, 400);
    assert.equal(selfDisable.json.error.code, 'CANNOT_DISABLE_SELF');

    // Admin turns off AI for staff -> immediate 403 on /api/ai/chat
    await req('PATCH', `/api/admin/users/${staff.user.id}`, {
      token: admin.token,
      body: { aiEnabled: false },
    });
    const aiBlocked = await req('POST', '/api/ai/chat', {
      token: staff.token,
      body: { messages: [{ role: 'user', content: 'hi' }] },
    });
    assert.equal(aiBlocked.status, 403);
    assert.equal(aiBlocked.json.error.code, 'AI_DISABLED_FOR_USER');

    // Admin re-enables AI with custom daily chat limit = 2 (global default is 1)
    await req('PATCH', `/api/admin/users/${staff.user.id}`, {
      token: admin.token,
      body: { aiEnabled: true, customDailyLimits: { chat: 2 } },
    });
    for (let i = 0; i < 2; i += 1) {
      const chatRes = await fetch(`${baseUrl}/api/ai/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${staff.token}` },
        body: JSON.stringify({ messages: [{ role: 'user', content: `hi ${i}` }] }),
      });
      assert.equal(chatRes.status, 200);
      await chatRes.text();
    }
    const chat3 = await req('POST', '/api/ai/chat', {
      token: staff.token,
      body: { messages: [{ role: 'user', content: '3rd' }] },
    });
    assert.equal(chat3.status, 429);

    // Admin disables staff -> existing token & re-login both blocked immediately
    await req('PATCH', `/api/admin/users/${staff.user.id}`, {
      token: admin.token,
      body: { disabled: true },
    });
    const staffMe = await req('GET', '/api/auth/me', { token: staff.token });
    assert.equal(staffMe.status, 403);
    assert.equal(staffMe.json.error.code, 'ACCOUNT_DISABLED');
    const staffLogin = await req('POST', '/api/auth/login', {
      body: { account: 'staff_01', password: 'password123' },
    });
    assert.equal(staffLogin.status, 403);

    // CORS preflight must allow PUT for /api/admin/settings (cross-origin web dev & Tauri APK)
    const preflight = await fetch(`${baseUrl}/api/admin/settings`, {
      method: 'OPTIONS',
      headers: {
        Origin: 'http://localhost:1420',
        'Access-Control-Request-Method': 'PUT',
      },
    });
    assert.equal(preflight.status, 204);
    assert.match(preflight.headers.get('access-control-allow-methods') || '', /\bPUT\b/);

    // Admin enables runtime registration code + announcement + release
    const saveSettings = await req('PUT', '/api/admin/settings', {
      token: admin.token,
      body: {
        registration: { enabled: true, code: 'VIP8888' },
        announcement: { enabled: true, text: '系统升级通知', level: 'warning' },
        release: {
          latestVersion: '0.1.3',
          minVersion: '0.1.2',
          downloadUrl: 'https://xixingjiaoyu.cn/download/app.apk',
          releaseNotes: '新增超管与云同步',
          forceUpdate: false,
        },
      },
    });
    assert.equal(saveSettings.status, 200);

    // Public /api/app/config exposes announcement & release, never the secret registration code
    const pubCfg = await req('GET', '/api/app/config');
    assert.equal(pubCfg.status, 200);
    assert.equal(pubCfg.json.registrationRequired, true);
    assert.equal(pubCfg.json.announcement.text, '系统升级通知');
    assert.equal(pubCfg.json.release.latestVersion, '0.1.3');
    assert.doesNotMatch(pubCfg.text, /VIP8888/);

    // Registration now enforces VIP8888 dynamically
    const badReg = await req('POST', '/api/auth/register', {
      body: { account: 'new_user1', password: 'password123', displayName: '家长A', role: 'parent' },
    });
    assert.equal(badReg.status, 403);
    const okReg = await req('POST', '/api/auth/register', {
      body: {
        account: 'new_user1',
        password: 'password123',
        displayName: '家长A',
        role: 'parent',
        inviteCode: 'VIP8888',
      },
    });
    assert.equal(okReg.status, 201);

    // Overview reflects user counts & global AI usage
    const ov = await req('GET', '/api/admin/overview', { token: admin.token });
    assert.equal(ov.status, 200);
    assert.equal(ov.json.stats.users, 3);
    assert.equal(ov.json.stats.disabledUsers, 1);
    assert.equal(ov.json.aiToday.chat, 2);
  } finally {
    await new Promise((resolve) => server.close(() => resolve()));
  }
});
