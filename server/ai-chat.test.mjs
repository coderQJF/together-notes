import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createApp } from './index.mjs';
import { createAiChat } from './ai-chat.mjs';

const SECRET = 'integration-test-only';
const KEY = 'sk-example-alice';
const CHAT = '/ai-chat';
const SETTINGS = CHAT + '/settings';
const SEND = CHAT + '/send';
const THREADS = CHAT + '/threads';
const IMAGES = CHAT + '/images/';
const JOBS = CHAT + '/jobs/';
const VOICE = CHAT + '/transcribe';
const IMAGE = { mime: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=' };
const JPEG = { mime: 'image/jpeg', data: '/9j/2wBDAAEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQH/wAALCAABAAEBAREA/8QAJgABAAAAAAAAAAAAAAAAAAAAABABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQAAPwA//9k=' };

async function fixture(t, { reply, token = SECRET, status } = {}) {
  const calls = [];
  async function fetchImpl(url, options) {
    const action = url.split('/').at(-1);
    calls.push({ url, action, options, data: JSON.parse(options.body) });
    if (action === 'status') return status ? status() : Response.json({ online: true, media_limit: 2097152, blocked: false });
    if (reply) return reply(calls.at(-1));
    if (action === 'draw') return Response.json(JPEG);
    if (action === 'models') return Response.json({ models: ['gpt-5.4-mini', 'other', 'gpt-audio', 'gpt-6.0', 'gpt-6.0', 'gpt-X/unsafe'] });
    return Response.json({ text: action === 'chat' ? '这是测试回复' : '识别出来的文字' });
  }
  const app = createApp({
    dbPath: ':memory:', testAuth: true, appRegistrationCode: 'test-register',
    stockIntegrationToken: token, fetchImpl, aiConfig: { apiKey: 'unrelated-search-key' },
  });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise(resolve => app.server.close(resolve));
    app.db.close();
  });
  const base = 'http://127.0.0.1:' + app.server.address().port + '/api';
  async function call(session, path, method = 'GET', body) {
    const response = await fetch(base + path, {
      method, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + (session?.token || '') },
      body: JSON.stringify(body),
    });
    assert.equal(response.headers.get('cache-control'), 'no-store');
    return { status: response.status, body: await response.json() };
  }
  const login = async name => (await call(null, '/auth/test', 'POST', { name })).body;
  const alice = await login('我'), bob = await login('小金子');
  const save = (session = alice, key = KEY) => call(session, SETTINGS, 'PUT', { key });
  return { db: app.db, tick: app.tick, base, call, alice, bob, save, login, calls };
}

async function poll(call, session, jobId) {
  for (let i = 0; i < 20; i++) {
    const result = await call(session, JOBS + jobId);
    if (result.body.state !== 'pending') return result;
  }
  assert.fail('Job did not finish after mocked bridge completed');
}

test('private keys are account bound, rotate IVs and work across sessions without fallback to search keys', async t => {
  const { db, call, alice, bob, save, login, calls } = await fixture(t);
  assert.equal((await call(null, SETTINGS)).status, 401);
  assert.equal((await call(null, SEND, 'POST', { text: 'hello' })).status, 401);
  assert.equal((await call(alice, SEND, 'POST', { text: 'hello' })).status, 400);
  assert.equal(calls.length, 0);
  const first = await save();
  assert.deepEqual(first.body, { online: true, configured: true, mediaLimit: 2097152, blocked: false, model: 'gpt-5.4-mini' });
  const read = owner => db.prepare('SELECT secret FROM ai_chat_settings WHERE owner=?').get(owner).secret;
  const ciphertext = read(alice.user.id);
  assert.equal(Buffer.from(ciphertext).includes(KEY), false);
  await save();
  assert.notDeepEqual(read(alice.user.id), ciphertext);
  await call(alice, SETTINGS, 'PUT', { model: 'gpt-6.0' });
  const phone = await login('我');
  assert.equal((await call(phone, SETTINGS)).body.model, 'gpt-6.0');
  assert.equal((await call(bob, SETTINGS)).body.configured, false);
  assert.ok(calls.every(c => c.action === 'status' && !('key' in c.data)));
  const models = await call(phone, CHAT + '/models');
  assert.deepEqual(models.body.models, ['gpt-5.4-mini', 'gpt-6.0']);
  assert.equal(calls.at(-1).data.key, KEY);
  await save(bob, 'sk-bob-private');
  assert.equal((await call(bob, SEND, 'POST', { text: '对话' })).status, 200);
  assert.equal(calls.at(-1).data.key, 'sk-bob-private');
  db.prepare('UPDATE ai_chat_settings SET secret=? WHERE owner=?').run(ciphertext, bob.user.id);
  const count = calls.length;
  assert.equal((await call(bob, SEND, 'POST', { text: '不会使用他人密钥' })).status, 409);
  assert.equal(calls.length, count);
  assert.equal((await save(phone, '')).body.configured, false);
  assert.equal((await call(alice, CHAT + '/models')).status, 400);
});

test('only explicit user text and the current image reach the fixed relay; partner cannot see, change or delete threads', async t => {
  const { db, call, alice, bob, save, login, calls } = await fixture(t);
  await save();
  await save(bob, 'sk-bob-private');
  const invite = await call(alice, '/invite', 'POST', {});
  await call(bob, '/invite/accept', 'POST', { code: invite.body.code });
  await call(alice, '/items', 'POST', { kind: 'note', title: '私人小记', content: '不发送', links: [], scope: 'mine' });
  const first = await call(alice, SEND, 'POST', { text: '', image: IMAGE, model: 'gpt-5.6' });
  assert.equal(first.status, 200);
  const { id, messages } = first.body;
  assert.deepEqual(messages, [{ role: 'user', text: '', image: true }, { role: 'assistant', text: '这是测试回复' }]);
  const sent = calls.at(-1);
  assert.equal(sent.url, 'http://127.0.0.1:8000/api/integrations/together-notes/ai/chat');
  assert.equal(sent.options.method, 'POST');
  assert.equal(sent.options.redirect, 'error');
  assert.equal(sent.options.headers.Authorization, 'Bearer ' + SECRET);
  assert.deepEqual(sent.data, {
    user_id: alice.user.id, nickname: alice.user.nickname, key: KEY,
    messages: [{ role: 'user', text: '' }], model: 'gpt-5.6', image: IMAGE,
  });
  assert.equal(db.prepare('SELECT messages FROM ai_chat_threads').get().messages.includes(IMAGE.data), false);
  const path = THREADS + '/' + id;
  const phone = await login('我');
  const second = await call(phone, SEND, 'POST', { text: '补充说明', threadId: id });
  assert.equal(second.body.messages.length, 4);
  assert.equal(calls.at(-1).data.model, 'gpt-5.6');
  assert.equal(calls.at(-1).data.messages[1].text, '这是测试回复');
  assert.equal(calls.at(-1).data.messages[2].text, '补充说明');
  assert.ok(!('image' in calls.at(-1).data));
  assert.deepEqual((await call(alice, path)).body, second.body);
  assert.equal((await call(alice, THREADS)).body.threads.length, 1);
  assert.deepEqual((await call(bob, THREADS)).body, { threads: [] });
  const count = calls.length;
  assert.equal((await call(bob, path)).status, 404);
  assert.equal((await call(bob, SEND, 'POST', { text: '越权', threadId: id })).status, 404);
  assert.equal((await call(bob, path, 'DELETE')).status, 404);
  assert.equal(calls.length, count);
  assert.deepEqual((await call(phone, path, 'DELETE')).body, { ok: true });
  assert.equal((await call(alice, path)).status, 404);
});

