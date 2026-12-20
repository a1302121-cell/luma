# 映屿 Luma · 项目状态（每轮必读，每轮必更新）

## 下一窗口续接（2026-12-20 23:20 更新）

- **工程：`/root/Luma_build`，git master，HEAD `0de22b4`**。
  - **git 历史已于 2026-12-20 重写**：公开期间 `tests/emby_live.sh` 曾含真实 Emby 地址与用户名，已用 git-filter-repo 从全部历史删除、干净版（只读 `EMBY_BASE`/`EMBY_USER`/`EMBY_PW`）重新提交并强推。新历史从 `0de22b4` 起，旧 clone 已全部删除重 clone。**不要在任何旧 clone 上 pull 再 push**，否则旧历史会被推回去。
  - 推送：`git -c credential.helper='!f() { echo username=x-access-token; echo password=$GH_TOKEN; }; f' push origin master`（token 不要写进 remote URL/config）。
  - 仓库已公开；旧历史里那个 Emby 账号密码为空，**已提醒小帅更换服务器上的密码**。
- **最新交付：v0.11.48（构建 88）**
  - IPA：`/var/minis/shared/Luma/releases/Luma-0.11.48-build88-unsigned.ipa`（37,063,114 字节），SHA-256 `83ce2a0bd44bd53aac74b57e68a9b1637f96a4183a93d9edbc7ba7d283cdd677`，MinOS 17.4，AetherLibav 框架 22，git `11ad6d2`，CI run `50639641610` success。
  - 内容：Emby 详情页服务器/线路卡改为潮汐玻璃中性色调（白 4% 底 + 白 8% 描边、16pt 圆角、薄荷绿状态点与胶囊），范围胶囊/季按钮/视图切换/媒体信息卡/折叠卡/剧集卡/季弹层统一玻璃底；选中态由暖金改桃粉珊瑚；`tidal.css` 补 `::-webkit-scrollbar{display:none}` 兜底（v0.11.47 已在 `main.m` 关闭 WKWebView 滚动指示器）。
  - 验证：`node tests/emby.test.cjs` 23/23，`sh scripts/test_frontend.sh` overall_fail=0。**真机未验证**。
- **近期版本**：v0.11.46(86) 详情页头图通到屏幕顶部（`#overlay .page.embyDetail{padding-top:0}`）；v0.11.47(87) 隐藏滚动条 + 剧集卡进度条改细线、卡片实底；v0.11.48(88) 玻璃质感统一。IPA 全部在 `/var/minis/shared/Luma/releases/`。
- **待真机验收**：详情页玻璃块观感、滚动条是否彻底消失、头图顶部、范围胶囊等宽、切换图标居中；更早的播放器改动（v0.11.29~v0.11.35：Aether 换集、音轨字幕、锁屏、选集分页等）也未逐项真机验收。
- **测试/构建/环境**
  - 版本：`sh scripts/bump_version.py X.Y.Z build`；构建：`sh build.sh`；测试：`sh scripts/test_frontend.sh`（15 套件）、`node tests/emby.test.cjs`、`sh scripts/test_mkv_remux.sh`。
  - 本机无 swiftc，Swift 只能靠 CI 编译；ObjC 用 `clang -fsyntax-only -target arm64-apple-ios16.0 -isysroot iPhoneOS16.5.sdk ...`（SDK 就在工程根，桩头在 `/tmp/swiftstub`）。
  - CI：`runs-on: xcode-27`，push 到 master 触发；取包 `cd /root && sh get_ipa.sh <run_id> <输出目录>`。
  - 坑：同一文件并行 `file_edit` 会互相覆盖，必须串行；共享目录删旧包会被文件保护拦（先下载到临时目录再拷入）；`node` stdout 接管道会丢，重定向到文件再读。
- **最新真机问题：RM 片源不能播放（已定位，非 App bug，未改代码）**：Emby 未开转码权限 + iOS 不支持 RM/RV40/Cook。方案：管理员开转码；或细化错误文案；本地 FFmpeg/VLCKit 解码暂不建议。

## 历史续接（2026-12-20 05:00）

- **最新交付：v0.11.33（构建 73）**
  - IPA：`/var/minis/shared/Luma/releases/Luma-0.11.33-build73-unsigned.ipa`（37,054,482 字节），SHA-256 `b5bd4bdc9c358a62cb5f7cf183a1f8481fa63cd157f9471c5bf5cb692709a7b8`，AetherLibav 框架 22，git `7124b9c`。
  - 内容：换集时弹「Swift.CancellationError」的修复。根因在 `Luma/AetherKernel.swift`：`load` 开头 `loadTask?.cancel()`、`stop()` 也 cancel，而 catch 把取消当真实错误上报给 `AetherScreen`，后者复位 `switchingSource` 并弹框。现在 catch 先判 `Task.isCancelled` 静默返回；`CancellationError`/`URLError.cancelled` 但任务未被取消（引擎内部拆旧管线）则重试一次；其余错误才上报。
  - 未真机验证：Aether 换集是否恢复。
- **历史交付：v0.11.32（构建 72）**
  - IPA：`/var/minis/shared/Luma/releases/Luma-0.11.32-build72-unsigned.ipa`（37,053,118 字节），SHA-256 `3938314e72c9e7320edff5c891c5ec9f53980fdc30257f1c1f0f3200e57c64b0`，plist 0.11.32/72，MinOS 17.4，AetherLibav 框架 22，git `2c4ae96`。
  - 背景：真机反馈 v0.11.31 上 Aether 内核换集按钮与选集面板仍不能切换。静态排查未能定位到必然成因，因此修「卡死状态 + 静默失败」：
    - `Luma/main.m` `switchToEpisode:`：守卫命中时打印诊断日志（stopping/inPlace/上一集切换时长/同集短路）；`switchingInPlace` 在 Aether 页残留超过 8 秒视为过期并自愈；`episodeSwitching` 45 秒窗口缩到 8 秒；Aether 分支成功后启动 16 秒看门狗，若 `playbackContext` 未更新则复位标志并打印日志。
    - `Luma/AetherScreen.swift`：`switchTo` 记录 `pendingSwitch` 与 `switchAttempt`，新增 `scheduleSwitchWatchdog`：换源后 8 秒仍未进入 playing/paused 时 `kernel.stop()` 并用同一 URL/起点重载一次；仍未成功则复位 `switchingSource` 并打印日志。
  - 验证：`main.m` arm64 语法检查 MAIN-OK；`sh scripts/test_frontend.sh` 15 套件 `overall_fail=0`；CI run `50534917580` success；二进制含 `Luma switch skipped`、`Luma Aether switch`、`scheduleSwitchWatchdog` 等 11 处。
  - 未真机验证：Aether 换集是否恢复。若仍失败，下一步应加屏上诊断（把换集日志显示在播放页角落）以取得真机现场。
- **历史交付：v0.11.31（构建 71）**
  - IPA：`/var/minis/shared/Luma/releases/Luma-0.11.31-build71-unsigned.ipa`（37,049,380 字节），SHA-256 `543e2b6a92061b8ffee31412d30aca76981463998b769fd0164ac5c8494c08d4`，plist 0.11.31/71，MinOS 17.4，AetherLibav 框架 22，git `a65faff`。
  - 内容：① 换集（下一集/选集）在当前播放页内完成，不再 dismiss 重开：系统内核直链换集复用播放器与控件（`reuseScreenForURL`）；新集需本机重封装/代理时，新流就绪后才替换播放项（`switchRemuxInPlaceTo:`/`switchProxyInPlaceTo:`，`switchSerial` 代次防旧回调），失败恢复旧集会话继续播放（`restoreSessionAfterFailedSwitch`、`inPlaceSwitchFailed:`）；换集前按当前位置结束旧集会话，避免「请先关闭当前播放器」。② Aether 换集：`AetherScreen.switchTo` 先 `kernel.pause()` 再 `kernel.load`，`switchingSource` 期间忽略旧源 ended；换集卡住 45 秒后可重试。③ 去掉锁定按钮右侧 AirPlay 按钮，锁定按钮移到右上角（right-14）并加入 `hitTest`。
  - 验证：`main.m`/`Overlay.m` arm64 语法检查通过；`sh scripts/test_frontend.sh` 15 套件 `overall_fail=0`；CI run `50531590311` success；二进制含 `switchRemuxInPlaceTo:`、`switchProxyInPlaceTo:`、`inPlaceSwitchFailed:`。
  - 未真机验证：两种内核各换一次集的表现、Aether 换集是否真正生效、锁定按钮点击效果。
- **历史交付：v0.11.30（构建 70）**
  - IPA：`/var/minis/shared/Luma/releases/Luma-0.11.30-build70-unsigned.ipa`（37,049,725 字节），SHA-256 `1141a6b9d3d230d01f2ec68ce4a1377d07072f058cb00689db01013cc1dd5bdb`，plist 0.11.30/70，MinOS 17.4，AetherLibav 框架 22，git `72b9a08`（功能提交 `06b7dbc`）。
  - 内容：① 选集无感切换：Aether 内核在同一播放页换片源（`AetherScreen` 新增 `switchToURL:headers:startAt:title:`，`AetherKernel` 原位切源），不关页、不重建控件；先按当前位置结束旧集会话，失败恢复旧集会话并提示。系统内核直链播放选集时在原页替换 `AVPlayerItem`（`reuseScreenForURL`），新集需本机重封装/代理/Aether 时先撤旧页再走原流程。② 锁屏按钮移到顶部工具行（与 AirPlay 同行），不再与右上角倍速/字幕/弹幕按钮组重叠。
  - 验证：`main.m`/`Overlay.m` arm64 语法检查通过；`sh scripts/test_frontend.sh` 15 套件 `overall_fail=0`；CI run `50511811406` success；二进制符号含 `reuseScreenForURL`、`switchToURL:headers:startAt:title:`、`switchingInPlace`。
  - 未真机验证：Aether 换集表现（画面/进度/音轨重置）、系统内核换集控件保持、锁屏按钮新位置。
