import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import WebSocket from 'ws'
import { createApp } from '../server/index.mjs'
import { parseNovelChapters, NOVEL_PARSER_VERSION } from '../server/novel-chapters.mjs'

// Reader routes are App-only. Expose them only in this isolated browser build.
const output = resolve('artifacts/reader-audit')
await mkdir(output, { recursive: true })
const publicDir = resolve(process.env.QA_READER_PUBLIC_DIR || 'dist/qa/reader')
if (!process.env.QA_READER_PUBLIC_DIR) await new Promise((done, reject) => {
  const build = spawn(process.execPath, [resolve('scripts/vapor.mjs'), 'build', 'h5'], {
    windowsHide: true, stdio: 'inherit',
    env: { ...process.env, NOTES_QA_BUILD: '1', NOTES_QA_READER: '1', VITE_QA_READER_SAMPLE: '1', VITE_API_BASE: '/api' },
  })
  build.on('error', reject)
  build.on('exit', code => code === 0 ? done() : reject(new Error(`Reader QA build failed: ${code}`)))
})
const app = createApp({ dbPath: ':memory:', testAuth: true, publicDir })
await new Promise(done => app.server.listen(0, '127.0.0.1', done))
const base = `http://127.0.0.1:${app.server.address().port}`
const auth = await (await fetch(base + '/api/auth/test', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: '我' }) })).json()
const source = process.env.QA_READER_TXT ? await readFile(process.env.QA_READER_TXT, 'utf8')
  : '题词。\n序 章\n开始。\n第一幕\n' + Array.from({ length: 400 }, (_, index) => `第${index}段，左右翻页后应能继续阅读。When you feel most lonely, the door opens.\n\n\n`).join('\n') + '\n第二幕\n结束。'