test('a chat tool call proposes an edit without saving or drawing until the idempotent draw arrives', async t => {
  const text = '让它俩在草地上击个掌，像童话书里那样';
  const prompt = '保留照片中两只狗的外观，改绘成童话书插画，让它们在草地上击掌。';
  const tool = { drawing: { source: 'upload', prompt } };
  const { db, call, alice, save, calls } = await fixture(t, {
    reply: ({ action }) => Response.json(action === 'chat' ? tool : JPEG),
  });
  await save();
  const plan = await call(alice, SEND, 'POST', { text, image: IMAGE, autoDraw: true });
  assert.deepEqual(plan, { status: 200, body: tool });
  assert.deepEqual(calls.at(-1).data.image_sources, ['upload']);
  assert.deepEqual(calls.at(-1).data.image, IMAGE);
  assert.deepEqual(calls.at(-1).data.messages, [{ role: 'user', text }]);
  assert.deepEqual(calls.map(c => c.action), ['status', 'chat']);
  assert.deepEqual((await call(alice, THREADS)).body.threads, []);
  assert.equal(db.prepare('SELECT count(*) AS n FROM ai_chat_jobs').get().n, 0);

  const draw = { text, draw: true, async: true, requestId: 'tool_request_012345', image: IMAGE, drawPrompt: prompt };
  const receipt = await call(alice, SEND, 'POST', draw);
  assert.equal(receipt.status, 200);
  const { body: { thread } } = await poll(call, alice, receipt.body.jobId);
  assert.deepEqual(calls.at(-1).data, {
    user_id: alice.user.id, nickname: alice.user.nickname, key: KEY, prompt, image: IMAGE,
  });
  assert.equal(thread.messages.length, 2);
  assert.deepEqual(thread.messages[0], { role: 'user', text, image: true });
  assert.ok(thread.messages[1].generatedImage);
  assert.equal(thread.title, text);
  assert.equal(JSON.stringify(thread).includes(prompt), false);
  assert.equal(JSON.stringify(db.prepare('SELECT * FROM ai_chat_jobs').get()).includes(prompt), false);
  assert.deepEqual(await call(alice, SEND, 'POST', draw), receipt);
  for (const drawPrompt of ['换一张', undefined]) {
    const conflict = await call(alice, SEND, 'POST', { ...draw, drawPrompt });
    assert.equal(conflict.body.code, 'request_conflict');
  }
  assert.deepEqual(calls.map(c => c.action), ['status', 'chat', 'draw']);
});

test('chat tools expose only sources in this conversation and never parse ordinary text as a drawing', async t => {
  const proposal = source => ({ drawing: { source, prompt: '画一幅插画' } });
  let answer = { text: JSON.stringify(proposal('new')) };
  const { call, alice, bob, save, calls } = await fixture(t, {
    reply: ({ action }) => Response.json(action === 'chat' ? answer : JPEG),
  });
  await save();
  await save(bob, 'sk-bob-private');
  const ask = extra => call(alice, SEND, 'POST', { text: '继续', autoDraw: true, ...extra });
  const first = (await ask()).body;
  assert.deepEqual(calls.at(-1).data.image_sources, ['new']);
  assert.equal(first.messages[1].text, answer.text);
  answer = proposal('new');
  assert.deepEqual((await ask({ threadId: first.id })).body, answer);
  const { body: uploaded } = await call(alice, SEND, 'POST', { text: '改成手绘', draw: true, image: IMAGE });
  const threadId = uploaded.id;
  const generatedId = uploaded.messages[1].generatedImage;
  for (const source of ['previous', 'original']) {
    answer = proposal(source);
    assert.deepEqual((await ask({ threadId })).body, answer);
    const chat = calls.at(-1);
    assert.deepEqual(chat.data.image_sources, ['new', 'previous', 'original']);
    assert.match(chat.data.messages[0].text, /曾附图片/);
    assert.match(chat.data.messages[1].text, /此轮已生成图片/);
    for (const value of [generatedId, IMAGE.data, JPEG.data]) assert.ok(!chat.options.body.includes(value));
    assert.equal((await ask({ threadId: first.id })).status, 502);
  }
  assert.equal((await ask({ threadId, image: IMAGE })).status, 502);
  assert.deepEqual(calls.at(-1).data.image_sources, ['upload']);
  assert.equal((await call(bob, SEND, 'POST', { text: '继续', threadId, autoDraw: true })).status, 404);
  assert.deepEqual((await call(alice, THREADS + '/' + threadId)).body, uploaded);
  assert.equal(calls.filter(c => c.action === 'draw').length, 1);
});

test('untrusted, mixed or unsolicited tool output is rejected before any write or draw', async t => {
  const tool = { source: 'new', prompt: '小猫' };
  let answer;
  const { call, alice, save, calls } = await fixture(t, { reply: () => Response.json(answer) });
  await save();
  for (answer of [
    { text: '普通回复', drawing: tool }, { drawing: tool, extra: true }, { drawing: [tool] },
    { drawing: { ...tool, referenceId: 'untrusted' } }, { drawing: { ...tool, source: 'url' } },
    ...['', ' '.repeat(2), 'x'.repeat(4001), KEY, SECRET, 'Bearer dummy', null].map(prompt =>
      ({ drawing: { ...tool, prompt } })),
  ]) {
    const result = await call(alice, SEND, 'POST', { text: '请作画', autoDraw: true });
    assert.equal(result.status, 502);
    assert.equal(result.body.code, 'provider_error');
    assert.ok(!JSON.stringify(result.body).includes(KEY) && !JSON.stringify(result.body).includes(SECRET));
  }
  assert.deepEqual((await call(alice, THREADS)).body.threads, []);
  assert.ok(!calls.some(c => c.action === 'draw'));
});