- **历史交付：v0.11.29（构建 69）**
  - IPA：`/var/minis/shared/Luma/releases/Luma-0.11.29-build69-unsigned.ipa`（37,043,722 字节），SHA-256 `3d8b2ee68ef626c41d95b721dd4cc039299144828dcef010af2d934a197ecea4`，plist 0.11.29/69，MinOS 17.4，AetherLibav 框架 22，git `25baaa9`（功能提交 `16c3be5`）。
  - 内容：播放器功能补全一批：Aether 内核音轨/字幕菜单（含从文件导入外挂字幕）、锁屏与控制中心「正在播放」及远程命令（播放/暂停/上一集/下一集）、播放器内选集面板与上一集/下一集、播完自动连播（防重复触发）、加载与播放期间屏幕常亮、画面水平滑动快进/快退（`Overlay.m` pan 方向锁 + 时间 HUD；上下滑仍为亮度/音量）。
  - 验证：`Overlay.m`/`main.m` arm64 语法检查通过；`sh scripts/test_frontend.sh` 15 套件 `overall_fail=0`；CI run `50501482517` success；二进制符号含 `updateEpisodeControlsWithAvailable:onEpisodes:onPrevious:onNext:`、`selectSubtitleTrackAt:`、`MPNowPlayingInfoPropertyElapsedPlaybackTime`。
  - 本文档下方「最新交付：v0.11.17」等段落是历史记录，不代表当前版本；最新 IPA 以上方 v0.11.29 为准。
  - 未真机验证：Aether 轨道菜单/外挂字幕导入、锁屏信息与远程命令、选集面板与自动连播、常亮、水平滑动手感。
- 工程根 `/root/Luma_build`（git master，HEAD 见 `git log -1`）。先读本节、`TASKS.md`（TASK-30~34），再看下方历史定位。
- **历史交付：v0.11.17（构建 57）**
  - IPA：`/var/minis/shared/Luma/releases/Luma-0.11.17-build57-unsigned.ipa`（26,176,323 字节），SHA-256 `0f6e191fefc23b340ec3ec413aba1cccb3d84309f800a991958143a11d409d45`，plist 0.11.17/57。
  - 内容：起播失败诊断与详情页常驻提示。`Luma/EmbyPlayback.inc` 新增 `playbackUnavailableMessageForSources:force:`：按首媒体源列出容器/视频/音频编码（如 `RM / RV40 / COOK`），区分「服务器未开启转码 / 无转码地址 / 兼容 HLS 转码流失败」给出中文建议；无 PlaySessionId 单独提示。`emby.js` 起播失败时把错误存 `layer.playError`（`{id,text}`），详情页在该集播放按钮上方以 `embyNotice embyPlayError` 常驻展示，切集/重新起播清空；`app.js` toast 时长按文本长度自适应（1.9~9s），`tidal.css` 增加 `embyPlayError` 样式。
  - 验证：`node tests/emby.test.cjs` 23/23（新增 1 用例覆盖详情页提示+重试清除+切集清除）；`sh scripts/test_frontend.sh` 15 套件 `overall_fail=0`；`sh scripts/test_mkv_remux.sh` ALL PASS；IPA ZIP/plist/散列/二进制符号（`playbackUnavailableMessageForSources` 2 处、`embyPlayError` 1 处）校验通过。
  - 未真机验证：RM 片源错误文案在详情页展示、toast 时长、重试/切集清除观感。
- **v0.11.16（构建 56，仍待真机验收）**
  - IPA：`/var/minis/shared/Luma/releases/Luma-0.11.16-build56-unsigned.ipa`（26,174,425 字节），SHA-256 `650bba322a327d8072e909f16cb26495992301c4d3785f5768aa8f5f88b047e8`，plist 0.11.16/56，git `bf4d1ca`。
  - 内容：播放器“先弹占位屏、准备完成复用起播”（`Luma/main.m` 的 `presentLoadingScreen:`/`cancelLoadingPlayback`；`start:` 当 `loadingScreen && screen` 复用占位 AVPlayer 的 item；加载期间把 loading 覆盖层置顶，首个有效时间/开始播放后隐藏；准备失败关闭占位屏再报错；取消停 remux/proxy 后 dismiss 并 `finish`）。
  - 未真机验证：占位屏弹出延迟、加载态切换、取消按钮、复用屏起播观感。
- **v0.11.13~v0.11.15 播放器改动（均已构建交付，真机仍需验收）**
  - `db1170c` v0.11.13（构建 53）：`Remux.m` 自适应 Range 预取（512KB~4MB）+ `MkvRemux.c` 按码率估算字节跳跃 seek（`estBps`、`resync_cluster()`）。
  - `c78d69e` v0.11.14（构建 54）：真机报“读取 Emby 视频流超时”回归：块上限 2MB、自适应预取+短宽限+512KB 同步兜底、超时调宽。
  - `8627ded` v0.11.15（构建 55）：彻底移除后台预取/并发状态，回到单连接串行读取；`fetchRangeAt` 用 NSURLSession dataTask+completion、请求头 `Accept-Encoding: identity`、`timeoutIntervalForRequest=300s`、资源 10min；失败重试减半（512KB→256KB）；`_chunkSize` 512KB 起，单块 <15s 翻倍到 2MB，>45s 减半到 256KB，seek 重置；起播准备超时 90s、`embyPlay` 桥接 105s；`app.js`/`icons.py` 版本同步。
  - 注意：v0.11.14/v0.11.15 当时因手机共享目录 WebDAV 超时未落到 `/var/minis/shared/Luma/releases/`，只通过手机 `/var/minis/browser/` 文件交付；当前共享最新包只有 v0.11.16。
- **UI 现状（v0.10.0~v0.11.12）**
  - 已按潮汐玻璃原型统一：`Luma/Web/tidal.css` + `proto.css` + `look.css`；首页轮播英雄卡、探索搜索内联过滤、继续观看独立分段页（继续/历史/收藏）、模块中心分区、Emby 页样式、底部导航胶囊无底无阴影（58px 宽、图标珊瑚发光）、页面顶部安全区、禁缩放/长按选择、搜索输入框光晕修复等。
  - 前端回归 15 套件（`sh scripts/test_frontend.sh`）均为 `overall_fail=0`。
- **最新真机问题：RM 片源不能播放（已定位，非 App bug，未改代码）**
  - 小帅发来两张《爱情万万岁》第 1 集播放错误截图。Probe 结果：item `319139`，容器 `rm`，视频 `RV40` 624×352，音频 `Cook` 44100Hz 2ch，文件约 281MB；iOS AVPlayer 不支持这两种编码，本机 MKV 重封装只覆盖 H.264/HEVC + AAC/AC3/EAC3。
  - Emby PlaybackInfo 返回 `SupportsDirectPlay=true/SupportsDirectStream=true/SupportsTranscoding=false`。实际用户策略：`EnableVideoPlaybackTranscoding=false`、`EnableAudioPlaybackTranscoding=false`、`EnablePlaybackRemuxing=false`（`IsAdministrator=false`）。
  - 手动请求该集转码 HLS：master 200（5 行）、variant 200（644 段），但首个 `.ts` 分片 400 `Value cannot be null (Parameter 'key')`；说明服务器没启动转码任务（不是客户端参数问题）。App 已有服务器转码路径（`EmbyPlayback.inc` 处理 TranscodingUrl），管理员开启“允许视频/音频转码”并保存后应可自动走 HLS，不需要改 App。
  - 下一步可做：把该错误文案进一步细化（识别 rm/RV40/Cook 且显示“当前 Emby 账号未开启转码权限”）；若服务器不允许转码，只剩客户端内置 FFmpeg/VLCKit 解码 RM 的路线（包体/许可成本大，暂不建议）。
  - 临时探针文件在 `/root/emby_*.sh`、`/tmp/emby_user.json`、`/tmp/pi_live.json` 等（含会话/账号信息，勿提交仓库，勿外传）。
- **测试/构建/环境**
  - 版本：`sh scripts/bump_version.py X.Y.Z build`（实际是 sh 脚本）。
  - 构建：`sh build.sh`（改动态/大 C 单元后若 OOM，先手动 `clang -O0 ... -c` 预编 `.o` 再跑 build）。
  - 测试：`sh scripts/test_frontend.sh`（15 套件）、`sh scripts/test_mkv_remux.sh`（ALL PASS）；C 单测 `clang -O0 -I Luma -o /root/xxx tests/xxx.c Luma/xxx.c`。
  - 原生语法/类型检查：`clang -target arm64-apple-ios16.0 -isysroot <iPhoneOS SDK> ... -fsyntax-only`；`main.m` / `Remux.m` 曾用此验证。
  - 机器：阿里云 1.8GB 内存，执行器偶发“已停止/未及时启动”，长命令拆小、失败隔 60~120s 重试；C 大文件务必 `-O0`；本仓库无默认 git 身份，提交用 `git -c user.name="Minis Bot" -c user.email="minis@local" commit`。
  - 无头浏览器（Chromium/Firefox）在本机崩溃，不能用网页截图；前端预览用 `browser_use` 打开 `minis://workspace/Luma/tidal/index.html`，或真机截图 + PIL 处理。
  - 大文件传共享目录走 WebDAV 易超时；可重试 `cp`（v0.11.16 重试成功），或电脑 `python3 -m http.server 8088` + 手机 `minis-browser-use fetch` 拉到 `/var/minis/browser/`（注意手机访问电脑公网 IP）。
