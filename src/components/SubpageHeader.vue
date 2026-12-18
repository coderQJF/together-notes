<script setup lang="ts">
import { nextTick, onMounted, onUnmounted, ref } from 'vue'

const props = withDefaults(defineProps<{ label?: string; fallback?: string; actionLabel?: string; actionDisabled?: boolean; actionAppearance?: 'plain' | 'badge'; actionOpenType?: 'share' }>(), {
  label: '',
  fallback: '/pages/index/index',
  actionLabel: '',
  actionDisabled: false,
  actionAppearance: 'plain',
})
const emit = defineEmits<{ action: [] }>()

const headerStyle = ref<Record<string, string>>({})
let layoutTimer: ReturnType<typeof setTimeout> | undefined

function syncHeaderLayout() {
  // #ifdef APP-PLUS
  try {
    const windowInfo = typeof uni.getWindowInfo === 'function' ? uni.getWindowInfo() : uni.getSystemInfoSync()
    const statusBarHeight = Math.max(0, Number(windowInfo.statusBarHeight) || 0)
    headerStyle.value = {
      paddingTop: `${statusBarHeight}px`,
      minHeight: `${statusBarHeight + 44}px`,
    }
  } catch {
    headerStyle.value = { paddingTop: 'var(--status-bar-height)', minHeight: 'calc(44px + var(--status-bar-height))' }
  }
  // #endif
  // #ifdef MP-WEIXIN
  try {
    const capsule = uni.getMenuButtonBoundingClientRect()
    if (!capsule || capsule.width <= 0 || capsule.height <= 0 || capsule.left <= 0 || capsule.bottom <= 0) throw new Error('胶囊尺寸尚未就绪')
    const windowInfo = typeof uni.getWindowInfo === 'function' ? uni.getWindowInfo() : uni.getSystemInfoSync()
    const statusBarHeight = windowInfo.statusBarHeight || 0
    const verticalGap = Math.max(0, capsule.top - statusBarHeight)
    const shellWidth = Math.min(windowInfo.windowWidth, 640)
    const shellLeft = (windowInfo.windowWidth - shellWidth) / 2
    const safeRight = windowInfo.safeArea ? Math.max(0, windowInfo.windowWidth - windowInfo.safeArea.right) : 0
    const horizontalPadding = windowInfo.windowWidth <= 360 ? 20 : 24
    const contentRight = shellLeft + shellWidth - horizontalPadding - safeRight
    headerStyle.value = {
      paddingTop: `${statusBarHeight}px`,
      paddingRight: `${Math.max(0, contentRight - capsule.left + 8)}px`,
      minHeight: `${Math.max(statusBarHeight + 44, capsule.bottom + verticalGap)}px`,
    }
  } catch {
    headerStyle.value = { paddingTop: 'var(--status-bar-height)', paddingRight: '88px', minHeight: 'calc(44px + var(--status-bar-height))' }
  }
  // #endif
}

syncHeaderLayout()
onMounted(() => {
  nextTick(syncHeaderLayout)
  layoutTimer = setTimeout(syncHeaderLayout, 80)
  // #ifdef MP-WEIXIN
  if (typeof uni.onWindowResize === 'function') uni.onWindowResize(syncHeaderLayout)
  // #endif
})
onUnmounted(() => {
  clearTimeout(layoutTimer)
  // #ifdef MP-WEIXIN
  if (typeof uni.offWindowResize === 'function') uni.offWindowResize(syncHeaderLayout)
  // #endif
})

function goBack() {
  const stack = getCurrentPages()
  if (stack.length > 1) {
    uni.navigateBack()
    return
  }
  uni.reLaunch({ url: props.fallback })
}
</script>

<template>
  <view class="subpage-header" :style="headerStyle">
    <button class="back" aria-label="返回上一页" @click="goBack">
      <view class="back-icon" />
      <text>返回</text>
    </button>
    <view class="header-trailing">
      <button v-if="actionLabel" :aria-label="actionLabel" class="header-action" :class="{'header-action-badge':actionAppearance==='badge'}" :open-type="actionOpenType" :disabled="actionDisabled" @click.stop="emit('action')"><text class="header-action-label">{{ actionLabel }}</text></button>
      <text v-if="label" class="page-mark">{{ label }}</text>
    </view>
  </view>
</template>

<style scoped>
.header-action.header-action-badge{min-width:44px;padding:0}.header-action-badge .header-action-label{display:block;min-height:28px;padding:0 11px;border-radius:9px;background:var(--subpage-badge-background,#f7e7ad);color:var(--subpage-badge-text,#494032);line-height:28px}
.subpage-header{position:sticky;z-index:20;top:0;display:flex;align-items:center;justify-content:space-between;min-height:calc(44px + var(--status-bar-height,0px));padding-top:var(--status-bar-height,0px);margin-bottom:12px;background:var(--subpage-background,#faf8f2);box-sizing:border-box}
.back{display:inline-flex;flex:0 0 auto;align-items:center;gap:7px;width:auto;min-width:44px;height:44px;min-height:44px;margin:0;padding:0;border:0;background:transparent;color:var(--subpage-muted,#786d5b);font-size:15px;line-height:1.4}
.back::after{border:0}
.back-icon{width:10px;height:10px;margin-left:3px;border-left:1.7px solid currentColor;border-bottom:1.7px solid currentColor;transform:rotate(45deg)}
.header-trailing{display:flex;align-items:center;justify-content:flex-end;gap:6px;min-width:0;max-width:calc(100% - 76px)}
.header-action{display:inline-flex;flex:0 0 auto;align-items:center;justify-content:center;width:auto;height:44px;min-height:44px;margin:0;padding:0 8px;border:0;background:transparent;color:var(--subpage-muted,#786d5b);font-size:12px;line-height:1;white-space:nowrap}.header-action::after{border:0}.header-action[disabled]{opacity:.45}
.page-mark{display:block;min-width:0;min-height:28px;max-width:100%;padding:0 11px;overflow:hidden;border-radius:9px;background:var(--subpage-badge-background,#f7e7ad);color:var(--subpage-badge-text,#494032);font-size:12px;line-height:28px;text-overflow:ellipsis;white-space:nowrap}
@media(max-width:360px){.header-trailing{gap:2px}.header-action{padding-left:5px;padding-right:5px}.page-mark{padding-left:9px;padding-right:9px}}
</style>