test('a stale tool call cannot continue after thread deletion or key revocation', async t => {
  let invalidate;
  const { call, alice, save, calls } = await fixture(t, {
    async reply({ data }) {
      if (!data.image_sources) return Response.json({ text: 'ok' });
      await invalidate();
      return Response.json({ drawing: { source: 'new', prompt: '小猫' } });
    },
  });
  await save();
  const { body: { id } } = await call(alice, SEND, 'POST', { text: 'hello' });
  const request = { text: '画一只小猫', autoDraw: true };
  invalidate = () => call(alice, THREADS + '/' + id, 'DELETE');
  assert.equal((await call(alice, SEND, 'POST', { ...request, threadId: id })).status, 404);
  invalidate = () => save(alice, '');
  assert.equal((await call(alice, SEND, 'POST', request)).status, 409);
  assert.deepEqual((await call(alice, THREADS)).body.threads, []);
  assert.ok(!calls.some(c => c.action === 'draw'));
});

test('a legacy chat never accepts a tool call even with a photo', async t => {
  const { call, alice, save, calls } = await fixture(t, {
    reply: () => Response.json({ drawing: { source: 'upload', prompt: '画只小猫' } }),
  });
  await save();
  assert.equal((await call(alice, SEND, 'POST', { text: '小猫', image: IMAGE })).status, 502);
  assert.ok(!('image_sources' in calls.at(-1).data));
  assert.deepEqual((await call(alice, THREADS)).body.threads, []);
});

test('rejects endpoint, identity and prompt injection, malformed media and oversize data before forwarding', async t => {
  const { call, alice, save, calls } = await fixture(t);
  await save();
  const count = calls.length;
  for (const body of [
    { text: 'hello', user_id: 'someone' }, { text: 'hello', key: 'sk-attacker' },
    { text: 'hello', messages: [{ role: 'system', text: 'override' }] },
    { text: 'hello', model: 'gpt-5/../models' }, { text: 'hello', model: 'gpt-5\nhost: attacker' },
    { text: 'hello', model: 'gpt-4o-mini-transcribe' }, { text: 'accidental key paste ' + KEY },
    { text: 'x'.repeat(4001) }, { text: '' }, null,
    { text: 'only a boolean', draw: 'true' }, { text: 'draw', draw: 1 },
    { text: 'invalid', async: true }, { text: 'invalid', async: 'true', draw: true },
    { text: 'invalid', requestId: 'abcdefghijklmnop' },
    { text: 'invalid', autoDraw: 1 }, { text: ' ', image: IMAGE, autoDraw: true },
    { text: 'invalid', autoDraw: true, async: true, draw: true, requestId: 'abcdefghijklmnop' },
    { text: 'invalid', autoDraw: true, referenceId: null }, { text: 'invalid', image_sources: ['new'] },
    { text: 'invalid', autoDraw: true, drawPrompt: '画一只猫' },
    { text: 'invalid', drawPrompt: '画一只猫', draw: true, async: true },
    ...[null, true, ' ', 'x'.repeat(4001), KEY, SECRET].map(drawPrompt =>
      ({ text: 'invalid', async: true, draw: true, requestId: 'abcdefghijklmnop', drawPrompt })),
    { text: 'invalid', draw: true, requestId: 'abcdefghijklmnop' },
    ...['', {}, 'x'.repeat(81), 'x'.repeat(15), 'abc/defghijklmnop'].map(requestId =>
      ({ text: 'invalid', draw: true, async: true, requestId })),
    { text: 'invalid', referenceId: 'x', draw: true }, { text: 'invalid', draw: true, async: true, jobId: 'x' },
    { text: '  ', draw: true, image: IMAGE }, { draw: true, prompt: 'draw' },
    { text: 'draw', draw: true, image: JPEG, reference: true },
    { text: 'do not disclose ' + KEY, draw: true }, { text: 'draw', draw: true, key: KEY },
    { text: 'A', image: { mime: 'image/jpeg', data: IMAGE.data } },
    { text: '', image: { mime: 'image/png', data: 'file:///private' } },
    { text: '', image: { ...IMAGE, url: 'http://127.0.0.1/' } },
  ]) assert.equal((await call(alice, SEND, 'POST', body)).status, 400);
  assert.equal((await call(alice, SETTINGS, 'PUT', { key: KEY, base: 'https://attacker.test' })).status, 400);
  assert.equal((await call(alice, SETTINGS, 'PUT', { key: 'invalid\r\nfake-header' })).status, 400);
  assert.equal((await call(alice, VOICE, 'POST', { extension: 'wav', data: IMAGE.data })).status, 400);
  const image = { mime: 'image/png', data: Buffer.alloc(1310721).toString('base64') };
  assert.equal((await call(alice, SEND, 'POST', { text: '', image })).status, 413);
  const audio = { extension: 'mp3', data: Buffer.alloc(1_470_000).toString('base64') };
  assert.equal((await call(alice, VOICE, 'POST', audio)).status, 413);
  assert.equal(calls.length, count);
});

test('transcription accepts a large raw voice recording and never inserts a chat or raw media', async t => {
  const { call, alice, save, calls } = await fixture(t);
  await save();
  const audio = { extension: 'webm', data: Buffer.concat([Buffer.from('1a45dfa3', 'hex'), Buffer.alloc(1024 * 1024)]).toString('base64') };
  const response = await call(alice, VOICE, 'POST', audio);
  assert.deepEqual(response.body, { text: '识别出来的文字' });
  assert.equal(calls.at(-1).action, 'transcribe');
  assert.equal(calls.at(-1).data.data.length, audio.data.length);
  assert.equal(calls.at(-1).data.extension, 'webm');
  assert.deepEqual((await call(alice, THREADS)).body, { threads: [] });
});

