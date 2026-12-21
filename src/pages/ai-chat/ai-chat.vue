<script setup lang="ts">
import { computed, nextTick, ref, shallowRef } from 'vue'
import { onHide, onShow, onUnload } from '@dcloudio/uni-app'
import SubpageHeader from '@/components/SubpageHeader.vue'
import ChatIcon from '@/components/ChatIcon.vue'
import ChatPanel from '@/features/ai-chat/ChatPanel.vue'
import GeneratedImage from '@/features/ai-chat/GeneratedImage.vue'
import { chatNotice, isTransientChatError, waitForImage } from '@/features/ai-chat/requests'
import { imageIntent, needsPhotoIntent, reuseImageIntent } from '@/features/ai-chat/image-intent'
import { chooseChatImage, createVoiceRecorder, imageFromFile, type ChatImage, type VoiceRecorder } from '@/features/ai-chat/media'
import type { Settings, Thread } from '@/features/ai-chat/types'
import { isGuestSession, openAccountLogin, request } from '@/services/api'

const initial = { model: 'gpt-5.4-mini', configured: false, online: false, blocked: false, mediaLimit: 0 }
const config = ref<Settings>(initial)
const guest = ref(isGuestSession())
const ready = ref(false)
const panel = ref<'models'|'history'|''>('')
const draft = ref('')
const photo = shallowRef<ChatImage>()
const lastPhoto = shallowRef<ChatImage>()
const drawing = ref(false)
const sendingPreview = ref('')
function previewOf(image?: ChatImage) {
  return image ? image.preview || 'data:' + image.mime + ';base64,' + image.data : ''
}
const preview = computed(() => previewOf(photo.value))
const thread = shallowRef<Thread>()
const sessionImages = ref<Record<number, string>>({})
const pageOffset = ref(0)
const ranges = computed(() => {
  const rows = thread.value?.messages || []
  const result: { start: number; end: number }[] = []
  let end = rows.length
  // #ifdef MP-WEIXIN
  // Bound the payload of a single WeChat setData, keeping each question and answer together.
  let length = 0
  for (let i = rows.length - 2; i >= 0; i -= 2) {
    const pair = rows[i].text.length + rows[i + 1].text.length
    if (length && length + pair > 96000) {
      result.push({start: i + 2, end})
      end = i + 2
      length = 0
    }
    length += pair
  }
  // #endif
  result.push({start: 0, end})
  return result
})
const visibleMessages = computed(() => {
  const {start, end} = ranges.value[pageOffset.value] || ranges.value[0]
  return (thread.value?.messages || []).slice(start, end).map((row, i) => ({...row, index: start + i}))
})
const attachments = ref(false)
const state = ref<'idle'|'preparing'|'recording'|'transcribing'|'sending'|'selecting'>('idle')
const busy = computed(() => state.value !== 'idle')
const notice = ref<ReturnType<typeof chatNotice>>()
const destination = ref('')
const seconds = ref(0)
const welcome = computed(() => !thread.value && state.value !== 'sending')
const status = computed(() => {
  if (guest.value) return '登录后开启个人对话'
  if (!ready.value) return '正在读取个人设置'
  if (config.value.blocked) return '中转权限已暂停，请联系站长'
  if (!config.value.configured) return '先绑定自己的 OpenAI API Key'
  if (config.value.online && config.value.mediaLimit > 0 && config.value.mediaLimit < 1048576) return '中转助手版本较旧，大图和长录音需要站长更新助手'
  if (config.value.statusKnown === false) return '暂时无法获取电脑中转状态'
  return config.value.online ? '' : '电脑中转已断开，请打开中转助手'
})
let recorder: VoiceRecorder | undefined
let clock: ReturnType<typeof setInterval> | undefined
let refresh: ReturnType<typeof setInterval> | undefined
let session = ''
let version = 0
// An interrupted send belongs only to this draft. Never persist a photo or retry a POST automatically.
type PendingDraw = { requestId: string; jobId?: string; text: string; image?: ChatImage; referenceId?: string }
let pendingDraw: PendingDraw | undefined