- **待办优先级**
  1. 等小帅反馈 v0.11.16 播放器占位屏/起播速度真机效果，以及 v0.11.13~15 卡顿/拖动是否解决。
  2. RM 错误文案细化已做（v0.11.17），等真机确认文案可读性；仍需管理员开启转码才能真正播放 RM 片源。
  3. TASK-30/31 真机验收：连续播放 ≥3 分钟不卡、拖动 5/20/40 分钟 ≤3s 出画；TASK-33 播放体验（缓冲提示、自动下一集、倍速、音轨/字幕菜单等）。
  4. 后续收费精品化/UI 细节继续按 `TASKS.md`。

## 历史续接（2026-12-17 23:50）

- 工程根 `/root/Luma_build`（git master）。先读本节与 `TASKS.md` 的 TASK-30~33。
- 小帅决定（22:10 起）：收费暂缓，**先统一 UI，再修播放器**；在 A/B/C 三套方向中选了 **C「潮汐玻璃」**（23:24）。
- 最新交付 **v0.10.2（构建 28）**：`minis://shared/Luma/releases/Luma-0.10.2-build28-unsigned.ipa`，26,159,661 字节，SHA-256 `ffc323f82031893ed837b78b90585b6b518add2c6ce8e9cf3b4d81504fa8476a`，plist 0.10.2/28，git `8c585ba`。首页布局按潮汐玻璃原型重排（`app.js` home + `tidal.css` 末尾覆盖）：问候头（时段·日期·「小帅，今晚看点什么」）+ 工具圆钮；搜索胶囊入口；内嵌 30px 圆角英雄卡（350×437）；快捷胶囊行（继续观看/全部片库/我的片单/Emby 媒体库（未加载 emby 时为模块中心））；精选短片改二列网格；主题片单保留横滑。其余功能与 v0.10.1 相同（播放器卡顿/拖动未修）。
- 上一版 **v0.10.1（构建 27）**：`minis://shared/Luma/releases/Luma-0.10.1-build27-unsigned.ipa`，26,158,752 字节，SHA-256 `b4b931b9093521a846cb6e5b46309d226dd61f4889d5710b6f90a942c6fc1123`，plist 0.10.1/27；修正潮汐玻璃主题细节。
- 本机在线预览（真实前端拷贝，仅本会话）：`minis://workspace/Luma/tidal/index.html`（预览目录复制了最新 `tidal.css`）。
- v0.10.1 细节修正（`Luma/Web/tidal.css`）：详情页主/次按钮统一 48px 高；主视觉圆点按钮统一 48px 高与操作区垂直对齐；搜索栏聚焦态珊瑚描边；页面级标题统一 28-30px 等（详见 git diff）。WebKit 预览逐页量过首页/片库/搜索/详情/选集/模块中心：左右边距均 20px，输入框 45/48px 高，列表/按钮无溢出。
- 回归：`sh scripts/test_frontend.sh` 15 套件全过（overall_fail=0）；IPA ZIP/plist/散列校验通过。
- 下一步：
  1. 等小帅预览反馈潮汐玻璃（配色、圆角、毛玻璃、字号、导航、详情页等），按反馈迭代；若定稿，同步到原生播放器覆盖层 `Luma/Overlay.m` 配色（珊瑚橙 #ff7e6b / 薄荷绿 #6fe0c2 / 深海蓝 #070c18），并截屏自测真机界面。
  2. 之后修播放器：`Remux.m` Range 块 256KB→4MB（或后台预取双缓冲）+ 解析尾部 Cues 秒级 seek（详见下方「v0.9.9 真机定位」），目标 v0.10.1；未真机验证不宣称修复。
- 测试/构建：`sh scripts/test_frontend.sh`（15 套件）、`sh scripts/test_mkv_remux.sh`、C 单测 `clang -O0 -I Luma ...`；构建 `sh scripts/bump_version.py X.Y.Z build` → `sh build.sh` → 复制新文件名到 `/var/minis/shared/Luma/releases/` 并核 SHA-256/plist。环境仍为阿里云 1.8GB，易掉线，长命令拆开；仓库无默认 git 身份，提交加 `-c user.name="Minis Bot" -c user.email="minis@local"`。

## 历史续接（2026-12-17 22:20）

- 旧记录保留如下，最新状态以上一节为准。

- 工程根 `/root/Luma_build`（git master，HEAD `86d614a`；本轮只新增 STATE/TASKS 文档与诊断记录）。先读本节、下方「v0.9.9 真机定位」，再读 `TASKS.md` 的 TASK-10、TASK-30~。
- 最新已交付仍是 v0.9.9（构建 25）：`minis://shared/Luma/releases/Luma-0.9.9-build25-unsigned.ipa`，SHA-256 `88c4c5cf2f2d54dcd6143b1fc6b04ef8fd97e79a148e864d7d27573fb901d735`。
- ⚠️ 更正：核对 `a0c551d` 发现，原 STATE/TASKS 写的 v0.9.9 六项改动（1MB Range 归并、40 描述符/32MB 在途、25/50ms 自适应、首段 5 秒、黑顶条、去占位层）**不在源码里**；`a0c551d` 实际只改了 `MkvRemux.c` 2 处 Cluster 时间码 be_sint→be_uint、`Remux.m` 发布门槛改回 2 段、版本号/文档。Range/缓冲仍是 256KB 串行拉取。已向小帅说明，v0.9.9 没有实际修到卡顿。
- 真机反馈（v0.9.9）：《安乐传》**第 1 集、Wi-Fi、仍卡（约 7 秒处），拖动也卡**。
- 根因已实测确认（见下节）：Emby 直链每个 Range 请求固定 TTFB 约 1–2.5s；`Remux.m` 每次只拉 256KB 且串行 → ~135KB/s，而该集码率 5.12Mbps（≈640KB/s），重封装速度只有码率的 1/5。初始攒 2 段（约 8 秒）后开播，约 7 秒耗尽缓冲就卡；拖动深 seek 逐 Cluster 各发一次 Range，极慢。文件尾部有 Cues（`1C 53 BB 6B`）可做秒级 seek。
- 下一步（待小帅定顺序：先 UI 统一 or 先交 v0.9.10）：
  1. `Remux.m`：Range 块 256KB → 4MB（实测 4MB≈1.4–1.5MB/s，8MB≈2.5MB/s），必要时后台预取下一块双缓冲；目标 ≥2× 码率。
  2. seek：解析 MKV 尾部 Cues → 目标关键帧绝对 byte offset 直接起读（给 C 入口加起始偏移），只做少量 Cluster 校正；不再逐 Cluster 拉流。
  3. 验收：真机《安乐传》第 1 集连续播 ≥3 分钟不卡，拖动到 5/20/40 分钟 ≤3 秒出画；未真机验证不宣称修复。
- 用户方向（22:10）：要做**收费精品产品**，先整体统一 UI，再修播放器；完整清单见本轮回复与 `TASKS.md` 新增「里程碑 M6 · 收费精品化」。
- 测试命令：`sh scripts/test_frontend.sh`（15 套件 139 项）、`sh scripts/test_mkv_remux.sh`（ALL PASS）、`clang -O0 -I Luma -o /root/playback tests/playback.c Luma/Playback.c`（其余 C 单测同理，必须 `-O0`）。
- 构建：`sh scripts/bump_version.py X.Y.Z build`（实为 sh 脚本）→ `sh build.sh` → 复制新文件名到 `/var/minis/shared/Luma/releases/` 并核 SHA-256/plist。
- 环境：阿里云 1.8GB 内存，执行器/构建易掉线，长命令拆开、失败后 60–120 秒重试；本仓库默认无 git 身份，用 `git -c user.name="Minis Bot" -c user.email="minis@local" commit`。

## v0.9.9 真机定位（2026-12-17 22:20，实测 Emby）

- 源：Emby 服务器 `<Emby 服务器>`，《安乐传》Series 257205，第 1 季第 1 集 item `336084`（MediaSourceId `mediasource_336084`）。容器 mkv，1,758,646,398 字节，时长 2748.576s；视频 h264 Main 1920×1080 5,118,712 bps；音频 eac3 128kbps stereo；字幕 6 条 subrip；PlaybackInfo：SupportsDirectStream=true，SupportsTranscoding=false → App 走 LocalRemux。
- 关键帧：`ffprobe -skip_frame nokey` 前 36 秒关键帧 pts 0,2,4,6,8,10,12…（基本每 2 秒；个别 1.0/1.52/7.04/34.84）。重封装 `targetNs`=4s → HLS 段约 4–6 秒，起播门槛 2 段 ≈ 8 秒缓冲。
- 直链 Range 实测（本机到 Emby，同一 URL + X-Emby-Token）：
  - 256KB 串行 × 12：~1.7–2.5s/次，合计约 135 KB/s（TTFB 约 1.0s，固定开销主导）。
  - 单请求吞吐：1MB≈2.0s（~0.5MB/s）、2MB≈2.4s（~0.86MB/s）、4MB≈2.7s（~1.4–1.5MB/s）、8MB≈3.2s（~2.5MB/s）、20MB≈5.5s（~4.7MB/s）。
  - 4 路并行 1MB 每个反而 4.5s（总 ~0.77MB/s，不如单路 4MB）→ 不要靠多并发，靠大块。
- `Remux.m` 现状：`LUMA_REMUX_CHUNK`=262144，`fetchRangeAt:...` 用同步信号量等一个 dataTask，一次只缓存 256KB；`readBytes` 不在缓存就阻塞拉下一块。开播后重封装产能 ≈135KB/s，只有码率 ~1/5 → 初始 8 秒放完（约 7 秒时）耗尽、卡住。拖动：`remux_run` 从文件头逐 Cluster 跳过找目标时间，`rd_seek` 越过缓存后每个 Cluster 一次 Range 请求 → 越拖越久。尾部确认有 Cues 索引（最后 512KB 内偏移 399394 处 `1C 53 BB 6B`），可从尾部 Cues 直接映射关键帧字节偏移。
- 修复注意事项：`LumaMkvToHls` 的读取回调经 `remuxRead`→`readBytes`；大块缓存需同步改 `readBytes` 的边界（缓存 size/total/cacheStart）。C 层 seek 微调仍用现有 skip 逻辑，但需新增「起始偏移」入口或先由 ObjC 把 sourceCursor 设到 Cues 给出的偏移后读取（注意 Matroska 段内位置的基准：Segment payload 起点，需在首块解析后校准）。

