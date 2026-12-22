import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes, randomUUID } from 'node:crypto';
import http from 'node:http';

const BRIDGE = 'http://127.0.0.1:8000/api/integrations/together-notes/ai/';
const DEFAULT_MODEL = 'gpt-5.4-mini';
const MODEL = /^gpt-[a-z0-9][a-z0-9.-]{0,78}$/;
const NON_CHAT = /(?:^|-)(?:image|audio|realtime|transcribe|tts|search|embedding|moderation|codex)(?:-|$)/;
const MIB = 1024 * 1024;
const MAX_PHOTO_BYTES = 1.25 * MIB;
const MAX_GENERATED_BYTES = 100 * MIB;
const MAX_THREADS = 50;
const MAX_MESSAGES = 100;
const MAX_GENERATED_IMAGES = 50;
const MAX_JOBS = 512;
const MAX_PENDING_JOBS = 16;
const JOB_TTL = 15 * 60_000;
const DRAW_TIMEOUT = 620_000;

export class AiChatError extends Error {
  constructor(status, message, code = 'HTTP_' + status) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function fail(status, message, code) {
  throw new AiChatError(status, message, code);
}

// A bad OpenAI key must not return the 401 reserved for an expired notes login.
const BRIDGE_ERRORS = new Map([
  ['quota_exhausted', [402, 'OpenAI API 额度不足，请检查余额和支出上限']],
  ['invalid_key', [400, 'OpenAI API Key 无效或已失效，请在模型设置中更新']],
  ['rate_limited', [429, 'OpenAI 请求过于频繁，请稍后再试']],
  ['relay_offline', [503, '中转电脑离线，请联系站长启动中转助手']],
  ['relay_proxy_unavailable', [503, '中转电脑的网络代理连接失败，请检查代理是否运行。']],
  ['relay_busy', [503, '中转服务繁忙，请稍后再试']],
  ['relay_blocked', [403, '此账号的网站中转权限已暂停，请联系站长']],
  ['permission_denied', [403, '当前 OpenAI 项目没有访问该模型的权限']],
  ['provider_slow', [504, '等待模型响应超时，请先查看对话历史，避免重复发送']],
  ['network_error', [502, '中转网络连接异常，未自动重试']],
  ['content_rejected', [400, '模型拒绝了这次请求，请修改描述或换一张参考图']],
  ['invalid_request', [400, '模型请求参数无效，请检查输入和附件']],
  ['provider_error', [502, '模型服务异常，未自动重试']],
]);

function bridgeFailure(code, message) {
  const [status, fallback] = BRIDGE_ERRORS.get(code);
  fail(status, message || fallback, code);
}

function fields(object, allowed) {
  if (!object || typeof object !== 'object' || Array.isArray(object) ||
      Object.keys(object).some(name => !allowed.includes(name))) {
    fail(400, '请求参数无效');
  }
}

function isChatModel(value) {
  return typeof value === 'string' && MODEL.test(value) && !NON_CHAT.test(value);
}

function modelId(value) {
  if (!isChatModel(value)) fail(400, '请输入有效的 GPT 对话模型名称');
  return value;
}

// Keep the credential bound to the notes account even if two ciphertexts are swapped.
function credentialKey(token, owner) {
  if (!token) fail(503, '网站中转尚未配置');
  return hkdfSync('sha256', token, owner, 'together-notes/ai-chat/v1', 32);
}

function encrypt(token, owner, key) {
  if (typeof key !== 'string' || !/^[!-~]{8,1024}$/.test(key)) fail(400, '请检查 OpenAI API Key 的格式');
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', credentialKey(token, owner), iv);
  cipher.setAAD(Buffer.from(owner));
  const data = Buffer.concat([cipher.update(key, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), data]);
}

function decrypt(token, owner, secret) {
  if (!secret) fail(400, '请先在 AI 设置中保存自己的 OpenAI API Key');
  const key = credentialKey(token, owner);
  try {
    const cipher = createDecipheriv('aes-256-gcm', key, secret.subarray(0, 12));
    cipher.setAAD(Buffer.from(owner));
    cipher.setAuthTag(secret.subarray(12, 28));
    return Buffer.concat([cipher.update(secret.subarray(28)), cipher.final()]).toString('utf8');
  } catch {
    fail(409, '无法读取个人密钥，请重新保存 API Key');
  }
}

function mediaBytes(data, limit) {
  if (!data || typeof data !== 'string') fail(400, '请选择有效的媒体文件');
  if (data.length > Math.ceil(limit / 3) * 4) fail(413, '文件过大，请压缩图片或缩短录音');
  const bytes = Buffer.from(data, 'base64');
  if (bytes.length > limit) fail(413, '文件过大，请压缩图片或缩短录音');
  if (bytes.length < 12 || bytes.toString('base64') !== data) fail(400, '媒体数据无效');
  return bytes;
}

function isJpeg(bytes) {
  return bytes.length >= 12 && bytes.readUIntBE(0, 3) === 0xffd8ff && bytes.readUInt16BE(bytes.length - 2) === 0xffd9;
}

function jpegJson(bytes) {
  return { data: bytes.toString('base64'), mime: 'image/jpeg' };
}

// Node fetch has its own five-minute header timeout. For long draws use
// the same deadline as the persisted job and one fixed, local POST only.
function postDrawing({ headers, signal, body }) {
  return new Promise((resolve, reject) => {
    const request = http.request(BRIDGE + 'draw', { method: 'POST', headers, signal, agent: false }, response => {
      const status = response.statusCode;
      resolve({ status, ok: status >= 200 && status < 300, headers: new Headers(response.headers), body: response });
    });
    request.on('error', reject);
    request.end(body);
  });
}

// Stock normally sends a Content-Length and the original JPEG. Reject large
// declared sizes before allocating, and check actual bytes even for streams.
async function drawingResponse(response) {
  const binary = response.ok && /^image\/jpeg(?:;|$)/i.test(response.headers.get('content-type') || '');
  // Older bridges return a base64 string inside a small JSON envelope.
  const limit = !response.ok ? 16 * 1024 : binary ? MAX_GENERATED_BYTES : Math.ceil(MAX_GENERATED_BYTES / 3) * 4 + 1024;
  const length = response.headers.get('content-length');
  const size = length === null ? null : Number(length);
  const reject = () => bridgeFailure('provider_error', '生成图片过大或数据不完整，未自动重试');
  if (size !== null && (!Number.isSafeInteger(size) || size < 0 || size > limit)) {
    if (response.body?.destroy) response.body.destroy();
    else await response.body?.cancel().catch(() => {});
    reject();
  }
  if (!response.body) return null;
  const buffer = size === null ? null : Buffer.allocUnsafe(size);
  const chunks = [];
  let count = 0;
  for await (const chunk of response.body) {
    if (count + chunk.length > (size ?? limit)) reject();
    if (buffer) buffer.set(chunk, count);
    else chunks.push(chunk);
    count += chunk.length;
  }
  if (size !== null && count !== size) reject();
  const bytes = buffer ?? Buffer.concat(chunks, count);
  if (binary) return bytes;
  try {
    const data = JSON.parse(bytes.toString());
    if (!response.ok) return data;
    if (data?.mime === 'image/jpeg') return validateImage(data, MAX_GENERATED_BYTES);
  } catch {
    // A malformed response may already have been billed. Never replay the draw.
  }
  return null;
}

function validateImage(image, limit = MAX_PHOTO_BYTES) {
  fields(image, ['data', 'mime']);
  const b = mediaBytes(image.data, limit);
  const valid = (
    (image.mime === 'image/jpeg' && isJpeg(b)) ||
    (image.mime === 'image/png' && b.length >= 45 && b.subarray(0, 8).toString('hex') === '89504e470d0a1a0a' &&
      b.toString('latin1', 12, 16) === 'IHDR' && b.subarray(-8, -4).toString() === 'IEND') ||
    (image.mime === 'image/webp' && b.toString('latin1', 0, 4) === 'RIFF' && b.readUInt32LE(4) + 8 === b.length &&
      /^WEBPVP8[ LX]$/.test(b.toString('latin1', 8, 16)))
  );
  if (!valid) fail(400, '请选择完整的 JPG、PNG 或 WebP 图片');
  return b;
}

function validateAudio({ data, extension }) {
  const b = mediaBytes(data, 1.4 * MIB);
  const magic = b.toString('latin1', 0, 4);
  const valid = (
    (extension === 'mp3' && (magic.startsWith('ID3') || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0))) ||
    (extension === 'wav' && magic === 'RIFF' && b.toString('latin1', 8, 12) === 'WAVE') ||
    (extension === 'webm' && b.readUInt32BE() === 0x1a45dfa3) ||
    (extension === 'ogg' && magic === 'OggS') ||
    (['mp4', 'm4a'].includes(extension) && b.toString('latin1', 4, 8) === 'ftyp')
  );
  if (!valid) fail(400, '录音格式无效，请重新录音或改用文字');
}

