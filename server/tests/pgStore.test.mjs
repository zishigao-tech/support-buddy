import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { PgStore } from '../dist/pgStore.js';
import { StoreError } from '../dist/store.js';

function createMockPool(handler) {
  const queries = [];
  const exec = async (text, values = []) => {
    queries.push({ text, values });
    return handler(text, values);
  };
  return {
    queries,
    query: exec,
    async connect() {
      return {
        query: exec,
        release() {},
      };
    },
    async end() {},
  };
}

test('001_init.sql defines all Stage 3 tables idempotently', () => {
  const sql = readFileSync(new URL('../migrations/001_init.sql', import.meta.url), 'utf8');
  for (const table of [
    'schema_migrations',
    'users',
    'children',
    'child_members',
    'child_invites',
    'sessions',
    'child_blobs',
    'media_assets',
  ]) {
    assert.match(sql, new RegExp(`CREATE TABLE IF NOT EXISTS ${table}\\b`), `missing table ${table}`);
  }
  const sql2 = readFileSync(new URL('../migrations/002_admin_controls.sql', import.meta.url), 'utf8');
  assert.match(sql2, /CREATE TABLE IF NOT EXISTS app_settings\b/);
  assert.match(sql2, /ADD COLUMN IF NOT EXISTS disabled_at\b/);
});

test('PgStore maps unique violation 23505 to ACCOUNT_EXISTS and checks SQL params', async () => {
  const pool = createMockPool((text) => {
    if (text.includes('INSERT INTO users')) {
      const err = new Error('duplicate key');
      err.code = '23505';
      throw err;
    }
    return { rows: [], rowCount: 0 };
  });

  const store = new PgStore(pool);
  await assert.rejects(
    () =>
      store.createUser({
        id: 'usr_1',
        account: 'teacher1',
        displayName: '林老师',
        role: 'teacher',
        passwordHash: 'scrypt$a$b',
        now: 1000,
      }),
    (err) => err instanceof StoreError && err.code === 'ACCOUNT_EXISTS',
  );
  assert.equal(pool.queries[0].values.length, 7);
});

test('PgStore createChild executes atomic transaction with owner membership', async () => {
  const pool = createMockPool(() => ({ rows: [], rowCount: 1 }));
  const store = new PgStore(pool);

  const summary = await store.createChild('usr_1', {
    id: 'chd_1',
    name: '小宇',
    note: '备注',
    kidMemory: { nickname: '宇宝', interests: ['恐龙'] },
    now: 2000,
  });

  assert.equal(summary.memberRole, 'owner');
  assert.equal(summary.memberCount, 1);
  assert.equal(pool.queries[0].text, 'BEGIN');
  assert.match(pool.queries[1].text, /INSERT INTO children/);
  assert.equal(pool.queries[1].values.length, 6);
  assert.match(pool.queries[2].text, /INSERT INTO child_members/);
  assert.equal(pool.queries[2].values.length, 3);
  assert.equal(pool.queries[3].text, 'COMMIT');
});

test('PgStore redeemInvite locks invite row FOR UPDATE and rolls back on expired code', async () => {
  const pool = createMockPool((text) => {
    if (text.includes('FROM child_invites WHERE code = $1 FOR UPDATE')) {
      return {
        rows: [
          {
            code: 'ABCD1234',
            child_id: 'chd_1',
            role: 'parent',
            created_by: 'usr_1',
            expires_at: '1000',
            max_uses: 5,
            used_count: 0,
            revoked_at: null,
            created_at: '500',
          },
        ],
        rowCount: 1,
      };
    }
    if (text.includes('FROM children WHERE id = $1')) {
      return {
        rows: [
          {
            id: 'chd_1',
            name: '小宇',
            note: null,
            kid_memory: { interests: [] },
            created_by: 'usr_1',
            created_at: '500',
            updated_at: '500',
            deleted_at: null,
          },
        ],
        rowCount: 1,
      };
    }
    return { rows: [], rowCount: 0 };
  });

  const store = new PgStore(pool);
  await assert.rejects(
    () => store.redeemInvite('ABCD1234', 'usr_2', 2000),
    (err) => err instanceof StoreError && err.code === 'INVITE_EXPIRED',
  );
  assert.equal(pool.queries[0].text, 'BEGIN');
  assert.equal(pool.queries[pool.queries.length - 1].text, 'ROLLBACK');
});

test('PgStore pushSync locks session rows and skips stale revisions', async () => {
  const pool = createMockPool((text) => {
    if (text.includes('SELECT GREATEST')) {
      return { rows: [{ max_ts: '5000' }], rowCount: 1 };
    }
    if (text.includes('SELECT payload FROM sessions')) {
      return { rows: [{ payload: { id: 's1', updatedAt: 3000, rounds: [] } }], rowCount: 1 };
    }
    return { rows: [], rowCount: 1 };
  });

  const store = new PgStore(pool);
  const res = await store.pushSync(
    'chd_1',
    'usr_1',
    {
      sessions: [
        {
          module: 'expression',
          sessionId: 's1',
          targetId: 'K4',
          sessionDate: '2026-12-12',
          bySubject: '教师',
          payload: { id: 's1', updatedAt: 2000, rounds: [] },
        },
      ],
      blobs: [],
    },
    4000,
  );
  assert.equal(res.acceptedSessions, 0);
  assert.equal(res.skippedSessions, 1);
  assert.equal(res.serverTime, 5000);
  assert.equal(pool.queries[0].text, 'BEGIN');
  assert.equal(pool.queries[pool.queries.length - 1].text, 'COMMIT');
});