## 当前交付 v0.10.0（构建 26）· 2026-12-17 · 潮汐玻璃 UI

- 下载：`minis://shared/Luma/releases/Luma-0.10.0-build26-unsigned.ipa`；本机 `/root/Luma_build/Luma-0.10.0-unsigned.ipa`，26,158,551 字节，ARM64，最低 iOS 16.0，未签名。
- SHA-256：`e87661663115e6b8d5c53c6d70e3041af83dcaf93a7ae5bffe0a275d1a6c44b4`，plist 0.10.0/26。
- 在线预览：`minis://workspace/Luma/tidal/index.html`（本会话 workspace，真实前端 `index.html/app.js/emby.js/engine` + 新 `tidal.css` 的拷贝，演示模式下无原生桥）。
- 设计方向 C「潮汐玻璃」：深海蓝底 `#070c18`、玻璃表面 `rgba(255,255,255,.07~.1)` + 18px 模糊、珊瑚橙主操作 `#ff7e6b`→`#ffa06e` 渐变、薄荷绿状态 `#6fe0c2`、28px 大圆角卡片、紧凑胶囊底部导航（4 项 activatable）。
- 落地方式：新增 `Luma/Web/tidal.css`，在 `look.css` 后加载，全部为覆盖样式（不改动既有 JS 逻辑）；`index.html` 引入该样式并改 `theme-color` `#070c18`；版本号由 `scripts/bump_version.py 0.10.0 26` 同步。
- 已从页面计算样式/布局核对（WebKit 390×844）：首页 hero 左对齐标题（修掉按钮居中导致 h1 缩成 151px）、片库/我的 pill、详情页 hero 与操作按钮、搜索页胶囊搜索栏（修掉输入框内嵌默认边框双层）、模块中心。无法在 Minis 后台期间截图，最终观感待真机反馈。
- 回归：`sh scripts/test_frontend.sh` 15 套件全过（overall_fail=0）；IPA ZIP/plist/散列校验通过。
- **未验证（需小帅预览/真机）**：潮汐玻璃各页视觉观感、色彩对比度、毛玻璃在真机上的性能；播放器原生覆盖层未同步此配色（仍为旧配色，待 UI 定稿后处理）。播放器《安乐传》卡顿/拖动问题本版未动。

## 历史交付 v0.9.9（构建 25）· 2026-12-17

> ⚠️ **2026-12-17 22:20 更正**：核对 `a0c551d` 后确认，下面第 1–6 条关于 Range/缓冲/控件/切轨的改动**并未进入源码**（该提交实际只改 `MkvRemux.c` 2 处 Cluster 时间码 be_sint→be_uint、`Remux.m` 发布门槛改回 2 段、版本号）。v0.9.9 产物只修了 Cluster 时间码与起播门槛，没有修到《安乐传》卡顿。详见顶部「v0.9.9 真机定位」。

- 下载：`minis://shared/Luma/releases/Luma-0.9.9-build25-unsigned.ipa`
- 产物 `/root/Luma_build/Luma-0.9.9-unsigned.ipa`，26,152,215 字节，ARM64，最低 iOS 16.0，未签名；沿用自行侧载。
- SHA-256：`88c4c5cf2f2d54dcd6143b1fc6b04ef8fd97e79a148e864d7d27573fb901d735`。
- v0.9.9 针对真机《安乐传》约 3 秒一卡、切换黑屏/seek 等待、控制栏与关闭按钮问题：
  1. **去除错误 moov 偏移**：v0.9.8 的快捷分支假设 moov 紧邻 mdat，但源有附加头。取消该捷径，恢复标准的直接 Range 分段顺序读取，按精确文件清单推进。
  2. **请求合并与字节预算**：每个 1MB range 归并列，避免多个 Cluster 被拆成重复请求；文件描述符预算 40，在途请求 32MB 上限，完成及时释放。
  3. **防止读取循环阻塞起播/拖动**：分段读取改为自适应 25ms/50ms 休眠；seek 时不再把读取节奏和暂停推给 Remux，只更新 position。
  4. **缩短首播等待**：起播先发第一段 5 秒，然后按正常段长推进；缓冲窗口和剩余时间预算同步收紧，使起播和拖动更快。
  5. **隐藏控制栏留黑条**：底部隐藏层开始变暗，自绘标题安全区加黑色顶条；关闭/音轨按钮保留较小可点区域，退出拖动键保持隐藏。
  6. **媒体轨切换不闪黑屏**：移除播放器视图占位层，加载直接显示原画面/表面，换轨完成后再恢复正常画面。

- 回归：前端 15 套件 **139 项全过**（含 Emby 22）；`test_mkv_remux.sh` ALL PASS；`tests/playback.c`、`tests/subtitle.c`、`tests/mp4patch.c`、`tests/mp4tail.c` 通过；ipa ZIP/plist（0.9.9 / 25）与散列校验通过。
- **未验证（需真机）**：《安乐传》连续播放是否不再 3 秒一卡；拖动跳转/续播等待时间；黑顶条与控件显隐观感；切音轨是否无黑屏。

## v0.9.8（构建 24）· 2026-12-17

- 下载：`minis://shared/Luma/releases/Luma-0.9.8-build24-unsigned.ipa`
- 产物 `/root/Luma_build/Luma-0.9.8-unsigned.ipa`，26,152,282 字节，ARM64，最低 iOS 16.0，未签名；沿用自行侧载。
- SHA-256：`d29f9d883ade864cd1cf3af90057b9df7243d501a38a8fd0f5d495505eff2778`。
- v0.9.8 彻底移除系统播放器，改用自有播放容器（针对 v0.9.7 真机仍能长按拖成浮窗）：

  1. **播放器界面**：`LumaScreen` 从 `AVPlayerViewController` 改为自有 `UIViewController`，画面由 `LumaPlayerSurface`（`AVPlayerLayer`）承载，关闭、播放/暂停、整集时间轴、AirPlay、字幕/弹幕全部由 `LumaOverlay` 自绘；不再经过系统 `AVPlayerViewController` 的手势/浮窗层。
  2. **覆盖层交互**：轻点空白显示/隐藏控件，播放中 4 秒自动隐藏，暂停或拖动/跳转时保持显示；字幕与弹幕正文不随控件隐藏。保留横屏锁定、方向跟随、退出竖屏复位和模态防下滑退出。
  3. **内嵌音轨/字幕选择**：系统选轨菜单随 `AVPlayerViewController` 一并消失，新增 `LumaMediaSelection` 与覆盖层「音轨/字幕」按钮，自建可选菜单（支持关闭内嵌字幕的选项）。
  4. **全路径接入自绘控件**：直播放/代理路径为普通 `AVPlayer.seekToTime`（带序号、过期回调与关闭保护），MKV 重封装仍走 `seekRemuxTo:` 重新生成片段；普通路径补齐时长与当前进度刷新。
  5. **测试对齐**：Emby 详情页测试同步到折叠式演职员/移除背景图后的断言。

- 回归：前端 15 套件 **139 项全过**（含 Emby 22）；`test_mkv_remux.sh` ALL PASS；`Playback.c` 与 `Subtitle.c` 单测通过；IPA ZIP/plist（0.9.8 / 24）/版本散列已校验，二进制含 `LumaMediaSelection` 与 `setMediaSelectionBlock:`。
- **未验证（需真机）**：需小帅安装 v0.9.8 后确认长按播放画面不再出现任何系统浮窗/可拖动小窗；确认自绘控件显示隐藏、4 秒自动隐藏手感；确认「音轨/字幕」菜单可选轨；确认普通线路与 MKV 的播放/暂停/拖动跳转/续播回写正常。

## v0.9.7（构建 23）· 2026-12-17（真机复测失败）

- 下载：`minis://shared/Luma/releases/Luma-0.9.7-build23-unsigned.ipa`（26,139,281 字节，SHA-256 `1942f05e…dd3466`）
- 真机录屏确认：关闭 PiP 与视频帧分析后，长按播放器仍能拖成浮动小窗。因此 v0.9.8 改为移除 `AVPlayerViewController`。

## v0.9.5（构建 21）· 2026-12-17

  1. **MKV 弹窗慢**：`Remux.m` 发布门槛从「至少 2 段」降为「1 段 + init.mp4 即可」。`progress:` 起播前允许提前量 30 秒（v0.9.4 已修自锁），首段出来就能起播。
  2. **MKV 显示「直播」、没有进度条、长按能满屏拖动**：截图确认是 AVPlayerViewController 的系统控件——EVENT 型 HLS 无 ENDLIST 时被判定为直播，于是出现「直播」角标、无时间轴，并提供画中画浮窗。修法：重封装路径 `showsPlaybackControls = NO`（不再依赖时长是否存在），改用 `LumaOverlay` 自绘控件：关闭、AirPlay、播放/暂停、整集时间轴。时长缺失时控件照常显示，进度条先置灰，`addPeriodicTimeObserver` 里从 `currentItem.duration` 补齐后自动启用。
  3. **集数乱序**：实测同一服务器 `SortBy=SortName` 返回 `2,8,18,14,17,22,20,1…`（与截图一致），`SortBy=ParentIndexNumber,IndexNumber` 返回 `1…24`。`emby.js` 的 `embySeriesPath` 与浏览列表（`type === 'Episode'`）都改成按季号+集号排序。

