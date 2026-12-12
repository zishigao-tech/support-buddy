import type { ServerResponse } from 'node:http';
import { HttpError } from './http.js';
import type { DailyLimitOverrides } from './types.js';

export type QuotaBucket = 'chat' | 'speech' | 'image';

export interface AiProxyConfig {
  apiKey: string;
  chatBaseUrl: string;
  chatModel: string;
  mediaBaseUrl: string;
  ttsModel: string;
  asrModel: string;
  imageModel: string;
  dailyLimits: Record<QuotaBucket, number>;
  fetchImpl?: typeof fetch;
}

const DEFAULT_CHAT_BASE = 'https://token-plan.maas.qianwenaiapi.com/v1';
const DEFAULT_MEDIA_BASE = 'https://token-plan.maas.qianwenaiapi.com';
const TTS_PATH = '/api/v1/services/audio/tts/SpeechSynthesizer';
const MULTIMODAL_PATH = '/api/v1/services/aigc/multimodal-generation/generation';

const ALLOWED_MEDIA_HOST_SUFFIXES = [
  '.aliyuncs.com',
  '.qianwenaiapi.com',
  '.dashscope.aliyuncs.com',
];

export function createAiConfigFromEnv(env: NodeJS.ProcessEnv = process.env): AiProxyConfig {
  const num = (v: string | undefined, fallback: number) => {
    const parsed = Number(v);
    return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
  };
  return {
    apiKey: (env.AI_API_KEY || '').trim(),
    chatBaseUrl: (env.AI_CHAT_BASE_URL || DEFAULT_CHAT_BASE).trim().replace(/\/+$/, ''),
    chatModel: (env.AI_CHAT_MODEL || 'qwen3.5-plus').trim(),
    mediaBaseUrl: (env.AI_MEDIA_BASE_URL || DEFAULT_MEDIA_BASE).trim().replace(/\/+$/, ''),
    ttsModel: (env.AI_TTS_MODEL || 'qwen-audio-3.0-tts-plus').trim(),
    asrModel: (env.AI_ASR_MODEL || 'qwen-audio-3.0-asr-flash').trim(),
    imageModel: (env.AI_IMAGE_MODEL || 'wan2.7-image').trim(),
    dailyLimits: {
      chat: num(env.AI_DAILY_CHAT_LIMIT, 120),
      speech: num(env.AI_DAILY_SPEECH_LIMIT, 200),
      image: num(env.AI_DAILY_IMAGE_LIMIT, 20),
    },
  };
}

