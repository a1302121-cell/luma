import AVKit
import AetherEngine

/// One manual PiP session per Aether screen. The engine owns decoding and transport.
@MainActor
final class LumaAetherPiP: NSObject, @preconcurrency AVPictureInPictureControllerDelegate {
    private typealias Controller = AVPictureInPictureController
    private weak var engine: AetherEngine?
    private var controller: Controller?
    // The AVKit sample-buffer delegate is weak; retain its owner until detaching.
    private var source: AnyObject?
    private var busy = false
    private var restoring = false
    private var available = false
    private var loaded = false
    private let supported = Controller.isPictureInPictureSupported()
    var visibility: ((Bool) -> Void)?
    var started: (() -> Void)?
    var restore: ((@escaping (Bool) -> Void) -> Void)?

    var canRestoreOnForeground: Bool {
        busy && !restoring && controller?.isPictureInPictureActive == true
    }

    func returnFromApp() {
        guard busy, let controller else { return }
        restoring = true
        controller.stopPictureInPicture()
    }

    func pictureInPictureControllerDidStartPictureInPicture(_ c: AVPictureInPictureController) {
        guard c === controller else { return }
        // 自动进入 PiP 时不会经过 start()，因此 busy 可能仍是 false。
        // 统一标记为活动会话，确保桌面回前台可以恢复原播放器。
        if !busy {
            busy = true
            show(false)
        }
        started?()
    }
    var handingBack: Bool { busy && controller?.isPictureInPictureActive == true }
    var handedBack: (() -> Void)?
    var closed: (() -> Void)?

    func loadedSource(_ engine: AetherEngine) {
        self.engine = engine
        loaded = true
    }

    private func show(_ value: Bool) {
        guard available != value else { return }
        available = value
        visibility?(value)
    }

    // Called from the kernel's existing main-thread ticker, including while paused.
    func refresh() {
        guard supported, loaded, let engine else { return }
        let ready: Bool
        switch engine.state {
        case .playing, .paused: ready = true
        case .error, .ended, .idle: reset(); return
        default: show(false); return
        }
        let software = engine.softwarePiPSource
        let native = software == nil ? engine.nativePlayerLayer : nil
        let current: AnyObject? = (software as AnyObject?) ?? native
        if source !== current {
            detach()
            guard let current else { return }
            source = current
            if let software {
                controller = software.makePictureInPictureController()
            } else if let native {
                controller = Controller(playerLayer: native)
            }
            controller?.canStartPictureInPictureAutomaticallyFromInline = false
            controller?.delegate = self
        }
        show(ready && !busy && controller?.isPictureInPicturePossible == true)
    }

    func start() {
        refresh()
        guard available, !busy, let controller, !controller.isPictureInPictureActive else { return }
        busy = true
        show(false)
        controller.startPictureInPicture()
    }

    func reset() {
        loaded = false
        detach()
        engine = nil
    }

    private func detach() {
        show(false)
        controller?.delegate = nil
        if busy || controller?.isPictureInPictureActive == true { controller?.stopPictureInPicture() }
        controller = nil
        source = nil
        if busy { engine?.pictureInPictureActive = false; handedBack?() }
        busy = false
        restoring = false
    }

    func pictureInPictureControllerWillStartPictureInPicture(_ c: AVPictureInPictureController) {
        guard c === controller else { return }
        // 系统从后台自动启动时没有调用 start()，提前建立同样的状态。
        if !busy {
            busy = true
            show(false)
        }
        engine?.pictureInPictureActive = true
    }

    func pictureInPictureController(_ c: AVPictureInPictureController, failedToStartPictureInPictureWithError error: Error) {
        finish(c, pause: false)
    }

    func pictureInPictureController(_ c: AVPictureInPictureController, restoreUserInterfaceForPictureInPictureStopWithCompletionHandler completionHandler: @escaping (Bool) -> Void) {
        guard c === controller, busy else { completionHandler(false); return }
        guard let restore else { completionHandler(false); return }
        restoring = true
        restore { [weak self] ok in
            guard let self, c === self.controller, self.busy else { completionHandler(false); return }
            self.restoring = ok
            completionHandler(ok)
            // AVKit normally dismisses PiP after successful UI restoration. Some
            // sample-buffer PiP restores leave the PiP window active above the
            // newly-presented player, so finish the stop explicitly if it is
            // still active after AVKit has processed the completion handler.
            if ok {
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) { [weak self, weak c] in
                    guard let self, let c, c === self.controller, self.busy,
                          c.isPictureInPictureActive else { return }
                    c.stopPictureInPicture()
                }
            }
        }
    }

    func pictureInPictureControllerDidStopPictureInPicture(_ c: AVPictureInPictureController) {
        finish(c, pause: !restoring)
    }

    private func finish(_ c: Controller, pause: Bool) {
        guard c === controller, busy else { return }
        busy = false
        restoring = false
        engine?.pictureInPictureActive = false
        handedBack?()
        if pause { closed?() }
    }
}
