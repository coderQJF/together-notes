<script setup lang="ts">
import { onMounted, ref } from 'vue'
import ChatIcon from '@/components/ChatIcon.vue'
import { request } from '@/services/api'
import { chatNotice } from './requests'
import type { Settings, Summary, Thread } from './types'

const props = defineProps<{ panel: 'models'|'history'; config: Settings; activeId?: string }>()
const emit = defineEmits<{ close: []; saved: [value: Settings]; open: [value: Thread]; removed: [id: string] }>()
const key = ref('')
const model = ref(props.config.model)
const choices = ref<string[]>([])
const threads = ref<Summary[]>([])
const pending = ref(false)
const reading = ref(false)
const error = ref('')
const session = uni.getStorageSync('session')

function showError(reason: unknown) {
  const {title, message} = chatNotice(reason)
  error.value = title ? title + '。' + message : message
}

function close() {
  if (pending.value) return
  key.value = ''
  emit('close')
}
async function read() {
  if (reading.value || pending.value) return
  reading.value = true
  error.value = ''
  try {
    if (props.panel === 'history') {
      threads.value = (await request<{threads: Summary[]}>('/ai-chat/threads')).threads
    } else {
      choices.value = (await request<{models: string[]}>('/ai-chat/models', 'GET', undefined, {timeout: 35000})).models
      if (!choices.value.length) error.value = '没有找到可选模型，请填写完整名称'
    }
  } catch (e) { showError(e) }
  finally { reading.value = false }
}
onMounted(() => {
  if (props.panel === 'history' || (props.config.configured && props.config.online && !props.config.blocked)) void read()
})

async function run(action: () => Promise<void>) {
  if (pending.value || session !== uni.getStorageSync('session')) return
  pending.value = true
  error.value = ''
  try { await action() }
  catch (e) { showError(e) }
  finally { pending.value = false }
}
function save(remove = false) {
  void run(async () => {
    const name = model.value.trim().toLowerCase()
    const id = /^\d+(?:\.\d+)?$/.test(name) ? 'gpt-' + name : name
    const data = remove ? {key: ''} : {model: id, key: key.value.trim() || undefined}
    const saved = await request<Settings>('/ai-chat/settings', 'PUT', data)
    key.value = ''
    emit('saved', saved)
    uni.showToast({title: remove ? '密钥已移除' : '设置已保存', icon: 'none'})
  })
}
function removeKey() {
  uni.showModal({title: '移除个人密钥？', content: '所有设备将停止使用此密钥。已有对话仍然保留。', confirmText: '移除',
    success: result => { if (result.confirm) save(true) }})
}
function openThread(id: string) {
  void run(async () => emit('open', await request<Thread>('/ai-chat/threads/' + encodeURIComponent(id))))
}
function removeThread(id: string) {
  uni.showModal({title: '删除这个对话？', content: '此账号下的对话记录会同步删除，无法恢复。', confirmText: '删除',
    success: result => {
      if (result.confirm) void run(async () => {
        await request('/ai-chat/threads/' + encodeURIComponent(id), 'DELETE')
        threads.value = threads.value.filter(t => t.id !== id)
        emit('removed', id)
      })
    }})
}
function date(value: number) {
  const d = new Date(value)
  return (d.getMonth()+1) + ' 月 ' + d.getDate() + ' 日 ' + String(d.getHours()).padStart(2,'0') + ':' + String(d.getMinutes()).padStart(2,'0')
}
</script>
<template>
  <view class="veil" @click.self="close">
    <view class="sheet" @click.stop>
      <view class="row head">
        <text>{{ panel === 'history' ? '对话历史' : '模型设置' }}</text>
        <button aria-label="关闭" :disabled="pending" @click="close"><ChatIcon name="close"/></button>
      </view>
      <scroll-view class="scroll" scroll-y>
        <view v-if="panel === 'models'" class="inner">
          <view class="row field"><text>OpenAI API Key</text><button v-if="config.configured" class="danger" :disabled="pending" @click="removeKey">移除密钥</button></view>
          <input v-model="key" password aria-label="API Key" :maxlength="1024" :placeholder="config.configured ? '已保存，留空保持不变' : '输入自己的 sk-… 密钥'" />
          <text class="note">密钥加密保存在你的小记账号下，跨设备同步。</text>
          <view class="row field"><text>模型名称</text>
            <button v-if="config.configured" :disabled="reading || pending" @click="read">{{ reading ? '获取中…' : '刷新列表' }}</button>
          </view>
          <input v-model="model" aria-label="模型名称" :maxlength="82" placeholder="例如 gpt-5.4-mini" />
          <text class="note">{{ config.configured ? '可点选下方模型或手填名称。输入 5.4 会补全为 gpt-5.4，实际权限以账号为准。' : '保存密钥后，再打开这里可查看账号的可用模型。' }}</text>
          <view v-if="choices.length" class="choices">
            <button v-for="name in choices" :key="name" :class="{chosen: model === name}" @click="model = name">{{ name }}</button>
          </view>
        </view>
        <view v-else class="inner">
          <text class="note">仅自己可见，保留文字和生成图片，不保留上传原图。</text>
          <view v-for="t in threads" :key="t.id" class="row item">
            <button class="title" :class="{current:activeId === t.id}" :disabled="pending" @click="openThread(t.id)">
              <text>{{ t.title }}</text><text class="time">{{ date(t.updatedAt) }}</text>
            </button>
            <button aria-label="删除对话" :disabled="pending" @click="removeThread(t.id)"><ChatIcon name="delete"/></button>
          </view>
          <view v-if="!threads.length && !error" class="empty">{{ reading ? '读取中…' : '还没有对话' }}</view>
        </view>
      </scroll-view>
      <view v-if="error" class="error" role="alert">{{ error }}</view>
      <view v-if="panel === 'models'" class="bottom">
        <text class="note">请求经站长电脑中转至 OpenAI，请勿发送敏感信息。小记不保存上传原图和录音，生成的图片会随对话保存。</text>
        <button class="primary" aria-label="保存设置" :disabled="pending || !model.trim() || (!config.configured && !key.trim())" @click="save()">{{ pending ? '保存中…' : '保存设置' }}</button>
      </view>
    </view>
  </view>
