import AetherEngine
import Foundation
import UIKit

/// AetherEngine 第二播放内核的 ObjC 桥接入口。
///
/// 本文件是 ObjC（main.m）与 Swift-only 的 AetherEngine 之间唯一的交界层：
/// ObjC 侧只通过 `LumaAetherKernel` 的 @objc 方法访问内核，Swift 侧的
/// 具体类型（AetherEngine / AetherPlayerView）不暴露给 ObjC。
///
/// 当前提交只验证 SPM 依赖、模块导入与链接；真正的播放接入
/// （创建引擎、嵌入 AetherPlayerView、起播/暂停/跳转/停止、音轨字幕）
/// 在后续提交中逐步补齐。
@objc(LumaAetherKernel)
@MainActor
public final class LumaAetherKernel: NSObject {
    /// 供 ObjC 侧探测第二内核是否已成功链接。
    @objc public static func probe() -> String {
        // 引用一个具体类型，确保链接器真的拉入 AetherEngine 静态库，
        // 而不是只通过 import 检查模块接口。
        _ = AetherPlayerView.self
        return "AetherEngine linked"
    }
}