function prepareDraw(text: string, image?: ChatImage, referenceId?: string): PendingDraw {
  if (pendingDraw && pendingDraw.text === text && pendingDraw.image === image &&
      pendingDraw.referenceId === referenceId) return pendingDraw
  const requestId = `draw-${Date.now()}-${Math.random().toString(36).slice(2)}`
  return { requestId, text, image, referenceId }
}

function fail(e: unknown) {
  if ((e as Error)?.name === 'AbortError') return
  const issue = chatNotice(e)
  if (issue.code === 'relay_offline' || issue.code === 'relay_proxy_unavailable') {
    // A proxy error came from a connected helper, even if the last status check had it offline.
    config.value = { ...config.value, online: issue.code !== 'relay_offline', statusKnown: true }
  }
  notice.value = issue
}
async function reload() {
  syncSession()
  if (guest.value || panel.value || busy.value) return
  const id = ++version
  try {
    const value = await request<Settings>('/ai-chat/settings')
    if (id !== version) return
    config.value = value
    if (!ready.value || (notice.value?.code === 'relay_offline' && value.online)) notice.value = undefined
    ready.value = true
  } catch (e) {
    syncSession()
    if (!ready.value && id === version) fail(e)
  }
}
function active() { return session === (uni.getStorageSync('session') || '') }
function reset(value?: Thread) {
  pendingDraw = undefined
  panel.value = ''
  pageOffset.value = 0
  thread.value = value
  draft.value = ''
  drawing.value = false
  sendingPreview.value = ''
  lastPhoto.value = undefined
  photo.value = undefined
  sessionImages.value = {}
  notice.value = undefined
  attachments.value = false
  bottom()
}
function navigate(value?: Thread) {
  if (busy.value) return
  if (!draft.value.trim() && !photo.value) return reset(value)
  uni.showModal({title:'放弃当前草稿？', content:'未发送的文字和图片会被清除。', confirmText:'放弃',
    success: result => { if (result.confirm && active()) reset(value) }})
}
function removed(id: string) {
  if (thread.value?.id === id) {
    pendingDraw = undefined
    thread.value = undefined
    lastPhoto.value = undefined
    sessionImages.value = {}
  }
}
function syncSession() {
  if (!active()) {
    version++
    if (recorder) cancelVoice()
    session = uni.getStorageSync('session') || ''
    guest.value = !session
    ready.value = false
    config.value = initial
    state.value = 'idle'
    reset()
  }
}
onShow(() => {
  void reload()
  clearInterval(refresh)
  refresh = setInterval(reload, 30000)
  // #ifdef H5
  document.addEventListener('paste', paste)
  window.addEventListener('storage', syncSession)
  // #endif
})
function pause() {
  clearInterval(refresh)
  if (recorder) cancelVoice()
  // #ifdef H5
  document.removeEventListener('paste', paste)
  window.removeEventListener('storage', syncSession)
  // #endif
}
onHide(pause)
onUnload(() => { pause(); version++; session = '__closed__' })