// The model can choose a source, never an image ID, file path, or URL.
function imageSources(history, image) {
  if (image) return ['upload'];
  const sources = ['new'];
  if (history.some(m => m.role === 'assistant' && m.generatedImage)) sources.push('previous');
  if (history.some(m => m.role === 'user' && m.image)) sources.push('original');
  return sources;
}

function validDrawPrompt(prompt) {
  return typeof prompt === 'string' && prompt.length <= 4000 && Boolean(prompt.trim()) &&
    !/[\u0000-\u0008\u000b\u000c\u000e-\u001f]|\b(?:sk-[\w-]{8,}|Bearer\s+\S+)/i.test(prompt);
}

// Supply only complete turns from this private conversation. Raw media never enters history.
function context(history, text) {
  const messages = [{ role: 'user', text }];
  let remaining = 24_000 - text.length;
  for (let i = history.length - 2; i >= 0 && messages.length + 2 <= 20; i -= 2) {
    const user = history[i];
    const input = (user.image ? '[此轮曾附图片] ' : user.referenceId ? '[此轮引用生成图] ' : '') + user.text;
    const assistant = history[i + 1];
    const answer = (assistant.generatedImage ? '[此轮已生成图片] ' : '') + assistant.text;
    if (input.length + answer.length > remaining) break;
    messages.unshift({ role: 'user', text: input }, { role: 'assistant', text: answer });
    remaining -= input.length + answer.length;
  }
  return messages;
}

