<script setup lang="ts">
defineProps<{ name: 'camera' | 'album' | 'mic' | 'send' | 'close' | 'spark' | 'down' | 'new' | 'delete' | 'stop' | 'copy' | 'add' | 'settings' }>()
</script>
<template>
  <view class="glyph" :class="'glyph-' + name" aria-hidden="true"><view class="ink"/><view class="detail"/></view>
</template>
<style scoped>
.glyph{position:relative;display:inline-block;flex:none;width:22px;height:22px;color:inherit}
.ink,.detail,.glyph::before,.glyph::after{position:absolute;box-sizing:border-box}
.glyph-close,.glyph-add{transform:rotate(45deg)}
.glyph-add{transform:none}
.glyph-close .ink,.glyph-add .ink,.glyph-close .detail,.glyph-add .detail{background:currentColor;left:10px;top:3px;width:2px;height:16px;border-radius:2px}
.glyph-close .detail,.glyph-add .detail{transform:rotate(90deg)}
.glyph-down .ink{left:7px;top:5px;width:8px;height:8px;border:solid currentColor;border-width:0 1.7px 1.7px 0;transform:rotate(45deg)}
.glyph-camera .ink{inset:5px 1px 2px;border:1.8px solid;border-radius:5px}
.glyph-camera::before{content:"";width:10px;height:5px;left:6px;top:2px;border:1.8px solid;border-bottom:0;border-radius:4px 4px 0 0}
.glyph-camera .detail{width:8px;height:8px;border:1.8px solid;border-radius:50%;top:8.5px;left:7px}
.glyph-album .ink{inset:2px;border:1.8px solid;border-radius:5px;overflow:hidden}
.glyph-album .ink::after{content:"";position:absolute;top:8px;left:2px;width:10px;height:10px;transform:rotate(45deg);border:1.8px solid;border-radius:3px}
.glyph-album .detail{width:3px;height:3px;border-radius:50%;background:currentColor;top:6px;right:6px}
.glyph-mic .ink{inset:1px 7px 8px;border:1.8px solid;border-radius:5px}
.glyph-mic .detail{inset:9px 3px 5px;border:1.8px solid;border-top:0;border-radius:0 0 9px 9px}
.glyph-mic::after{content:"";background:currentColor;inset:16px 10px 1px}
.glyph-send .ink{width:2px;height:16px;background:currentColor;left:10px;top:4px;border-radius:3px}
.glyph-send .detail{width:11px;height:11px;transform:rotate(45deg);border:solid currentColor;border-width:2px 0 0 2px;left:5.5px;top:4px}
.glyph-new .ink,.glyph-copy .ink{inset:4px 4px 2px 2px;border:1.8px solid;border-radius:4px}
.glyph-new .ink{clip-path:polygon(0 0,45% 0,45% 55%,100% 55%,100% 100%,0 100%)}
.glyph-new .detail{background:currentColor;transform:rotate(45deg);width:2.5px;height:14px;top:0;left:14px;border-radius:2px}
.glyph-copy .ink{inset:6px 6px 1px 2px}
.glyph-copy .detail{inset:1px 2px 6px 7px;border:1.8px solid;border-width:1.8px 1.8px 0 0;border-radius:0 4px 0 0}
.glyph-delete .ink{inset:7px 5px 1px;border:1.8px solid;border-top:0;border-radius:0 0 3px 3px}
.glyph-delete .detail,.glyph-delete::after{content:"";background:currentColor;inset:4px 3px auto;height:1.8px;border-radius:2px}
.glyph-delete::after{inset:1px 8px auto}
.glyph-spark .ink,.glyph-spark .detail{background:currentColor;inset:3px 5px 0 0;clip-path:polygon(50% 0,65% 35%,100% 50%,65% 64%,50% 100%,35% 64%,0 50%,35% 35%)}
.glyph-spark .detail{inset:0 0 14px 14px}
.glyph-settings .ink,.glyph-settings .detail{width:18px;left:2px;height:2px;background:currentColor;top:6px;border-radius:2px}
.glyph-settings .detail{top:14px}
.glyph-settings .ink::after,.glyph-settings .detail::after{content:"";position:absolute;left:4px;top:-3px;height:8px;width:3px;background:currentColor;border-radius:3px}
.glyph-settings .detail::after{left:11px}
.glyph-stop .ink{inset:5px;background:currentColor;border-radius:3px}
</style>
