import Foundation
import UIKit
import Combine
import AetherEngine

/// AetherEngine 第二播放内核的回调。ObjC 侧实现该协议驱动现有界面。
@objc(LumaAetherKernelDelegate)
@MainActor
public protocol LumaAetherKernelDelegate: AnyObject {
    /// 播放位置/时长更新（约每 0.25 秒一次）。
    func aetherKernel(_ kernel: LumaAetherKernel, didUpdatePosition position: Double, duration: Double)
    /// 状态变化：idle / loading / playing / paused / seeking / ended / error。
    func aetherKernel(_ kernel: LumaAetherKernel, didChangeState state: String, playing: Bool)
    /// 音轨/字幕轨列表变化。
    func aetherKernelTracksDidChange(_ kernel: LumaAetherKernel)
    /// 加载或播放失败。
    func aetherKernel(_ kernel: LumaAetherKernel, didFailWith message: String)
    @objc optional func aetherKernelDidCompleteSeek(_ kernel: LumaAetherKernel)
    /// 字幕 cue 或启用状态变化（包括首次异步解码完成）。
    @objc optional func aetherKernelSubtitlePresentationDidChange(_ kernel: LumaAetherKernel)
}

/// AetherEngine 第二播放内核的 ObjC 桥接。
///
/// 只暴露 ObjC 可表示的类型（基础类型与字典），AetherEngine 的 Swift 类型不越过该边界。
/// 手动画中画由独立协调器管理。
@objc(LumaAetherKernel)
@MainActor
public final class LumaAetherKernel: NSObject {
    @objc public weak var delegate: LumaAetherKernelDelegate?
    @objc public private(set) var lastError: String?

    let manualPiP = LumaAetherPiP()
    private let aetherView: AetherPlayerView
    private var engine: AetherEngine?
    private var lastRate: Float = 1
    private var ticker: Timer?
    private var subtitleCuesObservation: AnyCancellable?
    private var loadTask: Task<Void, Never>?
    private var lastStateName = ""
    private var lastPlaying = false
    private var lastPosition = Double.nan
    private var lastDuration = Double.nan

    /// 在 parentView 中创建并约束播放画面。
    @objc public init?(parentView: UIView) {
        self.aetherView = AetherPlayerView(frame: .zero)
        super.init()
        do {
            let engine = try AetherEngine()
            self.engine = engine
            engine.bind(view: aetherView)
            subtitleCuesObservation = Publishers.CombineLatest(engine.$subtitleCues, engine.$isSubtitleActive)
                .receive(on: RunLoop.main)
                .sink { [weak self] _, _ in
                    Task { @MainActor [weak self] in
                        guard let self else { return }
                        self.delegate?.aetherKernelSubtitlePresentationDidChange?(self)
                    }
                }
        } catch {
            self.lastError = "AetherEngine 初始化失败：\(error.localizedDescription)"
            return nil
        }
        aetherView.translatesAutoresizingMaskIntoConstraints = false
        parentView.addSubview(aetherView)
        NSLayoutConstraint.activate([
            aetherView.leadingAnchor.constraint(equalTo: parentView.leadingAnchor),
            aetherView.trailingAnchor.constraint(equalTo: parentView.trailingAnchor),
            aetherView.topAnchor.constraint(equalTo: parentView.topAnchor),
            aetherView.bottomAnchor.constraint(equalTo: parentView.bottomAnchor)
        ])
        startTicker()
    }

    /// 播放画面（供 ObjC 侧做层级/显隐控制）。
    @objc public var view: UIView { aetherView }

    @objc public var position: Double { engine?.currentTime ?? 0 }
    /// 字幕应使用媒体源时间，而不是可能包含时钟偏移的播放位置。
    @objc public var subtitleTime: Double { engine?.sourceTime ?? engine?.currentTime ?? 0 }
    @objc public var duration: Double { engine?.duration ?? 0 }
    @objc public var isPlaying: Bool {
        guard let state = engine?.state else { return false }
        if case .playing = state { return true }
        return false
    }

    /// 加载片源。headers 原样传给 AetherEngine（Emby/Jellyfin 鉴权头）。
    @objc public func load(url: URL, headers: [String: String], startAt seconds: Double, autoplay: Bool) {
        guard engine != nil else { return }
        loadTask?.cancel()
        manualPiP.reset()
        lastError = nil
        var options = LoadOptions()
        options.httpHeaders = headers
        options.autoplay = autoplay
        let start = seconds.isFinite && seconds > 0 ? seconds : 0
        loadTask = Task { [weak self] in
            guard let self, let engine = self.engine else { return }
            var retried = false
            while true {
                do {
                    try await engine.load(url: url, startPosition: start, options: options)
                    if !Task.isCancelled { self.manualPiP.loadedSource(engine) }
                    return
                } catch {
                    // 被新的加载或 stop() 取代：这是主动取消，不是播放失败，不能弹错误。
                    if Task.isCancelled { return }
                    let cancelled = error is CancellationError || (error as? URLError)?.code == .cancelled
                    if cancelled {
                        // 引擎内部拆旧管线时抛出的取消：旧管线此时已清干净，重试一次。
                        if !retried {
                            retried = true
                            continue
                        }
                        return
                    }
                    let message = error.localizedDescription
                    self.lastError = message
                    self.delegate?.aetherKernel(self, didFailWith: message)
                    return
                }
            }
        }
    }

    @objc public func play() {
        engine?.play()
        if lastRate != 1 { engine?.setRate(lastRate) }
    }
    @objc public func pause() { engine?.pause() }
    @objc public func togglePlayPause() { engine?.togglePlayPause() }

