import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { runInNewContext } from 'node:vm'
import { parse } from '@vue/compiler-sfc'
import { ref } from 'vue'

const read = path => readFileSync('src/' + path, 'utf8')
const code = source => stripTypeScriptTypes(source)
  .replace(/^import [^'"]*?from ['"][^'"]+['"]/gm, '').replace(/^export /gm, '')
const service = code(read('features/games/cloud-gba.ts'))
const page = code(parse(read('pages/games/games.uvue')).descriptor.scriptSetup.content)
const readStorage = code(read('services/api.ts').match(/export function readStoredObject[^]*?^}/m)[0])
const game = { id: 'test', runtime: 'local-gba', romBytes: 102400, romSha256: 'a'.repeat(64) }
const key = 'together-notes.cloud-gba.v1'

function fixture() {
  const storage = new Map([['session', 'temporary']])
  const launches = [], transfers = [], deleted = []
  let listener
  const uni = {
    getStorageSync: name => storage.get(name),
    setStorageSync: (name, value) => storage.set(name, value),
    navigateTo: ({ url }) => launches.push(url),
  }
  const shared = runInNewContext(readStorage + '\n' + service + `
    ;({downloadAndStoreCloudGba, getStoredCloudGbaRom, refreshDownloadedGames, downloadProgress, downloadErrors, downloadedGames})
  `, {
    uni, ref,
    cloudGameDownloadUrl: id => '/games/' + id + '/download',
    onGameFileProgress(callback) {
      assert.equal(listener, undefined)
      listener = callback
    },
    downloadGameFile(id, url, token, size, sha, complete) {
      assert.equal(url, '/games/test/download')
      assert.equal(token, 'temporary')
      transfers.push({ progress: value => listener(id, value), complete, finish: () => complete('', '/new', size, sha) })
    },
    gameFileMatches: (path, size) => ['/old', '/new'].includes(path) && size === game.romBytes,
    deleteGameFile: path => deleted.push(path),
  })
  async function enterHub() {
    let show
    const launch = runInNewContext(page + '\nlaunch', {
      ...shared, uni, ref, onShow(fn) { show = fn }, GAME_CATALOG: [],
      listCloudGames: async () => [game], getCachedCloudGames: () => [game],
      mapCloudGames: items => items, cacheCloudGames() {},
    })
    await show()
    return () => launch(game)
  }
  return { storage, transfers, launches, deleted, enterHub, shared, uni }
}

test('a new page shares the active transfer, keeps integer progress, and only launches on the next tap', async () => {
  const { transfers, launches, enterHub, shared } = fixture()
  const tap = await enterHub()
  tap()
  transfers[0].progress(10.301465)
  const anotherTap = await enterHub()
  assert.equal(shared.downloadProgress.value.test, 10)
  anotherTap()
  assert.equal(transfers.length, 1)
  transfers[0].progress(101)
  assert.equal(shared.downloadProgress.value.test, 100)
  assert.equal(shared.getStoredCloudGbaRom('test'), null)
  transfers[0].finish()
  transfers[0].progress(45)
  assert.equal(shared.downloadProgress.value.test, undefined)
  assert.equal(shared.downloadedGames.value.test, game.romSha256)
  assert.equal(launches.length, 0)
  anotherTap()
  assert.deepEqual(launches, ['/pages/game-player/game-player?id=test'])
})

test('retry retains the previous wrapped index until verified storage succeeds', async () => {
  const { transfers, deleted, storage, enterHub, shared, uni } = fixture()
  const old = { absolutePath: '/old', size: game.romBytes, sha256: 'b'.repeat(64) }
  storage.set(key, JSON.stringify({ type: 'object', data: { test: old } }))
  const tap = await enterHub()
  assert.equal(shared.getStoredCloudGbaRom('test').absolutePath, '/old')
  tap()
  transfers[0].complete('网络中断', '', 0, '')
  assert.equal(shared.downloadErrors.value.test, '网络中断')
  tap()
  assert.equal(shared.downloadErrors.value.test, '')
  const save = uni.setStorageSync
  uni.setStorageSync = () => {}
  transfers[1].finish()
  assert.match(shared.downloadErrors.value.test, /索引/)
  assert.equal(shared.getStoredCloudGbaRom('test').absolutePath, '/old')
  assert.deepEqual(deleted, [])
  uni.setStorageSync = save
  tap()
  transfers[2].finish()
  assert.equal(shared.getStoredCloudGbaRom('test').absolutePath, '/new')
  assert.deepEqual(deleted, ['/old'])
})

test('a completed transfer cannot alter the index after an account switch', async () => {
  const { transfers, storage, enterHub, shared } = fixture()
  const tap = await enterHub()
  tap()
  storage.set('session', 'another-session')
  transfers[0].finish()
  assert.equal(storage.has(key), false)
  assert.match(shared.downloadErrors.value.test, /账号已切换/)
  assert.equal(shared.downloadProgress.value.test, undefined)
})
