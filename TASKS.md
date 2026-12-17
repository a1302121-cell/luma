# 映屿 Luma · 任务队列（100 轮续接用）

> 规则：从上往下做。每轮只做 1~2 个 TASK，做完打 `[x]` 并更新 STATE.md。
> `[ ]` 待做 · `[~]` 进行中 · `[x]` 完成 · `[!]` 阻塞（写原因）

## 里程碑 M1 · 能装能用（目标：第 1~10 轮）
- [~] TASK-01 签名与真机安装（已选 A 自行侧载，v0.4.0 未签名 IPA 已校验并备好，等待安装结果）
- [ ] TASK-02 真机 UI 验证与修复（等 TASK-01）
- [x] TASK-03 播放稳定性。v0.2.0 加入起播、缓冲超时和分类提示，可重试、修改地址或重选文件。暂停与后台不累计超时，未加入转码或新解码器。原生交互验收归 TASK-02。

## 里程碑 M2 · 模块化（目标：第 10~35 轮）
- [x] TASK-04 JS 模块引擎骨架。仅运行随包内置的片单，每次独立 JSContext，串行执行、请求取消、响应超时。保留外部脚本隔离与资源限制的后续工作。
- [x] TASK-05 WidgetMetadata 解析与列表/详情/搜索协议。v0.3.0 补齐入口声明、参数默认值与条件显示、页码/偏移/语言/时区、连续翻页、最低版本校验和通用条目解码；内置片单与播放限制保持回归。
- [~] TASK-06 首个 Rex 模块兼容跑通。v0.5.0 已用用户提供的无损云 v1.0.1 原版模块在测试中跑通 10 项（含真实响应回放 1 项）。已落地配置分开持久化、外部线路选择、选集分组、请求取消；真机安装验收归 TASK-02。
- [x] TASK-07 模块管理 UI 与沙箱隔离。v0.4.0 完成导入/启用/删除/日志、模块中心与外部浏览页；沙箱含 8 秒执行时限、HTTPS 主机白名单、重定向校验、4MB 响应与请求数/存储配额。Widget.http/storage/i18n/html/utils 已实现，alert/openWebView/tmdb 明确报暂不支持。真机验收归 TASK-02。
- [x] TASK-08 资源/字幕/弹幕。v0.6.0 完成：SRT/WebVTT/ASS 解析（C，含 GB18030 回退）、原生叠加层字幕（多轨切换、描边）、弹幕三段链（searchDanmu→getDetail→getComments，含分段入口）与滚动/顶部/底部渲染。真机显示验收归 TASK-02。