</template>
<style scoped>
.veil{position:fixed;z-index:101;inset:0;background:rgba(41,35,23,.35);display:flex;align-items:flex-end;justify-content:center}
.sheet{background:#fffdf9;display:flex;flex-direction:column;border-radius:26px 26px 0 0;width:100%;max-width:520px;max-height:84vh;padding:10px 20px calc(16px + env(safe-area-inset-bottom));color:#453e33;box-shadow:0 10px 40px #41320c16}
.row{display:flex;align-items:center;justify-content:space-between}
.head{font-size:18px;font-weight:700;flex:none}
button{display:flex;align-items:center;justify-content:center;font-size:14px;min-width:44px;min-height:44px;background:none;color:#746854;padding:0;margin:0}
.scroll{flex:1 1 auto;min-height:0;max-height:54vh}
.inner{padding:2px 0 8px}
.field{min-height:44px;font-size:14px;font-weight:600}
.field button{font-weight:400;font-size:13px}
.field .danger,.error{color:#a64536}
.error{font-size:13px;padding:6px 0;line-height:1.6}
input{display:block;width:100%;height:46px;border:1px solid #e9e3d9;background:white;padding:0 12px;border-radius:13px;color:#352f27}
.note{display:block;font-size:12px;line-height:1.7;color:#7e7363;margin:7px 0}
.bottom{flex:none;border-top:1px solid #ece6dc;padding-top:3px}
.primary{background:#f7e7ad;color:#403725;font-weight:600;border-radius:15px;width:100%;font-size:16px}
.choices{display:flex;flex-wrap:wrap;gap:6px}
.choices button{background:#f4f1e9;border-radius:12px;font-size:13px;max-width:100%;word-break:break-all;padding:0 12px}
.choices .chosen{background:#f7e7ad;color:#493d26;font-weight:600}
.item{border-bottom:1px solid #eee9df}
.title{min-width:0;flex:1;flex-direction:column;align-items:stretch;padding:12px 0;text-align:left;font-size:16px;color:#40372a}
.title text{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.current{font-weight:700;color:#92671d}
.time{color:#8c8172;font-size:12px;font-weight:400}
.empty{padding:48px 0 70px;text-align:center;color:#807769}
@media(min-width:600px){.veil{align-items:center}.sheet{border-radius:26px;padding:18px 26px 24px}}
</style>
