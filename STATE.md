# 映屿 Luma · 项目状态（每轮必读，每轮必更新）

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
- 本轮产物 `/root/Luma_build/Luma-0.6.1-unsigned.ipa`，24.8MB，ARM64，最低 iOS 16.0，SHA-256 `b6a49f65…0ac64`。共享副本：`/var/minis/shared/Luma/releases/Luma-0.6.1-final-unsigned.ipa`（同名旧文件因文件保护无法覆盖，用 final 后缀）。

## 当前版本
- **v0.6.1**（构建号 7，未签名 IPA 已产出并校验）
- 2026-12-16 本轮（可测性补强）：新增随包分发的自检模块 `samples/luma-demo.js`（内置 2 条字幕、15 条弹幕、公共 Apple 示例 HLS），模块中心加「一键导入自检模块」（原生 `moduleDemo` 消息直接读包内源码）。条目与字幕入口都支持**内联字幕正文** `content`/`text`，不必托管字幕文件。外部模块详情页与列表页新增能力角标（字幕 / 弹幕 / 自带字幕），一眼看出哪个模块有这些能力。叠加层按标题+条数去重同名字幕轨。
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
  - 沙箱：每模块独立 JSContext，`JSContextGroupSetExecutionTimeLimit` 8 秒硬性中断（dlopen 取符号，符号缺失时降级为只做超时提示）；仅 HTTPS 且拒绝内网/回环主机；重定向逐跳校验；响应 4MB 上限；请求数上限 40/次；存储 256KB、单值 32KB；`console.*` 最近 120 条日志。
  - shim：`Widget.http`（get/post/put/delete/request，自动解析 JSON、`decodable:false` 保留文本、3–40 秒 timeout、返回 headers）、`Widget.storage`、`Widget.i18n`、`Widget.html`（Cheerio 按需加载）、`Widget.utils`、`Widget.tmdb`/`alert`/`openWebView` 明确报「暂不支持」。
  - 协议：inspect/list/search/detail/resource/subtitle 全链路，资源与字幕入口按固定 id `loadResource`/`loadSubtitle` 调用，播放上下文按字符串传递。
  - 条目解码：严格校验 id/type/title/link/posterPath/customHeaders，保留 `videoUrl`/`playerType`/`customHeaders`/`subtitles`，拒绝 `javascript:`/`file:`/内嵌账号链接与畸形请求头。
  - UI：首页与「我的」进入模块中心，支持导入（系统文件选择）、启用/停用、删除、调试日志、入口列表与搜索、详情页、线路选择与起播。原生播放器支持自定义请求头。
  - 内置片单与外部模块使用**独立回复通道**（`lumaModuleReply` / `lumaExternalReply`），互不拦截。

## 2026-12-15 本轮验证（v0.6.0）
- 脚本测试 57 项全过：bridge 5、center 5、danmu 3、external 7、extras 4、items 10、journey 1、modules 7、protocol 9、storage 2、wushunyun 10。
- C 测试：`cc -o /tmp/subtest tests/subtitle.c Luma/Subtitle.c` 通过（SRT 转义与续行、VTT 排序与标签、ASS 覆盖标签与 \N）；`tests/playback.c` 计时逻辑仍通过。
- WebKit 预览回归：首页 4 个导航、精选与片单两个横滑、片库 8 张卡、详情 3 集、搜索命中 1 部、选集起播 `media/sing.mp4`、关闭正常；模块中心在网页预览下给出「不能运行外部模块」提示，文案已更新为含字幕与弹幕。
- IPA 校验：magic `0xfeedfacf`、355288 字节、含 `LumaOverlay`/`lumaSubtitleParse` 符号，Web 侧 modules.js 含 `collectExtras`/`loadDanmuChain`/`hasDanmu`，Info.plist 0.6.0。

## 2026-12-15 上轮验证（v0.5.0）
- 脚本测试 44 项全过：modules 7、items 10、protocol 9、bridge 5、journey 1、external 7、center 5。
- 新测试覆盖：入口类型过滤（stream/subtitle 不进可浏览入口）、link 允许模块自有标识但拒绝危险协议、请求头超量整项拒绝、JSON 自动解析与响应头、i18n 简繁不回退、取消请求立即结算 Promise、过期回复丢弃、日志转义。
- WebKit 预览：模块中心在网页预览下给出「不能运行外部模块」的明确提示；内置片单、搜索、翻页回归正常，无脚本错误。
- IPA 结构检查：Web/engine 下 5 个脚本与 cheerio 均已打包，ARM64、magic 0xfeedfacf。

## 下一步（按 TASK 优先级）
用户已选 **A（自行侧载）**。跨会话使用 [下载映屿 v0.4.0](minis://shared/Luma/releases/Luma-0.4.0-final-unsigned.ipa)。

1. **TASK-02 真机验收（最高优先）**：装 v0.4.0 后重点核查——模块中心导入/启用/删除、外部模块列表与搜索、详情返回、线路起播（含自定义请求头）、沙箱超时提示、日志页；以及上轮遗留的关闭后再播放、播放超时、文件选择取消、片单分页。
2. **TASK-06**：等用户提供真实 Rex 模块做兼容验证；若模块用到 `Widget.alert`/`openWebView`/`Widget.tmdb`，需按真机反馈决定是否补原生界面与 TMDB 代理。
3. **TASK-14**：外挂字幕多轨已完成；「双字幕同屏」与字幕样式设置待做。TASK-09 TMDB 是下一个大块。

## 已知限制
- 原生包需要自行签名安装。**沙箱与原生播放头未经真机验证**（无 iOS 设备/模拟器）。
- 执行时限依赖私有符号 `JSContextGroupSetExecutionTimeLimit`，取不到时只有超时提示，不能抢占死循环。
- `Widget.tmdb`、`Widget.alert`、`Widget.openWebView`、Emby/Jellyfin/WebDAV 未实现。
- 字幕与弹幕的**真机显示效果未验证**（无 iOS 设备）：`AVPlayerViewController.contentOverlayView` 叠加、右上角按钮位置与触摸穿透都需真机确认。
- 弹幕上限 3000 条/次、字幕最多 4 轨、单条 1MB；超大弹幕库会被截断。
- 共享目录 `releases/` 有 3 个中间产物（`Luma-0.4.0-unsigned.ipa`、`-b4`、`.new`）因文件保护无法删除，需用户在设置中清理。

## 协作约定
- 每轮结束：更新本文件 + TASKS.md，`git commit -m "vX.Y.Z: 摘要"`
- 改动前端后必须同步到 `/var/minis/workspace/Luma/`（分批复制，media 一次可能超限）
- 改版本号：`Luma/Info.plist` 的 CFBundleShortVersionString + CFBundleVersion
- 不给用户输出敏感信息（Apple ID 密码、p12 密码、配对文件）