// SQLite cannot alter a CHECK in place. Rebuild just the original 2 MiB
// schema and keep the old rows, constraints and index intact on any failure.
function ensureImageTable(db, transaction) {
  transaction(() => {
    const table = db.prepare("SELECT sql FROM sqlite_schema WHERE type='table' AND name='ai_chat_images'").get();
    const migrate = /\bBETWEEN\s+12\s+AND\s+2097152\b/i.test(table?.sql);
    if (migrate) db.exec('ALTER TABLE ai_chat_images RENAME TO ai_chat_images_legacy');
    db.exec('CREATE TABLE IF NOT EXISTS ai_chat_images(' +
      'id TEXT PRIMARY KEY,thread_id TEXT NOT NULL REFERENCES ai_chat_threads(id) ON DELETE CASCADE,' +
      'jpeg BLOB NOT NULL CHECK(length(jpeg) BETWEEN 12 AND ' + MAX_GENERATED_BYTES + '))');
    if (migrate) {
      db.exec('INSERT INTO ai_chat_images(id,thread_id,jpeg) SELECT id,thread_id,jpeg FROM ai_chat_images_legacy;' +
        'DROP TABLE ai_chat_images_legacy;');
    }
    db.exec('CREATE INDEX IF NOT EXISTS idx_ai_chat_images_thread ON ai_chat_images(thread_id)');
  });
}

