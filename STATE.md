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
- 编译分两步，先生成 LLVM 位码再编译 ARM64，使用 `.objects/` 缓存。直接一次编译曾遇到执行器停止，分步编译已成功。

## 关键路径
- 工程根：`/root/Luma_build`
- `Luma/main.m` 负责 UIKit、WKWebView、AVPlayer 和文件选择。`Luma/Playback.h` 实现计时逻辑。`Luma/ModuleEngine.{h,m}` 管理每个请求的 JavaScriptCore 上下文。
- `Luma/Web/` 包含入口 index.html、原有片库、playback.js、discovery.js 和 media/。`modules/` 中的 showcase.js 与 runtime.js 由原生引擎加载，preview.html 仅用于网页预览。
- 图标/plist：`Luma/Icon.png`、`Luma/AppIcon*.png`、`Luma/Info.plist`（由 `icons.py` 生成）
- 媒体生产：`assets.py`（转码）、`posters.py`（竖版海报）、`frames.py`（抽帧）、`library.py`（素材抓取）
- **手机预览版**：`/var/minis/workspace/Luma/`（同步自 Luma/Web，用户可直接点开体验）
- 本轮产物 `/root/Luma_build/Luma-0.2.0-unsigned.ipa`，25,748,059 字节，ARM64，最低 iOS 16.0。原 v0.1.0 包仍保留。

## 当前版本
- **v0.2.0**（构建号 2，未签名 IPA 已产出并校验）
- Bundle ID：`studio.luma.yingyu.xs.beta`
- 显示名：映屿 / Luma

## 已完成
- 前端：首页横滑推荐、海报墙、搜索、分类筛选、详情、主题片单选集、收藏、历史、断点续播、倍速、全屏、本地文件、HTTPS 直链
- 8 部 Blender 开放电影离线片段（H.264+AAC，各约 17~20s，共 24.5MB）+ 竖版海报 + 字标
- 原生端使用 WKWebView、AVPlayerViewController、场景生命周期和安全作用域文件访问。支持全屏播放、进度回写与样片续播。
- v0.2.0 增加起播 18 秒、停滞 25 秒的前台超时判断，区分网络、权限、文件和编码错误。支持重试、修改地址及重选文件，未增加解码器。
- 首页和片库可进入内置片单「光影漫游」。每次请求独立 JSContext，支持 Promise，带有请求取消与过期回调过滤。网页预览用隔离的 iframe 加载同一组脚本。当前只处理随包片单和内置短片。
- 构建脚本分步生成对象文件并链接 JavaScriptCore。Git 已纳入 index.html 和 modules/preview.html。
- 视觉采用深色界面，保留原海报、渐变、横屏和平板布局。

## 2026-12-15 本轮验证
- `node tests/modules.test.cjs` 同一组模块测试 7 项通过。`node tests/bridge.test.cjs` 播放和模块消息模拟 5 项通过。计时测试用 `clang -std=c11 -Wall -Wextra -Werror tests/playback.c -lm -o /tmp/luma-watch && /tmp/luma-watch`。
- Rex 离线工具验证了内置模块的元数据、两页列表、搜索和详情。WebKit 预览验证翻页、搜索、空结果、返回页码、损坏文件及无效地址反馈。8 个片段分别从播放入口加载到 readyState 4。
- 未签名 IPA 通过 ZIP 完整性检查。共享副本与构建结果的 SHA-256 均为 `c65d1b66a9b0d1cc1f616d032b04b9574e3aeea4c270cf09fe02ab3c59a0833a`。

## 下一步（按 TASK 优先级）
用户已选 **A（自行侧载）**。跨会话使用 [下载映屿 v0.2.0](minis://shared/Luma/releases/Luma-0.2.0-unsigned.ipa)。

TASK-01 等待用户安装反馈，之后进行 TASK-02。未收到反馈时可推进 TASK-05，补全参数默认值、入口选择、版本校验和通用返回类型。相关规范在 `/var/minis/skills/rex-modules/references/guide.md`。

`/var/minis/workspace/` 随会话变化。同步时可将 media/ 和其余文件分批复制，避免一次命令超出传输限额。

## 已知限制
- 原生包需要自行签名安装。未真机验证原生界面、JSContext 调用、AVPlayer 和实际网络流。
- 未开放外部 Rex 脚本导入、Widget.http 等功能。响应超时仅终止等待，不能抢占同步执行的任意第三方脚本。
- 未接入 TMDB、Emby、Jellyfin、WebDAV、字幕、弹幕及 HDR。

## 协作约定
- 每轮结束：更新本文件 + TASKS.md，`git commit -m "vX.Y.Z: 摘要"`
- 改动前端后必须同步到 `/var/minis/workspace/Luma/`（用户可预览）
- 改版本号：`Luma/Info.plist` 的 CFBundleShortVersionString + CFBundleVersion
- 不给用户输出敏感信息（Apple ID 密码、p12 密码、配对文件）
