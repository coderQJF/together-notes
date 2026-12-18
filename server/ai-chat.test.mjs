import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from './index.mjs';

const SECRET = 'integration-test-only';
const KEY = 'sk-example-alice';
const CHAT = '/ai-chat';
const SETTINGS = CHAT + '/settings';
const SEND = CHAT + '/send';
const THREADS = CHAT + '/threads';
const VOICE = CHAT + '/transcribe';
const IMAGE = { mime: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=' };

async function fixture(t, { reply, token = SECRET } = {}) {
  const calls = [];
  async function fetchImpl(url, options) {
    const action = url.split('/').at(-1);
    calls.push({ url, action, options, data: JSON.parse(options.body) });
    if (action === 'status') return Response.json({ online: true, media_limit: 2097152, blocked: false });
    if (reply) return reply(calls.at(-1));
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
  return { db: app.db, call, alice, bob, save, login, calls };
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

test('concurrent sends are rejected and deleting a pending conversation cannot resurrect it', async t => {
  const ready = Promise.withResolvers(), release = Promise.withResolvers();
  let first = true;
  const { call, alice, save } = await fixture(t, {
    async reply() {
      if (!first) {
        ready.resolve();
        await release.promise;
      }
      first = false;
      return Response.json({ text: 'answer' });
    },
  });
  await save();
  const initial = await call(alice, SEND, 'POST', { text: 'first' });
  const threadId = initial.body.id;
  const pending = call(alice, SEND, 'POST', { text: 'second', threadId });
  await ready.promise;
  try {
    assert.equal((await call(alice, SEND, 'POST', { text: 'third', threadId })).status, 409);
    assert.equal((await call(alice, THREADS + '/' + threadId, 'DELETE')).status, 200);
  } finally {
    release.resolve();
  }
  assert.equal((await pending).status, 404);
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
    assert.equal((await call(c, SEND, 'POST', { text: 'hi' })).status, 200);
  }
  assert.equal((await call(account, '/me', 'DELETE', { password })).status, 200);
  for (const table of ['ai_chat_settings', 'ai_chat_threads']) {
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