export function createAiChat({ db, integrationToken, fetchImpl, transaction }) {
  db.exec(
    'CREATE TABLE IF NOT EXISTS ai_chat_settings(' +
      'owner TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,model TEXT NOT NULL,secret BLOB);' +
    'CREATE TABLE IF NOT EXISTS ai_chat_threads(' +
      'id TEXT PRIMARY KEY,owner TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,' +
      'title TEXT NOT NULL,updated_at INTEGER NOT NULL,messages TEXT NOT NULL);' +
    'CREATE INDEX IF NOT EXISTS idx_ai_chat_threads_owner ON ai_chat_threads(owner,updated_at DESC);' +
    'CREATE TABLE IF NOT EXISTS ai_chat_jobs(' +
      'id TEXT PRIMARY KEY,owner TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,' +
      'request_hash TEXT,input_hash TEXT,thread_id TEXT,error TEXT,deadline INTEGER NOT NULL,' +
      'expires_at INTEGER NOT NULL,UNIQUE(owner,request_hash));'
  );
  ensureImageTable(db, transaction);
  const active = new Set();
  const usage = new Map();
  const settings = owner => db.prepare('SELECT model,secret FROM ai_chat_settings WHERE owner=?').get(owner)
    ?? { model: DEFAULT_MODEL, secret: null };

  function ensureCurrentKey(owner, secret) {
    if (!db.prepare('SELECT 1 FROM ai_chat_settings WHERE owner=? AND secret=?').get(owner, secret)) {
      fail(409, '个人配置已更改，本次回复未保存');
    }
  }

  function load(owner, id) {
    if (typeof id !== 'string') fail(400, '对话编号无效');
    const row = db.prepare('SELECT id,title,updated_at AS updatedAt,messages FROM ai_chat_threads WHERE owner=? AND id=?').get(owner, id);
    if (!row) fail(404, '对话不存在或已删除');
    return { ...row, messages: JSON.parse(row.messages) };
  }

  function checkImageQuota(owner) {
    const { n } = db.prepare('SELECT count(*) AS n FROM ai_chat_threads t ' +
      'JOIN ai_chat_images i ON i.thread_id=t.id WHERE t.owner=?').get(owner);
    if (n >= MAX_GENERATED_IMAGES) fail(409, '最多保留 50 张生成图片，请先删除含有旧图片的对话');
  }

  function generatedImage(owner, id, threadId = null) {
    const row = db.prepare('SELECT CASE WHEN length(i.jpeg)<=? THEN i.jpeg END AS jpeg ' +
      'FROM ai_chat_images i JOIN ai_chat_threads t ON t.id=i.thread_id ' +
      'WHERE i.id=? AND t.owner=? AND (? IS NULL OR i.thread_id=?)').get(MAX_GENERATED_BYTES, id, owner, threadId, threadId);
    if (!row) fail(404, '图片不存在或已删除');
    if (row.jpeg === null) fail(413, '生成图片超过 100 MiB，请另选照片', 'reference_too_large');
    const bytes = Buffer.from(row.jpeg.buffer, row.jpeg.byteOffset, row.jpeg.byteLength);
    if (!isJpeg(bytes)) fail(422, '生成图片已损坏，请另选照片', 'invalid_image');
    return bytes;
  }

  function limit(owner) {
    const cutoff = Date.now() - 60_000;
    for (const [id, times] of usage) {
      if (times.at(-1) <= cutoff) usage.delete(id);
    }
    const times = (usage.get(owner) || []).filter(t => t > cutoff);
    if (times.length >= 12) fail(429, '每分钟最多请求 12 次，请稍后再试', 'rate_limited');
    times.push(Date.now());
    usage.set(owner, times);
  }

  async function bridge(user, action, payload, key) {
    if (!integrationToken) fail(503, '网站中转尚未配置');
    const signal = AbortSignal.timeout(action === 'status' ? 3500 : action === 'draw' ? DRAW_TIMEOUT : 55_000);
    const headers = { Authorization: 'Bearer ' + integrationToken, 'Content-Type': 'application/json' };
    if (action === 'draw') {
      headers.Accept = 'image/jpeg';
      if (payload.reference) headers['X-Notes-Reference'] = 'stored-jpeg';
    }
    let response, data;
    try {
      const body = JSON.stringify({ user_id: user.id, nickname: user.nickname, key, ...payload });
      response = action === 'draw' && fetchImpl === globalThis.fetch
        ? await postDrawing({ headers, signal, body })
        : await fetchImpl(BRIDGE + action, { method: 'POST', redirect: 'error', headers, signal, body });
      if (action === 'draw') data = await drawingResponse(response);
      else data = response.ok ? await response.json() : await response.json().catch(() => null);
    } catch (error) {
      if (error instanceof AiChatError) throw error;
      bridgeFailure(signal.aborted || error?.name === 'TimeoutError' ? 'provider_slow' : 'network_error');
    }
    const sensitive = value => value.includes(integrationToken) || (key && value.includes(key));
    if (!response.ok) {
      // The internal bridge returns short, curated errors. Never relay provider payloads.
      const detail = typeof data?.detail === 'string' ? data.detail.replace(/请(?:先)?核对用量[。.]?/g, '') : '';
      const safe = typeof detail === 'string' && detail.length <= 160 && /[\u4e00-\u9fff]/.test(detail) &&
        !sensitive(detail) && !/sk-|Bearer |[\r\n]/i.test(detail);
      const code = response.headers.get('X-Notes-AI-Error');
      if (code === 'invalid_request' && response.status === 413) fail(413, safe ? detail : '上传内容过大', code);
      if (BRIDGE_ERRORS.has(code)) bridgeFailure(code, safe && detail);
      // During a rolling update the previous bridge has no error header. Only
      // recognize its own explicit messages, never infer quota from a 429 or 502.
      if (!code && safe) {
        if (/^中转电脑离线[，。]/.test(detail)) bridgeFailure('relay_offline', detail);
        if (detail.startsWith('中转电脑正在处理其他请求')) bridgeFailure('relay_busy', detail);
        if (detail.startsWith('此账号的网站中转权限已暂停')) bridgeFailure('relay_blocked', detail);
        if (response.status === 502) bridgeFailure('provider_error', detail);
      }
      if (response.status === 402) bridgeFailure('quota_exhausted');
      if (response.status === 504) bridgeFailure('provider_slow');
      if (response.status === 429) bridgeFailure('rate_limited', safe && detail);
      const status = [400, 403, 413, 422, 429, 503, 504].includes(response.status) ? response.status : 502;
      fail(status, safe ? detail : '模型请求失败，请检查密钥、模型和网站中转状态');
    }
    if (action === 'models') {
      if (!Array.isArray(data?.models)) fail(502, '未能获取模型列表');
      return { models: [...new Set(data.models.filter(m => isChatModel(m) && !sensitive(m)))] };
    }
    if (action === 'status') return data;
    if (action === 'draw') {
      if (!data || !isJpeg(data) || sensitive(data)) {
        fail(502, '未收到有效的生成图片，未自动重试', 'provider_error');
      }
      return data;
    }
    if (action === 'chat' && data && Object.hasOwn(data, 'drawing')) {
      const tool = data.drawing;
      if (!payload.image_sources || Object.keys(data).length !== 1 || !tool || typeof tool !== 'object' ||
          Array.isArray(tool) || Object.keys(tool).length !== 2 || !payload.image_sources.includes(tool.source) ||
          !validDrawPrompt(tool.prompt) || sensitive(tool.prompt)) {
        fail(502, '模型返回了无效的绘图请求，未生成图片', 'provider_error');
      }
      return { drawing: { source: tool.source, prompt: tool.prompt.trim() } };
    }
    if (typeof data?.text !== 'string' || !data.text.trim() || data.text.length > 32_000 || sensitive(data.text) ||
        (payload.image_sources && Object.keys(data).length !== 1)) {
      fail(502, '模型未返回有效文字');
    }
    return { text: data.text.trim() };
  }

  async function configuration(user) {
    const state = await bridge(user, 'status', {}).catch(() => null);
    const { secret, model } = settings(user.id);
    return {
      configured: Boolean(secret), model, online: state?.online === true, blocked: state?.blocked === true,
      ...(typeof state?.online !== 'boolean' ? { statusKnown: false } : {}),
      mediaLimit: Number.isSafeInteger(state?.media_limit) ? state.media_limit : 0,
    };
  }

  // A receipt survives a lost POST response or a server restart. Never resubmit an
  // unfinished job after a restart: the provider may already have charged for it.
  function pruneJobs() {
    db.prepare('DELETE FROM ai_chat_jobs WHERE expires_at<=?').run(Date.now());
  }

  function ensureIdle(owner) {
    if (active.has(owner) || db.prepare('SELECT 1 FROM ai_chat_jobs WHERE owner=? AND thread_id IS NULL ' +
        'AND error IS NULL AND deadline>?').get(owner, Date.now())) {
      fail(409, '当前账号有请求正在处理，请稍候');
    }
  }

  function runRequest(owner, run) {
    limit(owner);
    active.add(owner);
    return run().finally(() => active.delete(owner));
  }

  function startDrawing(user, body, config) {
    const { id: owner } = user;
    const { requestId, image } = body;
    // Store only digests. The model picker does not affect the fixed drawing model.
    const digest = parts => createHash('sha256').update(JSON.stringify(parts)).digest('hex');
    const requestHash = requestId ? digest([owner, requestId]) : null;
    const inputs = [owner, requestId, body.threadId, body.text, body.referenceId, image?.mime, image?.data];
    // Preserve the exact digest of receipts created by pre-tool clients.
    if (body.drawPrompt !== undefined) inputs.push(body.drawPrompt);
    const inputHash = requestId ? digest(inputs) : null;
    const { jobId, run } = transaction(() => {
      pruneJobs();
      if (requestHash) {
        const receipt = db.prepare('SELECT id,input_hash FROM ai_chat_jobs WHERE owner=? AND request_hash=?')
          .get(owner, requestHash);
        if (receipt) {
          if (receipt.input_hash !== inputHash) fail(409, '请求编号已用于另一条生图指令', 'request_conflict');
          return { jobId: receipt.id };
        }
      }
      ensureIdle(owner);
      const counts = db.prepare('SELECT count(*) AS total,count(*) FILTER (WHERE thread_id IS NULL AND ' +
        'error IS NULL AND deadline>?) AS pending FROM ai_chat_jobs').get(Date.now());
      if (counts.pending >= MAX_PENDING_JOBS || counts.total >= MAX_JOBS) {
        fail(503, '生图任务较多，请稍后再试。本次未调用模型', 'relay_busy');
      }
      const jobId = randomUUID();
      const run = prepareSend(user, body, config, jobId);
      limit(owner);
      const deadline = Date.now() + DRAW_TIMEOUT;
      db.prepare('INSERT INTO ai_chat_jobs(id,owner,request_hash,input_hash,deadline,expires_at) VALUES(?,?,?,?,?,?)')
        .run(jobId, owner, requestHash, inputHash, deadline, deadline + JOB_TTL);
      return { jobId, run };
    });
    if (!run) return { jobId };
    // Start the paid operation only after committing its receipt.
    active.add(owner);
    run().catch(error => {
      const failure = error instanceof AiChatError
        ? { status: error.status, message: error.message, code: error.code }
        : { status: 500, message: '生图结果未能保存，未自动重试', code: 'save_failed' };
      try {
        db.prepare('UPDATE ai_chat_jobs SET error=?,expires_at=? WHERE id=? AND owner=?')
          .run(JSON.stringify(failure), Date.now() + JOB_TTL, jobId, owner);
      } catch {
        // A database outage leaves a pending receipt until its deadline.
        console.error('Could not record the AI drawing failure');
      }
    }).finally(() => active.delete(owner));
    return { jobId };
  }

  function pollJob(owner, id) {
    const now = Date.now();
    const job = db.prepare('SELECT thread_id,error,deadline FROM ai_chat_jobs WHERE owner=? AND id=? AND expires_at>?')
      .get(owner, id, now);
    if (!job) {
      fail(404, '任务不存在或已过期，请先查看对话历史，避免重复发送', 'job_not_found');
    }
    if (job.error) {
      const { status, message, code } = JSON.parse(job.error);
      fail(status, message, code);
    }
    if (job.thread_id) return { state: 'done', thread: load(owner, job.thread_id) };
    if (now >= job.deadline) bridgeFailure('provider_slow');
    return { state: 'pending' };
  }

  function send(user, body, config) {
    if (body?.autoDraw !== undefined) {
      fields(body, ['threadId', 'text', 'model', 'image', 'autoDraw']);
      if (body.autoDraw !== true || typeof body.text !== 'string' || !body.text.trim()) fail(400, '请说明想要的操作');
    } else {
      fields(body, ['threadId', 'text', 'model', 'image', 'draw', 'async', 'referenceId', 'requestId', 'drawPrompt']);
    }
    if (body.draw !== undefined && typeof body.draw !== 'boolean') fail(400, '生图参数无效');
    if ((body.async !== undefined && typeof body.async !== 'boolean') || (body.async && !body.draw)) {
      fail(400, '只有生图请求可以在后台处理');
    }
    if (body.requestId !== undefined && (!body.async || typeof body.requestId !== 'string' ||
        !/^[A-Za-z0-9_-]{16,80}$/.test(body.requestId))) fail(400, '生图请求编号无效');
    if (body.drawPrompt !== undefined && (!body.requestId || !validDrawPrompt(body.drawPrompt))) {
      fail(400, '绘图指令无效');
    }
    if (body.async) return startDrawing(user, body, config);
    ensureIdle(user.id);
    return runRequest(user.id, prepareSend(user, body, config));
  }

  function prepareSend(user, body, config, jobId) {
    const model = modelId(body.model ?? config.model);
    if (typeof body.text !== 'string' || body.text.length > 4000) fail(400, '问题最多 4000 字');
    const text = body.text.trim();
    if (body.draw && !text) fail(400, '请描述想生成的图片');
    let image = body.image ?? undefined;
    if (image !== undefined) validateImage(image);
    if (!text && !image) fail(400, '请输入问题或添加图片');
    const owner = user.id;
    const thread = body.threadId == null || body.threadId === '' ? null : load(owner, body.threadId);
    if (!thread && db.prepare('SELECT count(*) AS n FROM ai_chat_threads WHERE owner=?').get(owner).n >= MAX_THREADS) {
      fail(409, '最多保留 50 个对话，请先删除不需要的对话');
    }
    const history = thread?.messages || [];
    if (history.length >= MAX_MESSAGES) fail(409, '本次对话已满 50 轮，请新建对话');
    // Older Android clients serialize an unset referenceId as null. An uploaded
    // photo is already validated above and does not require a saved image ID.
    const referenceId = body.referenceId ?? undefined;
    if (referenceId !== undefined) {
      if (image) fail(400, '上传的照片和对话中的生成图只能选一张作为参考');
      if (!body.draw || !thread || typeof referenceId !== 'string' || !referenceId) {
        fail(400, '只有生图时可以引用当前对话中的生成图');
      }
      if (!history.some(m => m.role === 'assistant' && m.generatedImage === referenceId)) {
        fail(404, '当前对话中没有这张参考图');
      }
      image = generatedImage(owner, referenceId, thread.id);
    }
    const key = decrypt(integrationToken, owner, config.secret);
    if (text.includes(key) || body.drawPrompt?.includes(key) || body.drawPrompt?.includes(integrationToken)) {
      fail(400, '请从问题中移除个人 API Key 后再发送');
    }
    if (body.draw) checkImageQuota(owner);
    const { draw, autoDraw, drawPrompt } = body;
    return () => complete(user, config, { thread, text, image, model, key, draw, autoDraw, drawPrompt, referenceId, jobId });
  }

  async function complete(user, config, { thread, text, image, model, key, draw, autoDraw, drawPrompt, referenceId, jobId }) {
    const owner = user.id;
    const history = thread?.messages || [];
    const reply = { role: 'assistant' };
    let jpeg;
    if (draw) {
      const payload = { prompt: drawPrompt?.trim() ?? text, image };
      if (referenceId) {
        payload.image = jpegJson(image);
        // Only a verified, same-thread image can request relay-side resizing.
        if (image.length > MAX_PHOTO_BYTES) payload.reference = true;
      }
      jpeg = await bridge(user, 'draw', payload, key);
      reply.text = '图片已生成。';
      reply.generatedImage = randomUUID();
    } else {
      const payload = { model, messages: context(history, text), image };
      if (autoDraw) payload.image_sources = imageSources(history, image);
      const answer = await bridge(user, 'chat', payload, key);
      // This is an intermediate tool call. Only the client's separate, idempotent
      // draw request commits the original user turn and its generated image.
      if (answer.drawing) {
        ensureCurrentKey(owner, config.secret);
        if (thread && !db.prepare('SELECT 1 FROM ai_chat_threads WHERE id=? AND owner=?').get(thread.id, owner)) {
          fail(404, '对话已删除');
        }
        return answer;
      }
      reply.text = answer.text;
    }
    const question = { role: 'user', text };
    if (referenceId) question.referenceId = referenceId;
    else if (image) question.image = true;
    history.push(question, reply);
    const id = thread?.id || randomUUID();
    const title = thread?.title || Array.from(text.replace(/\s+/g, ' ') || '图片问答').slice(0, 32).join('');
    const updatedAt = Date.now();
    transaction(() => {
      // An account, key or thread may have been removed while the model was running.
      ensureCurrentKey(owner, config.secret);
      if (thread) {
        const result = db.prepare('UPDATE ai_chat_threads SET messages=?,updated_at=? WHERE owner=? AND id=?')
          .run(JSON.stringify(history), updatedAt, owner, id);
        if (!result.changes) fail(404, '对话已删除');
      } else {
        db.prepare('INSERT INTO ai_chat_threads(id,owner,title,updated_at,messages) VALUES(?,?,?,?,?)')
          .run(id, owner, title, updatedAt, JSON.stringify(history));
      }
      if (jpeg) {
        checkImageQuota(owner);
        db.prepare('INSERT INTO ai_chat_images(id,thread_id,jpeg) VALUES(?,?,?)').run(reply.generatedImage, id, jpeg);
        if (jobId) {
          db.prepare('UPDATE ai_chat_jobs SET thread_id=?,expires_at=? WHERE id=? AND owner=?')
            .run(id, updatedAt + JOB_TTL, jobId, owner);
        }
      } else {
        db.prepare('UPDATE ai_chat_settings SET model=? WHERE owner=? AND model=?').run(model, owner, config.model);
      }
    });
    return { id, title, updatedAt, messages: history };
  }

  async function route(user, method, path, body, format) {
    const owner = user.id;
    if (path === '/settings' && method === 'GET') return configuration(user);
    if (path === '/settings' && method === 'PUT') {
      fields(body, ['model', 'key']);
      const current = settings(owner);
      const model = modelId(body.model ?? current.model);
      let secret = current.secret;
      if (body.key !== undefined) secret = body.key === '' ? null : encrypt(integrationToken, owner, body.key);
      db.prepare('INSERT INTO ai_chat_settings(owner,model,secret) VALUES(?,?,?) ' +
        'ON CONFLICT(owner) DO UPDATE SET model=excluded.model,secret=excluded.secret').run(owner, model, secret);
      return configuration(user);
    }
    if (path === '/threads' && method === 'GET') {
      return { threads: db.prepare('SELECT id,title,updated_at AS updatedAt FROM ai_chat_threads WHERE owner=? ORDER BY updated_at DESC,id DESC').all(owner) };
    }
    const job = path.match(/^\/jobs\/([^/]+)$/);
    if (job && method === 'GET') return pollJob(owner, job[1]);
    const image = path.match(/^\/images\/([^/]+)$/);
    if (image && method === 'GET') {
      const jpeg = generatedImage(owner, image[1]);
      return format === 'jpeg' ? jpeg : jpegJson(jpeg);
    }
    const thread = path.match(/^\/threads\/([^/]+)$/);
    if (thread && method === 'GET') return load(owner, thread[1]);
    if (thread && method === 'DELETE') {
      if (!db.prepare('DELETE FROM ai_chat_threads WHERE owner=? AND id=?').run(owner, thread[1]).changes) fail(404, '对话不存在或已删除');
      return { ok: true };
    }
    if (path === '/models' && method === 'GET') {
      const key = decrypt(integrationToken, owner, settings(owner).secret);
      limit(owner);
      return bridge(user, 'models', {}, key);
    }
    if (method === 'POST' && (path === '/send' || path === '/transcribe')) {
      const config = settings(owner);
      if (path === '/send') return send(user, body, config);
      ensureIdle(owner);
      fields(body, ['data', 'extension']);
      validateAudio(body);
      const key = decrypt(integrationToken, owner, config.secret);
      return runRequest(owner, () => bridge(user, 'transcribe', body, key));
    }
    fail(404, 'AI 对话接口不存在');
  }

  return { route, pruneJobs };
}
