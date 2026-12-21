import assert from 'node:assert/strict'
import test from 'node:test'
import { access, readFile, readdir } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { appFriendShare, appTimelineShare } from '../src/services/app-share.ts'
import { createPageShareHandler } from '../src/services/share-handler.ts'

test('app recommendations always use public artwork and a clean guest-capable home route', async () => {
  assert.deepEqual(appFriendShare(), { title: '小记｜一个人记事，两个人共享', path: '/pages/index/index', imageUrl: '/static/share/app-card.png' })
  assert.deepEqual(appTimelineShare(), { title: '小记｜一个人记事，两个人共享', query: '', imageUrl: '/static/share/app-timeline.png' })
  for (const [name, width, height] of [['app-card.png', 1000, 800], ['app-timeline.png', 800, 800]] as const) {
    const png = await readFile(`src/static/share/${name}`)
    assert.equal(png.readUInt32BE(16), width)
    assert.equal(png.readUInt32BE(20), height)
  }
  const home = await readFile('src/pages/index/index.uvue', 'utf8')
  const space = await readFile('src/pages/us/us.uvue', 'utf8')
  const card = await readFile('src/components/RecommendAppCard.uvue', 'utf8')
  assert.match(home, /onShareAppMessage\(createPageShareHandler\(appFriendShare\)\)/)
  assert.match(home, /onShareTimeline\(createPageShareHandler\(appTimelineShare\)\)/)
  assert.match(home, /enableAppShareMenu\(true\)/)
  assert.match(space, /onShareAppMessage\(createPageShareHandler\(appFriendShare\)\)/)
  assert.equal((space.match(/<RecommendAppCard\s*\/>/g) || []).length, 2)
  assert.match(card, /open-type="share"/)
  assert.doesNotMatch(await readFile('src/services/app-share.ts', 'utf8'), /cachedHome|getStorageSync|item\.title|user\./)
})

test('mini-program share callbacks still return artwork after leaving and reopening a page', async () => {
  // Use the installed mini-program Vue runtime, which caches hook.__weh.
  // Returning the imported payload function directly would fail on the second visit.
  const { injectHook } = await import('@dcloudio/uni-mp-vue')
  const target = () => {
    const page: any = { isUnmounted: false, scope: { on() {}, off() {} } }
    page.root = page
    return page
  }
  for (const [name, payload] of [['onShareAppMessage', appFriendShare], ['onShareTimeline', appTimelineShare]] as const) {
    let previous: any
    for (let visit=0;visit<4;visit++) {
      if (previous) previous.isUnmounted=true
      const page=target()
      injectHook(name,createPageShareHandler(payload),page)
      assert.deepEqual(page[name][0](),payload(),`share payload lost on visit ${visit+1}`)
      previous=page
    }
    const other=target()
    injectHook(name,createPageShareHandler(payload),other)
    previous.isUnmounted=true
    assert.deepEqual(other[name][0](),payload(),'unmounting one page must not invalidate another page share')
  }
})

async function vueFiles(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true })
  const nested = await Promise.all(entries.map(entry => {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) return vueFiles(path)
    return entry.isFile() && entry.name.endsWith('.uvue') ? [path] : []
  }))
  return nested.flat()
}

test('SubpageHeader exclusively owns subpage top safe-area spacing', async () => {
  const files = await vueFiles('src/pages')
  const subpages: string[] = []

  for (const file of files) {
    const source = await readFile(file, 'utf8')
    if (!source.includes('<SubpageHeader')) continue
    subpages.push(file)
    if (file.replace(/\\/g, '/').endsWith('/reader/reader.uvue')) {
      assert.match(source, /\.reader-shell\{[^}]*position:fixed[^}]*overflow:hidden/)
      assert.match(source, /<ReaderPager/)
      continue
    }
    assert.match(source, /\.shell\{[^}]*\bpadding:0(?:\s|;)/, `${file} must not add top padding above SubpageHeader`)
    assert.doesNotMatch(source, /\.shell\{padding-top:[^}]+\}/, `${file} must leave safe-area spacing to SubpageHeader`)
  }

  assert.ok(subpages.length >= 12)
})

test('all scroll views hide the native scrollbar and cross-platform views also hide it on Web and WeChat', async () => {
  const files = await vueFiles('src')
  const directions = new Set<string>()
  for (const file of files) {
    const source = await readFile(file, 'utf8')
    for (const tag of source.match(/<scroll-view\b[^>]*>/g) || []) {
      assert.match(tag, /:show-scrollbar="false"/, `${file} must disable the native scrollbar`)
      if (/\b(home-scroll|privacy-scroll)\b/.test(tag)) continue // Android only
      assert.match(tag, /\benhanced\b/, file)
      const axis = tag.match(/\bscroll-([xy])\b/)?.[1]
      assert.ok(axis, file)
      directions.add(axis)
      assert.match(tag, /class="[^"]*scrollbar-hidden/, `${file} must use the shared scrollbar-hiding class`)
    }
  }
  assert.equal(directions.size, 2)
  const news = await readFile('src/pages/news/news.uvue', 'utf8')
  assert.match(news, /<scroll-view\b[^>]*class="[^"]*\btrend-scroll\b/)
})

test('home feeds own the lower scroll region instead of scrolling the full page', async () => {
  const source = await readFile('src/pages/index/index.uvue', 'utf8')
  assert.match(source, /class="feed-scroll scrollbar-hidden"\s+scroll-y/)
  assert.match(source, /\.feed-shell\{[^}]*height:100vh[^}]*overflow:hidden/)
})

