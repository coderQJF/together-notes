import { test } from 'node:test'
import assert from 'node:assert/strict'
import { resolveObjectURL } from 'node:buffer'
import { readFileSync } from 'node:fs'
import { posix } from 'node:path'
import ts from 'typescript'

// Execute each target's TypeScript branches against a small uni runtime.
// A mock cannot validate a real Android upgrade or system permission prompts.
function runtime(target) {
  const flags = new Set(target === 'APP-ANDROID' ? ['APP-ANDROID', 'APP'] : [target])
  const files = new Map(), storage = new Map(), modules = new Map()
  if (target === 'APP-ANDROID') modules.set('uni_modules/together-media-files', {})
  const env = {
    USER_DATA_PATH: 'unifile://files', CACHE_PATH: 'unifile://cache',
    ANDROID_INTERNAL_SANDBOX_PATH: 'unifile://internal', SANDBOX_PATH: 'unifile://sandbox',
  }
  const wx = { env: { USER_DATA_PATH: 'wxfile://usr' } }
  const fs = {
    copyFile({ srcPath, destPath, success, fail }) {
      if (!files.has(srcPath)) return fail()
      files.set(destPath, files.get(srcPath))
      success()
    },
    readFile({ filePath, encoding, success, fail }) {
      assert.equal(encoding, 'base64')
      if (!files.has(filePath)) return fail()
      success({ data: files.get(filePath).toString('base64') })
    },
    writeFile({ filePath, data, encoding, success }) {
      assert.equal(encoding, 'base64')
      files.set(filePath, Buffer.from(data, encoding))
      success()
    },
    unlink({ filePath }) { files.delete(filePath) },
    access({ path, success, fail }) { files.has(path) ? success() : fail() },
    stat({ path, recursive, success }) {
      assert.equal(recursive, false)
      const stats = { size: files.get(path).length }
      success({ stats: target === 'APP-ANDROID' ? [{ path: '', stats }] : stats })
    },
  }
  const uni = {
    env, getAppBaseInfo: () => ({ appId: '__UNI__TEST' }),
    getFileSystemManager() { assert.notEqual(target, 'WEB'); return fs },
    getStorageSync: key => storage.get(key) ?? '',
    setStorageSync: (key, value) => storage.set(key, structuredClone(value)),
    removeStorageSync: key => storage.delete(key),
    arrayBufferToBase64: data => Buffer.from(data).toString('base64'),
    base64ToArrayBuffer: data => Uint8Array.from(Buffer.from(data, 'base64')).buffer,
  }

  function load(name) {
    if (modules.has(name)) return modules.get(name)
    const lines = readFileSync('src/' + name + '.ts', 'utf8').split(/\r?\n/)
    const stack = [true]
    const source = lines.filter(line => {
      const directive = line.match(/^\s*\/\/\s*#(ifdef|ifndef|endif)(?:\s+([\w-]+))?\s*$/)
      if (!directive) return stack.at(-1)
      if (directive[1] === 'endif') stack.pop()
      else stack.push(stack.at(-1) && (directive[1] === 'ifdef') === flags.has(directive[2]))
      return false
    }).join('\n').replaceAll('import.meta.env.VITE_API_BASE', '"https://example.test/api/"')
    assert.equal(stack.length, 1)
    assert.doesNotMatch(source, /\bplus\.|APP-PLUS/)
    if (target !== 'WEB') assert.doesNotMatch(source, /\b(?:document|window|navigator|URL)\./)
    const js = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText
    const exports = {}
    modules.set(name, exports)
    const require = path => load(path.startsWith('@/') ? path.slice(2) : posix.join(posix.dirname(name), path))
    new Function('exports', 'require', 'uni', 'wx', js)(exports, require, uni, wx)
    return exports
  }
  return { api: load('services/api'), load, uni, files, storage, fs }
}

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRk0AAAAASUVORK5CYII='
const note = { kind: 'note', scope: 'mine', title: '我的小记', content: '离线内容', links: [] }

for (const target of ['WEB', 'MP-WEIXIN', 'APP-ANDROID']) {
  test(target + ' keeps handwritten PNGs offline, then remaps file and drawing ids on authorized upload', async () => {
    const { api, uni, storage, files } = runtime(target)
    const file = await api.uploadImagePath('data:image/png;base64,' + png)
    assert.match(file.id, /^local-file-/)
    assert.equal(file.size, Buffer.from(png, 'base64').length)
    assert.equal(await api.attachmentBase64(file), png)
    if (target === 'WEB') assert.match(file.localPath, /^data:image\/png;base64,/)
    else assert.ok(file.localPath.startsWith(target === 'APP-ANDROID' ? 'unifile://files/' : 'wxfile://usr/'))
    const item = { ...note, attachments: [file], blocks: [{ id: 'drawing', type: 'drawing', attachmentId: file.id }] }
    await api.request('/items', 'POST', item)
    assert.equal(api.guestItemCount(), 1)
    storage.set('session', 'account-a')
    function upload({ header, url, filePath, data, success }) {
      assert.equal(url, 'https://example.test/api/files')
      assert.equal(header.Authorization, 'Bearer account-a')
      assert.equal(decodeURIComponent(header['X-File-Name']), file.name)
      assert.equal((filePath ? files.get(filePath) : Buffer.from(data)).toString('base64'), png)
      const remote = { id: 'uploaded', name: file.name, size: file.size }
      success({ statusCode: 200, data: filePath ? JSON.stringify(remote) : remote })
    }
    uni.uploadFile = upload
    uni.request = options => {
      if (options.url.endsWith('/files')) return upload(options)
      assert.equal(options.url, 'https://example.test/api/items')
      assert.equal(options.data.blocks[0].attachmentId, 'uploaded')
      assert.equal(options.data.attachments[0].localPath, undefined)
      options.success({ statusCode: 200, data: options.data })
    }
    const posted = await api.request('/items', 'POST', { ...item, scope: 'shared' })
    assert.equal(posted.attachments[0].localPath, file.localPath)
    assert.equal(api.guestItemCount(), 1)
  })

  test(target + ' loads generated images as authenticated files and releases stale or rejected downloads', async t => {
    const { load, storage, uni, files } = runtime(target)
    storage.set('session', 'active')
    const jpeg = Buffer.alloc(3 * 1024 * 1024 + 1)
    jpeg.set([0xff, 0xd8, 0xff])
    jpeg.set([0xff, 0xd9], jpeg.length - 2)
    let switched = false, status = 200
    function check(url, header) {
      assert.equal(url, 'https://example.test/api/ai-chat/images/one%2Fid?format=jpeg')
      assert.equal(header.Authorization, 'Bearer active')
      if (switched) storage.set('session', 'other')
    }
    if (target === 'WEB') {
      t.mock.method(globalThis, 'fetch', async (url, options) => {
        check(url, options.headers)
        assert.equal(options.cache, 'no-store')
        assert.equal(options.redirect, 'error')
        assert.ok(options.signal instanceof AbortSignal)
        return new Response(status === 200 ? jpeg : '{}', { status, headers: { 'Content-Type': 'image/jpeg' } })
      })
    } else {
      uni.downloadFile = ({ url, header, timeout, success }) => {
        check(url, header)
        assert.equal(timeout, 120000)
        files.set('temp.jpg', jpeg)
        success({ tempFilePath: 'temp.jpg', statusCode: status })
      }
    }
    const { loadGeneratedImage } = load('features/ai-chat/generated-image')
    const download = () => loadGeneratedImage('one/id', () => true)
    const image = await download()
    if (target === 'WEB') {
      const blob = resolveObjectURL(image.url)
      assert.equal(blob.type, 'image/jpeg')
      assert.deepEqual(Buffer.from(await blob.arrayBuffer()), jpeg)
    } else assert.equal(files.get(image.url), jpeg)
    image.release()
    if (target === 'WEB') assert.equal(resolveObjectURL(image.url), undefined)
    assert.equal(files.size, 0)
    switched = true
    assert.equal(await download(), undefined)
    assert.equal(files.size, 0)
    status = 401
    storage.set('session', 'active')
    await assert.rejects(download(), { status: 401 })
    assert.equal(storage.get('session'), 'other')
    switched = false
    storage.set('session', 'active')
    await assert.rejects(download(), { status: 401 })
    assert.equal(storage.has('session'), false)
    await assert.rejects(download(), { code: 'LOGIN_REQUIRED' })
    assert.equal(files.size, 0)
  })
}

test('Android saves the original JPEG through MediaStore and surfaces native failures without retrying', async () => {
  const { load, uni } = runtime('APP-ANDROID')
  const file = 'unifile://cache/generated.jpg'
  const toasts = []
  const callbacks = []
  uni.showToast = options => toasts.push(options.title)
  uni.saveImageToPhotosAlbum = () => assert.fail('modern Android must not prompt for legacy storage access')
  load('uni_modules/together-media-files').saveAlbumJpeg = (path, complete) => {
    assert.equal(path, file)
    callbacks.push(complete)
  }
  const { saveGeneratedImage } = load('features/ai-chat/generated-image')
  const saved = saveGeneratedImage(file)
  assert.deepEqual(toasts, [])
  callbacks.shift()('')
  await saved
  assert.deepEqual(toasts, ['已保存到相册'])
  for (const message of ['相册拒绝写入', '可用空间不足']) {
    const failed = saveGeneratedImage(file)
    callbacks.shift()(message)
    await assert.rejects(failed, { message })
  }
  assert.deepEqual(toasts, ['已保存到相册'])
  assert.equal(callbacks.length, 0)
})

for (const target of ['APP-ANDROID', 'MP-WEIXIN']) {
  test(target + ' handles permission denial and cancellation when using the platform album API', async () => {
    const { load, uni } = runtime(target)
    const file = target === 'APP-ANDROID' ? 'unifile://cache/image.jpg' : 'wxfile://tmp/image.jpg'
    if (target === 'APP-ANDROID') {
      load('uni_modules/together-media-files').saveAlbumJpeg = (path, complete) => {
        assert.equal(path, file)
        complete('legacy')
      }
    }
    const { saveGeneratedImage } = load('features/ai-chat/generated-image')
    const toasts = []
    let error
    uni.showToast = options => toasts.push(options.title)
    uni.saveImageToPhotosAlbum = ({ filePath, success, fail }) => {
      assert.equal(filePath, file)
      if (error) fail(error)
      else success()
    }
    await saveGeneratedImage(file)
    assert.deepEqual(toasts, ['已保存到相册'])
    error = { errMsg: 'saveImageToPhotosAlbum:fail cancel' }
    await saveGeneratedImage(file)
    if (target === 'APP-ANDROID') {
      error = { errCode: 1101005 }
      await assert.rejects(saveGeneratedImage(file), /存储权限/)
      error = { errCode: 1101003 }
      await assert.rejects(saveGeneratedImage(file), /缓存已失效/)
    } else {
      error = { errno: 112 }
      await assert.rejects(saveGeneratedImage(file), /隐私保护指引/)
      error = { errMsg: 'saveImageToPhotosAlbum:fail auth deny' }
      await assert.rejects(saveGeneratedImage(file), /微信小程序设置/)
    }
    assert.deepEqual(toasts, ['已保存到相册'])
  })
}

test('image downloads share two slots and queued jobs stop after account changes', async () => {
  const { load, storage, uni, files } = runtime('APP-ANDROID')
  const { loadGeneratedImage } = load('features/ai-chat/generated-image')
  const active = []
  uni.downloadFile = ({ success }) => active.push(success)
  storage.set('session', 'active')
  const jobs = ['a', 'b', 'c'].map(id => loadGeneratedImage(id, () => true))
  assert.equal(active.length, 2)
  storage.set('session', 'other')
  for (const [id, success] of active.entries()) {
    const tempFilePath = id + '.jpg'
    files.set(tempFilePath, Buffer.from('stale'))
    success({ tempFilePath, statusCode: 200 })
  }
  assert.deepEqual(await Promise.all(jobs), [undefined, undefined, undefined])
  assert.equal(active.length, 2)
  assert.equal(files.size, 0)
})

for (const target of ['MP-WEIXIN', 'APP-ANDROID']) {
  test(target + ' releases temporary audio after MP3 recording and cancellation', async () => {
    const { load, uni, files } = runtime(target)
    const path = 'recording.mp3'
    let started, stopped
    uni.getRecorderManager = () => ({
      onStart(fn) { started = fn }, onStop(fn) { stopped = fn }, onError() {},
      start({ format }) { assert.equal(format, 'mp3'); started() },
      stop() { files.set(path, Buffer.from('mp3')); stopped({ tempFilePath: path }) },
    })
    const recorder = load('features/ai-chat/media').createVoiceRecorder()
    await recorder.start()
    assert.deepEqual(await recorder.stop(), { extension: 'mp3', data: Buffer.from('mp3').toString('base64') })
    assert.equal(files.size, 0)
    await recorder.start()
    recorder.cancel()
    assert.equal(files.size, 0)
  })
}

test('Android copies a content URI while permission is available and rejects oversized files even without reported size', async () => {
  const { uni, files, api } = runtime('APP-ANDROID')
  const path = 'content://picker/image/1'
  uni.chooseImage = ({ albumMode, success }) => {
    assert.equal(albumMode, 'system')
    success({ tempFilePaths: [path], tempFiles: [{ path }] })
  }
  files.set(path, Buffer.from('photo'))
  const file = await api.attachFile()
  files.delete(path)
  assert.equal(await api.attachmentBase64(file), Buffer.from('photo').toString('base64'))
  files.set(path, { length: 12 * 1024 * 1024 + 1 })
  await assert.rejects(api.attachFile(), /12MB/)
  assert.deepEqual([...files.keys()], [file.localPath, path])
})

test('Android resolves old private and _doc images without moving them or accessing parent directories', async () => {
  const { api, files } = runtime('APP-ANDROID')
  const old = 'file:///data/user/0/cn.coderf.togethernotes/files/note-images/local-file-123.jpg'
  const internal = 'unifile://internal/files/note-images/local-file-123.jpg'
  const saved = 'unifile://files/apps/__UNI__TEST/doc/uniapp_save/123.png'
  files.set(internal, Buffer.from('old'))
  files.set(saved, Buffer.from('drawing'))
  const preview = localPath => api.attachmentPreviewUrl({ id: 'local-file-123', localPath })
  assert.equal(await preview(old), internal)
  assert.equal(await preview('_doc/uniapp_save/123.png'), saved)
  await assert.rejects(preview('_doc/uniapp_save/../private'), /未找到本机图片/)
  assert.equal(files.size, 2)
})

test('0.11.3 guest and scoped outbox entries survive repeated reads, failed imports and damaged storage', async () => {
  const { api, storage, uni } = runtime('APP-ANDROID')
  const oldNote = { ...note, id: 'local-1' }
  const wrap = data => JSON.stringify({ type: 'object', data })
  const guest = wrap([oldNote])
  storage.set('guest-items-v1', guest)
  assert.deepEqual(api.cachedHome().items, [oldNote])
  assert.deepEqual(api.cachedHome().items, [oldNote])
  assert.equal(storage.get('guest-items-v1'), guest)
  storage.set('session', 'session-b')
  storage.set('home-snapshot-v1', wrap({ session: 'session-b', snapshot: { user: { id: 'b' }, items: [], messages: [] } }))
  storage.set('offline-items-v1:a', wrap([{ id: 'local-2', item: { ...note, owner: 'a' } }]))
  assert.deepEqual(api.cachedHome().items, [])
  uni.setStorageSync = () => {} // Device full, silent native write failure.
  await assert.rejects(api.importGuestItems(), /保存失败/)
  assert.equal(storage.get('guest-items-v1'), guest)
  storage.delete('session')
  storage.set('guest-items-v1', '{broken')
  await assert.rejects(api.request('/items', 'POST', note), /已保留原数据/)
  assert.equal(storage.get('guest-items-v1'), '{broken')
})

test('failed login and stale upload callbacks cannot expose or invalidate a different active account', async () => {
  const { api, uni, storage } = runtime('APP-ANDROID')
  storage.set('session', 'a')
  uni.request = ({ success, header }) => {
    assert.equal(header.Authorization, undefined)
    success({ statusCode: 401, data: {} })
  }
  await assert.rejects(api.loginWithApp('user', 'invalid'), { status: 401 })
  assert.equal(storage.get('session'), 'a')
  const file = await api.uploadImagePath('data:image/png;base64,' + png)
  let count = 0
  uni.uploadFile = ({ success, header }) => {
    count++
    assert.equal(header.Authorization, 'Bearer a')
    storage.set('session', 'b')
    storage.set('home-snapshot-v1', 'b-snapshot')
    success({ statusCode: 401, data: '{}' })
  }
  await assert.rejects(api.request('/items', 'POST', { ...note, scope: 'shared', attachments: [file, file] }), { code: 'SESSION_CHANGED' })
  assert.equal(count, 1)
  assert.equal(storage.get('session'), 'b')
  assert.equal(storage.get('home-snapshot-v1'), 'b-snapshot')
})
