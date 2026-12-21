import { getCurrentInstance, nextTick, onMounted, onUnmounted, ref, shallowRef } from 'vue'

// The project also checks legacy uni-app declarations. Keep the extra x APIs local.
type CanvasHandle = {
  getContext(type: '2d'): CanvasRenderingContext2D | null
  toDataURL(): string
}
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
    function measure() {
      if (current !== generation) return
      uni.createSelectorQuery().in(component).select('#' + id).boundingClientRect(result => {
        if (current !== generation) return
        const info = Array.isArray(result) ? result[0] : result
        const width = Number(info?.width), height = Number(info?.height)
        if (!(width > 0 && height > 0)) return retryLayout()
        const rect = { left: Number(info.left) || 0, top: Number(info.top) || 0, width, height }
        uni.createCanvasContextAsync({
          id, component,
          success(handle) {
            if (current !== generation) return
            const context = handle.getContext('2d')
            if (!context) return retryLayout()
            // Keep exports within the original 1800px bound and avoid allocating huge buffers on tablets.
            const ratio = Math.min(uni.getDeviceInfo().devicePixelRatio || 1, 1800 / Math.max(width, height))
            const canvas = context.canvas
            canvas.width = Math.max(1, Math.round(width * ratio))
            canvas.height = Math.max(1, Math.round(height * ratio))
            context.setTransform(canvas.width / width, 0, 0, canvas.height / height, 0, 0)
            surface.value = { handle, context, rect }
          },
          fail: retryLayout,
        })
      }).exec()
    }
    void nextTick(measure)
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
