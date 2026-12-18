<script setup lang="ts">
import { getCurrentInstance, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { loadGeneratedImage, saveGeneratedImage, type LocalImage } from './generated-image'

const props = defineProps<{ imageId: string }>()
const component = getCurrentInstance()?.proxy
const src = ref('')
const loading = ref(false)
const saving = ref(false)
const notice = ref('')
let observer: ReturnType<typeof uni.createIntersectionObserver> | undefined
let image: LocalImage | undefined
let inView = false
let disposed = false
let version = 0
let expiry: ReturnType<typeof setTimeout> | undefined

function clear() {
  version++
  clearTimeout(expiry)
  // If the album API is still using this file, save() releases it on completion.
  if (!saving.value) image?.release()
  image = undefined
  src.value = ''
  notice.value = ''
  loading.value = saving.value = false
}

async function load() {
  if (loading.value || src.value || !props.imageId) return
  const id = ++version
  loading.value = true
  notice.value = ''
  try {
    const file = await loadGeneratedImage(props.imageId, () => id === version)
    if (id !== version) return file?.release()
    if (!file) throw new Error('登录状态已变更，请重新打开对话')
    image = file
    src.value = file.url
  } catch (e) {
    if (id === version) notice.value = (e as Error).message || '图片加载失败'
  } finally {
    if (id === version) loading.value = false
  }
}
function invalid() {
  clear()
  notice.value = '图片无法显示'
}
function preview() {
  if (!src.value) return
  uni.previewImage({ urls: [src.value], fail: () => { notice.value = '暂时无法预览，可保存后查看。' } })
}
async function save() {
  const file = image
  if (!file || saving.value) return
  saving.value = true
  notice.value = ''
  try {
    await saveGeneratedImage(file.url)
  } catch (e) {
    if (image === file) notice.value = (e as Error).message || '图片保存失败，请重试'
  } finally {
    if (image === file) saving.value = false
    else file.release()
  }
}

onMounted(() => {
  try {
    observer = uni.createIntersectionObserver(component, { thresholds: [0, 0.01] })
    observer.relativeToViewport({ top: 160, bottom: 160 }).observe('.generated-image', entry => {
      if (disposed) return
      inView = entry.intersectionRatio > 0
      clearTimeout(expiry)
      if (!inView) expiry = setTimeout(clear, loading.value ? 500 : 10000)
      else if (!notice.value) void load()
    })
  } catch {
    // The placeholder also loads on tap on clients without an observer.
    observer?.disconnect()
  }
})
watch(() => props.imageId, () => {
  clear()
  if (inView) void load()
})
onBeforeUnmount(() => {
  disposed = true
  observer?.disconnect()
  clear()
})
</script>

<template>
  <view class="generated-image">
    <button v-if="src" class="frame" aria-label="预览生成图片" @click.stop="preview">
      <image class="picture" mode="aspectFit" :src="src" @error="invalid"/>
    </button>
    <button v-else class="frame" :disabled="loading" @click.stop="load">
      <text>{{ loading ? '正在加载图片…' : notice ? '重新加载图片' : '点击加载图片' }}</text>
    </button>
    <view v-if="src" class="actions">
      <text>轻触图片放大</text>
      <button :disabled="saving" @click.stop="save">
        <!-- #ifdef H5 -->
        下载图片
        <!-- #endif -->
        <!-- #ifndef H5 -->
        {{ saving ? '保存中…' : '保存到相册' }}
        <!-- #endif -->
      </button>
    </view>
    <text v-if="notice" class="notice">{{ notice }}</text>
  </view>
</template>

<style scoped>
.generated-image{width:76vw;max-width:292px;white-space:normal;margin:5px 0;color:#796c58}
button{display:flex;align-items:center;justify-content:center;min-height:44px;min-width:44px;margin:0;padding:0 10px;border:0;border-radius:14px;background:transparent;color:#725223;line-height:1.5;font-size:14px}
button::after{border:none}
.frame{width:100%;height:76vw;max-height:292px;background:#f2eee3;padding:0;overflow:hidden;border-radius:18px}
.picture{width:100%;height:100%;display:block}
.actions{display:flex;justify-content:space-between;align-items:center;font-size:12px;padding-left:4px}
.actions button{font-weight:600}
.notice{display:block;line-height:1.6;color:#96482f;font-size:13px;margin:5px 0}
</style>
