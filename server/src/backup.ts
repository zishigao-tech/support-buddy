/**
 * 从 stdin 读取压缩后的 pg_dump 字节流，上传至阿里云 OSS `backups/` 目录，
 * 并将本次备份状态写入 PostgreSQL `app_settings.lastBackup` 供超管后台展示。
 */
import { createOssStoreFromEnv } from './oss.js';
import { PgStore } from './pgStore.js';

function beijingStamp(now = new Date()): string {
  const bj = new Date(now.getTime() + 8 * 3600 * 1000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${bj.getUTCFullYear()}-${pad(bj.getUTCMonth() + 1)}-${pad(bj.getUTCDate())}-${pad(bj.getUTCHours())}${pad(bj.getUTCMinutes())}`;
}

async function readStdin(): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

async function main() {
  const oss = createOssStoreFromEnv(process.env);
  const databaseUrl = (process.env.DATABASE_URL || '').trim();
  const pgStore = databaseUrl ? new PgStore(databaseUrl) : null;
  const now = Date.now();
  const ossKey = `backups/supportbuddy-${beijingStamp(new Date(now))}.dump.gz`;

  try {
    if (!oss.enabled) {
      throw new Error('未配置 OSS_BUCKET / OSS_ACCESS_KEY_ID / OSS_ACCESS_KEY_SECRET');
    }
    const payload = await readStdin();
    if (payload.length === 0) {
      throw new Error('stdin 备份内容为空');
    }
    await oss.putObject(ossKey, payload, 'application/gzip');
    if (pgStore) {
      await pgStore.setAppSetting(
        'lastBackup',
        { at: now, ossKey, sizeBytes: payload.length, ok: true },
        'system:backup',
        now,
      );
    }
    console.log(`[backup] OK: ${ossKey} (${payload.length} bytes)`);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (pgStore) {
      await pgStore
        .setAppSetting(
          'lastBackup',
          { at: now, ossKey, sizeBytes: 0, ok: false, error: message.slice(0, 200) },
          'system:backup',
          now,
        )
        .catch(() => {});
    }
    console.error(`[backup] FAILED: ${message}`);
    process.exitCode = 1;
  } finally {
    if (pgStore) await pgStore.close();
  }
}

void main();