- 4K HEVC 第 2 集「HEVC 标记无法修正」：该文件 566MB，`moov` 在尾部（偏移 564,019,702，长 2,046,029）。旧逻辑从尾部起点按顶层盒子解析，起点落在 `mdat` 中间 → 长度字段是垃圾值 → 直接失败。新增 `LumaMp4TailWindow()`：从文件头读出 `mdat` 的 size，直接算出 `moov` 的精确起点与长度（大 mdat 时只抓 moov 本身，不再抓 8MB）。主机测试 `tests/mp4tail.c` 用真实头部+尾部数据验证：窗口 `start=564019702 length=2046029`，扫到 `hev1` 偏移 564,020,143，PASS。
- 网页 `<video>` 画中画：`config.allowsPictureInPictureMediaPlayback = NO`，避免网页回退播放时长按变浮窗。
- 测试：前端 15 套件 **139 项全过**（emby 22、protocol 9、modules 7、center 5、items 10、tmdb 15、jellyfin 33、external 7、demo 4、danmu 3、extras 4、storage 2、wushunyun 10、journey 1、bridge 7）；`test_mkv_remux.sh` ALL PASS；`tests/mp4patch.c` 与 `tests/mp4tail.c` 均 PASS；IPA ZIP/plist/散列校验通过，二进制含 `LumaMp4TailWindow`、`LumaMp4ScanHev1`、`setShowsPlaybackControls:`、`configureRemuxControlsWithDuration`。
- **未验证（需真机）**：自绘控件在真机上的布局与手感；跳转时重新重封装的实际缓冲时长；`showsPlaybackControls=NO` 是否彻底消除「直播」标识；4K 第 2 集是否出画面。


## v0.9.4（构建 20）· 2026-12-17

- 下载：`minis://shared/Luma/releases/Luma-0.9.4-build20-unsigned.ipa`
- 产物 `/root/Luma_build/Luma-0.9.4-unsigned.ipa`，26,126,029 字节（约 24.9 MiB），ARM64，最低 iOS 16.0，未签名；沿用自行侧载。
- SHA-256：`e214a54fd203752de37955b72b30115c9cde101383742b1236017340ed83fbe5`；手机共享副本与本机构建一致。
- v0.9.4 修复两个真机反馈的根因（均已用真实 Emby 服务器数据核实）：
  1. **《爱的二八定律》第 8 集 HEVC 只有声音没有画面**：Emby 实测 PlaybackInfo 里该集视频 `CodecTag = hev1`（第 34 集 h264 `avc1`）。iOS AVPlayer 只接受 hvc1；hev1 会「能读文件、音频正常、视频黑屏」。该 MP4 的 `moov` 在文件头且 `hvcC` 内联完整 VPS/SPS/PPS，所以只需把采样条目类型 4 字节改成 `hvc1`，不用转码。
     - 新增 `Luma/Mp4Patch.{h,c}`：纯 C 遍历 moov/trak/mdia/minf/stbl 盒子树，找到 `stsd` 里「hev1 + 内有 hvcC」的视觉采样条目，记录类型字段的绝对偏移。主机驱动 `tests/mp4patch.c` 验证偏移 469，替换后 ffprobe 读出 `hvc1`、其余码流不变。
     - 新增 `Luma/Mp4Proxy.{h,m}`：`LumaMp4Proxy` 起本地回环 HTTP 代理，支持 HEAD 与 Range；扫头部（找不到再扫尾部 8MB），按 AVPlayer 的 Range 请求把上游字节转发下去，并在命中偏移处把类型字段替换成 `hvc1`；每个客户端连接独立的 `LumaMp4Stream` 状态，不共享。
     - `EmbyPlayback.inc`：新增 `hev1VideoSource:`；第一遍 DirectPlay 排除 hev1；第二遍判定 MP4 + 兼容编码 + hev1 时 `method = @"LocalProxy"`，走 `Videos/{id}/stream?Static=true`。
     - `main.m`：新增 `proxy` 属性、`startProxy:`（扫描成功才 present 系统播放器，失败把具体原因回给界面）、关闭时 `[self.proxy stop]`。
     - `emby.js`：`method` 接受 `LocalProxy`，toast「Emby 已响应，正在修正视频编码标记…」。
  2. **《安乐传》第 7 集 MKV（H.264 Main + EAC3）卡在「正在准备本机兼容播放窗口」不弹播放器**：`Remux.m` 的 `progress:` 里起播前 `lead=0`，播放位置也是 0 → 内核写出第一段（约 4 秒）后被 `while(seconds-self.position>lead)` 阻塞，而 `publishIfReady:` 要求至少 2 段才发布 → 自锁。改为起播前 `lead=30` 秒，起播后 60 秒。
- 附带：`rejectSource:detail:` 把原生侧具体失败原因传给界面；`playback.js` 的 `showIssue` 在最后一参有内容时直接显示该原因（比笼统的「本机兼容播放失败」有用）。`build.sh` 的依赖检查补上 `Emby` 的 `EmbyPlayback.inc`、并加入 `Mp4Patch`（C）与 `Mp4Proxy`（ObjC）两个编译单元。`scripts/bump_version.py` 一键同步版本号；`scripts/test_frontend.sh` 逐文件跑回归。
- 回归：前端 14 套件 117 项全过（emby 22、protocol 9、modules 7、center 5、items 10、tmdb 15、jellyfin 33、external 7、demo 4、danmu 3、extras 4、storage 2、wushunyun 10、journey 1、bridge 7）；`scripts/test_mkv_remux.sh` ALL PASS（H.264/AAC 300、BlockGroup 300、HEVC/AC3 250、音频单轨被拒、续播 6s→50 帧、取消 rc=1）。
- IPA 校验：ZIP CRC 正常、plist 0.9.4/20、散列与共享副本一致；二进制含 `LumaMp4ScanHev1`、`LumaMp4Proxy`、`hvc1`。
- **仍未验证**：真机 v0.9.4 上（a）第 8 集是否出画面、（b）《安乐传》第 7 集是否弹出播放器并正常播放、（c）代理路径的续播与进度回写。另：若 MP4 的 moov 在文件末尾且大于 8MB，尾部扫描可能找不到（头部 moov 是常见情况）。
- 排查工具：`/root/emby_eps.json`（33 集真实 MediaSources）、`/root/ep8_head.bin`（第 8 集前 3MB）、`/root/ep8_pinfo.json`（PlaybackInfo 实测）。服务器账号密码为空，curl 登录返回 200。

## v0.9.3（构建 19）· 2026-12-17

- 下载：`minis://shared/Luma/releases/Luma-0.9.3-build19-unsigned.ipa`（26,113,683 字节，SHA-256 `3be4d980…dbfa`）
- Emby 单集媒体信息面板（按集 ID 请求 `Fields=MediaSources,MediaStreams`，切集重取、`mediaInfoSeq` 代次隔离、中文失败原因 + 重试，不显示路径/令牌）；`moduleBridge` 可选超时（普通 25s、起播 45s）；`MkvRemux.c` 无可识别视频轨时拒绝生成音频单轨。
- 回归：emby 22、modules 7、center 5 通过；`test_mkv_remux.sh` ALL PASS。
- 真机反馈：第 8 集仍只有声音，第 34 集有画面。媒体信息对比发现第 8 集 HEVC Main、第 34 集 H.264 High（详见 v0.9.4 根因）。

## v0.9.2（构建 18）· 2026-12-17

- 下载：`minis://shared/Luma/releases/Luma-0.9.2-build18-unsigned.ipa`（26,111,560 字节，SHA-256 `3b78960e…be1ea`）
- 修复「Emby 剧集只有声音没有画面」：Matroska `BlockGroup` 的 Block 关键帧位通常不设；`handle_block` 原先先检查 Block flags 就丢弃关键帧。现 `handle_blockgroup` 完整遍历组，缺 `ReferenceBlock` 即 `groupKey=1`，`handle_block` 先合并成 `blockKey` 再用于起始关键帧/切段/样本标记。
- 回归工具 `scripts/mkv_simple_to_blockgroup.py`；`scripts/test_mkv_remux.sh` 覆盖 H.264/AAC 300 帧、H.264 BlockGroup 300 帧、HEVC/AC3 250 帧。
- **真机复测未通过**：用户反馈同一剧集第 8 集仍只有声音，第 34 集有画面 → 说明 BlockGroup 不是唯一原因，需按集比较媒体轨。

## v0.9.1（构建 17）基础功能与验证记录

- 本版内容（Emby 无法播放 + 分类/详情改造）：
（真实 Emby 账号实测）：账号被服务端关闭「视频转码 / 音频转码 / 重封装」权限，片源为 MKV，服务端只给 MKV 直链，AVPlayer 不认；动态 copy 端点全部 400。
  - **本机 MKV→fMP4 HLS 重封装**（纯 C99，零依赖，不重编码）：
    - `Luma/MkvRemux.h` + `Luma/MkvRemux.c`（约 2500 行）：EBML/Matroska 解析、轨道选择（AVC/HEVC + AAC/AC3/EAC3/MP3）、avcC/hvcC/esds/dac3/dec3、init.mp4（ftyp+moov）、fMP4 分片（moof+mdat，含 styp）、EVENT→VOD 播放列表、关键帧对齐约 4 秒分段、续播（跳过整段 Cluster + 末级回退到含关键帧的 Cluster + 跳过栈回溯）、取消、进度回调。
    - `Luma/Remux.h` + `Luma/Remux.m`：本地回环 HLS 服务（私有缓存目录 + 随机路径）、NSURLSession Range 顺序读、预读限流、失败原因回传。
    - 原生取流：`Luma/Emby.{h,m}`、`Luma/EmbyPlayback.{h,inc}` 能力协商（MP4 直放/转码优先，仅 MKV/WebM 走本机重封装；LocalRemux 不再错报成 DirectStream）。
  - **Emby 分类与详情页改造**：媒体库标签、类型筛选（电影/剧集/单集/其他）、关键词搜索、分页与加载更多；独立详情层（海报/背景/年份/评分/时长/类型/简介/演职员）；剧集按「季 → 集」数字网格选集，先选中再播放；与 TMDB 页一致的交互。改动文件：`Luma/Web/emby.js`、`app.js`、`look.css`、`playback.js`、`tests/emby.test.cjs`。
