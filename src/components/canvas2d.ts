import { getCurrentInstance, nextTick, onMounted, onUnmounted, ref, shallowRef } from 'vue'

// The project also checks legacy uni-app declarations. Keep the extra x APIs local.
type CanvasHandle = {
  getContext(type: '2d'): CanvasRenderingContext2D | null
  toDataURL(): string
}
type CanvasNode = CanvasHandle & { width: number; height: number }
type CanvasMeasurement = { left?: number; top?: number; width?: number; height?: number; node?: CanvasNode }
// #ifdef MP-WEIXIN
declare const wx: {
  nextTick(callback: () => void): void
  createSelectorQuery(): UniNamespace.SelectorQuery
}
// #endif
declare const uni: UniNamespace.Uni & {
  createCanvasContextAsync(options: {
    id: string
    component: unknown
    success: (handle: CanvasHandle) => void
    fail: () => void
  }): void
  getElementById(id: string): unknown
}
type SizeObserver = { observe(target: unknown): void; disconnect(): void }
declare const UniResizeObserver: new (callback: () => void) => SizeObserver

type CanvasSurface = {
  handle: CanvasHandle
  context: CanvasRenderingContext2D
  rect: { left: number; top: number; width: number; height: number }
}

export function useCanvas2D(id: string, beforeMeasure?: () => void) {
  const component = getCurrentInstance()!.proxy
  const surface = shallowRef<CanvasSurface | null>(null)
  const failed = ref(false)
  let observer: SizeObserver | null = null
  let retry: ReturnType<typeof setTimeout> | undefined
  let generation = 0
  let mounted = false

  function refresh() {
    if (!mounted) return
    const current = ++generation
    clearTimeout(retry)
    beforeMeasure?.()
    failed.value = false
    let attempts = 0
    function retryLayout() {
      if (current !== generation) return
      if (++attempts < 10) retry = setTimeout(measure, 60)
      else {
        surface.value = null
        failed.value = true
      }
    }
    function measured(result: unknown) {
      if (current !== generation) return
      const info = (Array.isArray(result) ? result[0] : result) as CanvasMeasurement | null
      const width = Number(info?.width), height = Number(info?.height)
      if (!info || !(width > 0 && height > 0)) return retryLayout()
      const rect = { left: Number(info.left) || 0, top: Number(info.top) || 0, width, height }
      function attach(handle: CanvasHandle, node?: CanvasNode) {
        if (current !== generation) return
        try {
          const context = handle.getContext('2d')
          if (!context) return retryLayout()
          const canvas = node ?? context.canvas
          // Bound handwriting exports and tablet memory in physical pixels.
          const density = node ? uni.getWindowInfo().pixelRatio : uni.getDeviceInfo().devicePixelRatio
          const ratio = Math.min(density || 1, 1800 / Math.max(width, height))
          canvas.width = Math.max(1, Math.round(width * ratio))
          canvas.height = Math.max(1, Math.round(height * ratio))
          if (typeof context.setTransform === 'function') {
            context.setTransform(canvas.width / width, 0, 0, canvas.height / height, 0, 0)
          } else {
            context.scale(canvas.width / width, canvas.height / height)
          }
          surface.value = { handle, context, rect }
        } catch {
          retryLayout()
        }
      }
      // #ifdef MP-WEIXIN
      // Use the node from this component-scoped measurement. A second native
      // selector query would receive the Vue proxy instead of the WeChat scope.
      const node = info.node
      if (!node || typeof node.getContext !== 'function') return retryLayout()
      attach(node, node)
      // #endif
      // #ifndef MP-WEIXIN
      uni.createCanvasContextAsync({ id, component, success: handle => attach(handle), fail: retryLayout })
      // #endif
    }
    function measure() {
      if (current !== generation) return
      // #ifdef MP-WEIXIN
      const scope = (component as unknown as { $scope?: unknown }).$scope
      if (!scope) return retryLayout()
      wx.createSelectorQuery().in(scope).select('#' + id)
        .fields({ node: true, size: true, rect: true }, () => {}).exec(measured)
      // #endif
      // #ifndef MP-WEIXIN
      uni.createSelectorQuery().in(component).select('#' + id).boundingClientRect(measured).exec()
      // #endif
    }
    // #ifdef MP-WEIXIN
    wx.nextTick(measure)
    // #endif
    // #ifndef MP-WEIXIN
    void nextTick(measure)
    // #endif
  }

  onMounted(() => {
    mounted = true
    refresh()
    // #ifdef MP-WEIXIN
    uni.onWindowResize(refresh)
    // #endif
    // #ifndef MP-WEIXIN
    const element = uni.getElementById(id)
    if (element && typeof UniResizeObserver !== 'undefined') {
      observer = new UniResizeObserver(refresh)
      observer.observe(element)
    }
    // #endif
  })
  onUnmounted(() => {
    mounted = false
    generation++
    clearTimeout(retry)
    observer?.disconnect()
    // #ifdef MP-WEIXIN
    uni.offWindowResize(refresh)
    // #endif
    surface.value = null
  })
  return { surface, failed, refresh }
}
