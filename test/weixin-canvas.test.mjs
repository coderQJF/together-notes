import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import test from 'node:test'
import { ref, shallowRef } from 'vue'

const source = readFileSync('src/components/canvas2d.ts', 'utf8')
  .replace(/\/\/ #ifndef MP-WEIXIN[^]*?\/\/ #endif/g, '')
  .replace(/^import .*$/m, '').replace('export function useCanvas2D', 'function useCanvas2D')

function mountCanvas(measure) {
  const component = { $scope: {} }
  let unmount, queries = 0
  const lifecycle = {
    getCurrentInstance: () => ({ proxy: component }), ref, shallowRef,
    onMounted: fn => fn(), onUnmounted: fn => { unmount = fn }, nextTick: fn => fn(),
    uni: {
      getWindowInfo: () => ({ pixelRatio: 3 }),
      onWindowResize() {}, offWindowResize() {},
    },
    wx: {
      nextTick: fn => fn(),
      createSelectorQuery: () => ({
        in(vm) { assert.equal(vm, component.$scope); return this },
        select(id) { assert.equal(id, '#water-cup-2'); return this },
        fields(options) {
          assert.deepEqual(options, { node: true, size: true, rect: true })
          return { exec(callback) { callback(measure(++queries)) } }
        },
      }),
    },
  }
  const useCanvas = new Function(...Object.keys(lifecycle), stripTypeScriptTypes(source) + '\nreturn useCanvas2D')(...Object.values(lifecycle))
  const state = useCanvas('water-cup-2')
  return { ...state, unmount, queries: () => queries }
}

test('WeChat canvas binds the measured native node and its 2D context, including delayed mounts', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const transforms = []
  const context = { setTransform: (...args) => transforms.push(args) }
  const node = { getContext: kind => kind === '2d' ? context : null, toDataURL: () => 'data:image/png;base64,test' }
  const state = mountCanvas(attempt => attempt === 1 ? null : [{ node, left: 12, top: 40, width: 280, height: 320 }])
  assert.equal(state.surface.value, null)
  t.mock.timers.tick(60)
  assert.equal(state.queries(), 2)
  assert.equal(state.surface.value.context, context)
  assert.equal(state.surface.value.handle, node)
  assert.deepEqual(state.surface.value.rect, { left: 12, top: 40, width: 280, height: 320 })
  assert.deepEqual([node.width, node.height], [840, 960])
  assert.deepEqual(transforms, [[3, 0, 0, 3, 0, 0]])
  state.unmount()
  assert.equal(state.surface.value, null)
})

test('WeChat canvas bounds retries for missing, invalid or unready nodes and cancels work on unmount', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  for (const node of [undefined, {}, { getContext: () => null }]) {
    const state = mountCanvas(() => ({ node, width: 280, height: 320 }))
    for (let i = 0; i < 12; i++) t.mock.timers.tick(60)
    assert.equal(state.failed.value, true)
    assert.equal(state.queries(), 10)
    state.refresh()
    state.unmount()
    t.mock.timers.tick(60)
    assert.equal(state.queries(), 11)
  }
})

test('WeChat 2D contexts without setTransform use scale and keep the backing store bounded', () => {
  const scales = []
  const node = { getContext: () => ({ scale: (...args) => scales.push(args) }) }
  const state = mountCanvas(() => ({ node, width: 1200, height: 600 }))
  assert.deepEqual([node.width, node.height], [1800, 900])
  assert.deepEqual(scales, [[1.5, 1.5]])
  state.unmount()
})
