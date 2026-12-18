<script setup lang="ts">
import ChatIcon from '../../components/ChatIcon.vue'
defineEmits<{ open: [] }>()
</script>
<template>
  <button class="chat-entry" aria-label="AI 对话" @click="$emit('open')"><view class="chip"><ChatIcon name="spark"/><text>AI 对话</text></view></button>
</template>
<style scoped>
.chat-entry{display:flex;align-items:center;margin:0;min-width:44px;height:44px;padding:0;background:transparent;line-height:1}
.chat-entry::after{border:none}
.chip{display:flex;align-items:center;gap:5px;white-space:nowrap;font-size:13px;font-weight:600;padding:6px 13px 6px 10px;border-radius:18px;background:#f7e7ad;color:#494032}
</style>