function showPanel(name: 'models'|'history') {
  if (busy.value) return
  if (guest.value || !active()) return openAccountLogin()
  attachments.value = false
  panel.value = name
}
function saved(value: Settings) {
  version++
  pendingDraw = undefined
  config.value = value
  ready.value = true
  notice.value = undefined
  panel.value = ''
}
function canUse() {
  if (busy.value || panel.value) return false
  if (guest.value || !active()) { openAccountLogin(); return false }
  if (!ready.value) { void reload(); return false }
  if (config.value.blocked) { notice.value = { message: status.value }; return false }
  if (!config.value.configured) { showPanel('models'); return false }
  return true
}
async function bottom(offset = 0) {
  pageOffset.value = offset
  destination.value = ''
  await nextTick()
  destination.value = 'chat-end'
}
async function send() {
  const text = draft.value.trim()
  let image = photo.value
  if ((!text && !image) || !canUse()) return
  const explicit = needsPhotoIntent(text)
  const previous = thread.value?.messages.slice(explicit ? 0 : -2).reverse().find(row => row.generatedImage || row.image)
  const draw = imageIntent(text, { hasPhoto: Boolean(image), hasPreviousImage: Boolean(previous) })
  let referenceId: string | undefined
  if (draw && !image && reuseImageIntent(text)) {
    // Only an explicit follow-up can use this conversation's last image.
    const original = /原图|原照|原来的照片|上传的(?:照片|图片)|original (?:photo|image)/i.test(text)
    if (!original && previous?.generatedImage) referenceId = previous.generatedImage
    else if (previous) image = lastPhoto.value
    if (!image && !referenceId && (previous || explicit)) {
      notice.value = { message: '请重新选择要参考的照片。上传的原图不会保存在对话历史里。' }
      return
    }
  }
  const id = ++version
  const current = () => id === version && active()
  const attempt = draw ? prepareDraw(text, image, referenceId) : undefined
  pendingDraw = attempt
  state.value = 'sending'
  drawing.value = draw
  sendingPreview.value = previewOf(image)
  notice.value = undefined
  attachments.value = false
  void bottom()
  try {
    const response = attempt?.jobId ? { jobId: attempt.jobId } : await request<Thread | { jobId: string }>('/ai-chat/send','POST',{
      threadId: thread.value?.id, model: config.value.model, text,
      ...(attempt ? {draw: true, async: true, referenceId, requestId: attempt.requestId} : {}),
      image: image && {data: image.data, mime: image.mime},
    }, {timeout:62000})
    if (attempt && 'jobId' in response) attempt.jobId = response.jobId
    const result = 'jobId' in response ? await waitForImage(response.jobId, current, request) : response
    if (!result || !current()) return
    pendingDraw = undefined
    if (image) {
      lastPhoto.value = image
      sessionImages.value = { [result.messages.length - 2]: sendingPreview.value }
    }
    thread.value = result
    draft.value = ''
    photo.value = undefined
    config.value = { ...config.value, online: true, statusKnown: true }
  } catch (e) {
    if (id !== version) return
    if (!active()) { syncSession(); return }
    if (!isTransientChatError(e)) pendingDraw = undefined
    fail(e)
  } finally {
    if (id === version && !active()) syncSession()
    if (id === version) {
      sendingPreview.value = ''
      drawing.value = false
      state.value = 'idle'
      void bottom()
    }
  }
}
async function choose(source: 'camera'|'album'|File) {
  if (busy.value || panel.value) return
  notice.value = undefined
  attachments.value = false
  state.value = 'selecting'
  const owner = session
  try {
    const result = await (typeof source === 'string' ? chooseChatImage(source) : imageFromFile(source))
    if (owner === session && active()) {
      pendingDraw = undefined
      photo.value = result
    }
  } catch (e) { if (owner === session) fail(e) }
  finally { if (owner === session) state.value = 'idle' }
}
function removePhoto() {
  pendingDraw = undefined
  photo.value = undefined
}
// #ifdef H5
function paste(e: ClipboardEvent) {
  const file = e.clipboardData?.files[0]
  if (panel.value || busy.value || !file?.type.startsWith('image/')) return
  e.preventDefault()
  void choose(file)
}
// #endif
function cancelVoice() {
  clearInterval(clock)
  recorder?.cancel()
  recorder = undefined
  state.value = 'idle'
}
async function voice() {
  if (!canUse()) return
  attachments.value = false
  notice.value = undefined
  state.value = 'preparing'
  const current = createVoiceRecorder()
  recorder = current
  try {
    await current.start()
    if (current !== recorder) return
    state.value = 'recording'
    seconds.value = 0
    clock = setInterval(() => { if (++seconds.value >= 45) void stopVoice() }, 1000)
  } catch (e) { if (current === recorder) { cancelVoice(); fail(e) } }
}
async function stopVoice() {
  if (!recorder || state.value !== 'recording') return
  const current = recorder
  clearInterval(clock)
  state.value = 'transcribing'
  try {
    const audio = await current.stop()
    if (current !== recorder || !active()) return
    const result = await request<{text:string}>('/ai-chat/transcribe','POST',audio,{timeout:62000})
    if (current !== recorder || !active()) return
    const text = (draft.value ? draft.value + ' ' : '') + result.text
    draft.value = text.slice(0,4000)
    if (text.length > 4000) notice.value = { message: '超过字数限制，已保留前 4000 字' }
  } catch (e) { if (current === recorder) fail(e) }
  finally { if (current === recorder) { recorder = undefined; state.value = 'idle' } }
}
function prompt(text: string) {
  draft.value = text
  attachments.value = false
}
function copy(data: string) { uni.setClipboardData({data}) }
</script>

