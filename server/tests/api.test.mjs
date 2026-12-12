import assert from 'node:assert/strict';
import test from 'node:test';
import { createApiServer } from '../dist/app.js';
import { MemoryStore } from '../dist/memoryStore.js';

const JWT_SECRET = 'test-secret-key-at-least-32-bytes-long-123456';

async function startTestServer(extra = {}) {
  let fakeNow = Date.UTC(2026, 11, 12, 12, 0, 0);
  const store = new MemoryStore();
  await store.init();
  const server = createApiServer({
    store,
    jwtSecret: JWT_SECRET,
    corsOrigin: 'http://localhost:1420',
    registrationInviteCode: 'BETA2026',
    tokenTtlSeconds: 3600,
    now: () => fakeNow,
    ...extra,
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  async function req(method, path, { body, token, headers = {} } = {}) {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...headers,
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    const json = text ? JSON.parse(text) : null;
    return { status: res.status, headers: res.headers, json };
  }

  return {
    req,
    advanceMs: (ms) => {
      fakeNow += ms;
    },
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
      }),
  };
}

test('health, auth registration/login, rate limit, and token expiry', async () => {
  const ctx = await startTestServer();
  try {
    const health = await ctx.req('GET', '/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.json.ok, true);
    assert.equal(health.json.db, 'memory');

    // Registration gate rejects wrong/missing code
    const rejected = await ctx.req('POST', '/api/auth/register', {
      body: {
        account: '13800138000',
        password: 'password123',
        displayName: '林老师',
        role: 'teacher',
      },
    });
    assert.equal(rejected.status, 403);
    assert.equal(rejected.json.error.code, 'REGISTRATION_CLOSED');

    // Weak password rejected
    const weak = await ctx.req('POST', '/api/auth/register', {
      body: {
        account: '13800138000',
        password: '123',
        displayName: '林老师',
        role: 'teacher',
        inviteCode: 'BETA2026',
      },
    });
    assert.equal(weak.status, 400);

    // Register succeeds
    const reg = await ctx.req('POST', '/api/auth/register', {
      body: {
        account: '13800138000',
        password: 'password123',
        displayName: '林老师',
        role: 'teacher',
        inviteCode: 'BETA2026',
      },
    });
    assert.equal(reg.status, 201);
    assert.ok(reg.json.token);
    assert.equal(reg.json.user.role, 'teacher');
    assert.equal(reg.json.user.passwordHash, undefined);

    // Duplicate account fails with 409
    const dup = await ctx.req('POST', '/api/auth/register', {
      body: {
        account: '13800138000',
        password: 'password456',
        displayName: '林老师2',
        role: 'teacher',
        inviteCode: 'BETA2026',
      },
    });
    assert.equal(dup.status, 409);

    // /api/auth/me works
    const me = await ctx.req('GET', '/api/auth/me', { token: reg.json.token });
    assert.equal(me.status, 200);
    assert.equal(me.json.user.displayName, '林老师');

    // Login brute-force protection triggers on 11th attempt
    for (let i = 0; i < 10; i += 1) {
      const bad = await ctx.req('POST', '/api/auth/login', {
        body: { account: '13800138000', password: 'wrong-password' },
      });
      assert.equal(bad.status, 401);
    }
    const blocked = await ctx.req('POST', '/api/auth/login', {
      body: { account: '13800138000', password: 'password123' },
    });
    assert.equal(blocked.status, 429);

    // After 16 minutes, login succeeds again
    ctx.advanceMs(16 * 60 * 1000);
    const login = await ctx.req('POST', '/api/auth/login', {
      body: { account: '13800138000', password: 'password123' },
    });
    assert.equal(login.status, 200);

    // Token expires after TTL (3600s)
    ctx.advanceMs(3601 * 1000);
    const expired = await ctx.req('GET', '/api/auth/me', { token: login.json.token });
    assert.equal(expired.status, 401);
    assert.equal(expired.json.error.code, 'INVALID_TOKEN');
  } finally {
    await ctx.close();
  }
});

test('child CRUD, invite binding, data isolation, and role permissions', async () => {
  const ctx = await startTestServer({ registrationInviteCode: '' });
  try {
    const regTeacher = await ctx.req('POST', '/api/auth/register', {
      body: { account: 'teacher_lin', password: 'password123', displayName: '林老师', role: 'teacher' },
    });
    const regParent = await ctx.req('POST', '/api/auth/register', {
      body: { account: 'parent_chen', password: 'password123', displayName: '小宇妈妈', role: 'parent' },
    });
    const regStranger = await ctx.req('POST', '/api/auth/register', {
      body: { account: 'stranger_01', password: 'password123', displayName: '路人', role: 'teacher' },
    });

    const teacherToken = regTeacher.json.token;
    const parentToken = regParent.json.token;
    const strangerToken = regStranger.json.token;

    // Teacher creates child
    const created = await ctx.req('POST', '/api/children', {
      token: teacherToken,
      body: {
        name: '小宇',
        note: '周二/周四下午课',
        kidMemory: { nickname: '宇宝', interests: ['恐龙', '火车'] },
      },
    });
    assert.equal(created.status, 201);
    const childId = created.json.child.id;
    assert.equal(created.json.child.memberRole, 'owner');
    assert.equal(created.json.child.memberCount, 1);

    // Stranger cannot see or access child (404 prevents enumeration)
    const strangerList = await ctx.req('GET', '/api/children', { token: strangerToken });
    assert.equal(strangerList.json.children.length, 0);
    const strangerPatch = await ctx.req('PATCH', `/api/children/${childId}`, {
      token: strangerToken,
      body: { name: '篡改' },
    });
    assert.equal(strangerPatch.status, 404);
    const strangerMembers = await ctx.req('GET', `/api/children/${childId}/members`, {
      token: strangerToken,
    });
    assert.equal(strangerMembers.status, 404);

    // Teacher creates 1-use parent invite code valid for 2 hours
    const invRes = await ctx.req('POST', `/api/children/${childId}/invites`, {
      token: teacherToken,
      body: { role: 'parent', maxUses: 1, expiresInHours: 2 },
    });
    assert.equal(invRes.status, 201);
    const code = invRes.json.invite.code;
    assert.equal(code.length, 8);

    // Parent joins using formatted lowercase code with hyphen
    const formattedCode = `${code.slice(0, 4).toLowerCase()}-${code.slice(4).toLowerCase()}`;
    const joinRes = await ctx.req('POST', '/api/children/join', {
      token: parentToken,
      body: { code: formattedCode },
    });
    assert.equal(joinRes.status, 200);
    assert.equal(joinRes.json.alreadyMember, false);
    assert.equal(joinRes.json.child.memberRole, 'parent');
    assert.equal(joinRes.json.child.memberCount, 2);

    // Re-joining by same parent is idempotent
    const rejoin = await ctx.req('POST', '/api/children/join', {
      token: parentToken,
      body: { code },
    });
    assert.equal(rejoin.status, 200);
    assert.equal(rejoin.json.alreadyMember, true);

    // Stranger cannot reuse exhausted code
    const exhausted = await ctx.req('POST', '/api/children/join', {
      token: strangerToken,
      body: { code },
    });
    assert.equal(exhausted.status, 410);
    assert.equal(exhausted.json.error.code, 'INVITE_EXHAUSTED');

    // Parent can update kidMemory, but cannot create invites or delete child
    const parentPatch = await ctx.req('PATCH', `/api/children/${childId}`, {
      token: parentToken,
      body: { kidMemory: { nickname: '宇宝', interests: ['恐龙', '消防车'] } },
    });
    assert.equal(parentPatch.status, 200);
    assert.deepEqual(parentPatch.json.child.kidMemory.interests, ['恐龙', '消防车']);

    const parentInvite = await ctx.req('POST', `/api/children/${childId}/invites`, {
      token: parentToken,
      body: { role: 'parent' },
    });
    assert.equal(parentInvite.status, 403);

    const parentDelChild = await ctx.req('DELETE', `/api/children/${childId}`, {
      token: parentToken,
    });
    assert.equal(parentDelChild.status, 403);

    // Revoked & expired invites return 410
    const inv2 = await ctx.req('POST', `/api/children/${childId}/invites`, {
      token: teacherToken,
      body: { role: 'teacher', expiresInHours: 1 },
    });
    const rev = await ctx.req('DELETE', `/api/children/${childId}/invites/${inv2.json.invite.code}`, {
      token: teacherToken,
    });
    assert.equal(rev.status, 200);
    const joinRevoked = await ctx.req('POST', '/api/children/join', {
      token: strangerToken,
      body: { code: inv2.json.invite.code },
    });
    assert.equal(joinRevoked.status, 410);
    assert.equal(joinRevoked.json.error.code, 'INVITE_REVOKED');

    const inv3 = await ctx.req('POST', `/api/children/${childId}/invites`, {
      token: teacherToken,
      body: { role: 'teacher', expiresInHours: 1 },
    });
    ctx.advanceMs(2 * 3600 * 1000);
    // Refresh tokens after advancing clock (TTL=3600s)
    const freshTeacher = (
      await ctx.req('POST', '/api/auth/login', {
        body: { account: 'teacher_lin', password: 'password123' },
      })
    ).json.token;
    const freshParent = (
      await ctx.req('POST', '/api/auth/login', {
        body: { account: 'parent_chen', password: 'password123' },
      })
    ).json.token;
    const freshStranger = (
      await ctx.req('POST', '/api/auth/login', {
        body: { account: 'stranger_01', password: 'password123' },
      })
    ).json.token;

    const joinExpired = await ctx.req('POST', '/api/children/join', {
      token: freshStranger,
      body: { code: inv3.json.invite.code },
    });
    assert.equal(joinExpired.status, 410);
    assert.equal(joinExpired.json.error.code, 'INVITE_EXPIRED');

    // Last owner cannot be removed
    const removeOwner = await ctx.req(
      'DELETE',
      `/api/children/${childId}/members/${regTeacher.json.user.id}`,
      { token: freshTeacher },
    );
    assert.equal(removeOwner.status, 400);
    assert.equal(removeOwner.json.error.code, 'LAST_OWNER');

    // Owner removes parent -> parent loses access
    const removeParent = await ctx.req(
      'DELETE',
      `/api/children/${childId}/members/${regParent.json.user.id}`,
      { token: freshTeacher },
    );
    assert.equal(removeParent.status, 200);
    const parentAfterRemove = await ctx.req('GET', `/api/children/${childId}/members`, {
      token: freshParent,
    });
    assert.equal(parentAfterRemove.status, 404);

    // Owner soft-deletes child -> disappears from list
    const delChild = await ctx.req('DELETE', `/api/children/${childId}`, {
      token: freshTeacher,
    });
    assert.equal(delChild.status, 200);
    const teacherAfterDel = await ctx.req('GET', '/api/children', { token: freshTeacher });
    assert.equal(teacherAfterDel.json.children.length, 0);
  } finally {
    await ctx.close();
  }
});

test('two-way sync push/pull: offline late push, conflict resolution, and isolation', async () => {
  const ctx = await startTestServer({ registrationInviteCode: '' });
  try {
    const teacher = (
      await ctx.req('POST', '/api/auth/register', {
        body: { account: 'sync_teacher', password: 'password123', displayName: '林老师', role: 'teacher' },
      })
    ).json;
    const parent = (
      await ctx.req('POST', '/api/auth/register', {
        body: { account: 'sync_parent', password: 'password123', displayName: '妈妈', role: 'parent' },
      })
    ).json;
    const stranger = (
      await ctx.req('POST', '/api/auth/register', {
        body: { account: 'sync_stranger', password: 'password123', displayName: '外人', role: 'teacher' },
      })
    ).json;

    const child = (
      await ctx.req('POST', '/api/children', {
        token: teacher.token,
        body: { name: '小宇', kidMemory: { nickname: '宇宝', interests: ['恐龙'] } },
      })
    ).json.child;

    const inv = (
      await ctx.req('POST', `/api/children/${child.id}/invites`, {
        token: teacher.token,
        body: { role: 'parent' },
      })
    ).json.invite;
    await ctx.req('POST', '/api/children/join', {
      token: parent.token,
      body: { code: inv.code },
    });

    // Stranger cannot push or pull
    const strangerPull = await ctx.req('GET', `/api/children/${child.id}/sync/pull?since=0`, {
      token: stranger.token,
    });
    assert.equal(strangerPull.status, 404);
    const strangerPush = await ctx.req('POST', `/api/children/${child.id}/sync/push`, {
      token: stranger.token,
      body: { sessions: [] },
    });
    assert.equal(strangerPush.status, 404);

    // Teacher pushes session s1 + learning_moments blob
    const push1 = await ctx.req('POST', `/api/children/${child.id}/sync/push`, {
      token: teacher.token,
      body: {
        sessions: [
          {
            module: 'expression',
            payload: {
              id: 'sess-1',
              student: '小宇',
              date: '2026-12-12',
              sessionNo: 1,
              topic: '复述通知',
              targetId: 'K4',
              by: '教师',
              rounds: [{ taskId: 'K4-t1', ask: 'A', answer: 'B', checks: [], checksHit: [], achievement: 'independent' }],
              score: 2,
              threeLines: { did: '', achieved: '', stuck: '' },
              highlight: '',
              nextStep: '',
              createdAt: 1000,
              updatedAt: 2000,
            },
          },
        ],
        blobs: [{ kind: 'learning_moments', value: [{ id: 'm1', quote: '主动说谢谢' }], clientUpdatedAt: 2000 }],
      },
    });
    assert.equal(push1.status, 200);
    assert.equal(push1.json.acceptedSessions, 1);
    assert.equal(push1.json.acceptedBlobs, 1);
    const teacherCursor = push1.json.serverTime;

    // Parent pulls since=0 -> gets s1 + blob
    const pull1 = await ctx.req('GET', `/api/children/${child.id}/sync/pull?since=0`, {
      token: parent.token,
    });
    assert.equal(pull1.status, 200);
    assert.equal(pull1.json.sessions.length, 1);
    assert.equal(pull1.json.sessions[0].sessionId, 'sess-1');
    assert.equal(pull1.json.blobs.length, 1);

    // Parent pushes an OFFLINE session with an OLDER client createdAt (500) AND an older stale overwrite of sess-1 (updatedAt: 1500)
    const push2 = await ctx.req('POST', `/api/children/${child.id}/sync/push`, {
      token: parent.token,
      body: {
        sessions: [
          {
            module: 'expression',
            payload: {
              id: 'sess-1',
              student: '小宇',
              date: '2026-12-12',
              sessionNo: 1,
              topic: '旧版本',
              targetId: 'K4',
              by: '教师',
              rounds: [],
              score: 0,
              threeLines: { did: '', achieved: '', stuck: '' },
              highlight: '',
              nextStep: '',
              createdAt: 1000,
              updatedAt: 1500,
            },
          },
          {
            module: 'life',
            payload: {
              id: 'sess-offline-parent',
              student: '小宇',
              date: '2026-12-11',
              sessionNo: 2,
              topic: '洗手',
              targetId: 'L1',
              by: '家长',
              rounds: [],
              score: 2,
              threeLines: { did: '', achieved: '', stuck: '' },
              highlight: '',
              nextStep: '',
              createdAt: 500,
              updatedAt: 500,
            },
          },
        ],
      },
    });
    assert.equal(push2.status, 200);
    assert.equal(push2.json.acceptedSessions, 1, 'offline new session accepted');
    assert.equal(push2.json.skippedSessions, 1, 'stale sess-1 rejected');

    // Teacher pulls incrementally with teacherCursor -> receives Parent's offline session despite older client timestamp
    const pull2 = await ctx.req('GET', `/api/children/${child.id}/sync/pull?since=${teacherCursor}`, {
      token: teacher.token,
    });
    assert.equal(pull2.status, 200);
    assert.equal(pull2.json.sessions.length, 1);
    assert.equal(pull2.json.sessions[0].sessionId, 'sess-offline-parent');
    assert.equal(pull2.json.sessions[0].module, 'life');
  } finally {
    await ctx.close();
  }
});
