import AVFoundation
import UIKit
import MediaPlayer
import UniformTypeIdentifiers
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
    private var itemTitle: String?
    /// 顶部集数标记（S01E02），由 ObjC 侧从播放上下文带入；为空时隐藏。
    @objc public var episodeLabel: String?
    /// 顶部主标题：剧集用剧名，电影/单集用条目标题；为空回退 itemTitle。
    @objc public var displayTitle: String?

    private var kernel: LumaAetherKernel?
    private let overlay = LumaOverlay(frame: .zero)
    // 原生选集与轨道面板共用控制层的显隐快照和播放状态。
    @objc var episodeOverlay: LumaOverlay { overlay }
    private var didApplyDuration = false
    private var didReportFailure = false
    // 换集时旧片源的 ended 可能晚到：在换源窗口内忽略它，避免被当成播完而关页或自动连播。
    private var switchingSource = false
    private var switchAttempt = 0
    private var pendingSwitch: (url: URL, headers: [String: String], start: Double)?
    private var hasStartedPlayback = false
    private var waitingForData = false
    /// 拖动后到引擎完成 seek 之前锁住进度条；引擎回报离开 seeking 或 1.5 秒超时后解锁。
    private var seekPending = false
    private var seekDeadline: TimeInterval = 0
    private var seekSerial = 0
    private var seekTarget: Double = 0
    /// 关闭时回传最后播放位置与总时长（秒），供 ObjC 侧回写 Emby 进度、释放播放会话并通知前端。
    @objc public var onClose: ((Double, Double) -> Void)?
    /// 关闭全屏播放器前先切换应用方向掩码，避免详情页在横屏中途曝光。
    @objc public var onCloseRequested: (() -> Void)?
    /// 条目元数据里的总时长（秒）。引擎还没回报时长时用它先把进度条解锁，0 表示未知。
    @objc public var initialDuration: Double = 0
    /// 当前播放位置/总时长（秒），供 ObjC 侧无感切换选集时结束旧会话。
    @objc public var currentPosition: Double { lastPosition }
    @objc public var currentDuration: Double { lastDuration > 0 ? lastDuration : max(0, initialDuration) }
    private var lastPosition: Double = 0
    private var lastDuration: Double = 0
    private var playbackRate: Double = 1
    private var didReportClose = false
    // 最近一次播放/暂停状态：引擎在 loading/seeking 时不代表真实意图，用它做按钮切换依据。
    private var lastPlaying = false
    /// 一集播完时回调：返回 true 表示由外部接手（自动下一集），否则关闭播放页。
    @objc public var onFinished: (() -> Bool)?
    private var episodesAvailable = false
    private var onEpisodes: (() -> Void)?
    private var onPreviousEpisode: (() -> Void)?
    private var onNextEpisode: (() -> Void)?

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

    private var closingFullScreen = false
    public override var supportedInterfaceOrientations: UIInterfaceOrientationMask {
        closingFullScreen ? .allButUpsideDown : .landscape
    }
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
        let pip = kernel.manualPiP
        pip.visibility = { [weak self] visible in self?.overlay.setPipAvailable(visible) }
        overlay.pipAction = { [weak pip] in pip?.start() }
        pip.started = { [weak self] in self?.parkForPiP() }
        pip.restore = { [weak self] done in
            guard let self else { done(false); return }
            self.restoreScreen(done)
        }
        pip.closed = { [weak self] in
            guard let self else { return }
            self.closedPiP = true
            self.showPageIfBrowsing()
            self.kernel?.pause()
            self.setPlaying(false)
            self.updateNowPlaying()
        }

        kernel.load(url: mediaURL, headers: httpHeaders, startAt: startAt, autoplay: true)
    }

    public override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        guard !pipParked else { return }
        finishSession()
    }

    @objc public private(set) var pipParked = false
    @objc public var onParkChange: ((Bool) -> Void)?
    private weak var pipHost: UIViewController?
    @objc public private(set) var closedPiP = false
    private var leaving = false
    private var pendingReturn: ((Bool) -> Void)?
    // Hide only the page, not UIKit's presentation container. The scene snapshot
    // can be taken before PiP DidStart or well before WillEnterForeground.
    @objc public weak var pipPage: UIView?
    private var pageWasHidden: Bool?
    private var away = false

    private func hidePage() {
        guard let page = pipPage, pageWasHidden == nil else { return }
        pageWasHidden = page.isHidden
        page.isHidden = true
    }

    private func revealPage() {
        guard let previous = pageWasHidden else { return }
        pipPage?.isHidden = previous
        pageWasHidden = nil
    }

    private func showPageIfBrowsing() {
        if pipParked && !away && !leaving { revealPage() }
    }

    @objc public func preparePiPBackgroundSnapshot() {
        guard !didReportClose, !closedPiP else { return }
        away = true
        hidePage()
    }

    @objc public func finishPiPForegroundAttempt() {
        guard !didReportClose else { return }
        showPageIfBrowsing()
    }

    private lazy var playbackArtwork: MPMediaItemArtwork? = {
        guard let icon = UIImage(named: "Icon.png") else { return nil }
        return MPMediaItemArtwork(boundsSize: icon.size) { _ in icon }
    }()

    private func parkForPiP() {
        guard !didReportClose, !pipParked, !isBeingDismissed,
              let host = presentingViewController else { return }
        hidePage()
        pipHost = host
        closedPiP = false
        pipParked = true
        leaving = true
        UIApplication.shared.isIdleTimerDisabled = false
        onParkChange?(true)
        dismiss(animated: false) { [weak self] in
            guard let self else { return }
            self.leaving = false
            if let done = self.pendingReturn {
                self.pendingReturn = nil
                self.restoreScreen(done)
            } else {
                self.showPageIfBrowsing()
            }
        }
    }

    private func restoreScreen(_ done: @escaping (Bool) -> Void) {
        guard !didReportClose else { done(false); return }
        if leaving {
            guard pendingReturn == nil else { done(false); return }
            pendingReturn = done
            return
        }
        guard pipParked else { done(viewIfLoaded?.window != nil && !isBeingDismissed); return }
        guard let host = pipHost, host.viewIfLoaded?.window != nil,
              host.presentedViewController == nil else {
            showPageIfBrowsing()
            done(false)
            return
        }
        hidePage()
        pipParked = false
        onParkChange?(false)
        UIApplication.shared.isIdleTimerDisabled = true
        host.present(self, animated: false) { [weak self] in
            self?.view.layoutIfNeeded()
            let ok = self?.viewIfLoaded?.window != nil
            if !ok { self?.revealPage() }
            done(ok)
        }
    }

    @objc public func prepareActivePiPForegroundHandoff() {
        guard !didReportClose else { return }
        if !closedPiP && kernel?.manualPiP.canRestoreOnForeground == true { hidePage() }
    }

    @objc public func activatePiPPage() {
        away = false
        if closedPiP { showPageIfBrowsing() }
    }

    @objc public func restoreActivePiPOnForeground() {
        guard pipParked, !closedPiP, let pip = kernel?.manualPiP,
              pip.canRestoreOnForeground else { return }
        // Restore the existing screen first. Never issue play on scene activation.
        restoreScreen { [weak pip] ok in
            guard ok, let pip, pip.canRestoreOnForeground else { return }
            pip.returnFromApp()
        }
    }

    @objc public func reopenParked() {
        restoreScreen { [weak self] ok in
            guard ok, let self else { return }
            self.kernel?.manualPiP.returnFromApp()
            if self.closedPiP { self.remoteSetPlaying(true) }
        }
    }

    @objc public func endParked() {
        guard pipParked else { return }
        finishSession()
    }

    private func finishSession() {
        guard !didReportClose else { return }
        revealPage()
        pendingReturn?(false)
        pendingReturn = nil
        if !didReportClose {
            didReportClose = true
            onClose?(lastPosition, lastDuration > 0 ? lastDuration : max(0, initialDuration))
        }
        overlay.setBuffering(false)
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
        // 顶部片名与集数（如 S01E02），无集数时只显示片名。
        overlay.setTitle(displayTitle ?? itemTitle, episode: episodeLabel)
        overlay.mediaSelectionBlock = { [weak self] in
            self?.presentTrackPanel(.audio)
        }
        overlay.subtitleSelectionBlock = { [weak self] in
            self?.presentTrackPanel(.subtitles)
        }
        overlay.configureRemuxControls(
            withDuration: seedDuration,
            position: startAt,
            seekBlock: { [weak self] target in
                guard let self else { return }
                self.beginSeek(to: target)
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
        applyEpisodeControls()
    }

    /// 把选集动作接到播放控件；剧集列表是异步取的，可重复调用。
    @objc public func updateEpisodeControls(available: Bool,
                                            onEpisodes: (() -> Void)?,
                                            onPrevious: (() -> Void)?,
                                            onNext: (() -> Void)?) {
        episodesAvailable = available
        self.onEpisodes = onEpisodes
        self.onPreviousEpisode = onPrevious
        self.onNextEpisode = onNext
        applyEpisodeControls()
    }

    private func applyEpisodeControls() {
        overlay.episodesBlock = episodesAvailable ? { [weak self] in self?.onEpisodes?() } : nil
        overlay.previousEpisodeBlock = episodesAvailable && onPreviousEpisode != nil ? { [weak self] in self?.onPreviousEpisode?() } : nil
        overlay.nextEpisodeBlock = episodesAvailable && onNextEpisode != nil ? { [weak self] in self?.onNextEpisode?() } : nil
    }

    // MARK: - 音轨 / 字幕

    private enum TrackPanelKind { case audio, subtitles }

    private func presentTrackPanel(_ kind: TrackPanelKind) {
        guard let kernel, let host = view.window else { return }
        let tracks = kind == .audio ? kernel.audioTrackOptions() : kernel.subtitleTrackOptions()
        let audio = kind == .audio
        let ids = tracks.map { ($0["id"] as? NSNumber)?.intValue }
        let panel = LumaTrackPanel(kind: audio ? .audio : .subtitles, tracks: tracks) { [weak kernel] in
            guard let kernel else { return nil }
            if !audio && kernel.panelSubtitlesOff { return -2 }
            guard let id = kernel.panelTrackID(audio: audio) else { return nil }
            return ids.firstIndex { $0 == id }
        }
        panel.onSelect = { [weak kernel] index in
            guard let kernel, let index else { return }
            if !audio && index == -2 { kernel.clearSubtitle(); return }
            guard ids.indices.contains(index), let id = ids[index] else { return }
            if audio { kernel.selectAudioTrack(at: id) }
            else { kernel.selectSubtitleTrack(at: id) }
        }
        panel.onDismiss = { [weak overlay] in overlay?.setTrackPanelVisible(false) }
        if !audio {
            panel.onImport = { [weak self, weak panel] in
                panel?.dismiss()
                self?.presentSubtitlePicker()
            }
        }
        overlay.setTrackPanelVisible(true)
        panel.present(in: host)
    }

    /// APV 兜底内核保留原系统选轨入口；AET 使用独立面板。
    private func presentTrackSelection() {
        guard let kernel, presentedViewController == nil else { return }
        let sheet = UIAlertController(title: "音轨与字幕", message: nil, preferredStyle: .actionSheet)
        for (index, option) in kernel.audioTrackOptions().enumerated() {
            let title = option["title"] as? String ?? "音轨 \(index + 1)"
            let codec = (option["codec"] as? String ?? "").uppercased()
            let label = codec.isEmpty ? "音轨 · \(title)" : "音轨 · \(title)（\(codec)）"
            sheet.addAction(UIAlertAction(title: label, style: .default) { _ in kernel.selectAudioTrack(at: index) })
        }
        let subtitles = kernel.subtitleTrackOptions()
        for (index, option) in subtitles.enumerated() {
            let title = option["title"] as? String ?? "字幕 \(index + 1)"
            let suffix = (option["isExternal"] as? Bool) == true ? " · 外挂" : ""
            sheet.addAction(UIAlertAction(title: "字幕 · \(title)\(suffix)", style: .default) { _ in kernel.selectSubtitleTrack(at: index) })
        }
        if !subtitles.isEmpty { sheet.addAction(UIAlertAction(title: "关闭字幕", style: .default) { _ in kernel.clearSubtitle() }) }
        sheet.addAction(UIAlertAction(title: "从文件导入字幕…", style: .default) { [weak self] _ in self?.presentSubtitlePicker() })
        sheet.addAction(UIAlertAction(title: "取消", style: .cancel))
        if let popover = sheet.popoverPresentationController { popover.sourceView = overlay; popover.sourceRect = overlay.bounds }
        present(sheet, animated: true)
    }

    private func presentSubtitlePicker() {
        let types = ["srt", "ass", "ssa", "vtt", "sub", "txt"].compactMap { UTType(filenameExtension: $0) }
        let picker = UIDocumentPickerViewController(forOpeningContentTypes: types.isEmpty ? [.plainText] : types, asCopy: true)
        picker.delegate = self
        picker.allowsMultipleSelection = false
        present(picker, animated: true)
    }

    /// 同步播放键图标与内部状态，保证点按立即有反馈，再以引擎回报校正。
    private func setPlaying(_ playing: Bool) {
        lastPlaying = playing
        overlay.setRemuxPlaying(playing)
    }

    private func closePlayer() {
        if pipParked { finishSession(); return }
        guard !closingFullScreen, !didReportClose else { return }
        closingFullScreen = true
        let cover = AetherExitCover(player: view, page: pipPage)
        onCloseRequested?()
        kernel?.stop()
        dismiss(animated: false) { cover?.dismissed() }
    }

    /// 锁屏/控制中心的播放或暂停。
    @objc public func remoteSetPlaying(_ playing: Bool) {
        guard let kernel else { return }
        guard playing != lastPlaying else { return }
        setPlaying(playing)
        if playing {
            kernel.play()
            if playbackRate != 1 { kernel.setRate(Float(playbackRate)) }
        } else {
            kernel.pause()
        }
    }

    /// 锁屏/控制中心的远程播放暂停。
    @objc public func remoteTogglePlayPause() {
        guard let kernel else { return }
        let wantsPause = lastPlaying
        setPlaying(!wantsPause)
        if wantsPause {
            kernel.pause()
        } else {
            kernel.play()
            if playbackRate != 1 { kernel.setRate(Float(playbackRate)) }
        }
    }

    /// 锁屏/控制中心的 ±N 秒跳转。
    @objc public func remoteSeek(by delta: Double) {
        guard let kernel else { return }
        let upper = lastDuration > 0 ? lastDuration - 0.5 : Double.greatestFiniteMagnitude
        let target = max(0, min(upper, lastPosition + delta))
        beginSeek(to: target)
        kernel.seek(to: target)
    }

    /// 选集：在同一个播放页里换片源，不关闭页面、不重建控件。
    @objc(switchToURL:headers:startAt:title:)
    public func switchTo(url: URL, headers: [String: String]?, startAt seconds: Double, title: String?) {
        guard let kernel else { return }
        let start = (seconds.isFinite && seconds > 0) ? seconds : 0
        itemTitle = title
        overlay.setTitle(displayTitle ?? title, episode: episodeLabel)
        switchingSource = true
        didApplyDuration = false
        didReportFailure = false
        seekPending = false
        seekDeadline = 0
        overlay.setBuffering(false)
        lastPosition = start
        lastDuration = 0
        lastPlaying = true
        overlay.resetRemuxDuration(max(0, initialDuration))
        overlay.updateRemuxPosition(start)
        overlay.setRemuxPlaying(true)
        kernel.pause()
        overlay.setWaitingMessage("正在切集")
        kernel.load(url: url, headers: headers ?? [:], startAt: start, autoplay: true)
        NSLog("Luma Aether switch: host=%@ start=%.1f", url.host ?? "-", start)
        // 换源是异步的：8 秒内没有 playing/paused 回报就重试一次，再不行就放开状态让用户重来。
        switchAttempt += 1
        let attempt = switchAttempt
        pendingSwitch = (url, headers ?? [:], start)
        scheduleSwitchWatchdog(attempt: attempt, retry: true)
        // 倍速按钮的标题不会随换集重置，把当前倍速重新应用到新片源上保持一致。
        if playbackRate != 1 { kernel.setRate(Float(playbackRate)) }
        updateNowPlaying()
    }

    private func scheduleSwitchWatchdog(attempt: Int, retry: Bool) {
        DispatchQueue.main.asyncAfter(deadline: .now() + 8) { [weak self] in
            guard let self, attempt == self.switchAttempt, self.switchingSource, let pending = self.pendingSwitch else { return }
            if retry, let kernel = self.kernel {
                NSLog("Luma Aether switch timeout, retrying")
                kernel.stop()
                kernel.load(url: pending.url, headers: pending.headers, startAt: pending.start, autoplay: true)
                self.scheduleSwitchWatchdog(attempt: attempt, retry: false)
            } else {
                NSLog("Luma Aether switch gave up")
                self.switchingSource = false
                self.overlay.setWaitingMessage(nil)
            }
        }
    }

    /// 引擎 seek 是异步的：先锁住进度条，等状态回报或超时再解锁，避免拖动一次后永久禁用。
    private func beginSeek(to target: Double? = nil) {
        if seekPending { endSeek() }
        seekPending = true
        seekTarget = target ?? lastPosition
        seekDeadline = ProcessInfo.processInfo.systemUptime + 1.5
        overlay.setRemuxSeekEnabled(false)
        overlay.setWaitingMessage(switchingSource ? "正在切集" : "正在定位")
        overlay.updateRemuxPosition(seekTarget)
    }

    private func endSeek() {
        guard seekPending else { return }
        seekPending = false
        overlay.setRemuxSeekEnabled(true)
        let loadingLabel = hasStartedPlayback ? "正在缓冲" : "正在加载"
        overlay.setWaitingMessage(switchingSource ? "正在切集" : (waitingForData ? loadingLabel : nil))
    }
    public func aetherKernelDidCompleteSeek(_ kernel: LumaAetherKernel) {
        endSeek()
    }

    private func showFailure(_ message: String) {
        guard !didReportFailure, presentedViewController == nil else { return }
        didReportFailure = true
        if pipParked { finishSession(); return }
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
        // AET 以 sourceTime 作为字幕时间基准，避免 currentTime 偏移造成漏显。
        overlay.setAetherSubtitlePresentation(kernel.subtitlePresentation(at: kernel.subtitleTime))
        if !seekPending { overlay.updateRemuxPosition(position) }
        updateNowPlaying()
    }

    public func aetherKernelSubtitlePresentationDidChange(_ kernel: LumaAetherKernel) {
        guard self.kernel === kernel else { return }
        overlay.setAetherSubtitlePresentation(kernel.subtitlePresentation(at: kernel.subtitleTime))
    }

    // Aether 页播放时主窗口不再更新锁屏信息（main.m 里提前返回），这里自己维护，
    // 否则锁屏/控制中心只显示旧标题和停住的进度。
    private func updateNowPlaying() {
        var info = MPNowPlayingInfoCenter.default().nowPlayingInfo ?? [:]
        info[MPMediaItemPropertyTitle] = itemTitle ?? "映屿 Luma"
        info[MPMediaItemPropertyArtist] = "映屿 Luma"
        info[MPNowPlayingInfoPropertyMediaType] = MPNowPlayingInfoMediaType.video.rawValue
        if info[MPMediaItemPropertyArtwork] == nil, let playbackArtwork {
            info[MPMediaItemPropertyArtwork] = playbackArtwork
        }
        info[MPNowPlayingInfoPropertyElapsedPlaybackTime] = lastPosition
        info[MPNowPlayingInfoPropertyPlaybackRate] = lastPlaying ? playbackRate : 0
        if lastDuration > 0 { info[MPMediaItemPropertyPlaybackDuration] = lastDuration }
        MPNowPlayingInfoCenter.default().nowPlayingInfo = info
    }

    public func aetherKernel(_ kernel: LumaAetherKernel, didChangeState state: String, playing: Bool) {
        if state == "ended" {
            // 换集瞬间旧源可能刚好播完，这个 ended 属于上一集，不能触发关页或连播。
            if switchingSource { return }
            overlay.setWaitingMessage(nil)
            if onFinished?() != true { closePlayer() }
            return
        }
        waitingForData = state == "loading"
        if state == "playing" { hasStartedPlayback = true }
        if state == "playing" || state == "paused" { switchingSource = false }
        if state == "seeking" { if !seekPending { beginSeek() } }
        else if seekPending, ProcessInfo.processInfo.systemUptime >= seekDeadline { endSeek() }
        if state == "error" { switchingSource = false; endSeek() }
        let waitingMessage: String?
        if switchingSource { waitingMessage = "正在切集" }
        else if seekPending { waitingMessage = "正在定位" }
        else if state == "loading" { waitingMessage = hasStartedPlayback ? "正在缓冲" : "正在加载" }
        else { waitingMessage = nil }
        overlay.setWaitingMessage(waitingMessage)
        // seeking/loading 期间 playing 不代表用户意图，只在确定的播放态同步图标。
        if state == "playing" || state == "paused" || state == "idle" {
            setPlaying(playing)
        }
    }

    public func aetherKernelTracksDidChange(_ kernel: LumaAetherKernel) {
        // 轨道菜单每次打开时重新读取内核选项，这里无需刷新。
    }

    public func aetherKernel(_ kernel: LumaAetherKernel, didFailWith message: String) {
        switchingSource = false
        endSeek()
        overlay.setWaitingMessage(nil)
        showFailure(message)
    }
}

extension LumaAetherScreen: UIDocumentPickerDelegate {
    public nonisolated func documentPicker(_ controller: UIDocumentPickerViewController,
                                           didPickDocumentsAt urls: [URL]) {
        guard let url = urls.first else { return }
        Task { @MainActor [weak self] in
            self?.kernel?.selectSidecarSubtitle(url: url, headers: nil)
        }
    }
}
