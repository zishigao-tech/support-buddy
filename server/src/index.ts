import { createAiConfigFromEnv } from './aiProxy.js';
import { createApiServer } from './app.js';
import { MemoryStore } from './memoryStore.js';
import { createOssStoreFromEnv } from './oss.js';
import { PgStore } from './pgStore.js';

const port = Number(process.env.PORT || 3000);
const host = process.env.HOST || '0.0.0.0';
const databaseUrl = (process.env.DATABASE_URL || '').trim();
const jwtSecret = (process.env.JWT_SECRET || '').trim();
const isProd = process.env.NODE_ENV === 'production';

if (isProd || databaseUrl) {
  if (jwtSecret.length < 32) {
    console.error('[api] FATAL: JWT_SECRET must be at least 32 characters in production.');
    process.exit(1);
  }
}

const effectiveSecret = jwtSecret || 'dev-only-insecure-secret-change-in-production-32chars';
const store = databaseUrl ? new PgStore(databaseUrl) : new MemoryStore();

await store.init();

const ai = createAiConfigFromEnv(process.env);
const mediaStore = createOssStoreFromEnv(process.env);
const adminAccounts = (process.env.ADMIN_ACCOUNTS || '')
  .split(',')
  .map((s) => s.trim().toLowerCase())
  .filter(Boolean);

const server = createApiServer({
  store,
  jwtSecret: effectiveSecret,
  corsOrigin: process.env.CORS_ORIGIN || '',
  registrationInviteCode: (process.env.REGISTRATION_INVITE_CODE || '').trim(),
  adminAccounts,
  bootstrapFirstAdmin: !isProd && !databaseUrl && adminAccounts.length === 0,
  ai,
  mediaStore,
});

server.listen(port, host, () => {
  console.log(
    `[api] Support Buddy API listening on http://${host}:${port} (db=${store.kind}, ai=${Boolean(ai.apiKey)}, oss=${mediaStore.enabled})`,
  );
});

async function shutdown(signal: string) {
  console.log(`[api] received ${signal}, shutting down...`);
  server.close(async () => {
    await store.close();
    process.exit(0);
  });
}

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
