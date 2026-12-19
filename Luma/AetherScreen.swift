import AVFoundation
import UIKit
import AetherEngine

/// 用 AetherEngine 内核播放媒体直链的播放页。
///
/// 复用 `LumaOverlay` 的播放控件（与系统内核、MKV 重封装内核同一套 UI），
/// 由 `LumaAetherKernel` 负责引擎生命周期。主线程入口，供 ObjC 侧 present。
@objc(LumaAetherScreen)
@MainActor
public final class LumaAetherScreen: UIViewController {
    private let mediaURL: URL
    private let httpHeaders: [String: String]
    private let startAt: Double
    private let itemTitle: String?

    private var kernel: LumaAetherKernel?
    private let overlay = LumaOverlay(frame: .zero)
    private var didApplyDuration = false
    private var didReportFailure = false
    /// 拖动后到引擎完成 seek 之前锁住进度条；引擎回报离开 seeking 或 1.5 秒超时后解锁。
    private var seekPending = false
    private var seekDeadline: TimeInterval = 0
    /// 关闭时回传最后播放位置与总时长（秒），供 ObjC 侧回写 Emby 进度、释放播放会话并通知前端。
    @objc public var onClose: ((Double, Double) -> Void)?
    /// 条目元数据里的总时长（秒）。引擎还没回报时长时用它先把进度条解锁，0 表示未知。
    @objc public var initialDuration: Double = 0
    private var lastPosition: Double = 0
    private var lastDuration: Double = 0
    private var playbackRate: Double = 1
    private var didReportClose = false
    // 最近一次播放/暂停状态：引擎在 loading/seeking 时不代表真实意图，用它做按钮切换依据。
    private var lastPlaying = false

    /// - Parameters:
    ///   - url: 媒体直链（Emby/Jellyfin PlaybackInfo 给出的地址）。
    ///   - headers: 鉴权等 HTTP 头，原样交给引擎。
    ///   - seconds: 起始播放位置。
    ///   - title: 可选的显示标题，仅用于错误提示。
    @objc(initWithURL:headers:startAt:title:) public init(url: URL, headers: [String: String]?, startAt seconds: Double, title: String?) {
        self.mediaURL = url
        self.httpHeaders = headers ?? [:]
        self.startAt = seconds.isFinite ? max(0, seconds) : 0
        self.itemTitle = title
        super.init(nibName: nil, bundle: nil)
        modalPresentationStyle = .fullScreen
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    public override var supportedInterfaceOrientations: UIInterfaceOrientationMask { .landscape }
    public override var prefersStatusBarHidden: Bool { true }
    public override var prefersHomeIndicatorAutoHidden: Bool { true }

    public override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .black
        lastPosition = startAt
        UIApplication.shared.isIdleTimerDisabled = true
        let audioSession = AVAudioSession.sharedInstance()
        try? audioSession.setCategory(.playback, mode: .moviePlayback)
        try? audioSession.setActive(true)

        guard let kernel = LumaAetherKernel(parentView: view) else {
            showFailure("Aether 播放内核初始化失败")
            return
        }
        self.kernel = kernel
        kernel.delegate = self

        overlay.frame = view.bounds
        overlay.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(overlay)
        configureOverlay()

        kernel.load(url: mediaURL, headers: httpHeaders, startAt: startAt, autoplay: true)
    }

    public override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        if !didReportClose {
            didReportClose = true
            onClose?(lastPosition, lastDuration > 0 ? lastDuration : max(0, initialDuration))
        }
        UIApplication.shared.isIdleTimerDisabled = false
        kernel?.delegate = nil
        kernel?.dispose()
        kernel = nil
    }

    private func configureOverlay() {
        // 引擎可能迟迟不回报时长（HTTP 直链、容器信息在尾部、直播等），
        // 先用条目元数据里的总时长把进度条解锁，否则滑块一直处于禁用态，用户根本拖不动。
        let seedDuration = initialDuration.isFinite ? max(0, initialDuration) : 0
        overlay.prepareForSession()
        overlay.configureRemuxControls(
            withDuration: seedDuration,
            position: startAt,
            seekBlock: { [weak self] target in
                guard let self else { return }
                self.beginSeek()
                self.kernel?.seek(to: target)
            },
            playPause: { [weak self] in
                guard let self, let kernel = self.kernel else { return }
                let wantsPause = self.lastPlaying
                self.setPlaying(!wantsPause)
                if wantsPause {
                    kernel.pause()
                } else {
                    kernel.play()
                    if self.playbackRate != 1 { kernel.setRate(Float(self.playbackRate)) }
                }
            },
            close: { [weak self] in
                self?.closePlayer()
            }
        )
        if seedDuration <= 0 {
            overlay.setRemuxSeekEnabled(false)
        }
        overlay.speedBlock = { [weak self] rate in
            guard let self else { return }
            self.playbackRate = rate
            self.kernel?.setRate(Float(rate))
        }
    }

    /// 同步播放键图标与内部状态，保证点按立即有反馈，再以引擎回报校正。
    private func setPlaying(_ playing: Bool) {
        lastPlaying = playing
        overlay.setRemuxPlaying(playing)
    }

    private func closePlayer() {
        kernel?.stop()
        dismiss(animated: true)
    }

    /// 引擎 seek 是异步的：先锁住进度条，等状态回报或超时再解锁，避免拖动一次后永久禁用。
    private func beginSeek() {
        seekPending = true
        seekDeadline = ProcessInfo.processInfo.systemUptime + 1.5
    }

    private func endSeek() {
        guard seekPending else { return }
        seekPending = false
        overlay.setRemuxSeekEnabled(true)
    }

    private func showFailure(_ message: String) {
        guard !didReportFailure, presentedViewController == nil else { return }
        didReportFailure = true
        let alert = UIAlertController(
            title: itemTitle ?? "Aether 播放失败",
            message: message,
            preferredStyle: .alert
        )
        alert.addAction(UIAlertAction(title: "关闭", style: .default) { [weak self] _ in
            self?.closePlayer()
        })
        present(alert, animated: true)
    }
}

extension LumaAetherScreen: LumaAetherKernelDelegate {
    public func aetherKernel(_ kernel: LumaAetherKernel, didUpdatePosition position: Double, duration: Double) {
        if seekPending, ProcessInfo.processInfo.systemUptime >= seekDeadline { endSeek() }
        if position.isFinite, position >= 0 { lastPosition = position }
        if duration.isFinite, duration > 0 { lastDuration = duration }
        if duration > 0, !didApplyDuration {
            didApplyDuration = true
            overlay.setRemuxDurationIfNeeded(duration)
            overlay.setRemuxSeekEnabled(true)
        }
        overlay.updateRemuxPosition(position)
    }

    public func aetherKernel(_ kernel: LumaAetherKernel, didChangeState state: String, playing: Bool) {
        if state == "ended" {
            closePlayer()
            return
        }
        if state != "seeking" { endSeek() }
        // seeking/loading 期间 playing 不代表用户意图，只在确定的播放态同步图标。
        if state == "playing" || state == "paused" || state == "idle" {
            setPlaying(playing)
        }
    }

    public func aetherKernelTracksDidChange(_ kernel: LumaAetherKernel) {
        // 轨道菜单在后续接入 MediaSelection。
    }

    public func aetherKernel(_ kernel: LumaAetherKernel, didFailWith message: String) {
        showFailure(message)
    }
}
