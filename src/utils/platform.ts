// #ifdef APP-ANDROID
import { openWebUrl } from '@/uni_modules/together-links'
// #endif
function copyWithNotice(value: string, title = '链接已复制') {
  uni.setClipboardData({ data: value, success: () => uni.showToast({ title, icon: 'none' }) })
}

export function openExternalUrl(url: string) {
  if (!/^https?:\/\//i.test(url)) {
    uni.showToast({ title: '链接格式不正确', icon: 'none' })
    return
  }
  // #ifdef H5
  window.open(url, '_blank', 'noopener,noreferrer')
  // #endif
  // #ifdef APP-ANDROID
  try {
    if (!openWebUrl(url)) copyWithNotice(url)
  } catch {
    copyWithNotice(url)
  }
  // #endif
  // #ifdef MP-WEIXIN
  copyWithNotice(url, '原文链接已复制')
  // #endif
}

export function shareText({ title, content, href = '' }: { title: string; content: string; href?: string }) {
  // #ifdef APP-ANDROID
  try {
    uni.shareWithSystem({ type: 'text', summary: [title, content, href].filter(Boolean).join('\n'), fail: () => copyWithNotice(href || content, '分享内容已复制') })
    return
  } catch {
    copyWithNotice(href || content, '分享内容已复制')
    return
  }
  // #endif
  copyWithNotice(href || content, '分享内容已复制')
}

export function publicShareUrl(route: string) {
  const configured = String(import.meta.env.VITE_PUBLIC_BASE_URL || '').trim().replace(/\/$/, '')
  const apiBase = String(import.meta.env.VITE_API_BASE || '').trim().replace(/\/$/, '')
  let origin = configured || (/^https?:\/\//i.test(apiBase) ? apiBase.replace(/\/api$/i, '') : '')
  // #ifdef H5
  if (!origin && /^https?:$/.test(window.location.protocol)) origin = window.location.origin
  // #endif
  return origin && /^\/pages\//.test(route) ? `${origin}/#${route}` : ''
}
