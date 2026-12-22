import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chatNotice, chatSendBody, isTransientChatError, waitForImage } from '../src/features/ai-chat/requests.ts'

const thread = { id: 'thread', messages: [], title: '画一只小狗', updatedAt: 1 }
const done = { state: 'done', thread }

test('photo questions and edits include only the chosen image and no undefined native fields', () => {
  const model = 'gpt-5.4-mini'
  const image = { data: 'fixture', mime: 'image/jpeg', preview: 'file:///local/preview.jpg' }
  const upload = { data: image.data, mime: image.mime }
  const requestId = 'draw-test-request'
  const text = '生成动漫图'
  const prompt = '按照片里的构图绘制动漫插画'
  const draw = { text, model, draw: true, async: true, requestId, drawPrompt: prompt }
  const body = chatSendBody({ text, model, image, autoDraw: true, attempt: { requestId, prompt, referenceId: undefined } })
  assert.deepEqual(body, { ...draw, image: upload })
  const attempt = { requestId, prompt, referenceId: 'previous' }
  assert.deepEqual(chatSendBody({ text, model, image, attempt, threadId: thread.id }),
    { ...draw, threadId: thread.id, image: upload })
  assert.deepEqual(chatSendBody({ text, model, attempt, threadId: thread.id }),
    { ...draw, threadId: thread.id, referenceId: 'previous' })
  assert.deepEqual(chatSendBody({ text, model, attempt: { requestId, prompt } }), draw)
  for (const question of ['这张照片里有什么？', '']) {
    assert.deepEqual(chatSendBody({ text: question, model, image }), { text: question, model, image: upload })
  }
  assert.deepEqual(chatSendBody({ text: '', model, image, autoDraw: true }), { text: '', model, image: upload })
  assert.deepEqual(chatSendBody({ text, model, image, autoDraw: true }), { text, model, image: upload, autoDraw: true })
})

test('chat surfaces precise errors independently of HTTP status and transport text', () => {
  const expected = {
    quota_exhausted: 'OpenAI API 额度已用完',
    relay_offline: '电脑中转已断开',
    relay_proxy_unavailable: '电脑代理连接失败',
    relay_busy: '电脑中转正忙',
    rate_limited: '请求过于频繁',
    provider_slow: 'OpenAI 暂未返回结果',
    network_error: '中转网络连接异常',
    invalid_key: 'OpenAI API Key 无效',
    job_not_found: '暂时查不到这次生图任务',
  }
  for (const [code, title] of Object.entries(expected)) {
    const reason = { status: 503, code, message: '请稍后再试' }
    assert.equal(chatNotice(reason).title, title)
    assert.equal(isTransientChatError(reason), false)
  }
  assert.equal(chatNotice({code: 'constructor', message: '其他错误'}).message, '其他错误')
  const budget = 'OpenAI 项目支出已达上限，请检查项目预算。'
  assert.equal(chatNotice({code: 'quota_exhausted', message: budget}).message, budget)
  assert.equal(chatNotice({code: 'rate_limited', message: '请求失败'}).message, '请稍后再试。')
})

test('polls a single encoded job by GET, resetting the retry limit after progress', async t => {
  t.mock.timers.enable({apis:['setTimeout']})
  const sequence = ['NETWORK_ERROR', 'HTTP_504', 'pending', 'HTTP_502', 'REQUEST_TIMEOUT', 'done']
  const calls = []
  const result = waitForImage('one/job', () => true, async (path, method, body, options) => {
    calls.push([path, method, body, options])
    const code = sequence.shift()
    if (code === 'done') return done
    if (code === 'pending') return {state: 'pending'}
    throw {code}
  })
  for (let i = 0; i < 6; i++) {
    t.mock.timers.tick(1500)
    await new Promise(resolve => setImmediate(resolve))
  }
  assert.equal(await result, thread)
  assert.equal(calls.length, 6)
  for (const call of calls) assert.deepEqual(call, ['/ai-chat/jobs/one%2Fjob', 'GET', undefined, {timeout:10000}])
})

test('a definitive quota error stops immediately, temporary connection failures stop after three tries', async t => {
  t.mock.timers.enable({apis:['setTimeout']})
  for (const [code, limit] of [['quota_exhausted', 1], ['relay_offline', 1], ['HTTP_503', 3]] as const) {
    let calls = 0
    const check = assert.rejects(waitForImage('task', () => true, async () => {
      calls++
      throw {code}
    }), (e: any) => e.code === code)
    for (let i = 0; i < limit; i++) {
      t.mock.timers.tick(1500)
      await new Promise(resolve => setImmediate(resolve))
    }
    await check
    assert.equal(calls, limit)
  }
})

test('suspending the app still allows a final lookup before showing a resumable pending notice', async t => {
  t.mock.timers.enable({apis:['Date','setTimeout']})
  for (const state of ['pending','done']) {
    const result = waitForImage('task', () => true, async () => state === 'done' ? done : {state})
    t.mock.timers.tick(636000)
    if (state === 'done') assert.equal(await result, thread)
    else await assert.rejects(result, (e: any) => e.code === 'image_pending' && isTransientChatError(e))
  }
})

test('a 4K job can keep polling beyond the old 205 second deadline without resubmission', async t => {
  t.mock.timers.enable({apis: ['Date', 'setTimeout']})
  let calls = 0
  const result = waitForImage('slow', () => true, async (path, method) => {
    assert.equal(method, 'GET')
    assert.equal(path, '/ai-chat/jobs/slow')
    return ++calls === 1 ? {state: 'pending'} : done
  })
  t.mock.timers.tick(620000)
  await new Promise(resolve => setImmediate(resolve))
  t.mock.timers.tick(1500)
  assert.equal(await result, thread)
  assert.equal(calls, 2)
})

test('account changes cancel both queued lookups and stale in-flight results', async t => {
  t.mock.timers.enable({apis: ['setTimeout']})
  let current = true
  let calls = 0
  const read = async () => { calls++; current = false; return done }
  const first = waitForImage('old', () => current, read)
  current = false
  t.mock.timers.tick(1500)
  assert.equal(await first, undefined)
  assert.equal(calls, 0)
  current = true
  const second = waitForImage('old', () => current, read)
  t.mock.timers.tick(1500)
  assert.equal(await second, undefined)
  assert.equal(calls, 1)
})