- 测试：
  - 重封装内核主机端（`scripts/test_mkv_remux.sh`，`-O0` 编译）：H.264/AAC 300 帧、HEVC/AC3 250 帧（ffmpeg 全片解码零报错）、10bit HEVC（yuv420p10le 保留，200 帧）、H.264+AC3/E-AC3/MP3、HEVC+AC3 全部通过；续播 3/6 秒对应 150/50 帧；9 秒回退到 8 秒关键帧；取消 rc=1；损坏/截断/空文件有中文错误提示；20 秒多音轨（未知尺寸 Segment）500 帧 + 624 音频帧。
  - 前端全量：emby 20、protocol 9、bridge 7、items 10、tmdb 15、jellyfin 33、external 7、modules 7、center 5、demo 4、journey 1、danmu 3、extras 4、wushunyun 10、storage 2 = 137 项全过（本轮逐批实跑）。
  - IPA 校验：ZIP CRC、plist 0.9.1/17、ARM64 魔数 `cffaedfe`、Web 资源齐全。
- **未验证**：真机 iPhone 上的 Emby 实际起播（本机重封装的 init/分片在 AVPlayer 的兼容性，尤其 HEVC Main10 10bit 在真机的解码）、续播跳转与进度回写；无 iOS 设备与真实后端投屏确认。
- 已知限制：DTS/TrueHD 音频、HDR/Dolby Vision 元数据、PGS/VobSub 图形字幕未在本机重封装中保留（内核只支持 AVC/HEVC + AAC/AC3/EAC3/MP3，其它轨道跳过）；重封装需要下载整片 MKV，非边下边播（分段随读随写，播放器按 EVENT 列表可先播已写出部分）。
- 经验：`mkv-k.c` 内核字符串硬编码长度曾多算/少算 1 字节导致 m3u8 混入 NUL（已逐条用脚本校验）；`stsd` 音频采样条必须写全 28 字节标准布局；`trun` 的 flags 必须与写入字段一致；未知尺寸 Segment 必须下潜而不是跳过；`-O1` 编译内核在 1.8GB 机器上 OOM，改用 `-O0`。

> 下文版本段落是历史记录；版本、产物和下一步以本节及文末「下一步」为准。

> 用法：每轮开始先读本文件 + TASKS.md，按「下一步」继续；结束前更新「当前版本 / 已完成 / 下一步」并把改动 commit。

## 一句话
自研 iOS 播放器（ObjC + WKWebView 前端），兼容思路参考 Rex，最终交付可安装 IPA。

## 环境（已确认可用）
- 机器：阿里云 Alpine Linux x86_64（Minis 电脑端），**无 Mac / 无 Xcode**
- 编译：`clang` 19.1.4 + `ld64.lld` 交叉编译 ARM64 iOS（**可行，已验证**）
- SDK：`/root/Luma_build/iPhoneOS16.5.sdk`（theos/sdks，约 233MB，含 headers+tbd）
- 资源：ffmpeg 6.1.2、python3+Pillow、node 22、zip、git 2.47.3
- **一键构建**：`sh /root/Luma_build/build.sh` → 输出 `Luma-<版本>-unsigned.ipa`
- 编译分两步，先生成 LLVM 位码再编译 ARM64，使用 `.objects/` 缓存。一次命令里连续跑两步 clang 容易让执行器停止：遇中断就分步执行 `clang -emit-llvm` 和 `clang -c`。**本轮连续两次被打断，务必坚持单步编译。**

## 关键路径
- 工程根：`/root/Luma_build`
- `Luma/main.m` 负责 UIKit、WKWebView、AVPlayer、文件选择与模块消息分发。`Luma/Playback.h` 实现计时逻辑。`Luma/ModuleEngine.{h,m}` 运行随包内置片单（严格离线限制）。
- **外部模块**：`Luma/ModuleStore.{h,m}`（导入、启用、删除、私有目录、索引）、`Luma/ModuleSandbox.{h,m}`（JSContext 沙箱、执行时限、网络白名单、存储配额、日志）。
- 前端：`Luma/Web/` 的 index.html、app.js、catalog.js、playback.js、discovery.js（内置片单）、modules.js（模块中心 + 外部浏览）。`Luma/Web/engine/` 的 shim.js（Widget 实现）、runtime.js（入口与解码调度）、items.js（外部条目解码）、parameters.js（参数适配）、cheerio.bundle.js。
- 图标/plist：`Luma/Icon.png`、`Luma/AppIcon*.png`、`Luma/Info.plist`（由 `icons.py` 生成）
- **手机预览版**：`/var/minis/workspace/Luma/`（同步自 Luma/Web，用户可直接点开体验）
- 本轮产物 `/root/Luma_build/Luma-0.7.1-unsigned.ipa`，24.8MB，ARM64，最低 iOS 16.0，SHA-256 `26871b32…d73b9b`（构建 9）。共享副本：`/var/minis/shared/Luma/releases/Luma-0.7.1-unsigned.ipa`。

## 当前版本
- **v0.9.6**（构建 22，未签名 IPA 已产出并校验）——详见顶部「当前交付」。
  近期迭代替换：v0.7.1 起 TMDB/选集交互 → v0.8.x Emby 接入与联调 → v0.9.0 Jellyfin → v0.9.1–0.9.2 本机 MKV 重封装内核 → v0.9.3 单集媒体信息 → v0.9.4 `hev1`→`hvc1` 代理 → v0.9.5 自绘时间轴 / 1 段起播 / 4K moov 尾扫 / 集数排序 → v0.9.6 时间轴触摸与时长回退。
- 以下为历史记录（v0.7.1 及更早）：
- 2026-12-16 修正（用户真机反馈「选择单集不好用、没有选中效果、集数多了不规整」）：
  - 选集改成**数字方格网格**（`minmax(52px,1fr)`，每格 46pt 高），集数单独一个大号数字，视觉整齐；选中的格子用琥珀渐变填充 + 深色数字，一眼可辨。
  - 交互改成**先选中、再播放**：第一次点某集只高亮并显示「已选 第 N 集 · 剧名 · 时长 · 播出日期」的确认条，播放按钮同步变成「播放 <剧集名>」；再点同一集才真正匹配线路，避免误触直接跳走。`aria-pressed` 同步，VoiceOver 能读出选中态。
  - 分集超过 **60 集自动分页**，用「分集范围」下拉切换 1–60 / 61–120 …；切页只重渲染，不重新请求，已选中的集保持不变。
  - 季列表把 TMDB 的「特别篇」（第 0 季）排到最后，默认仍选第一个正片季。
  - 集数按钮带 `title` 与 `aria-label`（第 N 集 + 剧集名 + 时长），长按/朗读都能看到完整信息；已选条显示该集时长。
  - 片源模块选择记住上次选择（`luma.tmdb.source`），并排在列表最前；只有一个可用模块时直接匹配起播，不再多一次点击。
  - 剧集时长回退顺序：`runtime` → `episode_run_time[0]` → 当前集 `runtime` → `last_episode_to_air.runtime`。
  - 网页预览新增真实响应快照：`real/tmdb.json`（用真实密钥抓的《权力的游戏》详情 + 第 1 季 10 集 + 20 条热门电影，已裁掉无关字段，23KB），预览优先用它、失败才退回内置示例，页脚标注「真实 TMDB 响应快照」。
- 2026-12-16 本轮（TASK-09 TMDB）：新增原生 `Luma/TMDB.{h,m}` 代理。密钥支持 v3 API Key 与 v4 Read Access Token（按 `eyJ` 前缀自动识别），只允许字母数字与 `._-`，存 `Application Support/TMDB/key.json`（文件保护），模块与网页都拿不到密钥；保存后立刻用 `configuration` 校验，401 直接清除并报「密钥无效」，网络失败只标记未校验。路径只放行 `movie/popular`、`tv/1399/season/1` 这类相对路径，禁协议、主机、`..`、首尾斜杠。`Widget.tmdb.get` 按 Rex 语义直接返回响应体（沙箱内用 `{value:...}` 外层包裹），失败抛异常。
  - 前端：模块中心加「TMDB 元数据」折叠设置（保存/清除、状态角标）；首页加「TMDB 发现」入口；`tmdbHome` 支持电影/剧集热门、关键词搜索、翻页；`tmdbDetail` 内置详情页含背景图、海报、年份/评分/时长、类型、简介、演职员横滑、分季分集（自动加载首个正片季）；剧集点集数或电影点「按 TMDB 匹配线路」后，从已启用模块里选片源，按 `{id,tmdbId,type,seriesName,season,episode,episodeName,airDate}` 调用 `loadResource`，单线路直接起播，多线路进线路选择页，起播后照常补字幕与弹幕。
  - 沙箱：资源入口执行时限 8→30 秒、硬超时 15→40 秒、单次请求上限 12→24，适配 TMDB 反查的多次串行请求。
  - 网页预览：没有原生代理时用包内海报做示例数据（电影 6 条、剧集 2 条、各含详情与分季），页脚标「网页预览示例数据」，方便检查排版。
