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
- 编译分两步，先生成 LLVM 位码再编译 ARM64，使用 `.objects/` 缓存，按源文件、头文件与编译参数判断是否重编。一次命令里连续跑两步 clang 容易让执行器停止：如遇中断，逐步执行 `clang -emit-llvm` 和 `clang -c` 即可，不必重走整条构建。

## 关键路径
- 工程根：`/root/Luma_build`
- `Luma/main.m` 负责 UIKit、WKWebView、AVPlayer 和文件选择。`Luma/Playback.h` 实现计时逻辑。`Luma/ModuleEngine.{h,m}` 管理每个请求的 JavaScriptCore 上下文。
- `Luma/Web/` 包含入口 index.html、原有片库、playback.js、discovery.js 和 media/。`modules/` 中的 showcase.js 与 runtime.js 由原生引擎加载，preview.html 仅用于网页预览。
- 图标/plist：`Luma/Icon.png`、`Luma/AppIcon*.png`、`Luma/Info.plist`（由 `icons.py` 生成）
- 媒体生产：`assets.py`（转码）、`posters.py`（竖版海报）、`frames.py`（抽帧）、`library.py`（素材抓取）
- **手机预览版**：`/var/minis/workspace/Luma/`（同步自 Luma/Web，用户可直接点开体验）
- 本轮产物 `/root/Luma_build/Luma-0.3.0-unsigned.ipa`，25,756,378 字节，ARM64，最低 iOS 16.0。v0.1.0 与 v0.2.0 包仍保留。

## 当前版本
- **v0.3.0**（构建号 3，未签名 IPA 已产出并校验）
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
- v0.3.0 补齐模块协议：入口由元数据声明，支持全局与入口筛选、页码/偏移/语言/时区等参数类型、条件显示、翻页与最低版本检查；新增通用影片条目与详情解码，内置片单仍保持严格的 `luma:clip:` 离线限制。
- 「光影漫游」升到模块 v1.1.0：新增「光影年表」入口，每页 3 部、从第 0 页起、支持年份正序/倒序；「短片精选」每页 4 部。类型筛选同时作用于列表、年表与搜索；搜索继承当前类型。片单页支持连续翻页、切换入口与从详情返回后保留页码。

## 2026-12-15 本轮验证
- 脚本测试 32 项全过：`node tests/modules.test.cjs` 7 项、`items.test.cjs` 10 项、`protocol.test.cjs` 9 项、`bridge.test.cjs` 5 项、`journey.test.cjs` 1 项。计时测试用 `clang -std=c11 -Wall -Wextra -Werror tests/playback.c -lm -o /tmp/luma-watch && /tmp/luma-watch`。
- Rex 离线工具验证元数据无问题，并核对短片精选两页、年表新旧排序和末页、类型筛选、详情与空搜索。
- WebKit 预览验证入口切换、连续翻页、年表起页、年份正序、类型筛选、搜索、空结果、详情返回后保留页码，以及从片单详情起播到 readyState 4。
- 未签名 IPA 通过 ZIP 完整性检查，包内网页脚本与源码逐字节一致。共享副本与构建结果的 SHA-256 均为 `64f370f263917f74e6ae8e2bad9fad4c302f3215d51a1c7304804c78f8ee966e`。

## 下一步（按 TASK 优先级）
用户已选 **A（自行侧载）**。跨会话使用 [下载映屿 v0.3.0](minis://shared/Luma/releases/Luma-0.3.0-unsigned.ipa)。

TASK-01 等待用户安装反馈，之后进行 TASK-02。TASK-05 已补齐参数默认值、入口选择、版本校验和通用条目。下一步等待用户提供模块以推进 TASK-06；可先做 TASK-07 的模块列表和启停，但外部脚本导入仍属未开放范围，需先补隔离与资源限制。相关规范在 `/var/minis/skills/rex-modules/references/guide.md`。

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