## 里程碑 M3 · 数据源（目标：第 35~60 轮）
- [x] TASK-09 TMDB 元数据。v0.7.0 完成：原生 `Luma/TMDB.{h,m}` 代理（v3 API Key / v4 Read Token 自动识别，密钥存本机，只放行相对路径），模块 `Widget.tmdb.get` 直接返回响应体；首页「TMDB 发现」支持电影/剧集热门与搜索、分页；TMDB 详情页含海报、背景图、评分、类型、简介、演职员、分季分集（默认自动加载首个正片季）；详情页可按 TMDB 编号挑片源模块并聚合起播，剧集按季/集传给 `loadResource`。资源入口执行时限放宽到 30 秒、请求上限 24、硬超时 40 秒，适配跨模块 TMDB 反查。密钥保存时立即用 `configuration` 验证，401 直接拒收。
- [x] TASK-10 Emby 接入（v0.8.0）。新增原生 `Luma/Emby.{h,m}`：服务器地址校验（允许 http 局域网）、`/Users/AuthenticateByName` 登录、令牌与 userId 存本机、REST 代理（路径白名单、8MB 上限、15s 超时）、媒体库/条目列表、`PlaybackInfo` 解析播放地址（令牌只放请求头，不下发网页）、进度回写（`/Sessions/Playing/Progress`，20 秒限频、播完必写）。前端 `Web/emby.js`：模块中心登录表单与状态、首页 Emby 入口、媒体库浏览（媒体库→文件夹→条目，可逐级返回）、卡片（海报/年份/时长/续播位置）、播放走 `stream` 通道并带 `emby:` 会话、进度回写。原生侧 `longResume` 让网络线路续播位置放宽到 4 小时。新增 `tests/emby.test.cjs` 20 项；v0.9.1 加入纯 C 本机 MKV→fMP4 HLS 与分类/详情改造；v0.9.2 修复 BlockGroup 关键帧识别；v0.9.3 增加单集媒体信息面板（按集请求 MediaSources/MediaStreams）、Emby 请求超时、禁止生成音频单轨 HLS。v0.9.4 修复两处真机问题：MP4 内 HEVC 采样条目 `hev1`→`hvc1` 本地代理（`Mp4Patch.c` + `Mp4Proxy.m`，第 8 集黑屏的根因），以及 `Remux.m` 起播前预读限流 0 秒造成的自锁（《安乐传》第 7 集卡在「正在准备」）。v0.9.5：发布门槛降到 1 段以缩短弹窗等待；重封装路径关闭系统控件改用 `LumaOverlay` 自绘整集时间轴（消除「直播」角标、无进度条与画中画浮窗乱拖）；分集改按 `ParentIndexNumber,IndexNumber` 排序（实测 SortName 返回 2,8,18,14…）；新增 `LumaMp4TailWindow()` 支持 `moov` 在文件尾的大 MP4（4K 第 2 集「HEVC 标记无法修正」的根因）；网页 `<video>` 关闭画中画。v0.9.6：Emby 时长从条目→MediaSource→PlaybackInfo 回退，明确打开自绘层触摸并修复 seek 忙时 slider 锁死，原生播放器禁止交互式拖拽退出/再次关闭 PiP。v0.9.7：关闭 AVPlayerViewController 默认开启的视频帧分析长按浮层，强制全屏起播；Emby 详情页去除大背景和内部元数据，简介截短，媒体信息/单集简介/演职员默认折叠。真机复测长按仍出现浮动小窗。v0.9.8：改为自有 `LumaScreen` + `LumaPlayerSurface`(AVPlayerLayer) 容器，移除 AVPlayerViewController；自绘控件覆盖所有播放路径（轻点显隐/4 秒自动隐藏、暂停与拖动保持显示），新增内嵌音轨/字幕选择菜单 (`LumaMediaSelection`)，普通路径使用 AVPlayer seek（带序号与过期回调保护），MKV 仍走 remux seek。v0.9.9 针对《安乐传》约 3 秒一卡：取消错误 moov 快捷分支改为按精确清单的标准分段读取，1MB 阻塞 Range 归并、描述符 40/在途 32MB 预算、自适应 25/50ms 读取节奏且 seek 不再推给 Remux，首播 5 秒与缓冲收紧，隐藏控件留黑顶条并缩小关闭/选轨返回/退出热区，切换媒体轨去掉黑屏占位。
- [x] TASK-20 选集即自动匹配多线路（v0.7.2）。选中集数后自动向所有已启用模块顺序请求 `loadResource`，按模块分组列在剧集下方（模块名 + 条数 + 字幕/弹幕角标），点任意一条直接起播；加载中显示 spinner 与进度，失败可「重新匹配」；记住上次出线路的模块优先询问。同时修首页模块卡片标题被挤成竖排、新增左滑返回（仅左缘 44px 起手、横向 >76px 触发）。
- [x] TASK-27 横屏跟随手机横握方向（v0.7.5）。用户澄清「横屏的方向应该是手机的方向」：v0.7.4 固定 LandscapeRight，换个方向横握画面会反。改为读 `UIDevice.orientation` 映射（设备左↔界面右），`viewDidLoad` 开启方向通知，播放页监听 `UIDeviceOrientationDidChangeNotification` 跟随左右切换，竖握/平放忽略；`lastLandscape` 让兜底纠正原路转回。
- [x] TASK-26 播放方向锁定横屏（v0.7.4）。用户真机反馈「横屏播放时长按画面、松手变竖屏」：原因 `LumaScreen` 的 mask 为 `AllButUpsideDown`，长按后系统按设备物理方向重新布局。改为播放页 `supportedInterfaceOrientations` 只返回 `Landscape`，`viewWillTransitionToSize` 里发现变竖立刻 `lumaSetOrient(Landscape)` 兜底，`viewWillDisappear` 时先锁回竖屏再退出动画。
- [x] TASK-25 交互打磨（v0.7.3）。① 左滑返回加跟手位移（前 60px 1:1、超出后减速）+ 滑出动画 + 未过阈值回弹，弹层进/退场也补了左右浮入过渡并兼容 `prefers-reduced-motion`；② 线路按清晰度归栏（4K/2K/1080P/720P/480P/360P/其他，栏内再按模块分组，保留原始线路索引）；③ 季数超过 16 自动分页（「季范围」下拉，切页不发请求，选中跨页自动跟随）；④ 原生播放器改为默认横屏（`LumaScreen` 强制横屏进场、可自由旋转；应用级 `supportedInterfaceOrientationsForWindow` 统一定向，退出播放回到竖屏）。
- [x] TASK-11 Jellyfin 接入（v0.9.0，构建 16）。独立原生 `Jellyfin.{h,m}` 与前端 `jellyfin.js`，账号、令牌、播放会话与 Emby 隔离；媒体库/文件夹/季/集逐层浏览及分页；PlaybackInfo 协商，网页只拿一次性句柄，原生持有流地址和认证信息；播放生命周期回写及失败后重新协商。15 套件 125 项 JS 日志全过，Jellyfin 33 项交付时复跑通过，官方 API 合约 6 项通过。IPA 已于 2026-12-16 补建并校验：`minis://shared/Luma/releases/Luma-0.9.0-build16-unsigned.ipa`。没有真实 Jellyfin 账号，真实服务器及 iPhone 验收仍归 TASK-02。
- [ ] TASK-12 WebDAV / SMB 浏览与播放
- [ ] TASK-13 多源合并与去重

