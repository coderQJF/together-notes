# 小记 · Vapor 迁移记录

## 覆盖安装

1. 从 0.11.x、1.0.0、1.1.0 或 1.2.0 升级时，直接覆盖安装，无需先回退。升级前尽量核对游客笔记、本机附件、待同步事项和游戏存档。源码和服务器的备份都不包含手机私有目录。
2. 使用原签名的 Android 1.3.0 完整 APK（构建号 43）。保留包名 `cn.coderf.togethernotes` 和 AppID `__UNI__10E8CA8`。若手机提示签名冲突或要求卸载，请取消。不要清除应用数据。
3. 首次启动会显示隐私确认页。阅读后同意才能进入首页和启动后台同步。先在离线状态核对旧内容，再联网核对账户、同步和共享。游客内容为空时先保留本机数据，不要执行注销、清除或重复导入。
4. 系统可能要求重新授权通知、闹钟和后台运行，也可能需要重新添加桌面卡片。一次提醒同时核对前台、锁屏、系统回收进程后点击通知的目标页面。

## 旧版与回退

- [0.11.3 远程备份分支](https://github.com/coderQJF/together-notes/tree/backup/pre-vapor-0.11.3-20261221) 对应提交 `96bf2a776f5e6168da189f69831cd71117f6ed6a`。旧 WGT 的 SHA-256 为 `efdf67c2ac5574c9e43604bbb4aecf8c19aa0301d2efa45ed1bf59e3313f28f6`。
- 原 `/app-updates/latest.json` 与 0.11.3 WGT 在 ECS 发布时单独保留并校验。1.0.0 只读 `/app-updates/vapor/android/latest.json`。未发布首个新 WGT 时该地址可能返回 404，应用会继续使用安装包中的资源。
- 旧 WGT 只能用于旧原生基座。安卓覆盖回退需从备份分支重新构建旧原生基座，使用原签名和更高 versionCode，先验证数据是否兼容。保留 Git 分支不等于能直接降级手机。
- 本次没有新增服务端数据库迁移。已有的 ECS 发布脚本在切换前会执行服务端备份。

## 兼容性和待验收事项

| 范围 | 本次处理 | 限制或验证项 |
| --- | --- | --- |
| Android | uni-app x Vapor 字节码，最低 API 23，目标 API 36，ARM64 和 ARMv7 | 首装、原签名覆盖、冷启动、返回键、登录和游客存储均需实机验证。未提供 x86 安装包 |
| Web | 5.39 内置 Web Vapor 编译器，单独的 QA 输出 | 编译器合并样式时有上游 `@import` 顺序警告。重点看原生输入框、软键盘、列表滚动和长按操作 |
| 微信 | uni-app x 的微信目标，保留原 AppID，样式隔离 2.0 | 微信使用小程序渲染器。真机登录、订阅授权、分享回流、录音、画布和上传审核需单独验证 |
| 本地数据 | 沿用原包名、AppID 和存储键。保留旧图片路径解析、提醒、卡片配置及存档 | 未在装有 0.11.3 的手机上验证旧缓存兼容性。无账号的游客记录不能由服务端恢复 |
| Android 样式 | 把网格改为弹性布局，为层级选择器添加直接类名，处理文本节点、按钮、行数和触控区域 | 5.39 原生端对媒体查询、伪元素、部分选择器、粘性定位和动画支持有限。部分间距、换行、缩略图比例和标题吸顶会有差异。饮水图标保留摇摆，逐帧波纹仅 Web 和微信启用 |
| 手写、附件与 AI | 画布统一导出 PNG，保存失败保留画布。语音、图片、TXT、下载和清理改用 x 与原生文件 API | 需真机验证录音授权、转写、相册、相机、生成图片预览、第三方文件管理器和旧附件。在线 AI 仍取决于已有后端服务 |
| 阅读、游戏、漫画 | Android 保留书架、阅读、游戏和漫画路由。阅读改用新画布测量，游戏接入独立原生 Activity | 需试验 TXT 编码、分页、翻页音、横屏返回、网页游戏与存档。漫画沿用调研页，本地 ROM 导入服务仍无独立 UI。上述路由不进入正式 Web 和微信 |
| 桌面卡片与提醒 | 复用原组件名及配置，适配多 Activity 和恢复回调 | Android 15 起部分 RemoteViews 轮播接口已弃用。系统电池策略、桌面图片、通知落点和后台调度需真机核对 |
| 其他平台 | 本次面向既有的 Android、Web 和微信 | 未发布 iOS、HarmonyOS NEXT 或其他小程序版本 |

## 1.3.0 图片、下载与跨端回归

- 上传照片时仅传图片内容和 MIME 类型。生成图引用只用于当前对话中已有的生成结果。检查相册选图、预览、移除、连续两次生成及保存后重开。
- Android 新增原生下载模块，需完整 APK。离开游戏列表后由应用继续下载，返回时同步进度。系统终止进程后，重新点按可续传。下载结束校验大小及摘要，点按后才进入游戏。
- 灵感纸键盘偏移扣除系统已缩小的可视区域，计入仍在屏幕内的导航栏。检查手势导航、小屏和横竖屏切换，确保六个工具按钮及文字完整可见。
- 微信开发者工具、预览和上传均关闭二次 ES6 转换。回归时需使用登录状态，检查接口返回、长页滚动和胶囊位置。自动截图可能漏掉原生画布，饮水和手写需同时核对模拟器窗口。

## 1.2.0 页面适配

Android 将普通自定义按钮编译为包含图标和标签的可点击视图，保留原生隐私授权按钮。样式转换器按组件显式字号和颜色处理文字。13 个子页在安全区导航下独立滚动，首页、对话、饮水和阅读器保留各自的滚动区。底栏、搜索范围和赛事分类共用 JellyTabs。

页面回归检查覆盖 320、390 和 430 三种宽度。Android 模拟器使用独立测试包和示例数据检查布局，重点包括长模型名、置顶标签、底栏未读数和滚动后子页返回按钮。网页端用 `npm run qa:mobile` 检查页面宽度和可见文字、按钮边界，用 `npm run qa:reader` 单独检查书架和阅读器。网页阅读器仅用于测试。模拟器检查未覆盖华为真机字体设置、在线模型回复和实际游戏运行。

## 1.1.0 安卓启动修复

在 Android 16 模拟器上，首次安装 1.0.0 和从 0.11.0 覆盖安装 1.0.0 均在加载 `app-service.js` 时退出。日志显示 `Invalid regular expression: /\p{Mark}/u: Invalid property name`。阅读器与首屏共用启动脚本，脚本解析失败会阻止应用启动和热更新检查。

阅读器现在按运行时能力选择字符匹配方式。Android 编译产物、APK 与 WGT 的检查会拦截启动脚本中的 Unicode 属性正则字面量。隐私页监听原生授权状态，确认已同意后进入首页。

在上述模拟器上覆盖安装修复包，确认隐私页可显示，同意后可进入游客首页，强制停止进程后冷启动可直接回到首页。安装时间未变。360 dp 宽的首页右侧仍有部分内容被截断。尚未验证真实手机上的旧版游客数据、附件和存档。

1.1.0 APK 与旧版签名一致，SHA-256 为 `4a820a999d050095e4c03339eeef9781f9b790dacc1356479e1b6178ba5cada4`。

## 1.0.0 验证记录

- Windows 本地使用 Node 24 完成依赖安装、类型检查和 222 项测试。HBuilderX 5.39 编译 Web、微信及 Android。Linux 远端也已完成三端编译。
- Android 使用官方 5.39 离线 SDK 独立构建两次，未签名 APK 的 SHA-256 一致。已核对 209 项资源（含 160 个字节码文件）、五个原生模块、两种 ARM 架构、权限、图标、签名和 ZIP 对齐。安装包证书与保留的历史签名 APK 一致。没有连接可用的真机，以上结果不包含安装和运行验证。
- Web 分批检查了 76 个页面与宽度组合，375 像素宽度下有 55 个场景，320、390、430 像素宽度下各有 7 个重点场景，均未发现页面横向溢出。5 个搜索场景的范围按钮为 56 × 38，喝水分享的输入框为 150 × 36，触控区域偏小。Edge 长时间单批自动化偶有超时，改为分批完成。构建仍有两条样式导入顺序警告。
- 微信和 Web 生成 14 个正式页面，Android 生成 20 个页面（包括隐私确认页）。微信开发版上传后仍需在微信后台完成体验验证和审核流程。
- 安装包 SHA-256 为 `b98dc20f097a8068e5fccaae987cb6aec2b4705cb8f765a796b320e4950e7405`。

## 编译和发布

采用 [DCloud 升级指南](https://doc.dcloud.net.cn/uni-app-x/uniapptox.html) 和 [官方 Android Vapor SDK](https://doc.dcloud.net.cn/uni-app-x/native/download/android.html) 对应的 HBuilderX 5.39.2026120809。Node 使用 24。工具链安装脚本支持 Windows x64 与 Linux x64，下载官方归档并检查 SHA-256。已安装同版工具链时也可设置 `HBUILDERX_HOME` 指向包含 plugins 的目录。

```powershell
npm ci
npm run install:hbuilder
npm run type-check
npm test
npm run build:h5
npm run build:mp-weixin
npm run build:app
npm run qa:mobile
```

源码入口为 `src/main.uts` 和 `src/App.uvue`。编译会从同一套源码生成各平台独立工程，注入公开配置并适配样式。通过 `npm run prepare:vapor` 可单独生成 `dist/vapor/project` 供 HBuilderX 打开。请修改 src 下的源文件，重新生成工程。构建时按平台检查 `dist/vapor/android-css-review.json` 中记录的原生样式替代项。正式包不注入 QA 登录参数。

升级到 1.1.0 需完整 APK。离线打包使用同版本 SDK、JDK 17 或更高、Android SDK 36 和 Gradle 9.2.1。签名资料仅从忽略提交的本地配置读取。Android 构建脚本会校验 AppID、包名、签名指纹、版本、原生组件、ABI 和字节码。不要把证书、私有配置、业务数据库或测试会话放入仓库。

配置 `ANDROID_HOME`、`GRADLE_HOME`、`JAVA_HOME` 和 `UNI_APP_X_ANDROID_SDK` 后可生成独立的 Gradle 工程。最后一个变量指向解压后的官方 Vapor SDK 根目录，目录中包含 `SDK/libs` 和 `plugins`。Windows 下使用以下命令。

```powershell
node scripts/prepare-android-offline.mjs --assemble
# 将上一步打印的 ANDROID_UNSIGNED_APK_PATH 设置为环境变量，再使用原证书签名
npm run package:android-beta
```

签名检查使用完整 HBuilderX 的 app-safe-pack 和 JDK，精简版编译工具不包含这些依赖。可设置 `JAVA_64_HOME`、`APKTOOL_JAR`、`APKSIGNER_JAR` 和 `ZIPALIGN_PATH` 指向本地工具。签名包位于 `dist/release/apk`。已签名的包不得作为未签名输入。

相册选择使用系统选择器，排除读取电话状态、精确定位、读取旧外置存储、读取照片、读取视频和读取所选媒体六项权限。写外置存储仅用于 Android 9 及更早系统的相册保存。摄像头、录音、通知和闹钟仅在需要相应功能时使用。

后续纯资源升级先执行 `npm run version:hot`，用 HBuilderX 导出官方 `__UNI__10E8CA8.wgt`。本地校验时放入 `dist/vapor/project/unpackage/release/app-android` 并执行 `npm run package:app-update`。发布流程读取同仓库对应版本的 GitHub Release 附件。原生模块、签名、SDK 或编译规则发生不兼容变化时需要重新发完整安装包。