<template>
  <view class="shell">
    <SubpageHeader label="AI 对话" action-label="对话历史" :action-disabled="busy" @action="showPanel('history')"/>
    <view class="toolbar">
      <button class="model" aria-label="我的模型" :disabled="busy" @click="showPanel('models')">
        <view class="dot" :class="{online:config.online && !config.blocked && config.configured}"/>
        <text>{{ config.model }}</text><ChatIcon name="down"/>
      </button>
      <button class="settings" aria-label="模型设置" :disabled="busy" @click="showPanel('models')"><ChatIcon name="settings"/></button>
      <button class="new" aria-label="新对话" :disabled="busy" @click="navigate()"><ChatIcon name="new"/>新对话</button>
    </view>
    <scroll-view class="thread scrollbar-hidden" scroll-y :scroll-into-view="destination" @click="attachments = false">
      <view v-if="welcome" class="welcome">
        <view class="mark"><view class="face"><view class="smile"/></view><view class="twinkle"><ChatIcon name="spark"/></view></view>
        <text class="headline">今天想聊点什么？</text>
        <text v-if="!notice" class="caption">{{ status || '发张图、说句话，或写下你的问题' }}</text>
        <button v-if="guest || (!config.configured && ready)" class="bind" @click="showPanel('models')">{{ guest ? '登录小记' : '配置个人密钥' }}</button>
      </view>
      <view v-else class="stream">
        <!-- #ifdef MP-WEIXIN -->
        <button v-if="pageOffset + 1 < ranges.length" @click="bottom(pageOffset + 1)">查看更早的对话</button>
        <!-- #endif -->
        <view v-for="message in visibleMessages" :key="message.index" class="turn" :class="message.role">
          <view v-if="message.role === 'assistant'" class="byline"><ChatIcon name="spark"/><text>{{ message.generatedImage ? '小记 AI · 生成图片' : '小记 AI' }}</text><button v-if="!message.generatedImage" aria-label="复制回复" @click="copy(message.text)"><ChatIcon name="copy"/></button></view>
          <GeneratedImage v-if="message.generatedImage" :key="message.generatedImage" :image-id="message.generatedImage"/>
          <view v-else class="bubble">
            <image v-if="sessionImages[message.index]" class="sent-image" :src="sessionImages[message.index]" mode="widthFix"/>
            <text v-else-if="message.referenceId" class="image-tag">参考了对话中的生成图</text>
            <text v-else-if="message.image" class="image-tag">图片 · 未保留原图</text>
            <text selectable>{{ message.text }}</text>
          </view>
        </view>
        <!-- #ifdef MP-WEIXIN -->
        <button v-if="pageOffset > 0" @click="bottom(pageOffset - 1)">查看更新的对话</button>
        <!-- #endif -->
        <view v-if="state === 'sending'" class="turn user">
          <view class="bubble"><image v-if="sendingPreview" class="sent-image" :src="sendingPreview" mode="widthFix"/><text>{{ draft }}</text></view>
          <view class="byline waiting"><ChatIcon name="spark"/>{{ drawing ? '正在生成图片，请稍候…' : '正在思考…' }}</view>
        </view>
      </view>
      <view id="chat-end" class="end"/>
    </scroll-view>
    <view class="composer">
      <view v-if="notice" class="notice" role="alert" aria-live="assertive">
        <view><text v-if="notice.title" class="notice-title">{{ notice.title }}</text><text>{{ notice.message }}</text></view>
        <button aria-label="关闭提示" @click="notice = undefined"><ChatIcon name="close"/></button>
      </view>
      <text v-else-if="!welcome && status" class="caption">{{ status }}</text>
      <view v-if="welcome && !draft && !photo && !busy && !attachments" class="prompts">
        <button @click="choose('camera')"><ChatIcon name="camera"/>拍图提问</button>
        <button @click="prompt('请帮我润色这段文字，保留原意和语气。')">帮我润色</button>
      </view>
      <view class="card">
        <view v-if="photo && state !== 'sending'" class="photo">
          <image mode="aspectFill" :src="preview"/>
          <button aria-label="移除图片" :disabled="busy" @click="removePhoto"><ChatIcon name="close"/></button>
        </view>
        <view v-if="state === 'recording' || state === 'preparing'" class="record">
          <button aria-label="取消录音" @click="cancelVoice">取消</button>
          <text>{{ state === 'preparing' ? '等待麦克风…' : '正在录音 ' + seconds + ' / 45 秒' }}</text>
          <button class="stop" aria-label="结束录音" :disabled="state !== 'recording'" @click="stopVoice"><ChatIcon name="stop"/></button>
        </view>
        <view v-else class="input-row">
          <button aria-label="添加图片" :class="{lit:attachments}" :disabled="busy" @click="attachments = !attachments"><ChatIcon :name="attachments ? 'close' : 'add'"/></button>
          <textarea v-if="!busy && !panel" v-model="draft" class="write" aria-label="输入消息" :maxlength="4000" auto-height :show-confirm-bar="false" confirm-type="send" placeholder="输入消息…" @confirm="send" @focus="attachments = false"/>
          <text v-else class="working">{{ state === 'transcribing' ? '正在转成文字…' : state === 'sending' ? '等待回复…' : state === 'selecting' ? '正在选择图片…' : '输入消息…' }}</text>
          <button aria-label="语音输入" :disabled="busy" @click="voice"><ChatIcon name="mic"/></button>
          <button class="send" aria-label="发送消息" :disabled="busy || (!draft.trim() && !photo)" @click="send"><ChatIcon name="send"/></button>
        </view>
        <view v-if="attachments" class="options">
          <button @click="choose('camera')"><ChatIcon name="camera"/>相机</button>
          <button @click="choose('album')"><ChatIcon name="album"/>相册</button>
        </view>
      </view>
      <text class="foot">仅自己可见 · AI 生成的内容请注意核实</text>
    </view>
    <ChatPanel v-if="panel" :panel="panel" :active-id="thread?.id" :config="config" @saved="saved" @open="navigate" @removed="removed" @close="panel = ''"/>
  </view>