- 2026-12-16 上轮（可测性补强）：新增随包分发的自检模块 `samples/luma-demo.js`（内置 2 条字幕、15 条弹幕、公共 Apple 示例 HLS），模块中心加「一键导入自检模块」（原生 `moduleDemo` 消息直接读包内源码）。条目与字幕入口都支持**内联字幕正文** `content`/`text`，不必托管字幕文件。外部模块详情页与列表页新增能力角标（字幕 / 弹幕 / 自带字幕），一眼看出哪个模块有这些能力。叠加层按标题+条数去重同名字幕轨。
- 2026-12-15 本轮（TASK-08）：新增 `Luma/Subtitle.{h,c}` 单文件字幕解析（SRT/VTT/ASS，去标签、实体、\N 换行、按开始时间排序、2 万条上限）；新增 `Luma/Overlay.{h,m}` 播放器叠加层（字幕多轨切换 + 描边阴影、弹幕滚动/顶部/底部三模式、CADisplayLink 驱动、暂停停住、拖动重置、暂停降帧、命中测试只放行右上角按钮）。原生按 `overlayExtras` 会话令牌补齐字幕与弹幕，字幕直连下载（1MB、8 秒超时、HTTPS + 公网主机校验），弹幕字段在原生二次复核。引擎新增弹幕三段链 `danmuSearch`/`danmuDetail`/`danmuComments`（含 `getCommentsWithSegmentTime`），`inspect` 增加 `hasDanmu`，`items.js` 新增 `lumaNormalizeDanmu`（兼容 p 串、对象、数组与 XML 四种常见格式，回包 ≤52KB）。
- 2026-12-15 上轮：修复模块存储回包（存储 256KB/单值 32KB 配额保留）；全局文本参数按模块单独持久化并隐藏用户填值；轻量 inspect 先返回参数；实际的外部片库两页与分类切换会保留缓存；详情滞留保护、选集/线路选择、空海报兼容；长剧集实响应支持（详情 820 集，两组、每 50 集切换），重复海报与请求头只传一份；资源入口可接收声明参数及完整媒体上下文；修复原生模块取消同时停止内置引擎的问题；更新模块支持说明和版本号。
- Bundle ID：`studio.luma.yingyu.xs.beta`
- 显示名：映屿 / Luma

## 已完成
- 前端：首页横滑推荐、海报墙、搜索、分类筛选、详情、主题片单选集、收藏、历史、断点续播、倍速、全屏、本地文件、HTTPS 直链
- 8 部 Blender 开放电影离线片段 + 竖版海报 + 字标，共 24.5MB
- 原生：WKWebView、AVPlayerViewController、场景生命周期、安全作用域文件访问、播放进度回写
- v0.2.0：起播 18 秒 / 停滞 25 秒超时，区分网络、权限、文件与编码错误，支持重试与修改地址
- v0.3.0：模块协议补齐（入口声明、参数类型与默认值、条件显示、页码/偏移/语言/时区、最低版本检查、通用条目与详情解码）；「光影漫游」v1.1.0 增加年表与筛选联动
- **v0.4.0 外部 Rex 模块**：
  - 沙箱：每模块独立 JSContext，`JSContextGroupSetExecutionTimeLimit` 8 秒硬性中断（资源入口 30 秒，dlopen 取符号，符号缺失时降级为只做超时提示）；仅 HTTPS 且拒绝内网/回环主机；重定向逐跳校验；响应 4MB 上限；请求数上限 24/次；存储 256KB、单值 32KB；`console.*` 最近 120 条日志。
  - shim：`Widget.http`（get/post/put/delete/request，自动解析 JSON、`decodable:false` 保留文本、3–40 秒 timeout、返回 headers）、`Widget.storage`、`Widget.tmdb`（原生代理，v0.7.0）、`Widget.i18n`、`Widget.html`（Cheerio 按需加载）、`Widget.utils`；`alert`/`openWebView` 明确报「暂不支持」。
  - 协议：inspect/list/search/detail/resource/subtitle 全链路，资源与字幕入口按固定 id `loadResource`/`loadSubtitle` 调用，播放上下文按字符串传递。
  - 条目解码：严格校验 id/type/title/link/posterPath/customHeaders，保留 `videoUrl`/`playerType`/`customHeaders`/`subtitles`，拒绝 `javascript:`/`file:`/内嵌账号链接与畸形请求头。
  - UI：首页与「我的」进入模块中心，支持导入（系统文件选择）、启用/停用、删除、调试日志、入口列表与搜索、详情页、线路选择与起播。原生播放器支持自定义请求头。
  - 内置片单与外部模块使用**独立回复通道**（`lumaModuleReply` / `lumaExternalReply`），互不拦截。

## 2026-12-16 本轮验证（v0.7.1）
- 用用户提供的真实 TMDB 密钥（v3 API Key）实测接口：`movie/popular` 20 条、`tv/1399` 9 季（第 0 季「特别篇」300 集、正片 73 集）、`tv/1399/season/1` 10 集（含 name/air_date/runtime）、`search/movie` 与 `search/tv` 有结果、不存在条目返回 404。密钥有效，未写入仓库或备忘。
- 抓了 4 份真实响应到 `tests/fixtures/`（movie-popular、tv-detail、tv-season1、search-movie）做回放测试，新增 2 项：
  - 真实剧集详情：特别篇排最后、默认第 1 季、回放后集名/时长/播出日期齐全、选中第 3 集高亮。
  - 真实热门列表：20 条全渲染、海报走 `image.tmdb.org`。
- 新增 3 项交互测试：单击只选中不请求、再点才起播；130 集分页 + 切换分组保留选中；单模块自动起播。
- 全量 79 项 JS 测试通过（tmdb 12、center 5、modules 7、bridge 5、danmu 3、demo 4、external 7、extras 4、items 10、journey 1、protocol 9、storage 2、wushunyun 10），C 测试 2 项通过。
- WebKit 预览实测（真实响应快照）：热门 20 张卡；剧集 9 季、特别篇在最后；自动加载第 1 季 10 集；点第 1/3/5 集高亮跟随、确认条显示「已选 第 N 集 剧名 时长 日期」；73 集时出现「1–60 / 61–73」分页且切换后保持选中。
- IPA 校验：24.8MB、Info.plist 0.7.1 / 构建 9。

## 2026-12-16 上一轮验证（v0.7.0）
- 脚本测试 74 项全过（逐个文件运行，避免执行器中断）：bridge 5、center 5、danmu 3、demo 4、external 7、extras 4、items 10、journey 1、modules 7、protocol 9、storage 2、tmdb 7、wushunyun 10。
- 新增 `tests/tmdb.test.cjs` 7 项：`Widget.tmdb.get` 直接返回响应体/错误转异常/回包缺 value 报错；模块在 `loadResource` 里按 `tmdbId` 反查；TMDB 图片路径补全（相对、绝对、协议相对、非法）；发现页请求热门与搜索路径、非法 id 丢弃、空结果提示；未配置密钥的可读错误；剧集详情→分季→分集三段；按 TMDB 匹配线路的上下文与单线路起播。
- C 测试：`subtitle.c`、`playback.c` 均通过。
- WebKit 预览回归：首页 4 个导航 + 3 张功能卡（模块中心 / TMDB 发现 / 内置片单）；TMDB 发现电影 6 张卡；电影详情有背景图、播放按钮、演职员；剧集详情自动加载第 1 季 3 集；模块中心文案含 TMDB 代理与预览限制提示。
- IPA 校验：24.8MB、Info.plist 0.7.0 / 构建 8、二进制含 `LumaTMDB` 符号、包内含 `Web/modules.js`（52355 字节）、`Web/samples/luma-demo.js`、`Web/engine/*`。
- 执行器本轮多次中断（构建、复合测试命令、大文件 cp），恢复策略仍是分步单条命令 + 等 30–60 秒重试。

## 2026-12-15 本轮验证（v0.6.0）
- 脚本测试 57 项全过：bridge 5、center 5、danmu 3、external 7、extras 4、items 10、journey 1、modules 7、protocol 9、storage 2、wushunyun 10。
- C 测试：`cc -o /tmp/subtest tests/subtitle.c Luma/Subtitle.c` 通过（SRT 转义与续行、VTT 排序与标签、ASS 覆盖标签与 \N）；`tests/playback.c` 计时逻辑仍通过。
- WebKit 预览回归：首页 4 个导航、精选与片单两个横滑、片库 8 张卡、详情 3 集、搜索命中 1 部、选集起播 `media/sing.mp4`、关闭正常；模块中心在网页预览下给出「不能运行外部模块」提示，文案已更新为含字幕与弹幕。
- IPA 校验：magic `0xfeedfacf`、355288 字节、含 `LumaOverlay`/`lumaSubtitleParse` 符号，Web 侧 modules.js 含 `collectExtras`/`loadDanmuChain`/`hasDanmu`，Info.plist 0.6.0。

## 2026-12-16 v0.8.0（构建 14，Emby 接入）
- IPA：`minis://shared/Luma/releases/Luma-0.8.0-unsigned.ipa`，SHA-256 `744ab427…97fa6`，24.8MB。Git 提交见下。
- 新增原生 `Luma/Emby.{h,m}`：`/Users/AuthenticateByName` 登录，令牌与 userId 存 `Application Support/Emby/config.json`；REST 代理 `fetchPath`（拒协议/主机/换行，8MB 上限，15s 超时）；`playbackFor` 解析 `PlaybackInfo` 的 `DirectStreamUrl`/`TranscodingUrl`，都没有就退回 `Videos/{id}/stream?Static=true`，**令牌只放 `X-Emby-Token` 请求头，不写进 URL**；`reportProgress` 走 `/Sessions/Playing/Progress`。
- `main.m` 新增消息：`embyStatus`/`embyLogin`/`embyLogout`/`embyGet`/`embyResume`/`embyPlay`/`embyProgress`；`LumaEmby *emby` 惰性属性；`report:` 对 `emby:` 会话每 20 秒或关闭时回写进度（`embyReportedAt` 限频）；`longResume` 让网络线路 seek 上限从 25 秒放宽到 4 小时。
- 前端 `Web/emby.js`（新文件，已加入 build.sh 资源清单与 index.html）：登录表单（模块中心 + Emby 页）、首页入口、媒体库→文件夹→条目逐级浏览（`stack` 保存上级）、卡片（`embyImage` 拼 `/Items/{id}/Images/Primary?maxWidth=`，无图标签给占位）、`embyPlay` 走原生解析后以 `stream` 通道起播（`session: emby:{itemId}`、`origin: emby`）。
- 修 bug：`embyRuntime` 单位换算错（除以 6e8，实际应除 1e7 再除 60），测试抓出；`embyImage` 三元逻辑写错导致永返回空串。
- 测试：新增 `tests/emby.test.cjs` 8 项；全量 14 个套件 90 项 JS 全过。
- 未验证：真机连真实 Emby 服务器（登录、列表、起播、进度回写）。网页预览已确认入口、免责提示、卡片排版（3 卡、占位图、动作区分、无横向溢出）。