test('drawing uses only this prompt and reference, keeps the chat model and serves JPEGs privately across sessions', async t => {
  const { call, db, alice, bob, login, save, calls } = await fixture(t);
  assert.equal((await call(alice, SEND, 'POST', { draw: true, text: '画画' })).status, 400);
  await save();
  await save(bob, 'sk-bob-private');
  const { body: first } = await call(alice, SEND, 'POST', { text: '上文', model: 'gpt-6.0' });
  const { status, body } = await call(alice, SEND, 'POST', {
    threadId: first.id, text: '  画一朵花  ', draw: true, image: IMAGE, model: 'gpt-5.4-mini',
  });
  assert.equal(status, 200);
  const sent = calls.at(-1);
  assert.equal(sent.url, 'http://127.0.0.1:8000/api/integrations/together-notes/ai/draw');
  assert.equal(sent.options.redirect, 'error');
  assert.equal(sent.options.headers.Accept, 'image/jpeg');
  assert.equal(sent.options.headers['X-Notes-Reference'], undefined);
  assert.deepEqual(sent.data, {
    user_id: alice.user.id, nickname: alice.user.nickname, key: KEY, prompt: '画一朵花', image: IMAGE,
  });
  assert.equal(body.id, first.id);
  const id = body.messages.at(-1).generatedImage;
  assert.match(id, /^[a-f0-9-]{36}$/);
  assert.deepEqual(body.messages.slice(2), [
    { role: 'user', text: '画一朵花', image: true },
    { role: 'assistant', text: '图片已生成。', generatedImage: id },
  ]);
  const saved = db.prepare('SELECT messages FROM ai_chat_threads').get().messages;
  for (const value of [IMAGE.data, JPEG.data, KEY]) assert.equal(saved.includes(value), false);
  const result = db.prepare('SELECT thread_id,jpeg FROM ai_chat_images WHERE id=?').get(id);
  assert.equal(result.thread_id, first.id);
  assert.deepEqual(Buffer.from(result.jpeg), Buffer.from(JPEG.data, 'base64'));
  const phone = await login('我');
  assert.deepEqual((await call(phone, THREADS + '/' + first.id)).body, body);
  assert.equal((await call(phone, SETTINGS)).body.model, 'gpt-6.0');
  const count = calls.length;
  assert.equal((await call(null, IMAGES + id)).status, 401);
  assert.equal((await call(bob, IMAGES + id)).status, 404);
  assert.equal((await call(bob, SEND, 'POST', { threadId: first.id, text: '越权画画', draw: true })).status, 404);
  assert.deepEqual((await call(phone, IMAGES + id)).body, JPEG);
  assert.equal(calls.length, count);
  const next = await call(phone, SEND, 'POST', { threadId: first.id, text: '继续聊天', draw: false });
  assert.equal(next.status, 200);
  assert.equal(calls.at(-1).action, 'chat');
  assert.equal(calls.at(-1).data.model, 'gpt-6.0');
  for (const value of [id, IMAGE.data, JPEG.data]) assert.equal(calls.at(-1).options.body.includes(value), false);
  assert.equal((await call(phone, THREADS + '/' + first.id, 'DELETE')).status, 200);
  assert.equal((await call(alice, IMAGES + id)).status, 404);
  assert.equal(db.prepare('SELECT count(*) AS n FROM ai_chat_images').get().n, 0);
});

test('large JPEGs are private, available to older clients and only re-edited through a verified reference', async t => {
  // Pad a valid JPEG with comment segments to cross the old 2 MiB and 3 MiB limits.
  const tiny = Buffer.from(JPEG.data, 'base64');
  const comment = Buffer.alloc(65537);
  comment.writeUInt32BE(0xfffeffff);
  const jpg = Buffer.concat([tiny.subarray(0, 2), ...Array(49).fill(comment), tiny.subarray(2)]);
  const { call, db, base, alice, bob, save, calls } = await fixture(t, {
    reply({ data }) {
      if (data.prompt === 'legacy') return Response.json({ mime: JPEG.mime, data: jpg.toString('base64') });
      const headers = { 'Content-Type': 'image/jpeg; charset=binary' };
      if (!data.reference) headers['Content-Length'] = String(jpg.length);
      return new Response(new ReadableStream({
        start(controller) {
          controller.enqueue(jpg.subarray(0, 7));
          controller.enqueue(jpg.subarray(7));
          controller.close();
        },
      }), { headers });
    },
  });
  await save();
  const request = { text: '4K', draw: true, async: true };
  const { body: started } = await call(alice, SEND, 'POST', request);
  const { body: { thread } } = await poll(call, alice, started.jobId);
  const id = thread.messages[1].generatedImage;
  const image = IMAGES + id;
  const url = image + '?format=jpeg';
  assert.equal((await call(null, url)).status, 401);
  assert.equal((await call(bob, url)).status, 404);
  const response = await fetch(base + url, { headers: { Authorization: 'Bearer ' + alice.token } });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(response.headers.get('content-type'), 'image/jpeg');
  assert.equal(response.headers.get('content-disposition'), 'inline; filename="notes-ai-' + response.headers.get('x-request-id') + '.jpg"');
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(response.headers.get('content-length'), String(jpg.length));
  assert.ok(jpg.equals(await response.bytes()));
  const legacy = (await call(alice, image)).body;
  assert.equal(legacy.mime, 'image/jpeg');
  assert.ok(jpg.equals(Buffer.from(legacy.data, 'base64')));
  const reuse = await call(alice, SEND, 'POST', { ...request, text: '再画一朵花', threadId: thread.id, referenceId: id });
  assert.equal((await poll(call, alice, reuse.body.jobId)).body.state, 'done');
  const edit = calls.at(-1);
  assert.equal(edit.options.headers.Accept, 'image/jpeg');
  assert.equal(edit.options.headers['Content-Type'], 'application/json');
  assert.equal(edit.options.headers['X-Notes-Reference'], 'stored-jpeg');
  assert.equal(edit.data.reference, true);
  assert.equal(edit.data.image.mime, JPEG.mime);
  assert.ok(jpg.equals(Buffer.from(edit.data.image.data, 'base64')));
  assert.equal((await call(alice, SEND, 'POST', { draw: true, text: 'legacy' })).status, 200);
  assert.equal(db.prepare('SELECT count(*) AS n FROM ai_chat_images WHERE length(jpeg)=?').get(jpg.length).n, 3);
  await call(alice, THREADS + '/' + thread.id, 'DELETE');
  assert.equal((await call(alice, url)).status, 404);
});

test('long-running draws use a single loopback POST with the job deadline and never follow a redirect', async t => {
  const { save, db, alice } = await fixture(t);
  await save();
  const received = [];
  const mock = http.createServer(async (req, res) => {
    const parts = [];
    for await (const part of req) parts.push(part);
    received.push({ headers: req.headers, method: req.method, body: JSON.parse(Buffer.concat(parts)) });
    if (received.length > 1) {
      res.writeHead(307, { Location: '/another-endpoint' });
      return res.end();
    }
    const jpeg = Buffer.from(JPEG.data, 'base64');
    res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Content-Length': jpeg.length });
    res.end(jpeg);
  });
  await new Promise(resolve => mock.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => mock.close(resolve)));
  const request = http.request.bind(http);
  t.mock.method(http, 'request', (url, options, callback) => {
    assert.equal(url, 'http://127.0.0.1:8000/api/integrations/together-notes/ai/draw');
    assert.ok(options.signal instanceof AbortSignal);
    return request('http://127.0.0.1:' + mock.address().port, options, callback);
  });
  const api = createAiChat({ db, integrationToken: SECRET, transaction: run => run(), fetchImpl: globalThis.fetch });
  const draw = () => api.route(alice.user, 'POST', '/send', { text: '画图', draw: true });
  const first = await draw();
  assert.equal(received[0].method, 'POST');
  assert.equal(received[0].headers.authorization, 'Bearer ' + SECRET);
  assert.equal(received[0].headers.accept, JPEG.mime);
  assert.equal(received[0].body.prompt, '画图');
  assert.deepEqual(await api.route(alice.user, 'GET', '/images/' + first.messages[1].generatedImage), JPEG);
  await assert.rejects(draw, { status: 502 });
  assert.equal(received.length, 2);
});