function beijingDayKey(nowMs: number): string {
  const bj = new Date(nowMs + 8 * 3600 * 1000);
  const y = bj.getUTCFullYear();
  const m = String(bj.getUTCMonth() + 1).padStart(2, '0');
  const d = String(bj.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * shortcut: in-memory daily AI quota resets on API restart;
 * move counter to a PostgreSQL table if strict billing quotas are required.
 */
export class DailyQuotaLimiter {
  private readonly counts = new Map<string, number>();
  private readonly limits: Record<QuotaBucket, number>;

  constructor(limits: Record<QuotaBucket, number>) {
    this.limits = limits;
  }

  private key(userId: string, bucket: QuotaBucket, nowMs: number): string {
    return `${beijingDayKey(nowMs)}:${userId}:${bucket}`;
  }

  status(userId: string, nowMs = Date.now(), overrides?: DailyLimitOverrides) {
    const read = (bucket: QuotaBucket) => {
      const used = this.counts.get(this.key(userId, bucket, nowMs)) ?? 0;
      const custom = overrides?.[bucket];
      const limit = typeof custom === 'number' && Number.isInteger(custom) && custom >= 0 ? custom : this.limits[bucket];
      return { used, limit, remaining: Math.max(0, limit - used) };
    };
    return {
      chat: read('chat'),
      speech: read('speech'),
      image: read('image'),
    };
  }

  globalSummary(nowMs = Date.now()): Record<QuotaBucket, number> {
    const prefix = `${beijingDayKey(nowMs)}:`;
    const totals: Record<QuotaBucket, number> = { chat: 0, speech: 0, image: 0 };
    for (const [k, count] of this.counts.entries()) {
      if (!k.startsWith(prefix)) continue;
      const bucket = k.slice(k.lastIndexOf(':') + 1) as QuotaBucket;
      if (bucket in totals) totals[bucket] += count;
    }
    return totals;
  }

  consume(
    userId: string,
    bucket: QuotaBucket,
    nowMs = Date.now(),
    overrides?: DailyLimitOverrides,
  ): void {
    const k = this.key(userId, bucket, nowMs);
    const used = this.counts.get(k) ?? 0;
    const custom = overrides?.[bucket];
    const limit = typeof custom === 'number' && Number.isInteger(custom) && custom >= 0 ? custom : this.limits[bucket];
    if (used >= limit) {
      throw new HttpError(
        429,
        'AI_DAILY_QUOTA_EXCEEDED',
        `今日 ${bucket} 额度已用完（上限 ${limit} 次/天），明天 0 点自动重置。`,
      );
    }
    this.counts.set(k, used + 1);
  }
}

export function isTrustedUpstreamMediaUrl(raw: string): URL | null {
  try {
    const url = new URL(raw);
    const host = url.hostname.toLowerCase();
    const allowed = ALLOWED_MEDIA_HOST_SUFFIXES.some(
      (suffix) => host.endsWith(suffix) || host === suffix.slice(1),
    );
    if (!allowed) return null;
    if (url.protocol === 'http:') {
      url.protocol = 'https:';
    }
    return url.protocol === 'https:' ? url : null;
  } catch {
    return null;
  }
}

export async function streamChatCompletion(
  cfg: AiProxyConfig,
  params: { messages: unknown[]; model?: string; temperature?: number },
  res: ServerResponse,
): Promise<void> {
  if (!cfg.apiKey) {
    throw new HttpError(503, 'AI_NOT_CONFIGURED', '服务端尚未配置 AI 模型密钥。');
  }
  const fetchFn = cfg.fetchImpl ?? globalThis.fetch;
  const upstreamRes = await fetchFn(`${cfg.chatBaseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${cfg.apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: params.model?.trim() || cfg.chatModel,
      messages: params.messages,
      stream: true,
      ...(typeof params.temperature === 'number' ? { temperature: params.temperature } : {}),
    }),
  });

  if (!upstreamRes.ok || !upstreamRes.body) {
    const text = await upstreamRes.text().catch(() => '');
    throw new HttpError(
      502,
      'UPSTREAM_AI_ERROR',
      `上游对话服务异常 (${upstreamRes.status}): ${text.slice(0, 160)}`,
    );
  }

  res.statusCode = 200;
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');

  const reader = upstreamRes.body.getReader();
  const dec = new TextDecoder();
  let buf = '';

  const emitChunk = (line: string) => {
    const trimmed = line.trim();
    if (!trimmed.startsWith('data:')) return;
    const raw = trimmed.slice(5).trim();
    if (!raw || raw === '[DONE]') return;
    try {
      const parsed = JSON.parse(raw) as {
        content?: string;
        choices?: Array<{ delta?: { content?: string }; message?: { content?: string } }>;
      };
      const delta =
        parsed.choices?.[0]?.delta?.content ??
        parsed.choices?.[0]?.message?.content ??
        parsed.content;
      if (typeof delta === 'string' && delta.length > 0) {
        res.write(`data: ${JSON.stringify({ content: delta })}\n\n`);
      }
    } catch {
      // ignore malformed SSE keep-alive chunks
    }
  };

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let idx = buf.indexOf('\n');
      while (idx >= 0) {
        emitChunk(buf.slice(0, idx));
        buf = buf.slice(idx + 1);
        idx = buf.indexOf('\n');
      }
    }
    if (buf.trim()) emitChunk(buf);
  } finally {
    res.end();
  }
}

export async function synthesizeSpeech(
  cfg: AiProxyConfig,
  params: { text: string; voice?: string; rate?: number; instruction?: string; model?: string },
): Promise<Buffer> {
  if (!cfg.apiKey) {
    throw new HttpError(503, 'AI_NOT_CONFIGURED', '服务端尚未配置语音服务密钥。');
  }
  const fetchFn = cfg.fetchImpl ?? globalThis.fetch;
  const input: Record<string, unknown> = {
    text: params.text,
    voice: params.voice?.trim() || 'Cherry',
    format: 'mp3',
    sample_rate: 24000,
  };
  if (typeof params.rate === 'number' && Number.isFinite(params.rate)) {
    input.rate = Math.min(2, Math.max(0.5, params.rate));
  }
  if (params.instruction?.trim()) {
    input.instruction = params.instruction.trim().slice(0, 200);
  }

  const res = await fetchFn(`${cfg.mediaBaseUrl}${TTS_PATH}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${cfg.apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: params.model?.trim() || cfg.ttsModel,
      input,
    }),
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new HttpError(502, 'UPSTREAM_TTS_ERROR', `语音合成失败 (${res.status}): ${detail.slice(0, 140)}`);
  }

  const json = (await res.json()) as {
    output?: { audio?: { data?: string; url?: string } };
  };
  const inlineData = json.output?.audio?.data;
  if (typeof inlineData === 'string' && inlineData) {
    return Buffer.from(inlineData, 'base64');
  }
  const audioUrl = json.output?.audio?.url;
  if (typeof audioUrl === 'string' && audioUrl) {
    const safeUrl = isTrustedUpstreamMediaUrl(audioUrl);
    if (!safeUrl) {
      throw new HttpError(502, 'UNTRUSTED_MEDIA_URL', '上游返回的音频地址不在允许域名内。');
    }
    const dl = await fetchFn(safeUrl.toString());
    if (!dl.ok) throw new HttpError(502, 'UPSTREAM_TTS_ERROR', `下载合成音频失败 (${dl.status})`);
    return Buffer.from(await dl.arrayBuffer());
  }
  throw new HttpError(502, 'UPSTREAM_TTS_ERROR', '语音服务未返回有效音频。');
}

export async function transcribeSpeech(
  cfg: AiProxyConfig,
  params: { audioBase64: string; mimeType?: string; languageHints?: string[]; model?: string },
): Promise<string> {
  if (!cfg.apiKey) {
    throw new HttpError(503, 'AI_NOT_CONFIGURED', '服务端尚未配置语音识别密钥。');
  }
  const fetchFn = cfg.fetchImpl ?? globalThis.fetch;
  const mime = params.mimeType?.trim() || 'audio/wav';
  const dataUrl = params.audioBase64.startsWith('data:')
    ? params.audioBase64
    : `data:${mime};base64,${params.audioBase64}`;

  const res = await fetchFn(`${cfg.mediaBaseUrl}${MULTIMODAL_PATH}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${cfg.apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: params.model?.trim() || cfg.asrModel,
      input: {
        messages: [
          {
            role: 'user',
            content: [{ type: 'input_audio', input_audio: { data: dataUrl } }],
          },
        ],
      },
      parameters: {
        asr_options: {
          language_hints: params.languageHints?.length ? params.languageHints.slice(0, 3) : ['zh'],
        },
      },
    }),
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new HttpError(502, 'UPSTREAM_ASR_ERROR', `语音识别失败 (${res.status}): ${detail.slice(0, 140)}`);
  }

  const json = (await res.json()) as {
    output?: {
      choices?: Array<{
        message?: { content?: string | Array<{ text?: string }> };
      }>;
    };
  };
  const content = json.output?.choices?.[0]?.message?.content;
  if (typeof content === 'string') return content.trim();
  if (Array.isArray(content)) {
    return content
      .map((item) => (typeof item?.text === 'string' ? item.text : ''))
      .join('')
      .trim();
  }
  return '';
}

export async function generateImage(
  cfg: AiProxyConfig,
  params: { prompt: string; size?: string; referenceImageDataUrl?: string; model?: string },
): Promise<{ body: Buffer; mimeType: string }> {
  if (!cfg.apiKey) {
    throw new HttpError(503, 'AI_NOT_CONFIGURED', '服务端尚未配置生图服务密钥。');
  }
  const fetchFn = cfg.fetchImpl ?? globalThis.fetch;
  const content: Array<Record<string, string>> = [];
  if (params.referenceImageDataUrl?.trim()) {
    content.push({ image: params.referenceImageDataUrl.trim() });
  }
  content.push({ text: params.prompt.trim() });

  const res = await fetchFn(`${cfg.mediaBaseUrl}${MULTIMODAL_PATH}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${cfg.apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: params.model?.trim() || cfg.imageModel,
      input: {
        messages: [{ role: 'user', content }],
      },
      parameters: {
        n: 1,
        size: params.size?.trim() || '1K',
        watermark: false,
      },
    }),
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new HttpError(502, 'UPSTREAM_IMAGE_ERROR', `生图失败 (${res.status}): ${detail.slice(0, 140)}`);
  }

  const json = (await res.json()) as {
    output?: {
      choices?: Array<{
        message?: { content?: Array<{ image?: string }> };
      }>;
    };
  };
  const imageRef = json.output?.choices?.[0]?.message?.content?.find(
    (c) => typeof c?.image === 'string' && c.image,
  )?.image;
  if (!imageRef) {
    throw new HttpError(502, 'UPSTREAM_IMAGE_ERROR', '生图服务未返回图片。');
  }

  if (imageRef.startsWith('data:image/')) {
    const match = /^data:(image\/[a-z0-9.+-]+);base64,(.+)$/i.exec(imageRef);
    if (!match) throw new HttpError(502, 'UPSTREAM_IMAGE_ERROR', '生图返回的图片数据格式无效。');
    return { mimeType: match[1].toLowerCase(), body: Buffer.from(match[2], 'base64') };
  }

  const safeUrl = isTrustedUpstreamMediaUrl(imageRef);
  if (!safeUrl) {
    throw new HttpError(502, 'UNTRUSTED_MEDIA_URL', '上游返回的图片地址不在允许域名内。');
  }
  const dl = await fetchFn(safeUrl.toString());
  if (!dl.ok) throw new HttpError(502, 'UPSTREAM_IMAGE_ERROR', `下载生成图片失败 (${dl.status})`);
  const mimeType = (dl.headers.get('content-type') || 'image/png').split(';')[0].trim().toLowerCase();
  return { mimeType, body: Buffer.from(await dl.arrayBuffer()) };
}