## 里程碑 M4 · 体验（目标：第 60~80 轮）
- [~] TASK-14 字幕（外挂 SRT/ASS + 双字幕）。v0.6.0 已支持外挂 SRT/VTT/ASS 多轨与开关；双字幕（同屏两种语言）未做。
- [x] TASK-15 弹幕渲染层。v0.6.0 完成三段链接入与 CADisplayLink 渲染，暂停自动停住、拖动重置、暂停降帧。v0.6.1 增加随包自检模块与一键导入，便于真机验证。
- [ ] TASK-16 追剧日历与提醒
- [ ] TASK-17 观看统计与海报墙样式
- [ ] TASK-18 iCloud 同步

## 里程碑 M5 · 打磨（目标：第 80~100 轮）
- [ ] TASK-19 播放器内核增强（HDR/多音轨/画中画）
- [ ] TASK-21 性能优化（启动/内存/滚动）
- [ ] TASK-22 视觉细节打磨（动效/转场/字体）
- [ ] TASK-23 稳定性与异常兜底全量回归
- [ ] TASK-24 打包发布流程（自动版本号/变更日志）

## 阻塞清单
- 下一窗口：优先等 v0.9.9 真机反馈《安乐传》3 秒一卡是否解决；若仍卡，按 STATE.md「下一窗口续接」抓媒体信息并定位 Range/缓冲。
- TASK-01 已确认由用户自行侧载，等待真机安装结果。收到反馈后进行 TASK-02，重点核查原生关闭后再播放、播放超时、文件选择取消、光影漫游分页和搜索、模块导入与起播、字幕与弹幕叠加、TMDB 密钥设置与详情页。等待期间已完成 TASK-07 / TASK-08 / TASK-09。

## 签名方案（2026-12-15 已选 A）
- A 自行侧载。用户使用 AltStore 或 Sideloadly 在本地签名安装，未签名 IPA 链接见 STATE.md。
- B 和 C 为备选方案，分别是本机免费自签和开发者证书签名。
