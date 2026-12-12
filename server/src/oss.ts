import { createHmac } from 'node:crypto';

export interface OssConfig {
  bucket: string;
  /** 建议北京服务器使用内网节点：oss-cn-beijing-internal.aliyuncs.com */
  endpoint: string;
  accessKeyId: string;
  accessKeySecret: string;
}

export interface MediaObjectStore {
  readonly enabled: boolean;
  readonly kind: 'oss' | 'memory';
  putObject(key: string, body: Buffer, contentType: string): Promise<void>;
  getObject(key: string): Promise<{ body: Buffer; contentType: string } | null>;
}

/** 阿里云 OSS V1 HMAC-SHA1 请求签名（零第三方 SDK 依赖） */
export function buildOssAuthorization(params: {
  method: 'GET' | 'PUT' | 'DELETE';
  bucket: string;
  key: string;
  contentType?: string;
  dateGmt: string;
  accessKeyId: string;
  accessKeySecret: string;
}): string {
  const cleanKey = params.key.replace(/^\/+/, '');
  const stringToSign = [
    params.method,
    '',
    params.contentType || '',
    params.dateGmt,
    `/${params.bucket}/${cleanKey}`,
  ].join('\n');
  const sig = createHmac('sha1', params.accessKeySecret).update(stringToSign).digest('base64');
  return `OSS ${params.accessKeyId}:${sig}`;
}

export class AliyunOssStore implements MediaObjectStore {
  readonly enabled = true;
  readonly kind = 'oss' as const;
  private readonly cfg: OssConfig;
  private readonly fetchImpl: typeof fetch;

  constructor(cfg: OssConfig, fetchImpl: typeof fetch = globalThis.fetch) {
    this.cfg = {
      bucket: cfg.bucket.trim(),
      endpoint: cfg.endpoint.trim().replace(/^https?:\/\//, '').replace(/\/+$/, ''),
      accessKeyId: cfg.accessKeyId.trim(),
      accessKeySecret: cfg.accessKeySecret.trim(),
    };
    this.fetchImpl = fetchImpl;
  }

  private objectUrl(key: string): string {
    const cleanKey = key.replace(/^\/+/, '');
    const encoded = cleanKey.split('/').map(encodeURIComponent).join('/');
    return `https://${this.cfg.bucket}.${this.cfg.endpoint}/${encoded}`;
  }

  async putObject(key: string, body: Buffer, contentType: string): Promise<void> {
    const cleanKey = key.replace(/^\/+/, '');
    const dateGmt = new Date().toUTCString();
    const auth = buildOssAuthorization({
      method: 'PUT',
      bucket: this.cfg.bucket,
      key: cleanKey,
      contentType,
      dateGmt,
      accessKeyId: this.cfg.accessKeyId,
      accessKeySecret: this.cfg.accessKeySecret,
    });

    const res = await this.fetchImpl(this.objectUrl(cleanKey), {
      method: 'PUT',
      headers: {
        Date: dateGmt,
        'Content-Type': contentType,
        Authorization: auth,
      },
      body: new Uint8Array(body),
    });

    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      throw new Error(`OSS PUT 失败 (${res.status}): ${detail.slice(0, 200)}`);
    }
  }

  async getObject(key: string): Promise<{ body: Buffer; contentType: string } | null> {
    const cleanKey = key.replace(/^\/+/, '');
    const dateGmt = new Date().toUTCString();
    const auth = buildOssAuthorization({
      method: 'GET',
      bucket: this.cfg.bucket,
      key: cleanKey,
      dateGmt,
      accessKeyId: this.cfg.accessKeyId,
      accessKeySecret: this.cfg.accessKeySecret,
    });

    const res = await this.fetchImpl(this.objectUrl(cleanKey), {
      method: 'GET',
      headers: {
        Date: dateGmt,
        Authorization: auth,
      },
    });

    if (res.status === 404) return null;
    if (!res.ok) {
      throw new Error(`OSS GET 失败 (${res.status})`);
    }
    const buf = Buffer.from(await res.arrayBuffer());
    return {
      body: buf,
      contentType: res.headers.get('content-type') || 'application/octet-stream',
    };
  }
}

/** 未配置 OSS 密钥或单测场景的轻量内存存储 */
export class MemoryMediaStore implements MediaObjectStore {
  readonly enabled: boolean;
  readonly kind = 'memory' as const;
  private readonly items = new Map<string, { body: Buffer; contentType: string }>();

  constructor(enabled = false) {
    this.enabled = enabled;
  }

  async putObject(key: string, body: Buffer, contentType: string): Promise<void> {
    this.items.set(key, { body: Buffer.from(body), contentType });
  }

  async getObject(key: string): Promise<{ body: Buffer; contentType: string } | null> {
    const hit = this.items.get(key);
    return hit ? { body: Buffer.from(hit.body), contentType: hit.contentType } : null;
  }
}

export function createOssStoreFromEnv(env: NodeJS.ProcessEnv = process.env): MediaObjectStore {
  const bucket = (env.OSS_BUCKET || '').trim();
  const endpoint = (env.OSS_ENDPOINT || 'oss-cn-beijing-internal.aliyuncs.com').trim();
  const accessKeyId = (env.OSS_ACCESS_KEY_ID || '').trim();
  const accessKeySecret = (env.OSS_ACCESS_KEY_SECRET || '').trim();
  if (bucket && accessKeyId && accessKeySecret) {
    return new AliyunOssStore({ bucket, endpoint, accessKeyId, accessKeySecret });
  }
  return new MemoryMediaStore(false);
}