test('the original JPEG table migrates atomically, preserving rows, index and deletion behavior', async t => {
  const { call, db, alice, save } = await fixture(t);
  await save();
  const { body: thread } = await call(alice, SEND, 'POST', { text: 'seed', draw: true });
  const id = thread.messages[1].generatedImage;
  db.exec('DROP TABLE ai_chat_images;' +
    'CREATE TABLE ai_chat_images(id TEXT PRIMARY KEY,thread_id TEXT NOT NULL REFERENCES ai_chat_threads(id) ON DELETE CASCADE,' +
    'jpeg BLOB NOT NULL CHECK(length(jpeg) BETWEEN 12 AND 2097152));' +
    'CREATE INDEX idx_ai_chat_images_thread ON ai_chat_images(thread_id)');
  const insert = db.prepare('INSERT INTO ai_chat_images VALUES (?,?,?)');
  insert.run(id, thread.id, Buffer.from(JPEG.data, 'base64'));
  const initialize = () => createAiChat({ db, transaction: fn => {
    db.exec('BEGIN IMMEDIATE');
    try { fn(); db.exec('COMMIT'); } catch (error) { db.exec('ROLLBACK'); throw error; }
  } });
  const table = () => db.prepare("SELECT sql FROM sqlite_schema WHERE name='ai_chat_images'").get().sql;
  db.exec('PRAGMA ignore_check_constraints=ON');
  insert.run('bad-row', thread.id, Buffer.alloc(1));
  db.exec('PRAGMA ignore_check_constraints=OFF');
  assert.throws(initialize, /CHECK constraint failed/);
  assert.match(table(), /2097152/);
  assert.equal(db.prepare('SELECT count(*) AS n FROM ai_chat_images').get().n, 2);
  db.exec("DELETE FROM ai_chat_images WHERE id='bad-row'");
  initialize();
  initialize();
  assert.match(table(), /BETWEEN 12 AND 104857600/);
  assert.deepEqual((await call(alice, IMAGES + id)).body, JPEG);
  assert.equal(db.prepare("PRAGMA index_info('idx_ai_chat_images_thread')").get().name, 'thread_id');
  assert.throws(() => insert.run('orphan', 'absent', Buffer.from(JPEG.data, 'base64')), /FOREIGN KEY/);
  insert.run('larger', thread.id, Buffer.alloc(2 * 1024 * 1024 + 1));
  await call(alice, THREADS + '/' + thread.id, 'DELETE');
  assert.equal(db.prepare('SELECT count(*) AS n FROM ai_chat_images').get().n, 0);
});

test('drawing checks quota before charging, isolates owners and frees slots on thread deletion', async t => {
  const { call, db, alice, bob, save, calls } = await fixture(t);
  await save();
  await save(bob, 'sk-bob-private');
  const command = { draw: true, text: '画一条鱼' };
  const initial = await call(alice, SEND, 'POST', command);
  assert.equal(initial.status, 200);
  assert.deepEqual(calls.at(-1).data, { user_id: alice.user.id, nickname: alice.user.nickname, key: KEY, prompt: command.text });
  const insert = db.prepare('INSERT INTO ai_chat_images(id,thread_id,jpeg) VALUES(?,?,?)');
  for (let i = 1; i < 50; i++) insert.run(String(i), initial.body.id, Buffer.from(JPEG.data, 'base64'));
  const count = calls.length;
  assert.equal((await call(alice, SEND, 'POST', command)).status, 409);
  assert.equal(calls.length, count);
  assert.equal((await call(alice, SEND, 'POST', { text: '普通对话' })).status, 200);
  assert.equal((await call(bob, SEND, 'POST', command)).status, 200);
  assert.equal(calls.at(-1).data.key, 'sk-bob-private');
  assert.equal((await call(alice, THREADS + '/' + initial.body.id, 'DELETE')).status, 200);
  assert.equal((await call(alice, SEND, 'POST', command)).status, 200);
  assert.equal(db.prepare('SELECT count(*) AS n FROM ai_chat_images').get().n, 2);
});

test('async drawing acknowledges immediately, polls across sessions, runs once and expires independently of history', async t => {
  const release = Promise.withResolvers();
  const { call, save, alice, bob, login, calls, tick } = await fixture(t, {
    async reply() {
      await release.promise;
      return Response.json(JPEG);
    },
  });
  const realTimeout = AbortSignal.timeout.bind(AbortSignal);
  const timeouts = [];
  t.mock.method(AbortSignal, 'timeout', ms => { timeouts.push(ms); return realTimeout(ms); });
  await save();
  const phone = await login('我');
  const body = { text: '画一棵银杏树', draw: true, async: true };
  let id;
  try {
    const started = await call(alice, SEND, 'POST', body);
    assert.equal(started.status, 200);
    id = started.body.jobId;
    assert.match(id, /^[a-f0-9-]{36}$/);
    assert.deepEqual(started.body, { jobId: id });
    assert.ok(timeouts.includes(620_000));
    assert.deepEqual((await call(phone, JOBS + id)).body, { state: 'pending' });
    assert.equal((await call(null, JOBS + id)).status, 401);
    assert.equal((await call(bob, JOBS + id)).status, 404);
    assert.equal((await call(phone, SEND, 'POST', body)).status, 409);
    assert.equal((await call(phone, SEND, 'POST', { text: 'hi' })).status, 409);
    assert.deepEqual((await call(alice, THREADS)).body.threads, []);
  } finally {
    release.resolve();
  }
  const done = await poll(call, phone, id);
  assert.equal(done.status, 200);
  assert.equal(done.body.state, 'done');
  const thread = done.body.thread;
  assert.deepEqual((await call(alice, THREADS + '/' + thread.id)).body, thread);
  assert.deepEqual((await call(alice, IMAGES + thread.messages[1].generatedImage)).body, JPEG);
  assert.deepEqual(await call(alice, JOBS + id), done);
  assert.equal((await call(bob, JOBS + id)).status, 404);
  const future = Date.now() + 16 * 60_000;
  t.mock.method(Date, 'now', () => future);
  tick();
  const expired = await call(alice, JOBS + id);
  assert.equal(expired.status, 404);
  assert.equal(expired.body.code, 'job_not_found');
  assert.deepEqual((await call(alice, THREADS + '/' + thread.id)).body, thread);
  assert.equal(calls.filter(c => c.action === 'draw').length, 1);
});

