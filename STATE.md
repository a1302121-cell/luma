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
- 首次编译约 2~3 分钟（头文件多），之后增量快

## 关键路径
- 工程根：`/root/Luma_build`
- 源码：`Luma/main.m`（约 176 行，UIKit+WKWebView+AVPlayer+文件选择器）
- 前端：`Luma/Web/{index.html,look.css,app.js,catalog.js,icons.js}` + `media/`
- 图标/plist：`Luma/Icon.png`、`Luma/AppIcon*.png`、`Luma/Info.plist`（由 `icons.py` 生成）
- 媒体生产：`assets.py`（转码）、`posters.py`（竖版海报）、`frames.py`（抽帧）、`library.py`（素材抓取）
- **手机预览版**：`/var/minis/workspace/Luma/`（同步自 Luma/Web，用户可直接点开体验）
- 构建产物：`/root/Luma_build/Luma-0.1.0-unsigned.ipa`（24.5MB，ARM64，minos 16.0）

## 当前版本
- **v0.1.0**（未签名 IPA 已产出）
- Bundle ID：`studio.luma.yingyu.xs.beta`
- 显示名：映屿 / Luma

## 已完成
- 前端：首页横滑推荐、海报墙、搜索、分类筛选、详情、主题片单选集、收藏、历史、断点续播、倍速、全屏、本地文件、HTTPS 直链
- 8 部 Blender 开放电影离线片段（H.264+AAC，各约 17~20s，共 24.5MB）+ 竖版海报 + 字标
- 原生：WKWebView 容器、JS 桥（file/clip/url）、AVPlayerViewController 全屏播放、进度回写、断点续播、安全作用域文件访问、场景生命周期（iOS 27 兼容）、深色状态栏
- 构建链：交叉编译 + 链接 + IPA 打包 + 一键脚本，全部验证通过
- 视觉：暗色沉浸式、渐变遮罩、海报比例、安全区适配、横屏/平板断点

## 下一步（按 TASK 优先级）
见 `TASKS.md`。用户已选 **A（自行侧载）**。v0.1.0 未签名包已通过 ZIP 完整性检查，共享副本已与原件逐字节比对，可在任意会话使用 [下载映屿 v0.1.0](minis://shared/Luma/releases/Luma-0.1.0-unsigned.ipa)。

TASK-01 等待用户通过 AltStore 或 Sideloadly 签名安装并反馈。真机启动、界面和播放尚未验证。收到结果后接 TASK-02，等待期间可独立推进 TASK-03。

2026-12-15 已在新会话读回进度并核对上一轮的选择。`/var/minis/workspace/` 随会话变化，上述预览路径仅对已同步过的会话有效。

## 已知限制
- 未签名，无法直接安装；需签名（免费 Apple ID 7 天 / 付费 p12）
- 未接入 Rex JS 模块引擎（下一步 TASK-04）
- 未接入 TMDB / Emby / Jellyfin / WebDAV
- 无字幕、弹幕、HDR
- WebKit 前端在真机上的表现未经真机验证（仅 Mac 端 WebKit 预览 + JS 单测）

## 协作约定
- 每轮结束：更新本文件 + TASKS.md，`git commit -m "vX.Y.Z: 摘要"`
- 改动前端后必须同步到 `/var/minis/workspace/Luma/`（用户可预览）
- 改版本号：`Luma/Info.plist` 的 CFBundleShortVersionString + CFBundleVersion
- 不给用户输出敏感信息（Apple ID 密码、p12 密码、配对文件）