</template>

<style scoped>
.shell{max-width:640px;margin:0 auto;display:flex;flex-direction:column;height:100vh;height:100dvh;overflow:hidden;color:#453d31;background:#faf8f2}
button{display:flex;align-items:center;justify-content:center;gap:5px;min-height:44px;min-width:44px;padding:0;margin:0;color:#504737;background:none;font-size:14px;line-height:1.4}
button[disabled]{background:transparent;color:inherit;opacity:.5}
.toolbar,.input-row,.prompts,.options,.byline,.record,.notice{display:flex;align-items:center}
.toolbar{flex:none;padding-bottom:8px;border-bottom:1px solid #eee9de}
.model{min-width:0;font-weight:600;padding:0 8px 0 14px;background:#fff;border:1px solid #efeade;border-radius:16px;gap:7px}
.model text{overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.dot{height:7px;width:7px;border-radius:50%;background:#c2b9a6;flex:none}
.online{background:#62a37a}
.settings{flex:none;margin-left:2px}
.new{margin-left:auto;font-weight:500;flex:none;color:#625643}
.thread{flex:1;height:0;min-height:0;min-width:0}
.welcome{display:flex;align-items:center;flex-direction:column;padding:clamp(24px,16vh,180px) 0 10px;text-align:center}
.mark{width:92px;height:82px;position:relative;margin-bottom:18px}
.face{position:absolute;left:6px;bottom:9px;width:74px;height:60px;border-radius:30px 30px 30px 12px;background:linear-gradient(150deg,#fbeab1,#f7d67a);border:2px solid #55442d;transform:rotate(-8deg);box-shadow:2px 5px 0 #f0e8d5}
.face::before,.face::after{content:"";position:absolute;top:20px;left:23px;width:5px;height:9px;border-radius:4px;background:#55442d}
.face::after{left:44px}
.smile{position:absolute;left:30px;top:29px;border:2px solid #55442d;border-top:0;border-radius:0 0 10px 10px;width:12px;height:6px}
.twinkle{position:absolute;right:0;top:1px;color:#996321;transform:scale(1.2)}
.headline{font-size:24px;line-height:1.4;font-weight:700;letter-spacing:.5px}
.caption{display:block;font-size:14px;color:#817565;line-height:1.7;margin:8px 0}
.bind{background:#f8e8af;border-radius:15px;margin-top:12px;padding:0 20px;font-weight:600}
.stream{padding-top:14px}
.turn{margin-bottom:14px;display:flex;flex-direction:column;align-items:flex-start}
.user{align-items:flex-end}
.byline{gap:5px;color:#806537;font-size:13px;min-height:44px;width:100%;font-weight:600}
.byline button{margin-left:auto;color:#8e8373;transform-origin:center}
.bubble{word-break:break-word;overflow-wrap:anywhere;white-space:pre-wrap;font-size:16px;line-height:1.8;max-width:100%;color:#3d362c}
.user .bubble{border-radius:18px 18px 4px 18px;background:#f7e9b9;max-width:86%;padding:11px 15px}
.sent-image{display:block;width:180px;max-width:100%;border-radius:12px;margin:2px 0}
.image-tag{display:block;font-size:12px;color:#7c6744}
.end{height:12px}
.waiting{margin-top:15px}
.composer{flex:none;padding:8px 0 calc(10px + env(safe-area-inset-bottom))}
.notice-title{display:block;font-size:16px;font-weight:700;color:#8d3021;margin-bottom:2px}
.notice button{flex:none;align-self:flex-start;color:#8d3021}
.notice{justify-content:space-between;min-height:44px;padding:9px 2px 9px 14px;border:1px solid #edc5b5;margin-bottom:8px;background:#fff1e8;font-size:13px;line-height:1.6;color:#974836;border-radius:14px;word-break:break-word}
.prompts{gap:8px;margin-bottom:12px}
.prompts button{flex:none;background:#fffdf8;border:1px solid #ebe5d9;border-radius:15px;padding:0 12px;font-size:13px;color:#625643}
.card{padding:8px;border:1px solid #eae4d8;background:#fff;border-radius:23px;box-shadow:0 6px 22px #77500d0c,0 2px 4px #77500d08}
.card:focus-within{border-color:#dcc795}
.input-row{align-items:flex-end}
.input-row button{flex:none}
.write,.working{min-width:0;flex:1;height:auto;min-height:24px;max-height:120px;padding:0 4px;margin:10px 0;font-size:16px;line-height:24px}
.working{color:#837662;font-size:14px}
.send,.stop,.lit{border-radius:16px;background:#f6dc87;color:#493a20}
.send[disabled]{background:#f3efe6;color:#bdb5a3;opacity:1}
.options{gap:10px;border-top:1px solid #f4efe8;margin:8px;padding-top:14px}
.options button{flex:1;border-radius:16px;background:#f8f6ef;min-height:64px}
.photo{width:82px;height:82px;position:relative;margin:4px 0 8px 6px}
.photo image{width:100%;height:100%;border-radius:15px}
.photo button{position:absolute;right:-12px;top:-12px;background:radial-gradient(circle,#39301ddb 48%,transparent 50%);color:white}
.options button{flex-direction:column;font-size:13px}
.record{justify-content:space-between;gap:6px;color:#87584a;font-size:14px}
.stop{background:#fae1d8;color:#953e2e}
.foot{display:block;text-align:center;margin-top:10px;color:#887c6b;font-size:11px;line-height:16px}
@media(max-width:360px){.prompts{gap:5px}.prompts button{font-size:12px;flex:1;padding:0 3px}.prompts button:first-child{flex:1.25}.card{padding:6px}.new{font-size:13px}.model{font-size:13px;gap:3px;padding-left:9px}.headline{font-size:22px}}
@media(max-height:650px){.welcome{padding-top:6vh}.mark{margin-bottom:8px}}
@media(max-height:470px){.mark,.prompts,.foot{display:none}.welcome{padding-top:8px}.composer{padding-bottom:4px}}
@media(min-width:750px){.welcome{padding-top:17vh}.card{padding:12px}.prompts{gap:10px}.prompts button{padding:0 16px}.headline{font-size:27px}button:hover{filter:brightness(.96)}}
.shell{padding:0 24px}
@media(max-width:360px){.shell{padding:0 20px}}
</style>