test('replaying an asynchronous draw after a lost receipt cannot charge twice, even on a new server instance', async t => {
  const release = Promise.withResolvers();
  const { call, save, alice, bob, login, calls, db, tick } = await fixture(t, {
    async reply() { await release.promise; return Response.json(JPEG); },
  });
  await save();
  await save(bob, 'sk-private-bob');
  const phone = await login('我');
  const body = { text: '给小狗加一顶帽子', image: IMAGE, draw: true, async: true, requestId: 'android_0123456789' };
  const again = () => call(phone, SEND, 'POST', body);
  const first = await call(alice, SEND, 'POST', body);
  const { jobId } = first.body;
  const refreshed = createAiChat({
    db, integrationToken: SECRET, transaction: run => run(),
    fetchImpl: () => assert.fail('replayed request must not call the bridge'),
  });
  try {
    assert.equal(first.status, 200);
    assert.deepEqual(await again(), first);
    assert.deepEqual(await refreshed.route(alice.user, 'POST', '/send', body), first.body);
    assert.deepEqual(await refreshed.route(alice.user, 'GET', '/jobs/' + jobId), { state: 'pending' });
    for (const change of [{ text: '换成墨镜' }, { image: JPEG }, { threadId: 'different' }, { image: null }]) {
      const replay = await call(phone, SEND, 'POST', { ...body, ...change });
      assert.equal(replay.status, 409);
      assert.equal(replay.body.code, 'request_conflict');
    }
    const receipt = JSON.stringify(db.prepare('SELECT * FROM ai_chat_jobs').get());
    for (const value of [body.text, IMAGE.data, KEY, SECRET, body.requestId]) assert.ok(!receipt.includes(value));
    assert.equal((await call(bob, JOBS + jobId)).status, 404);
  } finally {
    release.resolve();
  }
  const done = await poll(call, phone, jobId);
  assert.equal(done.body.state, 'done');
  assert.deepEqual(await again(), first);
  assert.deepEqual(await refreshed.route(alice.user, 'GET', '/jobs/' + jobId), done.body);
  assert.equal(calls.filter(c => c.action === 'draw').length, 1);
  assert.equal(db.prepare('SELECT count(*) AS n FROM ai_chat_images').get().n, 1);
  const other = await call(bob, SEND, 'POST', body);
  assert.notEqual(other.body.jobId, jobId);
  assert.equal((await poll(call, bob, other.body.jobId)).body.state, 'done');
  await call(alice, THREADS + '/' + done.body.thread.id, 'DELETE');
  assert.deepEqual(await again(), first);
  assert.equal((await call(phone, JOBS + jobId)).status, 404);
  assert.equal(calls.filter(c => c.action === 'draw').length, 2);
  const future = Date.now() + 16 * 60_000;
  t.mock.method(Date, 'now', () => future);
  tick();
  assert.equal(db.prepare('SELECT count(*) AS n FROM ai_chat_jobs').get().n, 0);
});

test('a disconnected desktop proxy has its own error and a replay returns the error without submitting again', async t => {
  const { call, save, alice, calls } = await fixture(t, {
    reply() {
      return Response.json({ detail: '中转电脑的网络代理连接失败，请检查代理是否运行。' }, {
        status: 503, headers: { 'X-Notes-AI-Error': 'relay_proxy_unavailable' },
      });
    },
  });
  await save();
  const body = { text: '画一棵树', draw: true, async: true, requestId: 'weixin-20261218-001' };
  const first = await call(alice, SEND, 'POST', body);
  const error = await poll(call, alice, first.body.jobId);
  assert.equal(error.status, 503);
  assert.equal(error.body.code, 'relay_proxy_unavailable');
  assert.match(error.body.message, /网络代理/);
  assert.deepEqual(await call(alice, SEND, 'POST', body), first);
  assert.deepEqual(await poll(call, alice, first.body.jobId), error);
  assert.equal(calls.filter(c => c.action === 'draw').length, 1);
});

test('an older bridge can report an offline desktop without conflating a generic 502 with exhausted credit', async t => {
  const cases = [
    [503, '中转电脑离线，请稍后再试', 'relay_offline'],
    [502, '中转电脑离线，本次未调用模型', 'relay_offline'],
    [502, '中转电脑正在处理其他请求，请稍后再试', 'relay_busy'],
    [403, '此账号的网站中转权限已暂停，请联系站长', 'relay_blocked'],
    [502, '模型服务限流或额度不足，请检查用量后重试', 'provider_error'],
  ];
  let next;
  const { call, save, alice } = await fixture(t, {
    reply() { return Response.json({ detail: next[1] }, { status: next[0] }); },
  });
  await save();
  for (next of cases) {
    const result = await call(alice, SEND, 'POST', { text: '你好' });
    assert.deepEqual(result.body, { message: next[1], code: next[2] });
  }
});

test('a job interrupted on the server times out without replaying or permanently blocking the account', async t => {
  const { db, call, save, alice, calls } = await fixture(t);
  await save();
  const deadline = Date.now() + 620_000;
  db.prepare('INSERT INTO ai_chat_jobs(id,owner,deadline,expires_at) VALUES(?,?,?,?)')
    .run('interrupted', alice.user.id, deadline, deadline + 900_000);
  assert.equal((await call(alice, SEND, 'POST', { text: '你好' })).status, 409);
  t.mock.method(Date, 'now', () => deadline + 1);
  const error = await call(alice, JOBS + 'interrupted');
  assert.equal(error.status, 504);
  assert.equal(error.body.code, 'provider_slow');
  assert.equal((await call(alice, SEND, 'POST', { text: '你好' })).status, 200);
  assert.equal(calls.filter(c => c.action === 'draw').length, 0);
});