test('reminder time uses the consistent two-column picker', async () => {
  const editor = await readFile('src/pages/editor/editor.uvue', 'utf8')
  const picker = await readFile('src/components/TimePickerField.uvue', 'utf8')
  assert.match(editor, /<TimePickerField\s+v-model="time"/)
  assert.doesNotMatch(editor, /picker\s+mode="time"/)
  assert.match(picker, /mode="multiSelector"/)
})

test('editor textareas keep long content inside their rounded frame', async () => {
  const editor = await readFile('src/pages/editor/editor.uvue', 'utf8')
  const textarea = await readFile('src/components/FormTextareaField.uvue', 'utf8')
  assert.match(editor, /<FormTextareaField v-model="draft\.content"[^>]*size="content"/)
  assert.match(editor, /<FormTextareaField v-model="linkText"[^>]*label="链接（每行一个）"[^>]*size="links"/)
  assert.match(textarea, /class="field-label"/)
  assert.match(textarea, /class="textarea-frame"/)
  assert.match(textarea, /class="textarea-control"/)
  assert.match(textarea, /placeholder-style="color:#8b806e;line-height:24px"/)
  assert.match(textarea, /\.field-label\{[^}]*min-height:20px[^}]*line-height:20px/)
  assert.match(textarea, /\.size-content \.textarea-frame\{height:148px\}/)
  assert.match(textarea, /\.size-links \.textarea-frame\{height:88px\}/)
  assert.match(textarea, /\.textarea-control\{[^}]*height:100%[^}]*min-height:0[^}]*padding:0[^}]*line-height:24px[^}]*overflow-y:auto/)
})

test('classic note fields are rendered outside inert template elements on App', async () => {
  const { parse } = await import('@vue/compiler-sfc')
  const { baseParse } = await import('@vue/compiler-dom')
  const editor = await readFile('src/pages/editor/editor.uvue', 'utf8')
  const source = parse(editor).descriptor.template!.content
  let contentFields = 0
  function visit(node: any, inert = false) {
    const unqualifiedTemplate = node.type === 1 && node.tag === 'template' && !node.props.some((prop: any) => prop.type === 7)
    const insideInert = inert || unqualifiedTemplate
    if (node.type === 1 && node.tag === 'FormTextareaField') {
      contentFields++
      assert.equal(insideInert, false, 'An unconditional nested template hides native App input fields')
    }
    for (const child of node.children || []) visit(child, insideInert)
  }
  visit(baseParse(source))
  assert.equal(contentFields, 2)
})

test('privacy policy describes salted password digests without the missing particle', async () => {
  const source = await readFile('src/pages/legal/legal.uvue', 'utf8')
  assert.match(source, /加盐后的密码摘要/)
  assert.doesNotMatch(source, /加盐密码摘要/)
})

