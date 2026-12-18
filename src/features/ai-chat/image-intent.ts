// This is only a suggestion for the composer. Each image request still needs explicit confirmation.
export function imageIntent(value: string): boolean {
  const text = value.trim().replace(/\s+/g, ' ')
  if (!text || /提示词|关键词|教程|怎么(?:做|画|生成)|如何|不要(?:画|出图|生成)|不用生成|prompt\b/i.test(text)) return false
  return /(?:生成|绘制|制作|做|画|创作|转成|改成|变成|转为|换成).{0,36}(?:图片|图像|插画|海报|壁纸|头像|素描|漫画|动漫|卡通|油画|水彩|表情包|照片|图(?:片)?[！。!？?]?$)|^(?:请|麻烦)?(?:帮我|给我)?(?:出图|生图|画一|画个|画幅)|^(?:please )?(?:draw|(?:make|create|generate) (?:an? )?(?:image|picture|illustration|portrait|poster))\b/i.test(text)
}