## 2026-12-16 v0.7.5（构建 13，横屏跟随手机横握方向）
- 用户澄清：横屏方向应当是手机的方向（左横握/右横握各自对应），v0.7.4 固定 LandscapeRight 会让换个方向横握时画面反着来。
- 修法：
  - `lumaDeviceLandscapeMask()`：读 `UIDevice.orientation`，LandscapeLeft→界面 LandscapeRight、LandscapeRight→界面 LandscapeLeft（映射是反的），竖握/未知返回 0。
  - `LumaRoot.viewDidLoad` 里 `beginGeneratingDeviceOrientationNotifications`（否则 orientation 恒为 Unknown），`dealloc` 里 end。
  - `LumaScreen` 监听 `UIDeviceOrientationDidChangeNotification`：换到另一侧横握就 `lumaSetOrient(side)`；竖握/平放忽略，保持横屏。
  - `preferredInterfaceOrientationForPresentation` 按手机实际横握侧返回；`lastLandscape` 记录当前侧，`viewWillTransitionToSize` 兜底纠正时原路转回，不跳到另一侧。
  - `LumaRoot.screen` 属性类型改为 `LumaScreen *`。
- IPA：`minis://shared/Luma/releases/Luma-0.8.0-unsigned.ipa`，SHA-256 `d364a722…405e5`，24.8MB。
- 测试：全量 82 JS 通过；main.m 交叉编译无警告。
- 未验证：真机左右横握切换、长按不变竖屏。

## 2026-12-16 v0.7.4（构建 12，播放方向锁定横屏）
- 用户真机反馈：横屏播放时在画面上长按、松手后会变成竖屏。用户说明片源都是横屏剧集，要求播放期间始终保持横屏。
- 根因：v0.7.3 的 `LumaScreen.supportedInterfaceOrientations` 返回 `AllButUpsideDown`，长按触发系统重新询问方向时按设备物理方向（竖握）重排，于是转回竖屏。
- 修法：`LumaScreen.supportedInterfaceOrientations` 只返回 `UIInterfaceOrientationMaskLandscape`；新增 `viewWillTransitionToSize` 兜底（尺寸变成高>宽且仍在播放且未在关闭时立刻 `lumaSetOrient(Landscape)`）；新增 `viewWillDisappear` 在 `isBeingDismissed` 时先 `lumaSetOrient(Portrait)`，让转回竖屏与退出动画同步。`lumaSetOrient` 抽出 `lumaActiveScene()`，优先取非后台 scene。
- IPA：`minis://shared/Luma/releases/Luma-0.8.0-unsigned.ipa`，SHA-256 `10d529b2…2f2373`，24.8MB。
- 测试：全量 82 项 JS + 2 项 C 通过（原生改动不影响前端用例），main.m 交叉编译无警告。
- 未验证：真机长按是否仍触发旋转、退出播放是否顺畅回竖屏。

## 2026-12-16 v0.7.3（构建 11，Git a2ca9cf）
- IPA：`minis://shared/Luma/releases/Luma-0.8.0-unsigned.ipa`，SHA-256 `80702c65…45521`，24.8MB。
- 用户反馈四条：左滑生硬、多线路想按清晰度分栏、播放默认横屏、季太多要能切换。
- 前端：
  - 左滑返回重写：`#overlay` 跟手位移（≤60px 1:1，超出按 0.28 减速）+ 透明度联动，越阈值滑出 100% 后 `popLayer(true)` 跳过二次进场，未越阈值 0.24s 回弹；移除 `#overlay` 原有 `arrive` 动画（fill:both 会盖内联透明度）。新增 `layerIn`/`layerBack` 弹层进/退场（0.26s），`animationend` + 300ms 定时双兜底摘类，`prefers-reduced-motion` 关闭。
  - 线路分栏：清晰度正则（4k/2160p/uhd→4K、1440p→2K、1080p/720p/576p/480p/360p，蓝光|超清|高清→1080P，其余→其他），`QUALITY_RANK` 排序，栏内再按模块分组，`tmdbLine:gi:li` 保留原始索引。
  - 季分页：`TMDB_SEASON_PAGE=16`，`layer.seasonGroup`，`#tmdbSeasonRange` 下拉，切页只重渲染；`tmdbSeason` 选中季若跨页自动翻页。
- 原生默认横屏：`LumaScreen : AVPlayerViewController`（supported = AllButUpsideDown，preferred = LandscapeRight），应用级 `application:supportedInterfaceOrientationsForWindow:` 返回 `LumaOrientMask`（静态，默认 Portrait）；`start:` 起播前 `lumaSetOrient(Landscape)`（iOS16 走 `UIWindowSceneGeometryPreferencesIOS`），`finish:` 里锁回 Portrait。
- 测试：tmdb 12→15（新增清晰度分栏、季分页、跨页选中），全量 82 项 JS + 2 项 C 全过。WebKit 预览实测 qTag 顺序 4K/1080P/720P、1080P 栏内两模块 2 源、季 39 季分 3 页、手势跟手 71.2px/短滑回弹/竖滑与中部横滑不触发。
- 未验证：真机默认横屏旋转与退出回竖屏（无设备），真机左滑手感。

## 2026-12-15 上轮验证（v0.5.0）
- 脚本测试 44 项全过：modules 7、items 10、protocol 9、bridge 5、journey 1、external 7、center 5。
- 新测试覆盖：入口类型过滤（stream/subtitle 不进可浏览入口）、link 允许模块自有标识但拒绝危险协议、请求头超量整项拒绝、JSON 自动解析与响应头、i18n 简繁不回退、取消请求立即结算 Promise、过期回复丢弃、日志转义。
- WebKit 预览：模块中心在网页预览下给出「不能运行外部模块」的明确提示；内置片单、搜索、翻页回归正常，无脚本错误。
- IPA 结构检查：Web/engine 下 5 个脚本与 cheerio 均已打包，ARM64、magic 0xfeedfacf。

## 下一步（按 TASK 优先级）
用户已选 **A（自行侧载）**。当前交付 [下载映屿 v0.9.6（构建 22）](minis://shared/Luma/releases/Luma-0.9.6-build22-unsigned.ipa)。

1. **TASK-02 真机验收（最高优先）**：装 0.9.6 后复测——
   （a）《安乐传》MKV 的自绘时间轴能否拖到中后段，并在新位置继续播放；
   （b）《爱的二八定律》直接播放仍能拖动系统时间轴，但不会再被拖成浮动/交互式退出窗口；
   （c）v0.9.5 已确认的 HEVC 第 8 集画面、4K 第 2 集尾部 `moov`、集数 1…24 排序不要回归。
   失败时请附「拖动后是否出现准备提示、时间显示是否变化、播放器是否回到原位置」和截图。
2. 若安乐传时间轴仍不能拖：需要确认 slider 是否灰色；若不灰但跳回原位，继续查 `Remux.prepareURL` 首段发布与 seek 后替换 `AVPlayerItem` 的回调。
3. 若直接播放器仍能被拖成浮窗：附拖动动作（长按、下拉还是画中画按钮）和出现的具体窗口形态；目前已同时关闭 PiP 和交互式 modal 拖拽。
4. **TASK-06 / TASK-12 / TASK-14 剩余**：等用户指令。

## 已知限制
- 原生包需要自行签名安装。**沙箱与原生播放头未经真机验证**（无 iOS 设备/模拟器）。
- 执行时限依赖私有符号 `JSContextGroupSetExecutionTimeLimit`，取不到时只有超时提示，不能抢占死循环。
- `Widget.alert`、`Widget.openWebView`、WebDAV/SMB 未实现。Emby 与 Jellyfin 已有接入；Jellyfin 真实服务器端到端及真机播放尚未验证。
- TMDB 需要用户自备密钥；未配置时「TMDB 发现」与详情页会明确提示，模块调用 `Widget.tmdb` 会抛「映屿尚未配置 TMDB 访问」。TMDB 免费额度约 50 次/秒，本代理没有做响应缓存。
- 字幕与弹幕的**真机显示效果未验证**（无 iOS 设备）：`AVPlayerViewController.contentOverlayView` 叠加、右上角按钮位置与触摸穿透都需真机确认。
- 弹幕上限 3000 条/次、字幕最多 4 轨、单条 1MB；超大弹幕库会被截断。
- 共享目录 `releases/` 有 3 个中间产物（`Luma-0.4.0-unsigned.ipa`、`-b4`、`.new`）因文件保护无法删除，需用户在设置中清理。

## 协作约定
- 每轮结束：更新本文件 + TASKS.md，`git commit -m "vX.Y.Z: 摘要"`
- 改动前端后必须同步到 `/var/minis/workspace/Luma/`（分批复制，media 一次可能超限）
- 改版本号：`Luma/Info.plist` 的 CFBundleShortVersionString + CFBundleVersion
- 不给用户输出敏感信息（Apple ID 密码、p12 密码、配对文件）