const parsed = parseNovelChapters(source)
const now = new Date().toISOString()
const longTitle = '龙族旧版全套 共七册（不含龙五）这是一段用于检查书名不会挤压操作按钮的超长标题'
const book = { id: 'qa-reader', title: longTitle, author: '江南', chapters: parsed, createdAt: now, updatedAt: now, progress: { chapterIndex: 0, scrollTop: 0, updatedAt: now }, parserVersion: NOVEL_PARSER_VERSION }
const twoChapters = { ...book, id: 'qa-two', title: '仅两章的长正文', chapters: [{ title: '第一章 这是一段很长的章节标题用于检查顶部胶囊省略和操作按钮边界', content: Array.from({ length: 150 }, (_, index) => `第${index}段。这是只有两个目录项时仍然可以左右翻页的长正文。\tMixed English + 中文，所有文字都应该留在当前页内。`).join('\n\n\n') }, { title: '尾声', content: '结束。' }] }
const directoryBook = { ...book, id: 'qa-directory', title: longTitle, chapters: Array.from({ length: 25 }, (_, index) => ({ title: `第${index + 1}章 目录内滚动与十章分页检查`, content: '章节正文。' })) }
const insertNovel = app.db.prepare('INSERT INTO novels(id,title,author,filename,content,published,created_at,updated_at) VALUES(?,?,?,?,?,1,?,?)')
const cacheContent = ['一', '二', '三', '四', '五', '六'].map((number, index) => `第${number}章 缓存${index + 1}\n` + `第${index + 1}章预加载正文，提前缓存后再次打开不用等待。`.repeat(70)).join('\n')
for (const [id, title] of [['long-cloud', longTitle], ['short-cloud', '龙族I']]) insertNovel.run(id, title, '江南', title + '.txt', id === 'long-cloud' ? cacheContent : '第一章\n测试正文。', Date.now(), Date.now())
const port = Number(process.env.CDP_PORT || 9234)
const profileDir = await mkdtemp(join(tmpdir(), 'together-notes-reader-'))
const browser = spawn(process.env.EDGE_PATH || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', ['--headless=new', '--disable-gpu', `--remote-debugging-port=${port}`, `--user-data-dir=${profileDir}`, '--no-first-run', 'about:blank'], { windowsHide: true, stdio: 'ignore' })
const wait = ms => new Promise(done => setTimeout(done, ms))
let socket
try {
  let target
  for (let attempt = 0; attempt < 60; attempt++) {
    try { target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(item => item.type === 'page'); if (target) break } catch {}
    await wait(150)
  }
  if (!target) throw new Error('Unable to open QA browser')
  socket = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise(done => socket.once('open', done))
  let id = 0
  const pending = new Map()
  const chapterRequests = []
  let heldCatalogId = ''
  socket.on('message', raw => {
    const message = JSON.parse(String(raw))
    if (message.method === 'Network.requestWillBeSent' && /\/api\/novels\/[^/]+\/chapters(?:\/\d+)?$/.test(message.params.request.url)) chapterRequests.push(message.params.request.url)
    if (message.method === 'Fetch.requestPaused') {
      const delay = heldCatalogId && message.params.request.url.endsWith('/' + heldCatalogId + '/chapters') ? 450 : 0
      setTimeout(() => { void call('Fetch.continueRequest', { requestId: message.params.requestId }) }, delay)
      return
    }
    if (!message.id) return
    const job = pending.get(message.id)
    pending.delete(message.id)
    message.error ? job.reject(new Error(message.error.message)) : job.done(message.result)
  })
  const call = (method, params = {}) => new Promise((done, reject) => { const next = ++id; pending.set(next, { done, reject }); socket.send(JSON.stringify({ id: next, method, params })) })
  const evaluate = async expression => {
    const result = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    if (result.exceptionDetails) throw new Error((result.exceptionDetails.exception?.description || result.exceptionDetails.text) + ': ' + expression)
    return result.result.value
  }
  const until = async expression => { for (let i = 0; i < 80; i++) { if (await evaluate(expression)) return; await wait(100) } throw new Error(`Reader QA timed out: ${expression}\n${await evaluate('document.body.innerText')}`) }
  const click = selector => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`)
  const capture = async name => { const shot = await call('Page.captureScreenshot', { format: 'png', optimizeForSpeed: true }); await writeFile(join(output, name + '.png'), Buffer.from(shot.data, 'base64')) }
  const store = (key, value) => evaluate(`localStorage.setItem(${JSON.stringify(key)},JSON.stringify({type:'object',data:${JSON.stringify(value)}}))`)
  const swipe = async (x1, y1, x2, y2) => {
    await call('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: x1, y: y1 }] })
    for (let step = 1; step <= 12; step++) {
      await call('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x1 + (x2 - x1) * step / 12, y: y1 + (y2 - y1) * step / 12 }] })
      await wait(18)
    }
    await call('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await wait(400)
  }
  const leaf = '.reader-leaf-current'
  const offset = () => evaluate(`Number(document.querySelector(${JSON.stringify(leaf)}).dataset.start)`)
  const pageMetrics = () => evaluate(`(()=>{const leaf=document.querySelector(${JSON.stringify(leaf)}),viewport=leaf.querySelector('.reader-page-viewport').getBoundingClientRect(),lines=[...leaf.querySelectorAll('.reader-line')],title=leaf.querySelector('.reader-chapter-title');return {start:Number(leaf.dataset.start),end:Number(leaf.dataset.end),page:Number(leaf.dataset.page),count:Number(leaf.dataset.pages),bottom:Math.max(...lines.map(line=>line.getBoundingClientRect().bottom)),bodyTop:lines[0]?.getBoundingClientRect().top,viewportBottom:viewport.bottom,viewportTop:viewport.top,lines:lines.length,title:title?.textContent||'',overflow:lines.some(line=>{const range=document.createRange();range.selectNodeContents(line);return range.getBoundingClientRect().right>viewport.right+1}),bodyScroll:Math.max(scrollY,document.body.scrollTop),scrollWidth:document.documentElement.scrollWidth}})()`)
  const assertPage = async (current, width) => {
    const metrics = await pageMetrics()
    const rendered = await evaluate(`[...document.querySelector(${JSON.stringify(leaf)}).querySelectorAll('.reader-line')].map(line=>line.textContent).join('')`)
    const content = current.chapters[await evaluate('Number(document.querySelector(".reader-meta").textContent.match(/第 (\\d+)/)[1])-1')].content
    const expected = content.slice(metrics.start, metrics.end).replace(/\n/g, '').replace(/\t/g, '  ')
    if (rendered !== expected) throw new Error('Page dropped or duplicated text: ' + JSON.stringify({ rendered, expected, metrics }))
    if (metrics.bottom > metrics.viewportBottom + .5 || metrics.overflow || metrics.bodyScroll > 1 || metrics.scrollWidth > width) throw new Error('Page overflow: ' + JSON.stringify(metrics))
    const clean = await evaluate(`(()=>{const leaf=document.querySelector('${leaf}'),meta=leaf.querySelector('.reader-meta'),progress=leaf.querySelector('.reader-progress');return {meta:meta.textContent,metaRight:meta.getBoundingClientRect().right,progressRight:progress.getBoundingClientRect().right,extra:leaf.querySelectorAll('.book-name,.chapter-heading,.tap-hint').length}})()`)
    if (!/^第 \d+ \/ \d+ 章 · \d+%$/.test(clean.meta) || Math.abs(clean.metaRight - clean.progressRight) > 1 || clean.extra || (metrics.page === 1) !== Boolean(metrics.title)) throw new Error('Reader retains repeated headings or hint: ' + JSON.stringify({ clean, metrics }))
    if (metrics.page > 1 && metrics.viewportTop > 70) throw new Error('Continued pages still reserve opening-heading space: ' + JSON.stringify(metrics))
    return metrics
  }
  const startMotionTrace = () => evaluate(`(()=>{
    window.__readerMotionFrames=[];window.__readerMotionRelease=0;window.__readerMotionSampling=true;
    const sample=time=>{if(!window.__readerMotionSampling)return;const pager=document.querySelector('.reader-pager'),guard=pager.getBoundingClientRect();
      window.__readerMotionFrames.push({time,state:pager.dataset.turnState,activeSheet:pager.dataset.activeSheet,leaves:[...pager.querySelectorAll('.reader-leaf')].map(node=>{const rect=node.getBoundingClientRect(),style=getComputedStyle(node);return {sheet:node.dataset.sheet,current:node.classList.contains('reader-leaf-current'),page:Number(node.dataset.sheetPage||node.dataset.page),start:Number(node.dataset.start),end:Number(node.dataset.end),x:rect.left,right:rect.right,visible:style.visibility!=='hidden'&&style.display!=='none'&&Number(style.opacity)>0,lines:node.querySelectorAll('.reader-line').length,text:[...node.querySelectorAll('.reader-line')].map(line=>line.textContent).join('').slice(0,100),transform:style.transform}}),probes:[.08,.5,.92].map(part=>document.elementFromPoint(guard.left+guard.width*part,guard.top+guard.height*.5)?.closest('.reader-leaf')?.dataset.sheet??null)});
      requestAnimationFrame(sample)};requestAnimationFrame(sample);
  })()`)
  const finishMotionTrace = async (width, name, direction = 1) => {
    await evaluate('window.__readerMotionRelease=performance.now()')
    await call('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await capture(`${width}-${name}-release`)
    await wait(400)
    const trace = await evaluate('window.__readerMotionSampling=false;({releaseAt:window.__readerMotionRelease,frames:window.__readerMotionFrames})')
    await writeFile(join(output, `${width}-${name}-motion.json`), JSON.stringify(trace, null, 2))
    const before = trace.frames.filter(frame => frame.time < trace.releaseAt).at(-1)
    const after = trace.frames.filter(frame => frame.time >= trace.releaseAt)
    const outgoing = before?.leaves.find(sheet => sheet.current)
    const incoming = before?.leaves.find(sheet => !sheet.current && sheet.visible && sheet.text)
    if (!outgoing || !incoming || after.length < 8 || !after.some(frame => frame.state === 'settling')) throw new Error('Motion trace missed its real touch release: ' + JSON.stringify({ width, name, releaseAt: trace.releaseAt, states: [...new Set(after.map(frame => frame.state))], frames: after.length, before, traceFile: `${width}-${name}-motion.json` }))
    let previousX = outgoing.x
    for (const frame of after) {
      const old = frame.leaves.find(sheet => sheet.sheet === outgoing.sheet)
      const target = frame.leaves.find(sheet => sheet.sheet === incoming.sheet)
      if (!target || !target.visible || Math.abs(target.x) > 1 || target.text !== incoming.text || !target.lines || frame.probes.some(sheet => sheet === null)) throw new Error('Incoming page flashed, blanked or changed during handoff: ' + JSON.stringify(frame))
      if (old.current && old.text === outgoing.text) {
        if ((old.x - previousX) * direction > 5) throw new Error('Release snapped the outgoing sheet backward: ' + JSON.stringify({ previousX, frame }))
        previousX = old.x
      }
    }
    const settled = after.at(-1)
    const active = settled.leaves.find(sheet => sheet.current)
    if (settled.state !== 'idle' || active.sheet !== incoming.sheet || active.text !== incoming.text || Math.abs(active.x) > 1) throw new Error('Page handoff did not preserve the painted incoming sheet: ' + JSON.stringify(settled))
    await capture(`${width}-${name}-settled`)
    return { frames: trace.frames.length, releaseFrames: after.length, releaseX: outgoing.x, incomingSheet: incoming.sheet, stablePaint: true, noBackwardSnap: true }
  }
  const traceSwipe = async (width, direction, name) => {
    const startX = width * (direction === 1 ? .82 : .18)
    await startMotionTrace()
    await call('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: startX, y: 400 }] })
    // Keep the live gesture below the reader's 900 ms swipe limit. A blocking
    // screenshot here can extend a CDP gesture well beyond a human swipe.
    for (let step = 1; step <= 6; step++) {
      await call('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: startX - direction * width * .57 * step / 6, y: 400 + step / 3 }] })
      await wait(12)
    }
    await wait(35)
    return finishMotionTrace(width, name, direction)
  }
  const report = []
  await call('Page.enable')
  await call('Network.enable')
  await call('Page.navigate', { url: base })
  await wait(700)
  await evaluate(`localStorage.setItem('session',${JSON.stringify(auth.token)})`)
  await store('reader-library-v1', [book, twoChapters, directoryBook])
  for (const width of [320, 390, 430]) {
    await call('Emulation.setDeviceMetricsOverride', { width, height: 844, deviceScaleFactor: 1, mobile: true })
    await call('Emulation.setTouchEmulationEnabled', { enabled: true })
    for (const current of [book, twoChapters]) {
      const chapterIndex = current === book ? current.chapters.findIndex(chapter => chapter.content.length > 1000) : 0
      if (chapterIndex < 0) throw new Error('Fixture needs a long chapter')
      await store('reader-progress-v1', { [current.id]: { chapterIndex, scrollTop: 0, characterOffset: 0, updatedAt: now } })
      await store('reader-settings-v2', { fontSize: 21, lineHeight: 2.15, theme: 'butter', dayTheme: 'butter', pageSound: false })
      const url = base + '/?qa=' + width + current.id + '#/pages/reader/reader?id=' + current.id
      await call('Page.navigate', { url })
      await until(`Boolean(document.querySelector('${leaf} .reader-line')) && Number(document.querySelector('${leaf}').dataset.pages)>1`)
      await wait(250)
      const opening = await assertPage(current, width)
      await capture(`${width}-${current.id}-day`)
      if (current === book) {
        // The turning sheet includes the entire page, not only the measured
        // body box. Keep native safe areas and the operation chrome stationary.
        await call('Emulation.setSafeAreaInsetsOverride', { insets: { top: 24, bottom: 18 } })
        await evaluate("window.dispatchEvent(new Event('resize'))")
        await wait(250)
        await click(`${leaf} .reader-page-viewport`)
        const chromeAtRest = await evaluate(`JSON.stringify([...document.querySelectorAll('.top-chrome,.bottom-chrome')].map(node=>({top:node.getBoundingClientRect().top,left:node.getBoundingClientRect().left,height:node.getBoundingClientRect().height})))`)
        const rest = await evaluate(`(()=>{const current=document.querySelector('${leaf}');return {leaf:current.getBoundingClientRect().toJSON(),header:current.querySelector('.pager-header').getBoundingClientRect().toJSON(),footer:current.querySelector('.pager-footer').getBoundingClientRect().toJSON(),guard:document.querySelector('.reader-pager').getBoundingClientRect().toJSON()}})()`)
        if (rest.leaf.left !== 0 || rest.leaf.width !== width || rest.guard.top !== 24 || rest.guard.bottom !== 826) throw new Error('Page does not reach full reading surface edges: ' + JSON.stringify(rest))
        await call('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: width * .82, y: 400 }] })
        await call('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: width * .5, y: 402 }] })
        await wait(70)
        const dragged = await evaluate(`(()=>{const current=document.querySelector('${leaf}'),preview=document.querySelector('.reader-leaf-preview');return {leaf:current.getBoundingClientRect().toJSON(),header:current.querySelector('.pager-header').getBoundingClientRect().toJSON(),footer:current.querySelector('.pager-footer').getBoundingClientRect().toJSON(),preview:preview.getBoundingClientRect().toJSON(),counter:current.querySelector('.page-counter').textContent,previewCounter:preview.querySelector('.page-counter').textContent,currentMeta:current.querySelector('.reader-meta').textContent,previewMeta:preview.querySelector('.reader-meta').textContent,guard:document.querySelector('.reader-pager').getBoundingClientRect().toJSON()}})()`)
        const chromeDuringDrag = await evaluate(`JSON.stringify([...document.querySelectorAll('.top-chrome,.bottom-chrome')].map(node=>({top:node.getBoundingClientRect().top,left:node.getBoundingClientRect().left,height:node.getBoundingClientRect().height})))`)
        if (dragged.header.left >= rest.header.left - 40 || dragged.footer.left >= rest.footer.left - 40 || dragged.leaf.right >= width - 40 || dragged.preview.left !== 0 || dragged.preview.width !== width || !dragged.counter.startsWith('1 /') || !dragged.previewCounter.startsWith('2 /') || dragged.guard.top !== 24 || chromeAtRest !== chromeDuringDrag) throw new Error('Whole-page turn or fixed chrome failed: ' + JSON.stringify({ rest, dragged }))
        await capture(`${width}-page-turn-preview`)
        report.push({ width, fixture: 'full-page-turn', fullWidth: rest.leaf.width, movingHeader: dragged.header.left - rest.header.left, movingFooter: dragged.footer.left - rest.footer.left, safeAreaGuard: true, fixedChrome: true, previewCounter: dragged.previewCounter })
        await call('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] })
        await wait(520)
        await call('Emulation.setSafeAreaInsetsOverride', { insets: {} })
        await evaluate("window.dispatchEvent(new Event('resize'))")
        await wait(250)
        await click(`${leaf} .reader-page-viewport`)
      }
      let motion
      if (current === book) {
        motion = { next: await traceSwipe(width, 1, 'page-turn') }
      } else await swipe(width * .82, 400, width * .18, 402)
      const second = await assertPage(current, width)
      if (second.page !== 2 || second.start <= 0) throw new Error('Horizontal swipe did not advance exactly one page')
      if (second.title || second.bodyTop >= opening.bodyTop || Math.abs(second.bodyTop - second.viewportTop) > 1) throw new Error('Chapter title is repeated or opening-title space remains on following pages: ' + JSON.stringify({ opening, second }))
      await capture(`${width}-${current.id}-continued`)
      if (current === book) {
        motion.previous = await traceSwipe(width, -1, 'page-turn-previous')
        const returned = await assertPage(current, width)
        if (returned.page !== 1 || !returned.title) throw new Error('Reverse swipe lost chapter opening title')
        motion.repeatedNext = await traceSwipe(width, 1, 'page-turn-repeat')
        const repeated = await assertPage(current, width)
        if (repeated.page !== 2 || repeated.start !== second.start) throw new Error('Repeated swipe changed the measured page position')
      }
      const savedOffset = second.start
      await click(`${leaf} .reader-page-viewport`)
      await until(`Boolean(document.querySelector('.reader-chrome'))`)
      const chromeBefore = await evaluate(`JSON.stringify([...document.querySelectorAll('.top-chrome,.bottom-chrome')].map(node=>({top:node.getBoundingClientRect().top,height:node.getBoundingClientRect().height})))`)
      await swipe(width / 2, 640, width / 2, 220)
      const chromeAfter = await evaluate(`JSON.stringify([...document.querySelectorAll('.top-chrome,.bottom-chrome')].map(node=>({top:node.getBoundingClientRect().top,height:node.getBoundingClientRect().height})))`)
      if (chromeBefore !== chromeAfter || await offset() !== savedOffset) throw new Error('Vertical gesture moved controls or reading position')
      const markBounds = await evaluate(`(()=>{const mark=document.querySelector('.top-chrome .page-mark').getBoundingClientRect();return {left:mark.left,right:mark.right,height:mark.height}})()`)
      if (markBounds.left < 75 || markBounds.right > width || markBounds.height < 28) throw new Error('Long title escapes header: ' + JSON.stringify(markBounds))
      await capture(`${width}-${current.id}-controls`)
      await click('[aria-label="切换夜间模式"]')
      await until(`Boolean(document.querySelector('.theme-night'))`)
      await capture(`${width}-${current.id}-night-controls`)
      await click('[aria-label="打开目录"]')
      await until(`Boolean(document.querySelector('.directory-sheet'))`)
      await capture(`${width}-${current.id}-night-directory`)
      await click('[aria-label="关闭目录"]')
      await click('[aria-label="打开阅读设置"]')
      await until(`Boolean(document.querySelector('.settings-sheet'))`)
      for (let size = 21; size < 26; size++) await click('[aria-label="放大正文字号"]')
      await wait(250)
      await capture(`${width}-${current.id}-night-settings`)
      await click('[aria-label="关闭阅读设置"]')
      await click(`${leaf} .reader-page-viewport`)
      await until(`!document.querySelector('.reader-chrome')`)
      const enlarged = await assertPage(current, width)
      if (!(enlarged.start <= savedOffset && enlarged.end > savedOffset)) throw new Error('Font resize lost the original passage')
      await capture(`${width}-${current.id}-night-font26`)
      await call('Page.navigate', { url: url.replace('?qa=', '?reopen=') })
      await until(`Boolean(document.querySelector('${leaf} .reader-line'))`)
      const reopened = await assertPage(current, width)
      if (reopened.start !== enlarged.start || !await evaluate(`Boolean(document.querySelector('.theme-night'))`)) throw new Error('Reopening lost position or night mode: ' + JSON.stringify({ enlarged, reopened }))
      await click(`${leaf} .reader-page-viewport`)
      await click('[aria-label="切换白天模式"]')
      if (!await evaluate(`Boolean(document.querySelector('.theme-butter'))`)) throw new Error('Day mode did not restore selected paper background')
      // At the final page, the next button crosses to the following chapter.
      const endOffset = current.chapters[chapterIndex].content.length - 1
      await store('reader-progress-v1', { [current.id]: { chapterIndex, scrollTop: 0, characterOffset: endOffset, updatedAt: now } })
      await call('Page.navigate', { url: url.replace('?qa=', '?last=') })
      await until(`Boolean(document.querySelector('${leaf} .reader-line'))`)
      await assertPage(current, width)
      await click(`${leaf} .reader-page-viewport`)
      await click('[aria-label="下一页"]')
      await until(`document.querySelector('.reader-meta')?.textContent.includes('第 ${chapterIndex + 2} /')`)
      await click('[aria-label="上一页"]')
      await until(`document.querySelector('.reader-meta')?.textContent.includes('第 ${chapterIndex + 1} /')`)
      const previousLast = await pageMetrics()
      if (previousLast.page !== previousLast.count) throw new Error('Previous page did not return to previous chapter ending')
      report.push({ width, fixture: current.id, pageCount21: second.count, pageCount26: enlarged.count, anchor: savedOffset, reopenedStart: reopened.start, openingBodyTop: opening.bodyTop, continuedBodyTop: second.bodyTop, titleOnlyAtOpening: true, progressOnlyHeader: true, noBottomHint: true, motion, fixedControls: true, noOverflow: true })
    }
    // A scrollable directory must still accept a native vertical gesture.
    await call('Emulation.setDeviceMetricsOverride', { width, height: 640, deviceScaleFactor: 1, mobile: true })
    await call('Page.navigate', { url: base + '/?directory=' + width + '#/pages/reader/reader?id=qa-directory' })
    await until(`Boolean(document.querySelector('${leaf} .reader-line'))`)
    await click(`${leaf} .reader-page-viewport`)
    await click('[aria-label="打开目录"]')
    // Vapor may render the scrolling element on the host or inside a wrapper.
    // Probe the ancestor that actually scrolls the chapter rows.
    await until(`Boolean(document.querySelector('.directory-scroll .chapter-row'))`)
    await evaluate(`(() => {
      const directory = document.querySelector('.directory-scroll')
      for (let node = directory.querySelector('.chapter-row').parentElement; directory.contains(node); node = node.parentElement) {
        if (/^(auto|scroll)$/.test(getComputedStyle(node).overflowY) && node.scrollHeight > node.clientHeight) {
          window.__qaDirectoryScroller = node
          return
        }
      }
      throw new Error('No vertically scrollable container for the chapter rows')
    })()`)
    const before = await evaluate('window.__qaDirectoryScroller.scrollTop')
    const rect = await evaluate(`(()=>{const r=window.__qaDirectoryScroller.getBoundingClientRect();return {top:r.top,bottom:r.bottom}})()`)
    await swipe(width / 2, rect.bottom - 30, width / 2, rect.top + 25)
    const after = await evaluate('window.__qaDirectoryScroller.scrollTop')
    if (after < before + 30) {
      console.log(await evaluate(`JSON.stringify([...document.querySelectorAll('html,body,uni-page,uni-page-wrapper,uni-page-body,.reader-shell,.sheet-layer,.sheet,.directory-scroll,.directory-scroll *')].map(node=>({tag:node.tagName,cls:node.className,touch:getComputedStyle(node).touchAction,overflowY:getComputedStyle(node).overflowY,height:node.getBoundingClientRect().height,scrollHeight:node.scrollHeight,scrollTop:node.scrollTop})))`))
      throw new Error('Directory cannot scroll by touch: ' + JSON.stringify({ width, rect, before, after }))
    }
    if (await evaluate('Math.max(scrollY,document.body.scrollTop)') > 1) throw new Error('Directory moved document')
    await capture(`${width}-directory-touch-scroll`)
    await click('.directory-pagination .directory-button:last-child')
    await until(`document.querySelector('.directory-summary')?.textContent.includes('第 11–20 章')`)
    await click('[aria-label="关闭目录"]')
    await call('Emulation.setDeviceMetricsOverride', { width, height: 844, deviceScaleFactor: 1, mobile: true })
    await call('Page.navigate', { url: base + '/?library=' + width + '#/pages/library/library' })
    await until(`document.querySelectorAll('.cloud-library .row-action').length===2`)
    const actions = await evaluate(`[...document.querySelectorAll('.cloud-library .row-action')].map(node=>{const rect=node.getBoundingClientRect();return {left:rect.left,right:rect.right,width:rect.width,height:rect.height,whiteSpace:getComputedStyle(node).whiteSpace}})`)
    if (actions.some(action => action.right > width || action.height < 44 || action.whiteSpace !== 'nowrap') || actions[0].width !== actions[1].width || actions[0].height !== actions[1].height) throw new Error('Book title changes action shape: ' + JSON.stringify(actions))
    await capture(`${width}-library-titles`)
  }
  // Exercise real cloud routes: one row opens, current text is persisted and
  // the following three chapters are fetched ahead of the reader.
  await call('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true })
  await call('Page.navigate', { url: base + '/?cloud-cache=1#/pages/library/library' })
  await until(`document.querySelectorAll('.cloud-library .row-action').length===2`)
  await evaluate(`(()=>{const rows=[...document.querySelectorAll('.cloud-library .action-list-row')];window.__qaCloudRows=rows.map(row=>({node:row.querySelector('.row-action'),text:row.querySelector('.row-action').textContent}));window.__qaChosen=rows.find(row=>row.querySelector('.row-title').textContent===${JSON.stringify(longTitle)}).querySelector('.row-action')})()`)
  heldCatalogId = 'long-cloud'
  await call('Fetch.enable', { patterns: [{ urlPattern: '*/api/novels/long-cloud/chapters', requestStage: 'Request' }] })
  const cloudStart = chapterRequests.length
  await evaluate('window.__qaChosen.click()')
  await wait(120)
  const rowState = await evaluate(`window.__qaCloudRows.map(({node,text})=>({chosen:node===window.__qaChosen,sameNode:node.isConnected,text:node.textContent,previous:text,disabled:node.hasAttribute('disabled')||node.disabled===true}))`)
  if (rowState.some(row => !row.sameNode || !row.chosen && (row.text !== row.previous || row.disabled))) throw new Error('Opening one book refreshed other row buttons: ' + JSON.stringify(rowState))
  await capture('390-cloud-one-row-opening')
  await until(`Boolean(document.querySelector('${leaf} .reader-line'))`)
  await until(`localStorage.getItem('reader-cloud-cache-v1')?.includes('chapter')`)
  for (let attempt = 0; attempt < 60 && [0, 1, 2, 3].some(index => !chapterRequests.slice(cloudStart).some(url => url.endsWith('/long-cloud/chapters/' + index))); attempt++) await wait(100)
  const firstRequests = chapterRequests.slice(cloudStart)
  if ([0, 1, 2, 3].some(index => firstRequests.filter(url => url.endsWith('/long-cloud/chapters/' + index)).length !== 1) || firstRequests.filter(url => url.endsWith('/long-cloud/chapters')).length !== 1) throw new Error('Cloud initial request or prefetch duplication: ' + JSON.stringify(firstRequests))
  await wait(250)
  heldCatalogId = ''
  await call('Fetch.disable')
  await evaluate(`(()=>{window.__qaLoadingSeen=false;window.__qaLoadingObserver=new MutationObserver(()=>{if(document.body.innerText.includes('正在加载本章'))window.__qaLoadingSeen=true});window.__qaLoadingObserver.observe(document.body,{childList:true,subtree:true,characterData:true})})()`)
  await click(`${leaf} .reader-page-viewport`)
  await click('[aria-label="打开目录"]')
  await click('.chapter-row:nth-child(2)')
  await until(`document.querySelector('${leaf} .reader-meta')?.textContent.includes('第 2 /') && Boolean(document.querySelector('${leaf} .reader-line'))`)
  await capture('390-cloud-prefetched-chapter')
  if (await evaluate('window.__qaLoadingSeen')) throw new Error('Prefetched chapter displayed loading text')
  await click(`${leaf} .reader-page-viewport`)
  await click('.top-chrome .back')
  await until(`document.querySelectorAll('.cloud-library .row-action').length===2`)
  const afterFirstRead = chapterRequests.length
  await evaluate(`(()=>{window.__qaLoadingSeen=false;[...document.querySelectorAll('.cloud-library .action-list-row')].find(row=>row.querySelector('.row-title').textContent===${JSON.stringify(longTitle)}).querySelector('.row-action').click()})()`)
  await until(`document.querySelector('${leaf} .reader-meta')?.textContent.includes('第 2 /') && Boolean(document.querySelector('${leaf} .reader-line'))`)
  await wait(300)
  const reopenedRequests = chapterRequests.slice(afterFirstRead)
  if (reopenedRequests.some(url => /\/chapters(?:\/1)?$/.test(url)) || await evaluate('window.__qaLoadingSeen')) throw new Error('Reopen refetched catalog/current chapter or displayed loading: ' + JSON.stringify(reopenedRequests))
  await capture('390-cloud-cached-reopen')
  report.push({ width: 390, fixture: 'cloud-cache', initialRequests: firstRequests.map(url => new URL(url).pathname), reopenedRequests: reopenedRequests.map(url => new URL(url).pathname), cachedNextChapter: true, noCachedLoadingHint: true, otherRowsUnchanged: true })
  await click(`${leaf} .reader-page-viewport`)
  await click('.top-chrome .back')
  await until(`document.querySelectorAll('.cloud-library .row-action').length===2`)
  heldCatalogId = 'short-cloud'
  await call('Fetch.enable', { patterns: [{ urlPattern: '*/api/novels/short-cloud/chapters', requestStage: 'Request' }] })
  await evaluate(`(()=>{[...document.querySelectorAll('.cloud-library .action-list-row')].find(row=>row.querySelector('.row-title').textContent==='龙族I').querySelector('.row-action').click()})()`)
  await wait(70)
  await evaluate(`(()=>{const chosen=[...document.querySelectorAll('.cloud-library .action-list-row')].find(row=>row.querySelector('.row-title').textContent===${JSON.stringify(longTitle)}).querySelector('.row-action');if(chosen.hasAttribute('disabled'))throw new Error('Unrelated row is disabled');chosen.click()})()`)
  await until(`location.hash.includes('cloud-long-cloud') && Boolean(document.querySelector('${leaf} .reader-line'))`)
  await wait(650)
  if (!await evaluate(`location.hash.includes('cloud-long-cloud')`)) throw new Error('Slower earlier book selection replaced the latest choice')
  heldCatalogId = ''
  await call('Fetch.disable')
  report.push({ width: 390, fixture: 'latest-book-selection', latestChoiceWins: true, earlierSlowRequestIgnored: true })
  await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2))
  console.log('Reader opening-only titles, whole-page turns, release/handoff paint continuity, source text, font anchors, day/night, fixed chrome and directory touch scroll passed at 320/390/430px; cloud cache and row isolation passed')
} finally {
  socket?.close()
  browser.kill()
  await new Promise(done => app.server.close(done))
  app.db.close()
  await rm(profileDir, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 })
}