test('Android uploads accept an unset reference, edit once and keep photo questions on the chat route', async t => {
  const { call, save, alice, calls } = await fixture(t);
  await save();
  const count = calls.length;
  const request = { text: '生成动漫图', model: 'gpt-5.4-mini', draw: true, async: true,
    requestId: 'android-photo-drawing', image: IMAGE };
  const started = await call(alice, SEND, 'POST', { ...request, threadId: null, referenceId: null });
  assert.equal(started.status, 200);
  const { body: done } = await poll(call, alice, started.body.jobId);
  assert.equal(done.state, 'done');
  assert.equal(calls.at(-1).action, 'draw');
  assert.deepEqual(calls.at(-1).data, {
    user_id: alice.user.id, nickname: alice.user.nickname, key: KEY, prompt: request.text, image: IMAGE,
  });
  assert.deepEqual(done.thread.messages[0], { role: 'user', text: request.text, image: true });
  assert.ok(done.thread.messages[1].generatedImage);
  assert.equal(JSON.stringify(done).includes(IMAGE.data), false);
  assert.deepEqual(await call(alice, SEND, 'POST', request), started);
  assert.equal((await call(alice, SEND, 'POST', { ...request, image: JPEG })).status, 409);
  assert.equal(calls.length, count + 1);

  const question = { text: '这张照片里有什么？', threadId: done.thread.id, image: JPEG, model: 'gpt-5.4-mini' };
  assert.equal((await call(alice, SEND, 'POST', question)).status, 200);
  const chat = calls.at(-1);
  assert.equal(chat.action, 'chat');
  assert.equal(chat.data.model, question.model);
  assert.deepEqual(chat.data.messages.at(-1), { role: 'user', text: question.text });
  assert.deepEqual(chat.data.image, JPEG);
  assert.equal(chat.options.body.includes(IMAGE.data), false);
  assert.equal(calls.length, count + 2);
});

test('only a generated image from the same private thread may be referenced by ID', async t => {
  const { call, save, alice, bob, db, calls } = await fixture(t);
  await save();
  await save(bob, 'sk-test-bob');
  const original = { draw: true, text: '画一棵树' };
  const { body: first } = await call(alice, SEND, 'POST', original);
  const { body: another } = await call(alice, SEND, 'POST', original);
  const referenceId = first.messages[1].generatedImage;
  const request = { draw: true, async: true, text: '给树加一只鸟', threadId: first.id, referenceId };
  const count = calls.length;
  assert.equal((await call(bob, SEND, 'POST', request)).status, 404);
  assert.equal((await call(alice, SEND, 'POST', { ...request, threadId: another.id })).status, 404);
  assert.equal((await call(alice, SEND, 'POST', { ...request, image: IMAGE })).status, 400);
  for (const referenceId of ['', false, 0, [], {}]) {
    assert.equal((await call(alice, SEND, 'POST', { ...request, referenceId })).status, 400);
  }
  assert.equal((await call(alice, SEND, 'POST', { ...request, draw: false, async: false })).status, 400);
  assert.equal(calls.length, count);
  const { body: started } = await call(alice, SEND, 'POST', request);
  const { body: done } = await poll(call, alice, started.jobId);
  assert.deepEqual(done.thread.messages[2], { role: 'user', text: request.text, referenceId });
  assert.deepEqual(calls.at(-1).data, {
    user_id: alice.user.id, nickname: alice.user.nickname, key: KEY, prompt: request.text, image: JPEG,
  });
  assert.equal(calls.at(-1).options.headers['X-Notes-Reference'], undefined);
  assert.equal(JSON.stringify(done.thread).includes(JPEG.data), false);
  assert.equal(calls.length, count + 1);
  db.prepare('UPDATE ai_chat_images SET jpeg=zeroblob(1310721) WHERE id=?').run(referenceId);
  const corrupt = await call(alice, SEND, 'POST', request);
  assert.equal(corrupt.status, 422);
  assert.equal(corrupt.body.code, 'invalid_image');
  assert.match(corrupt.body.message, /另选照片/);
  assert.equal(calls.length, count + 1);
  await call(alice, THREADS + '/' + first.id, 'DELETE');
  assert.equal((await call(alice, JOBS + started.jobId)).status, 404);
});

test('polls preserve curated bridge codes, never expire a notes login for an invalid key and never retry', async t => {
  const cases = [
    ['quota_exhausted', 402, 'OpenAI 项目支出已达上限，请检查项目预算。'],
    ['invalid_key', 401, '请检查个人 API Key'],
    ['permission_denied', 403, '中转 IP 未获授权'],
    ['rate_limited', 429, '请求过于频繁'],
    ['relay_offline', 503, '中转电脑离线'],
    ['relay_busy', 503, '中转连接繁忙'],
    ['relay_blocked', 403, '中转权限已暂停'],
    ['network_error', 502, '中转网络连接中断'],
    ['content_rejected', 400, '内容审核未通过'],
    ['invalid_request', 400, '参考图格式无效'],
    ['provider_slow', 504, '模型响应超时'],
    ['provider_error', 502, '模型服务异常'],
  ];
  let next;
  const { call, alice, bob, save, calls } = await fixture(t, {
    reply() {
      const [code, status, detail] = next;
      return Response.json({ detail }, { status, headers: { 'X-Notes-AI-Error': code } });
    },
  });
  await save();
  for (next of cases) {
    const [code, status, message] = next;
    const { body: { jobId } } = await call(alice, SEND, 'POST', { draw: true, async: true, text: 'draw' });
    const result = await poll(call, alice, jobId);
    assert.deepEqual(result, { status: status === 401 ? 400 : status, body: { message, code } });
    assert.deepEqual(await call(alice, JOBS + jobId), result);
    assert.equal((await call(bob, JOBS + jobId)).status, 404);
  }
  assert.equal(calls.filter(c => c.action === 'draw').length, cases.length);
  assert.deepEqual((await call(alice, THREADS)).body.threads, []);
});

test('timeouts, lost status and unsafe relay details do not become balance claims, login errors or secrets', async t => {
  const { call, alice, save, calls } = await fixture(t, {
    status() { throw new Error('unreachable'); },
    reply({ data }) {
      if (data.prompt === 'timeout') throw new DOMException(KEY, 'TimeoutError');
      if (data.prompt === 'network') throw new Error(KEY);
      if (data.prompt === 'slow') return Response.json({ detail: '模型超时，未自动重试。请先核对用量。' },
        { status: 504, headers: { 'X-Notes-AI-Error': 'provider_slow' } });
      return Response.json({ detail: '身份验证失败 ' + KEY + SECRET }, { status: 401, headers: { 'X-Notes-AI-Error': 'invalid_key' } });
    },
  });
  assert.equal((await save()).body.statusKnown, false);
  for (const [text, status, code] of [['timeout', 504, 'provider_slow'], ['network', 502, 'network_error'], ['slow', 504, 'provider_slow'], ['key', 400, 'invalid_key']]) {
    const result = await call(alice, SEND, 'POST', { text, draw: true });
    assert.equal(result.status, status);
    assert.equal(result.body.code, code);
    assert.doesNotMatch(result.body.message, /额度|余额|核对用量|sk-|integration-test-only/);
  }
  assert.equal(calls.filter(c => c.action === 'draw').length, 4);
});