    @objc public func seek(to seconds: Double) {
        guard engine != nil, seconds.isFinite else { return }
        Task { [weak self] in
            guard let engine = self?.engine else { return }
            await engine.seek(to: seconds)
            if let rate = self?.lastRate, rate != 1 { engine.setRate(rate) }
            self?.delegate?.aetherKernelDidCompleteSeek?(self!)
        }
    }

    @objc public func setRate(_ rate: Float) { lastRate = rate; engine?.setRate(rate) }

    @objc public func stop() {
        loadTask?.cancel()
        loadTask = nil
        manualPiP.reset()
        engine?.stop()
    }

    /// 停止并移除播放画面，之后不应再使用该实例。
    @objc public func dispose() {
        stop()
        ticker?.invalidate()
        ticker = nil
        aetherView.removeFromSuperview()
    }

    // MARK: - 轨道

    @objc public func audioTrackOptions() -> [[String: Any]] {
        guard let engine else { return [] }
        return engine.audioTracks.enumerated().map { index, track in
            [
                "index": index,
                "id": track.id,
                "title": Self.title(for: track),
                "rawName": track.name,
                "codec": track.codec,
                "language": track.language ?? "",
                "channels": track.channels,
                "isDefault": track.isDefault
            ]
        }
    }

    @objc public func subtitleTrackOptions() -> [[String: Any]] {
        guard let engine else { return [] }
        return engine.subtitleTracks.enumerated().map { index, track in
            [
                "index": index,
                "id": track.id,
                "title": Self.title(for: track),
                "rawName": track.name,
                "codec": track.codec,
                "language": track.language ?? "",
                "isDefault": track.isDefault,
                "isExternal": track.isExternal
            ]
        }
    }

    // Keep the optional ID: negative IDs are valid for external subtitles.
    func panelTrackID(audio: Bool) -> Int? {
        guard let engine else { return nil }
        return audio ? engine.activeAudioTrackIndex : (engine.isSubtitleActive ? engine.activeSubtitleTrackIndex : nil)
    }
    var panelSubtitlesOff: Bool { engine?.isSubtitleActive == false }

    @objc public func selectAudioTrack(at index: Int) { engine?.selectAudioTrack(index: index) }
    @objc public func selectSubtitleTrack(at index: Int) { engine?.selectSubtitleTrack(index: index) }

    /// 返回当前 AET 字幕 cue：文字轨与 PGS/DVD 位图轨共用覆盖层。
    @objc public func subtitlePresentation(at seconds: Double) -> [AnyHashable: Any]? {
        guard let engine, engine.isSubtitleActive, seconds.isFinite else { return nil }
        let active = engine.subtitleCues.filter {
            $0.startTime <= seconds + 0.08 && $0.endTime >= seconds - 0.12
        }
        let lines = active.compactMap(\.text).filter { !$0.isEmpty }
        if !lines.isEmpty {
            let placement = active.compactMap(\.placement).last
            var result: [String: Any] = ["text": lines.joined(separator: "\n")]
            if let point = placement?.position { result["position"] = NSValue(cgPoint: point) }
            if let alignment = placement?.alignment { result["alignment"] = alignment }
            return result
        }
        for cue in active.reversed() {
            guard case .image(let image) = cue.body else { continue }
            return [
                "image": UIImage(cgImage: image.cgImage, scale: UIScreen.main.scale, orientation: .up),
                "position": NSValue(cgRect: image.position),
            ]
        }
        return [:]
    }
    @objc public func clearSubtitle() { engine?.clearSubtitle() }

    @objc public func selectSidecarSubtitle(url: URL, headers: [String: String]?) {
        engine?.selectSidecarSubtitle(url: url, httpHeaders: headers)
    }

    // MARK: - 内部

    private static func title(for track: TrackInfo) -> String {
        var parts: [String] = []
        if !track.name.isEmpty { parts.append(track.name) }
        if let language = track.language, !language.isEmpty { parts.append(language.uppercased()) }
        if parts.isEmpty { parts.append(track.codec.uppercased()) }
        return parts.joined(separator: " · ")
    }

    private func startTicker() {
        ticker?.invalidate()
        ticker = Timer.scheduledTimer(timeInterval: 0.25, target: self, selector: #selector(tick(_:)), userInfo: nil, repeats: true)
    }

    @objc private func tick(_ timer: Timer) {
        guard let engine else { return }
        manualPiP.refresh()
        let state = engine.state
        let (name, playing) = Self.describe(state)
        if name != lastStateName || playing != lastPlaying {
            lastStateName = name
            lastPlaying = playing
            delegate?.aetherKernel(self, didChangeState: name, playing: playing)
        }
        let position = engine.currentTime
        let duration = engine.duration
        // lastPosition/lastDuration 初值是 NaN，而 NaN 的任何比较都是 false：
        // 先判断「还没收到过有效数值」，否则第一次回报永远不会发生（进度条永远拿不到时长）。
        let first = !lastPosition.isFinite || !lastDuration.isFinite
        if first || abs(position - lastPosition) > 0.05 || abs(duration - lastDuration) > 0.05 {
            lastPosition = position
            lastDuration = duration
            delegate?.aetherKernel(self, didUpdatePosition: position, duration: duration)
        }
    }

    private static func describe(_ state: PlaybackState) -> (String, Bool) {
        switch state {
        case .idle: return ("idle", false)
        case .loading: return ("loading", false)
        case .playing: return ("playing", true)
        case .paused: return ("paused", false)
        case .seeking: return ("seeking", false)
        case .ended: return ("ended", false)
        case .error: return ("error", false)
        }
    }
}