test('Android home widget guidance points Huawei users to the correct launcher entry', async () => {
  const profile = await readFile('src/pages/us/us.uvue', 'utf8')
  const strings = await readFile('src/uni_modules/together-home-widget/utssdk/app-android/res/values/strings.xml', 'utf8')
  assert.match(profile, /进入“窗口小工具”/)
  assert.match(profile, /0\.2\.7[^']+会被华为分到 L/)
  assert.match(profile, /不会出现在 HarmonyOS 的“服务卡片”列表中/)
  assert.match(strings, /小记桌面卡片/)
})

test('Android app checks for native-base-compatible resource updates without interrupting other platforms', async () => {
  const app = await readFile('src/App.uvue', 'utf8')
  const updater = await readFile('src/services/app-update.ts', 'utf8')
  assert.match(app, /checkForAppResourceUpdate/)
  assert.match(updater, /#ifdef APP-ANDROID/)
  assert.match(updater, /\.installWgt\b/)
  assert.match(updater, /canInstallResourceUpdate/)
  assert.doesNotMatch(updater, /showToast\([^)]*更新失败/)
})

test('cloud novels open from a lightweight catalog and fetch one chapter at a time', async () => {
  const library = await readFile('src/pages/library/library.uvue', 'utf8')
  const reader = await readFile('src/pages/reader/reader.uvue', 'utf8')
  const api = await readFile('src/services/api.ts', 'utf8')
  const cloud = await readFile('src/services/reader-cloud.ts', 'utf8')
  assert.match(library, /getCachedReaderCatalog/)
  assert.match(library, /开始阅读/)
  assert.doesNotMatch(library, /下载中|重新下载/)
  assert.match(reader, /getCachedReaderChapter/)
  assert.match(reader, /prefetchReaderChapters/)
  assert.match(cloud, /catalog: getCloudNovelCatalog/)
  assert.match(cloud, /chapter: getCloudNovelChapter/)
  assert.match(library, /:disabled="openingId\s*===\s*novel.id"/)
  assert.doesNotMatch(library, /:disabled="Boolean\(openingId\)"/)
  assert.match(reader, /重新加载/)
  assert.match(api, /\/chapters\/'/)
})

test('games are App-only, componentized, and never bundle a Pokemon ROM', async () => {
  const home = await readFile('src/pages/index/index.uvue', 'utf8')
  const profile = await readFile('src/pages/us/us.uvue', 'utf8')
  const pages = await readFile('src/pages.json', 'utf8')
  const catalog = await readFile('src/features/games/game-catalog.ts', 'utf8')
  const hub = await readFile('src/features/games/components/GameHub.uvue', 'utf8')
  const player = await readFile('src/features/games/components/WebGamePlayer.uvue', 'utf8')
  const playerPage = await readFile('src/pages/game-player/game-player.uvue', 'utf8')
  const gamesPage = await readFile('src/pages/games/games.uvue', 'utf8')
  const localGba = await readFile('src/features/games/local-gba.ts', 'utf8')
  const cloudGba = await readFile('src/features/games/cloud-gba.ts', 'utf8')
  const nativeActivity = await readFile('src/uni_modules/together-native-gba/utssdk/app-android/NativeGbaActivity.kt', 'utf8')
  const nativeLauncher = await readFile('src/uni_modules/together-native-gba/utssdk/app-android/NativeGbaLauncher.kt', 'utf8')
  const nativeManifest = await readFile('src/uni_modules/together-native-gba/utssdk/app-android/AndroidManifest.xml', 'utf8')
  const nativeConfig = await readFile('src/uni_modules/together-native-gba/utssdk/app-android/config.json', 'utf8')
  const nativeNotices = await readFile('src/uni_modules/together-native-gba/THIRD_PARTY_NOTICES.md', 'utf8')
  const packageJson = await readFile('package.json', 'utf8')
  const crossPlatformGuard = await readFile('scripts/verify-no-app-game-runtime.mjs', 'utf8')

  assert.match(profile, /#ifdef APP-ANDROID[^]*openGames\(\)[^]*pages\/games\/games/)
  assert.match(profile, /class="module-shortcut"[^]*@click="openGames"/)
  assert.doesNotMatch(home, /game-trigger|openGames/)
  assert.match(pages, /#ifdef APP-ANDROID[^]*pages\/games\/games[^]*pages\/game-player\/game-player[^]*#endif/)
  assert.match(catalog, /mapCloudGames\(items: CloudGame\[\]\)/)
  assert.match(catalog, /tag: 'GBA · 下载后离线'/)
  assert.doesNotMatch(catalog, /demo\.emulatorjs\.org/)
  assert.match(catalog, /Together 游戏库 · 原生 mGBA/)
  assert.match(catalog, /https:\/\/github\.com\/mgba-emu\/mgba/)
  assert.match(catalog, /romSha256: game\.sha256/)
  assert.match(catalog, /cacheCloudGames/)
  assert.match(catalog, /https:\/\/puzzles\.twistymaze\.com\/solo/)
  assert.match(catalog, /license: 'MIT'/)
  assert.equal((catalog.match(/\bid: '/g) || []).length, 1)
  assert.match(hub, /defineEmits<\{ select:/)
  assert.match(hub, /downloadProgress\[game\.id\]/)
  assert.match(hub, /class="download-track"/)
  assert.match(player, /<web-view[^]*:src="source"[^]*@load="loaded"[^]*@error="failedToLoad"/)
  assert.match(player, /GAME_CATALOG\.some\([^]*game\.launchUrl === props\.url/)
  assert.doesNotMatch(player, /@message|evalJS|plus\./)
  assert.match(player, /class="retry-button"/)
  assert.match(player, /setTimeout\(failedToLoad, 15000\)/)
  assert.match(player, /onBeforeUnmount\(closeWebGame\)/)
  assert.doesNotMatch(playerPage, /plus\.screen/)
  assert.match(playerPage, /findGame\(String\(options\?\.id \|\| ''\)\)/)
  assert.match(playerPage, /from '@\/uni_modules\/together-native-gba'/)
  assert.match(playerPage, /openNativeGba\([^]*localRom\.value\.absolutePath/)
  assert.match(playerPage, /consumeNativeGbaClosed\(nativeSessionId\)/)
  assert.match(playerPage, /game\.runtime !== 'local-gba'/)
  assert.match(gamesPage, /listCloudGames\(\)/)
  assert.match(gamesPage, /getStoredCloudGbaRom\(game\.id, game\.romSha256\)/)
  assert.match(gamesPage, /downloadAndStoreCloudGba/)
  assert.match(gamesPage, /:download-progress="downloadProgress"/)
  assert.doesNotMatch(gamesPage, /uni\.(?:showLoading|hideLoading|showModal)/)
  const download = await readFile('src/uni_modules/together-media-files/utssdk/app-android/CloudGameDownload.kt', 'utf8')
  const bridge = await readFile('src/uni_modules/together-media-files/utssdk/app-android/index.uts', 'utf8')
  assert.match(bridge, /@UTSJS\.keepAlive\s+export function onGameFileProgress/)
  assert.match(cloudGba, /downloadGameFile\(id, cloudGameDownloadUrl\(id\), session/)
  assert.match(cloudGba, /Math\.floor\(Number\(percent\)/)
  assert.doesNotMatch(cloudGba, /uni\.(?:downloadFile|navigateTo)/)
  assert.doesNotMatch(hub, /:disabled="downloadProgress/)
  const media = await readFile('src/uni_modules/together-media-files/utssdk/app-android/MediaFiles.kt', 'utf8')
  assert.match(media, /CloudGameDownload\.fetch\(dir, URL\(url\), token, size, expectedSha/)
  assert.match(download, /setRequestProperty\("Authorization", "Bearer \$token"\)/)
  assert.match(download, /setRequestProperty\("Range", "bytes=\$offset-"\)/)
  assert.match(download, /part\.length\(\) != size[^]*matchesDigest\(part, sha\)[^]*part\.renameTo\(target\)/)
  assert.match(cloudGba, /uni\.setStorageSync\(STORAGE_KEY[^]*verifiedRecord\(saved\[game\.id\][^]*deleteGameFile\(previous\.absolutePath\)/)
  assert.match(localGba, /uni\.chooseFile/)
  assert.match(localGba, /saveGameFile\(file\.path/)
  assert.doesNotMatch(localGba + cloudGba, /plus\./)
  assert.match(media, /contentResolver\.openInputStream/)
  assert.match(media, /DIRECTORY = "together-games"/)
  assert.match(media, /MessageDigest\.getInstance\("SHA-256"\)/)
  assert.match(media, /ByteArray\(32 \* 1024\)/)
  assert.match(media, /File\.createTempFile[^]*expectedSize\.toLong\(\)[^]*sha\.equals\(expectedSha[^]*staged\.renameTo\(target\)/)
  assert.match(media, /pending\?\.delete\(\)/)
  assert.match(localGba, /uni\.setStorageSync\(STORAGE_KEY, record\)[^]*deleteGameFile\(previous\.absolutePath\)/)
  assert.match(nativeManifest, /NativeGbaActivity/)
  assert.match(nativeManifest, /screenOrientation="sensorLandscape"/)
  assert.match(nativeConfig, /net\.java\.dev\.jna:jna:5\.19\.1@aar/)
  assert.match(nativeLauncher, /NativeGbaActivity::class\.java/)
  assert.match(nativeActivity, /Native\.load\("mgba_libretro"/)
  assert.match(nativeActivity, /loadedCore\.retro_run\(\)/)
  assert.match(nativeActivity, /AudioTrack\(/)
  assert.match(nativeActivity, /RETRO_DEVICE_ID_JOYPAD_MASK/)
  assert.match(nativeActivity, /retro_get_memory_data\(RETRO_MEMORY_SAVE_RAM\)/)
  assert.match(nativeNotices, /Mozilla Public License 2\.0/)
  assert.equal(JSON.parse(packageJson).scripts['postbuild:app'], 'node scripts/verify-no-app-game-runtime.mjs app && node scripts/verify-app-build.mjs')
  assert.match(packageJson, /"postbuild:h5": "node scripts\/verify-no-app-game-runtime\.mjs h5"/)
  assert.equal(JSON.parse(packageJson).scripts['postbuild:mp-weixin'], 'node scripts/compile-wechat-js.mjs && node scripts/verify-no-app-game-runtime.mjs mp-weixin && node scripts/verify-mp-cards.mjs')
  assert.match(crossPlatformGuard, /'h5', 'mp-weixin', 'app'/)
  assert.match(crossPlatformGuard, /\$\{root\}\/\$\{platform\}\/static\/games\/emulatorjs/)
  await assert.rejects(access('src/static/games/emulatorjs'))
  assert.doesNotMatch(playerPage, /options\.(?:url|src)/)
  assert.doesNotMatch(catalog, /https?:\/\/[^\s'"`]+\.gba(?:[?'"`]|$)/i)
  const nativeCorePaths = [
    'src/uni_modules/together-native-gba/utssdk/app-android/libs/arm64-v8a/libmgba_libretro.so',
    'src/uni_modules/together-native-gba/utssdk/app-android/libs/armeabi-v7a/libmgba_libretro.so',
  ]
  const nativeCoreHashes = await Promise.all(nativeCorePaths.map(async path => createHash('sha256').update(await readFile(path)).digest('hex')))
  assert.deepEqual(nativeCoreHashes, [
    'b5a6ed40ede735ea7f1d56916f4ceed8c2aabe4d481fe3383ae2b5e5485b6545',
    'a976a807a7bd79a7dabbc42cfc02620fca17ec7011e887730e9d768689a4d651',
  ])
  assert.equal((await readdir('src/uni_modules/together-native-gba/utssdk/app-android/libs', { recursive: true }))
    .some(name => /\.(?:gba|zip|rom)$/i.test(String(name))), false)
})

test('App account shortcuts migrate reading and games beside an accessible comics research page', async () => {
  const home = await readFile('src/pages/index/index.uvue', 'utf8')
  const profile = await readFile('src/pages/us/us.uvue', 'utf8')
  const pages = await readFile('src/pages.json', 'utf8')
  const comics = await readFile('src/pages/comics/comics.uvue', 'utf8')
  const comicMark = await readFile('src/features/comics/components/ComicMark.uvue', 'utf8')

  assert.match(profile, /#ifdef APP-ANDROID[^]*class="module-shortcuts"[^]*#endif/)
  assert.equal((profile.match(/class="module-shortcut"/g) || []).length, 3)
  assert.match(profile, /function openLibrary\(\)[^]*pages\/library\/library/)
  assert.match(profile, /function openGames\(\)[^]*pages\/games\/games/)
  assert.match(profile, /function openComics\(\)[^]*pages\/comics\/comics/)
  assert.match(profile, /\.module-shortcuts\{[^}]*display:flex[^}]*gap:10px/)
  assert.match(profile, /\.module-shortcut\{[^}]*flex:1 1 0/)
  assert.doesNotMatch(home, /openLibrary|class="header-tools"/)
  assert.doesNotMatch(home, /game-trigger|openGames/)
  assert.match(pages, /#ifdef APP-ANDROID[^]*pages\/comics\/comics[^]*#endif/)
  assert.match(comics, /<SubpageHeader label="漫画"/)
  assert.match(comics, /调研中/)
  assert.match(comics, /<ComicMark/)
  assert.match(comicMark, /class="comic-mark"/)
})

test('nickname editing uses the shared raster icon asset', async () => {
  const source = await readFile('src/pages/us/us.uvue', 'utf8')
  assert.match(source, /nav-icons\/edit-active\.png/)
  assert.doesNotMatch(source, /class="pencil-icon"/)
})

test('background native sync failures do not break the main data refresh', async () => {
  const reminders = await readFile('src/services/local-reminders.ts', 'utf8')
  const widget = await readFile('src/services/home-widget.ts', 'utf8')
  const index = await readFile('src/pages/index/index.uvue', 'utf8')
  assert.match(reminders, /runNativeSafely/)
  assert.match(widget, /runNativeSafely/)
  assert.doesNotMatch(index, /'操作失败'/)
  assert.match(index, /showActionError/)
})

test('reader pages turn a complete reading sheet with fixed controls and visible read state', async () => {
  const reader = await readFile('src/pages/reader/reader.uvue', 'utf8')
  const pager = await readFile('src/components/ReaderPager.uvue', 'utf8')
  const progress = await readFile('src/services/reader.ts', 'utf8')
  const routes = await readFile('src/pages.json', 'utf8')
  assert.match(reader, /<ReaderPager/)
  assert.match(reader, /v-if="controlsVisible" class="reader-chrome"/)
  assert.match(reader, /class="sheet directory-sheet"/)
  assert.match(reader, /readChapterIndexes\.has\(entry\.index\)/)
  assert.match(reader, /DIRECTORY_PAGE_SIZE = 10/)
  assert.match(reader, /class="current-label">正在读/)
  assert.match(reader, /\.directory-scroll\{height:auto;min-height:0;flex:1[^}]*\}/)
  assert.match(reader, /toggleDayNight/)
  assert.match(reader, /\.theme-night\{/)
  const picker = await readFile('src/services/reader-picker.ts', 'utf8')
  const sound = await readFile('src/services/page-turn-sound.ts', 'utf8')
  assert.match(picker, /uni\.chooseFile\([^]*result\.tempFiles\[0\]/)
  assert.match(picker, /importReaderText\(file\.path/)
  assert.match(reader, /uni\.setNavigationBarColor/)
  assert.match(pager, /uni\.createCanvasContextAsync\([^]*getContext\('2d'\)/)
  assert.match(sound, /\/static\/reader-page-turn\.wav/)
  assert.doesNotMatch(reader + pager + picker + sound, /plus\.|uni\.createCanvasContext\(/)
  assert.match(reader, /playPageTurnSound/)
  assert.match(pager, /@touchstart="onTouchStart"/)
  assert.match(pager, /@touchmove\.stop\.prevent="onTouchMove"/)
  assert.match(pager, /paginateReaderText/)
  assert.match(pager, /reader-leaf-current/)
  assert.match(pager, /reader-leaf-preview/)
  assert.match(pager, /class="pager-header"[\s\S]*class="reader-page-viewport reader-copy"[\s\S]*class="pager-footer"/)
  assert.match(pager, /\.reader-leaf\{[^}]*top:0;right:0;bottom:0;left:0[^}]*padding:/)
  assert.match(reader, /#header="\{ index, count \}"/)
  assert.match(progress, /characterOffset/)
  assert.match(routes, /"navigationBarTitleText": "小说阅读", "disableScroll": true/)
})

test('reading metadata stays minimal and chapter headings only reserve opening-page space', async () => {
  const reader = await readFile('src/pages/reader/reader.uvue', 'utf8')
  const pager = await readFile('src/components/ReaderPager.uvue', 'utf8')
  const header = reader.match(/<template #header="\{ index, count \}">([\s\S]*?)<\/template>/)?.[1] || ''
  assert.match(header, /class="reader-progress"/)
  assert.doesNotMatch(header, /book\.title|book\.author|chapter\.title/)
  assert.match(reader, /:chapter-title="chapter\.title"/)
  assert.match(reader, /\.reader-meta\{[^}]*justify-content:flex-end/)
  assert.match(pager, /reader-chapter-title/)
  assert.match(pager, /firstPageTopInset/)
  assert.doesNotMatch(pager, /左右滑动翻页|轻触显示操作|tap-hint/)
})

test('Android home widget isolates text cards from its image carousel and keeps image payloads small', async () => {
  const native = await readFile('src/uni_modules/together-home-widget/utssdk/app-android/TogetherHomeWidgetNative.kt', 'utf8')
  const imageLayout = await readFile('src/uni_modules/together-home-widget/utssdk/app-android/res/layout/together_note_widget.xml', 'utf8')
  const image = await readFile('src/uni_modules/together-home-widget/utssdk/app-android/res/layout/together_widget_image.xml', 'utf8')
  const provider = await readFile('src/uni_modules/together-home-widget/utssdk/app-android/res/xml-v31/together_note_widget_info.xml', 'utf8')
  assert.match(native, /R\.layout\.together_note_widget_text/)
  assert.match(native, /if \(hasImages\) manager\.notifyAppWidgetViewDataChanged/)
  assert.match(native, /setPendingIntentTemplate\(R\.id\.together_widget_images/)
  assert.match(native, /setOnClickFillInIntent\(R\.id\.together_widget_image/)
  assert.match(native, /MAX_WIDGET_IMAGE_EDGE = 720/)
  assert.doesNotMatch(imageLayout, /together_widget_title|together_widget_body|together_widget_date/)
  assert.match(imageLayout, /layout_height="match_parent"/)
  assert.match(image, /scaleType="fitCenter"/)
  assert.match(provider, /autoAdvanceViewId="@id\/together_widget_images"/)
})

test('notes can select desktop content from the App and attachments use the shared image gallery', async () => {
  const detail = await readFile('src/pages/detail/detail.uvue', 'utf8')
  const header = await readFile('src/components/SubpageHeader.uvue', 'utf8')
  const gallery = await readFile('src/components/ImageAttachmentGallery.uvue', 'utf8')
  const widget = await readFile('src/uni_modules/together-home-widget/utssdk/app-android/TogetherHomeWidgetNative.kt', 'utf8')
  const provider = await readFile('src/uni_modules/together-home-widget/utssdk/app-android/res/xml-v31/together_note_widget_info.xml', 'utf8')
  assert.match(detail, /展示到桌面/)
  assert.match(detail, /selectHomeWidgetNote/)
  assert.match(detail, /<ImageAttachmentGallery/)
  assert.match(header, /actionLabel/)
  assert.match(gallery, /\.image-gallery\{[^}]*flex-direction:row[^}]*flex-wrap:wrap/)
  assert.match(gallery, /\.thumbnail\{[^}]*width:32%/)
  assert.match(gallery, /\.column-gap\{margin-left:2%/)
  assert.match(gallery, /'column-gap': !inline && index % 3 !== 0/)
  assert.match(gallery, /\.inline-thumbnail\{[^}]*width:100%/)
  assert.match(gallery, /height:100%;min-height:0/)
  assert.match(gallery, /statusBarHeight \+ 8/)
  assert.match(gallery, /mode="aspectFit"/)
  assert.match(gallery, /class="preview-stage"/)
  assert.match(gallery, /\.preview-stage\{display:flex;flex-direction:row;width:100%;height:100%/)
  assert.match(gallery, /\.preview-image\{display:block;width:100%!important;height:100%!important/)
  assert.match(widget, /together_widget_configure/)
  assert.match(widget, /selectAll/)
  assert.match(provider, /widgetFeatures="reconfigurable"/)
})

test('reminder messages open their detail and become read from the detail page', async () => {
  const inbox = await readFile('src/pages/inbox/inbox.uvue', 'utf8')
  const detail = await readFile('src/pages/detail/detail.uvue', 'utf8')
  const app = await readFile('src/App.uvue', 'utf8')
  const native = await readFile('src/uni_modules/together-local-reminder/utssdk/app-android/LocalReminderNative.kt', 'utf8')
  assert.doesNotMatch(inbox, /request\('\/notifications\/read'/)
  assert.match(inbox, /pages\/detail\/detail\?id=/)
  assert.match(inbox, /const cachedMessages = readHomeSnapshot/)
  assert.match(inbox, /loading\.value = !loaded/)
  assert.match(detail, /void request\('\/notifications\/read', 'POST', \{ itemId: item\.value\.id \}\)/)
  assert.match(app, /consumeLocalReminderRoute\(\) \|\| consumeHomeWidgetRoute\(\)/)
  assert.match(native, /fun consumeRoute\(activity: Activity\): String/)
})

test('the home feed restores its account-scoped snapshot before refreshing in the background', async () => {
  const home = await readFile('src/pages/index/index.uvue', 'utf8')
  const api = await readFile('src/services/api.ts', 'utf8')
  assert.match(home, /onLoad\(async\(options\)=>\{restoreHomeSnapshot\(\)/)
  assert.match(home, /if\(refreshing&&!force\)return refreshing/)
  assert.match(api, /cached\.session!==session/)
  assert.match(api, /saveHomeSnapshot/)
})

test('guest entry never gates local functions behind login and importing requires confirmation', async () => {
  const home = await readFile('src/pages/index/index.uvue', 'utf8')
  const api = await readFile('src/services/api.ts', 'utf8')
  assert.match(home, /authOpen=ref\(false\)/)
  assert.match(home, /v-else-if="authOpen"/)
  assert.doesNotMatch(home, /v-else-if="!user" class="login"/)
  assert.match(home, /if\(accepted\)\{await importGuestItems\(\)/)
  assert.match(home, /cancelText:'暂不同步'/)
  assert.match(api, /if\(isGuestSession\(\)\)return \{user:guestUser/)
  assert.match(api, /LOGIN_REQUIRED/)
  assert.match(home, /if\(user\.value\.guest\)void syncHomeWidgetNotes\(items\.value\)/)
})

test('bulk deletion invalidates stale refreshes and filters local notification snapshots', async () => {
  const home = await readFile('src/pages/index/index.uvue', 'utf8')
  assert.match(home, /mutationEpoch=0,refreshSequence=0/)
  assert.match(home, /performRefresh\(epoch=mutationEpoch\)/)
  assert.match(home, /if\(epoch!==mutationEpoch\|\|session!==String\(uni.getStorageSync\('session'\)\|\|''\)\)return;user\.value=u;items\.value=i;messages\.value=m/)
  assert.match(home, /function refresh\(force=false\)/)
  assert.match(home, /sequence=\+\+refreshSequence/)
  assert.match(home, /if\(refreshSequence===sequence\)refreshing=undefined/)
  assert.match(home, /mutationEpoch\+=1;deletedIds\.push\(item\.id!\)/)
  assert.match(home, /messages\.value=messages\.value\.filter\(message=>!message\.itemId\|\|!deleted\.has\(message\.itemId\)\)/)
  assert.match(home, /void refresh\(true\)\.catch\(showInlineError\)/)
})

test('note and reminder cards share safe creator-only long-press bulk deletion', async () => {
  const home = await readFile('src/pages/index/index.uvue', 'utf8')
  const bulkBar = await readFile('src/components/BulkSelectionBar.uvue', 'utf8')
  const toolbar = await readFile('src/components/BulkSelectionToolbar.uvue', 'utf8')
  const card = await readFile('src/components/SelectableCard.uvue', 'utf8')

  assert.match(home, /import BulkSelectionBar from/)
  assert.match(home, /import SelectableCard from/)
  assert.match(home, /class="header"><BulkSelectionBar v-if="selectionMode" class="header-selection"/)
  assert.match(home, /class="feed-controls" :class="\{'selection-controls-muted':selectionMode\}"/)
  assert.match(home, /@hold="startItemSelection\(i\)"/)
  assert.match(home, /@activate="handleCardClick\(i\)"/)
  assert.match(home, /@toggle="toggleItemSelection\(i\)"/)
  assert.match(card, /createHoldGesture/)
  assert.doesNotMatch(home, /@longpress/)
  assert.match(home, /if\(selectionMode\.value\)\{toggleItemSelection\(item\);return\}\s*detail\(item\)/)
  assert.match(home, /item\.owner===user\.value\.id/)
  assert.match(home, /对方创建/)
  assert.match(home, /#action>[\s\S]*?v-if="i\.kind==='reminder'"/)
  assert.match(home, /@touchstart\.stop @click\.stop="toggle\(i\)"/)
  assert.match(home, /showDeleteConfirmation\(targets\.length\)/)
  assert.match(home, /删除后无法恢复。只会删除由你创建的内容。/)
  assert.match(home, /for\(const item of targets\)/)
  assert.match(home, /request\(`\/items\/\$\{encodeURIComponent\(item\.id!\)\}`,'DELETE'\)/)
  assert.match(home, /部分内容未删除/)
  assert.match(home, /saveHomeSnapshot\(session,/)
  assert.match(home, /syncLocalReminders\(items\.value,user\.value\)/)
  assert.match(home, /syncHomeWidgetNotes\(items\.value\)/)
  assert.match(home, /function switchPage\(key:string\)\{exitSelectionMode\(\)/)
  assert.match(home, /<BulkSelectionToolbar v-if="selectionMode"[^\n]*\/>\s*<view v-else-if="\['notes','reminders','search'\]\.includes\(page\)&&!keyboardOpen" class="floating"/)
  assert.match(home, /<button class="add"/)
  assert.match(home, /onHide\(\(\)=>\{clearInterval\(timer\);cancelPendingHolds\(\)\}\)/)
  assert.doesNotMatch(home, /onHide\([^\n]*exitSelectionMode/)
  assert.match(home, /selectionSession!==String\(uni.getStorageSync\('session'\)\|\|''\)/)
  assert.match(home, /if\(user\.value&&!selectionMode\.value\)refresh\(\)/)
  assert.doesNotMatch(home, /function refresh\(\)\{if\(selectionMode\.value/)
  assert.match(home, /reconcileSelection\(i\)/)
  assert.match(card, /\.selected-card\{[^}]*border-color:#b8953d[^}]*box-shadow:/)
  assert.match(card, /\.selection-locked\{[^}]*background:/)
  assert.match(card, /\.selectable-card-content\{[^}]*min-width:0[^}]*flex:1/)
  assert.match(card, /\.selection-toggle\{[^}]*width:44px[^}]*min-width:44px[^}]*height:44px[^}]*min-height:44px/)
  assert.match(card, /<StatusIcon :checked="selected"/)
  assert.match(home, /<BulkSelectionToolbar v-if="selectionMode"/)
  assert.match(toolbar, /class="selection-delete"/)
  assert.match(toolbar, /class="selection-all"/)
  assert.match(toolbar, /\.bulk-selection-toolbar\{[^}]*position:fixed/)
  assert.match(bulkBar, /\.bulk-selection-bar button\{[^}]*height:44px[^}]*min-height:44px/)
})

test('the reminder editor requests WeChat authorization from save without a separate switch', async () => {
  const editor = await readFile('src/pages/editor/editor.uvue', 'utf8')
  assert.match(editor, /if \(wechatAuthorizationRequested\) wechatSubscribe = await requestWechatReminderAuthorization\(\)/)
  assert.doesNotMatch(editor, /@change="wechatChange"/)
  assert.match(editor, /不需要另开开关/)
  assert.match(editor, /“我们俩”会分别使用双方尚未消费的授权/)
  assert.match(editor, /无需另开设置按钮/)
  assert.match(editor, /wechatStatusRequest = request<\{ configured: boolean; templateId: string \| null \}>\('\/wechat\/subscription\/status'\)/)
})

test('paper notes expose the five requested tools and persist structured content', async () => {
  const editor = await readFile('src/pages/editor/editor.uvue', 'utf8')
  const structured = await readFile('src/components/StructuredNoteEditor.uvue', 'utf8')
  const detail = await readFile('src/pages/detail/detail.uvue', 'utf8')
  const server = await readFile('server/index.mjs', 'utf8')
  assert.match(editor, /action-label="headerActionLabel"/)
  assert.match(editor, /灵感纸/)
  for (const label of ['手写', '待办', '段落', '图片', '链接']) assert.match(structured, new RegExp(`label: '${label}'`))
  assert.match(structured, /<HandwritingPad/)
  assert.match(structured, /onMounted\(\(\) => \{[\s\S]*if \(!props\.blocks\.length\) \{\s*const block = paragraphBlock\(\)/)
  assert.match(structured, /<LedgerSummary v-if="ledgerSummary"/)
  assert.match(detail, /<StructuredNoteContent/)
  assert.match(server, /sanitizeNoteBlocks/)
})

test('paper note handwriting and todo rows remain directly interactive on mobile', async () => {
  const handwriting = await readFile('src/components/HandwritingPad.uvue', 'utf8')
  const statusIcon = await readFile('src/components/StatusIcon.uvue', 'utf8')
  const editor = await readFile('src/components/StructuredNoteEditor.uvue', 'utf8')
  const content = await readFile('src/components/StructuredNoteContent.uvue', 'utf8')
  const detail = await readFile('src/pages/detail/detail.uvue', 'utf8')
  const canvas = await readFile('src/components/canvas2d.ts', 'utf8')
  assert.match(handwriting, /<canvas\s+id="note-handwriting-pad"\s+type="2d"/)
  assert.match(handwriting, /@touchstart\.stop\.prevent="start"/)
  assert.match(handwriting, /@touchmove\.stop\.prevent="move"/)
  assert.match(handwriting, /@touchend\.stop\.prevent="end"/)
  assert.match(handwriting, /@touchcancel\.stop\.prevent="finish"/)
  assert.match(handwriting, /statusBarHeight/)
  assert.match(handwriting, /getMenuButtonBoundingClientRect/)
  assert.match(handwriting, /strokes\.push\(drawing\)/)
  assert.match(handwriting, /repaintInk\(board.context, board.rect, strokes\)/)
  assert.match(handwriting, /board\.handle\.toDataURL\(\)/)
  assert.match(handwriting, /emit\('save', image\)/)
  assert.doesNotMatch(handwriting, /emit\('save', image\)\s*emit\('close'\)/)
  assert.match(editor, /<HandwritingPad [^>]*:saving="busy"/)
  assert.match(editor, /key === 'handwriting' && canAddDrawing\(\)/)
  assert.match(editor, /await uploadImagePath\(path\)[\s\S]*insertBlocks\(\[drawing\]\)[\s\S]*handwritingOpen\.value = false/)
  assert.match(canvas, /uni\.createCanvasContextAsync\(/)
  assert.match(canvas, /handle\.getContext\('2d'\)/)
  assert.match(canvas, /context\.setTransform\(/)
  assert.match(canvas, /onUnmounted\([\s\S]*observer\?\.disconnect\(\)/)
  assert.doesNotMatch(canvas + handwriting, /renderjs|APP-PLUS|uni\.createCanvasContext\(|uni\.canvasToTempFilePath\(/)
  assert.match(statusIcon, /\.status-large\s*\{\s*width:\s*26px;\s*height:\s*26px;\s*flex-basis:\s*26px/)
  assert.match(statusIcon, /\.large-checked\s*\{\s*border-color:\s*#b8953d;\s*background-color:\s*#f7e7ad;/)
  assert.match(editor, /<StatusIcon :checked="Boolean\(block\.checked\)" size="large"/)
  assert.match(editor, /class="todo-row"[^>]*@click="toggleTodo\(block\.id\)"/)
  assert.doesNotMatch(editor, /<StatusIcon :done=/)
  assert.match(content, /emit\('toggle-todo',block\.id\)/)
  assert.match(detail, /async function toggleNoteTodo/)
  assert.match(detail, /@toggle-todo="toggleNoteTodo"/)
})

test('paper spacing and bare save use shared primitives with unambiguous WeChat taps', async () => {
  const header = await readFile('src/components/SubpageHeader.uvue', 'utf8')
  const editor = await readFile('src/components/StructuredNoteEditor.uvue', 'utf8')
  const content = await readFile('src/components/StructuredNoteContent.uvue', 'utf8')
  const status = await readFile('src/components/StatusIcon.uvue', 'utf8')
  const geometry = await readFile('src/styles/note-todo.css', 'utf8')
  assert.match(header, /margin-bottom:12px/)
  assert.match(header, /box-sizing:border-box/)
  const toolIcon = await readFile('src/components/NoteToolIcon.uvue', 'utf8')
  assert.match(editor, /<NoteToolIcon kind="save"/)
  assert.match(toolIcon, /kind === 'save'/)
  assert.match(toolIcon, /\.save-check\{width:11px;height:20px;/)
  assert.match(status, /\.status-outline\s*\{\s*border-color:\s*#494032;\s*background-color:\s*transparent;/)
  for (const component of [editor, content]) assert.match(component, /src="\.\.\/styles\/note-todo\.css"/)
  assert.match(geometry, /min-height:44px/)
  assert.match(geometry, /\.todo-row>button:first-child\{margin-left:-9px\}/)
  assert.match(geometry, /margin:0 9px 0 0/)
  assert.match(geometry, /\.full-page \.block\.block-todo\{margin:0;padding:0\}/)
  assert.doesNotMatch(editor, /@tap\.stop/)
  assert.match(editor, /:aria-pressed="Boolean\(block\.checked\)" @click\.stop="toggleTodo\(block\.id\)"/)
})

test('reader sheets lock the page and pagination labels are optically centered', async () => {
  const reader = await readFile('src/pages/reader/reader.uvue', 'utf8')
  assert.match(reader, /<page-meta :page-style="panelPageStyle"/)
  assert.match(reader, /@touchmove\.stop\.prevent/)
  assert.match(reader, /\.directory-button\{[^}]*display:flex[^}]*align-items:center[^}]*justify-content:center[^}]*padding:0/)
})

test('Android periodically syncs reminders targeted to either partner', async () => {
  const home = await readFile('src/pages/index/index.uvue', 'utf8')
  const native = await readFile('src/uni_modules/together-local-reminder/utssdk/app-android/LocalReminderNative.kt', 'utf8')
  const server = await readFile('server/index.mjs', 'utf8')
  assert.match(home, /configureBackgroundReminderSync\(\)/)
  assert.match(native, /SYNC_INTERVAL_MS = 15L \* 60L \* 1000L/)
  assert.match(native, /class ReminderSyncReceiver/)
  assert.match(server, /path==='\/reminders\/sync'/)
  assert.match(server, /reminderUsers\(item,data\)\.some/)
})

test('the profile shows the build version and release scripts separate native from hot updates', async () => {
  const profile = await readFile('src/pages/us/us.uvue', 'utf8')
  const vite = await readFile('scripts/vapor.mjs', 'utf8')
  const bump = await readFile('scripts/bump-app-version.mjs', 'utf8')
  assert.match(profile, /v\{\{ appVersion \}\}/)
  assert.match(vite, /VITE_APP_VERSION/)
  assert.match(bump, /mode === 'native'/)
  assert.match(bump, /update\.nativeMinVersion = version/)
})
