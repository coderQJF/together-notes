type ImageContext = { hasPhoto?: boolean; hasPreviousImage?: boolean }

// An image mentioned in a question or in a request for text is not a drawing order.
const discussion = /提示词|关键词|教程|配色方案|怎么|如何|什么|是不是|好看吗|多少钱|费用|收费|介绍|生成的(?:吗|么|吧|嘛)?$|解释|分析|描述|识别|总结|评价|翻译|提取|推荐|建议|\b(?:prompts?|tutorial|how|why|what|which|describe|explain|analyse|analyze|identify|translate|summarize|recommend)\b/
const nonVisual = /代码|脚本|网页|表格|[张个]表$|句子|这句话|图表|统计图|折线图|柱状图|饼图|流程图|思维导图|文案|文章|作文|日程|计划表|清单|改成文字|(?:改|换|转)成(?:中|英|日|法|德)文|\b(?:code|script|table|chart|graph|diagram|spreadsheet|caption|essay|schedule|conclusion|to text|html|css|python|svg|json|markdown)\b/
const refusal = /(?:别|不要|无需|不用|不必|不想|不需要|禁止)[^，,。；;]{0,10}(?:画|生成|生图|出图|绘制|制作|改图|修图|改成|变成|转成|换成)|\b(?:don't|don’t|do not|never|no need to|without)\s+(?:draw|generat|paint|creat|mak|edit)/
const capability = /^(?:请问|我想知道)?(?:你|这里)?(?:能|可以|支持|会|能不能|可不可以|能否)(?:画画|画图|生图|图片生成|图像生成|生成(?:一?张)?(?:图片?|图像|照片)|出图)(?:吗|么|嘛)?$|^(?:can|could|do) you (?:draw|paint|(?:generate|create|make) (?:an? )?(?:images?|pictures?))$/
// Follow-up questions about an earlier attempt must not start a new paid task.
const inquiry = /哪里|在哪|多少|为啥|原因|(?:出图|生成|绘制|生图|生成图片)(?:又|一直|还是)?(?:失败|报错|没反应|没成功|功能|按钮|进度|超时)|意思|多久|取消生图|取消生成|不要画了|别画了|不画了|停止生成|停止绘制|\b(?:failed|failure|cost|cancel|stop generating)\b/
const relativeEdit = /^(?:把|将|给|让)(?:它|他|她|这只.{1,3}|这条.{1,3}|这个人|这位.{1,3}|小?狗狗?|小?猫咪?|人物|主角|宠物|动物|([\u4e00-\u9fff])\1)(?:再)?(?:变成|换上|加上|加个|加一|戴上|换个|穿上|去掉)|^(?:加一顶|戴上|换上|修掉|擦掉)/

const artwork = /图片|图像|图案|插画|海报|壁纸|头像|素描|漫画|动漫|卡通|油画|水彩|表情包|照片|写真|封面|贺卡|风景画|效果图|图(?:吧|呀|啊|吗|呢|啦)?(?:$|[，。,:： ！!])|\b(?:image|photo|picture|illustration|portrait|poster|avatar|wallpaper|logo|cartoon|painting|sketch|artwork)s?\b/
const create = /生成|绘制|制作|创作|设计|画出|来一?[张幅个]|要一?[张幅]|给我一?[张幅]|做一?[个张幅份]|弄一?[张幅]|\b(?:make|create|generate|design|give me|i want|i'd like)\b/
const draw = /^(?:画(?!面|风|质|家|笔|册|中|里|的是)|绘制|绘一|出图|生图|文生图|图生图|draw\b|paint\b|sketch\b|illustrate\b)/
const reference = /原图|原照|上图|附图|参考图|图中|图里|(?:这|那|上|前|刚才那|上一|前一)[张幅]|(?:刚才|之前|上传|我发|把|将|按|用)(?:的|我|我的)?(?:照片|图片|图像|相片|截图)|\b(?:this|that|the original|the previous|the attached|my) (?:photo|image|picture|pic|drawing)\b/
const independent = /(?:不用|不参考|不使用|不要参考|不要用|不再用|不基于|忽略)(?:之前的|刚才的|上传的|这张|那张|上一张)?(?:原图|上图|照片|图片|图|上一张)|从零开始|\b(?:from scratch|ignore (?:the )?(?:previous|original))\b/
const another = /^(?:再(?:帮我|给我)?(?:来|做|生成|画|出|整)?|换)(?:一?[张幅]|一个版本|一个(?:卡通|头像|海报))|^(?:one more(?: image| picture)?$|(?:make |draw |generate )?another (?:one|image|picture|version|cartoon))\b/
const change = /改成|改为|换成|换为|转成|转为|变成|变为|做成|画成|p成|\b(?:turn|transform|convert|change|switch|restyle|make it|make that)\b/
const visual = /背景|底色|滤镜|配色|发型|衣服|边框|色调|构图|画风|像素风|手绘|写实|二次元|q版|水墨|赛博朋克|\b(?:background|filter|hairstyle|colors?|anime|watercolor|brighter|darker|cuter|pixel art)\b/
const retouch = /卡通化|动漫化|重绘|修图|抠图|p一下|(?:改得|变得|再)?可爱一[点些]|^(?:调亮|调暗|更可爱|再可爱)|\b(?:redraw|retouch)\b/
const style = /^(?:来个|试试|来点|可爱|日系|日式|可爱的)?(?:动漫|卡通|漫画|水彩|油画|素描|像素|手绘|写实|二次元|q版|水墨|赛博朋克)(?:风格|风|版|效果)?(?:吧|一点)?$|^(?:anime|cartoon|watercolor|oil painting|pixel art|sketch)(?: style)?(?: please)?$/

function classify(value: string) {
  const text = value.trim().toLowerCase().replace(/\s+/g, ' ').replace(/[！!？?。.，,]+$/, '')
  if (!text || discussion.test(text) || nonVisual.test(text) || capability.test(text) || inquiry.test(text)) return 'chat'
  // Keep details such as "背景不要画人" without allowing "不要生成图片".
  const instruction = text.replace(/[，,。；;](?:背景)?(?:不要|不用|别)画(?!图).{1,12}$/, '')
  if (refusal.test(instruction.replace(independent, ''))) return 'chat'
  const command = text.replace(/^(?:(?:请|麻烦你?|你能不能|能不能|可以|能否|帮忙|帮我|给我|为我|想要|我想|你能|can you|could you|would you|please) *){1,5}/, '')
  const generate = draw.test(command) || /^(?:生成|出|绘制)一?幅|^(?:出|生成)一?张(?:图片?|照片|插画|头像|海报|.*证件照)/.test(command) ||
    (create.test(text) && (artwork.test(text) || /证件照|相片|全家福|肖像|风景照/.test(text)))
  if (!independent.test(text)) {
    const modify = retouch.test(command) || relativeEdit.test(command) || (visual.test(command) &&
      (change.test(command) || /换|改|调|加|去掉|移除|去除|\b(?:replace|remove|add)\b/.test(command)))
    const useSource = /^(?:按|照着|根据|参考|基于)(?:原图|上图)$|生成|画[一个只幅张]|再画|再来一张|编辑|重做|加一|加个|加上|去掉|移除|换上|\b(?:draw|paint|edit|sketch)\b/.test(command)
    if (reference.test(text) && (generate || modify || change.test(command) || useSource)) return 'reference'
    if (another.test(command)) return generate ? 'variation' : 'edit'
    if (!generate && (modify || (change.test(command) && artwork.test(command)))) return 'edit'
  }
  if (generate) return 'new'
  return style.test(command) ? 'style' : 'chat'
}

export function imageIntent(text: string, context: ImageContext = {}): boolean {
  switch (classify(text)) {
    case 'chat': return false
    case 'style': return !!context.hasPhoto
    case 'edit': return !!(context.hasPhoto || context.hasPreviousImage)
    default: return true
  }
}

// A fresh upload takes precedence. Never silently reuse a photo for an independent request.
export function reuseImageIntent(text: string): boolean {
  const kind = classify(text)
  return kind === 'reference' || kind === 'edit' || kind === 'variation'
}

export function needsPhotoIntent(text: string): boolean {
  return classify(text) === 'reference'
}