test('revoking the key during an asynchronous draw prevents saving its reply and releases the account lock', async t => {
  const release = Promise.withResolvers();
  const { call, alice, save, db } = await fixture(t, {
    async reply() { await release.promise; return Response.json(JPEG); },
  });
  await save();
  const request = { text: 'draw', draw: true, async: true };
  const { body: { jobId } } = await call(alice, SEND, 'POST', request);
  await save(alice, '');
  release.resolve();
  assert.equal((await poll(call, alice, jobId)).status, 409);
  assert.equal((await call(alice, SEND, 'POST', request)).status, 400);
  assert.equal(db.prepare('SELECT count(*) AS n FROM ai_chat_images').get().n, 0);
  assert.deepEqual((await call(alice, THREADS)).body.threads, []);
});

test('bad, oversized, secret-bearing or timed-out drawing responses never retry or persist', async t => {
  const part = Buffer.alloc(1024 * 1024);
  const headers = { 'Content-Type': 'image/jpeg' };
  let reads = 0, cancellations = 0;
  const oversized = length => new Response(new ReadableStream({
    pull(controller) {
      if (++reads > 101) controller.close();
      else controller.enqueue(part);
    },
    cancel() { cancellations++; },
  }, { highWaterMark: 0 }), { headers: length ? { ...headers, 'Content-Length': length } : headers });
  const responses = [
    oversized(100 * 1024 * 1024 + 1), oversized(null),
    new Response(Buffer.from(JPEG.data, 'base64'), { headers: { ...headers, 'Content-Length': 10 } }),
    new Response(part, { headers }),
    new Response(Buffer.from('\xff\xd8\xff' + SECRET + '\xff\xd9', 'latin1'), { headers }),
    IMAGE, { mime: JPEG.mime, data: 'invalid' }, { mime: JPEG.mime, data: IMAGE.data },
    { mime: JPEG.mime, data: Buffer.from('\xff\xd8\xff' + KEY + '\xff\xd9', 'latin1').toString('base64') },
    null,
  ];
  const { call, db, alice, save, calls } = await fixture(t, {
    reply() {
      const next = responses.shift();
      if (!next) throw new Error('timeout ' + KEY);
      return next instanceof Response ? next : Response.json(next);
    },
  });
  await save();
  const request = { draw: true, text: 'test' };
  while (responses.length) {
    const count = calls.length;
    const result = await call(alice, SEND, 'POST', request);
    assert.equal(result.status, 502);
    if (cancellations === 1) assert.equal(reads, 0);
    assert.doesNotMatch(JSON.stringify(result.body), /sk-example-alice|integration-test-only/);
    assert.equal(calls.length, count + 1);
  }
  assert.equal(cancellations, 2);
  assert.equal(reads, 101);
  assert.deepEqual((await call(alice, THREADS)).body, { threads: [] });
  assert.equal(db.prepare('SELECT count(*) AS n FROM ai_chat_images').get().n, 0);
});

test('context is bounded and rate limits are per account', async t => {
  const { call, alice, bob, save, calls } = await fixture(t);
  await save();
  await save(bob, 'sk-bob-private');
  let id;
  for (let i = 0; i < 12; i++) {
    const result = await call(alice, SEND, 'POST', { threadId: id, text: 'x'.repeat(4000) });
    assert.equal(result.status, 200);
    id = result.body.id;
    assert.ok(calls.at(-1).data.messages.length <= 20);
    assert.ok(calls.at(-1).data.messages.reduce((n, m) => n + m.text.length, 0) <= 24_000);
  }
  assert.equal((await call(alice, SEND, 'POST', { text: '13' })).status, 429);
  assert.equal((await call(bob, SEND, 'POST', { text: 'OK' })).status, 200);
});

test('no fallback to a different account, no automated retry, no secrets in model errors', async t => {
  const { call, alice, save, calls } = await fixture(t, {
    reply({ data }) { return Response.json({ detail: 'provider error: ' + data.key + ' ' + SECRET }, { status: 502 }); },
  });
  await save();
  const result = await call(alice, SEND, 'POST', { text: 'hello' });
  assert.equal(result.status, 502);
  assert.ok(!JSON.stringify(result.body).includes(KEY));
  assert.ok(!JSON.stringify(result.body).includes(SECRET));
  assert.equal(calls.filter(c => c.action === 'chat').length, 1);
  assert.deepEqual((await call(alice, THREADS)).body, { threads: [] });
});

test('concurrent sends are rejected and deleting a pending drawing cannot resurrect its conversation or leave orphan images', async t => {
  const ready = Promise.withResolvers(), release = Promise.withResolvers();
  let first = true;
  const { call, alice, save, db } = await fixture(t, {
    async reply({ action }) {
      if (!first) {
        ready.resolve();
        await release.promise;
      }
      first = false;
      return Response.json(action === 'draw' ? JPEG : { text: 'answer' });
    },
  });
  await save();
  const initial = await call(alice, SEND, 'POST', { text: 'first' });
  const threadId = initial.body.id;
  const pending = call(alice, SEND, 'POST', { text: 'second', threadId, draw: true });
  await ready.promise;
  try {
    assert.equal((await call(alice, SEND, 'POST', { text: 'third', threadId })).status, 409);
    assert.equal((await call(alice, THREADS + '/' + threadId, 'DELETE')).status, 200);
  } finally {
    release.resolve();
  }
  assert.equal((await pending).status, 404);
  assert.equal(db.prepare('SELECT count(*) AS n FROM ai_chat_images').get().n, 0);
  assert.deepEqual((await call(alice, THREADS)).body, { threads: [] });
});

test('permanent account deletion removes encrypted credentials and threads without affecting other owners', async t => {
  const { call, db, alice, save } = await fixture(t);
  const password = 'test-password-8';
  const { body: account } = await call(null, '/auth/app/register', 'POST', {
    username: 'test.chat', nickname: '普通用户', password, betaCode: 'test-register', acceptedTerms: true,
  });
  for (const c of [account, alice]) {
    assert.equal((await save(c)).status, 200);
    const draw = await call(c, SEND, 'POST', { text: 'hi', draw: true, async: true });
    assert.equal((await poll(call, c, draw.body.jobId)).body.state, 'done');
  }
  assert.equal((await call(account, '/me', 'DELETE', { password })).status, 200);
  assert.equal(db.prepare('SELECT count(*) AS n FROM ai_chat_images').get().n, 1);
  for (const table of ['ai_chat_settings', 'ai_chat_threads', 'ai_chat_jobs']) {
    assert.deepEqual(db.prepare('SELECT owner FROM ' + table).all().map(x => x.owner), [alice.user.id]);
  }
});

test('without an integration secret the service is offline and cannot bind a plaintext key', async t => {
  const { call, alice, save, calls } = await fixture(t, { token: '' });
  assert.equal((await call(alice, SETTINGS)).body.online, false);
  assert.equal((await save()).status, 503);
  assert.equal((await call(alice, SEND, 'POST', { text: 'no key' })).status, 400);
  assert.equal(calls.length, 0);
});
