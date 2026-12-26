import UIKit

/// Window-owned so it outlives the dismissed controller. No engine/session ownership.
@MainActor
final class AetherExitCover: UIView {
    private weak var page: UIView?
    private let still: UIView?
    private let angle: CGFloat
    private var link: CADisplayLink?
    private var stableFrames = 0
    private var previousSize = CGSize.zero
    private var ended = false

    init?(player: UIView, page: UIView?) {
        guard let window = player.window else { return nil }
        self.page = page
        angle = window.windowScene?.interfaceOrientation == .landscapeLeft ? .pi / 2 : -.pi / 2
        still = player.snapshotView(afterScreenUpdates: false)
        super.init(frame: window.bounds)
        backgroundColor = UIColor(white: 0.065, alpha: 1)
        autoresizingMask = [.flexibleWidth, .flexibleHeight]
        if let still { addSubview(still) }
        window.addSubview(self)
        setNeedsLayout()
        layoutIfNeeded()
        // Never strand a touch-blocking cover if rotation or dismissal is interrupted.
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) { [weak self] in self?.finish() }
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }

    override func layoutSubviews() {
        super.layoutSubviews()
        guard let still else { return }
        let portrait = bounds.height > bounds.width
        UIView.performWithoutAnimation {
            still.bounds = CGRect(x: 0, y: 0, width: max(bounds.width, bounds.height), height: min(bounds.width, bounds.height))
            still.center = CGPoint(x: bounds.midX, y: bounds.midY)
            still.transform = CGAffineTransform(rotationAngle: portrait ? angle : 0)
        }
    }

    func dismissed() {
        guard !ended, link == nil else { return }
        let timer = CADisplayLink(target: self, selector: #selector(checkLayout))
        link = timer
        timer.add(to: .main, forMode: .common)
    }

    @objc private func checkLayout() {
        guard let window, let page, page.window === window,
              window.windowScene?.interfaceOrientation == .portrait,
              window.bounds.height > window.bounds.width,
              page.bounds.height > page.bounds.width, page.bounds.width > 0,
              !page.isHidden, window.rootViewController?.transitionCoordinator == nil else {
            stableFrames = 0
            return
        }
        stableFrames = previousSize == page.bounds.size ? stableFrames + 1 : 1
        previousSize = page.bounds.size
        if stableFrames >= 3 { finish() }
    }

    private func finish() {
        guard !ended else { return }
        ended = true
        link?.invalidate()
        link = nil
        UIView.animate(withDuration: 0.16, delay: 0, options: [.curveEaseOut, .beginFromCurrentState]) {
            self.alpha = 0
        } completion: { _ in self.removeFromSuperview() }
    }
}
