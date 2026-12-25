import UIKit

/// 横屏播放轨道选择面板：仅编排真实内核轨道和用户选择结果。
final class LumaTrackPanel: UIView {
    enum Kind { case audio, subtitles }
    var onSelect: ((Int?) -> Void)?
    var onImport: (() -> Void)?
    var onDismiss: (() -> Void)?
    private let kind: Kind
    private var rows: [(title: String, detail: String, index: Int?)] = []
    private var selectedIndex: Int?
    private let readSelection: () -> Int?
    private func refreshSelection() {
        guard window != nil else { return }
        let current = readSelection()
        if selectedIndex != current { selectedIndex = current; table.reloadData() }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) { [weak self] in self?.refreshSelection() }
    }
    private let backdrop = UIControl()
    private let shadow = UIView()
    private let glass = UIVisualEffectView(effect: UIBlurEffect(style: .systemUltraThinMaterialDark))
    private let tint = UIView()
    private let closeDisc = UIView()
    private let panel = UIView()
    private let table = UITableView(frame: .zero, style: .plain)
    private let titleLabel = UILabel()
    private let closeButton = UIButton(type: .system)
    private var opened = false

    init(kind: Kind, tracks: [[String: Any]], readSelection: @escaping () -> Int?) {
        self.kind = kind
        self.readSelection = readSelection
        super.init(frame: .zero)
        self.selectedIndex = readSelection()
        backgroundColor = .clear
        backdrop.backgroundColor = UIColor.black.withAlphaComponent(0.12)
        backdrop.alpha = 0
        backdrop.addTarget(self, action: #selector(close), for: .touchUpInside)
        addSubview(backdrop)
        shadow.layer.shadowColor = UIColor.black.cgColor
        shadow.layer.shadowOpacity = 0.22
        shadow.layer.shadowRadius = 16
        shadow.layer.shadowOffset = CGSize(width: 0, height: 5)
        addSubview(shadow)
        shadow.addSubview(panel)
        panel.layer.cornerRadius = 22
        panel.layer.cornerCurve = .continuous
        panel.layer.borderColor = UIColor.white.withAlphaComponent(0.10).cgColor
        panel.layer.borderWidth = 0.5
        panel.clipsToBounds = true
        panel.addSubview(glass)
        // Dark material already darkens the video; only tint the background.
        tint.backgroundColor = UIColor.black.withAlphaComponent(0.36)
        panel.addSubview(tint)
        closeDisc.backgroundColor = UIColor.white.withAlphaComponent(0.08)
        closeDisc.layer.cornerRadius = 14
        panel.addSubview(closeDisc)
        titleLabel.text = kind == .audio ? "音轨" : "字幕"
        titleLabel.font = .systemFont(ofSize: 17, weight: .semibold)
        titleLabel.textColor = .white
        panel.addSubview(titleLabel)
        closeButton.setImage(UIImage(systemName: "xmark", withConfiguration: UIImage.SymbolConfiguration(pointSize: 13, weight: .regular)), for: .normal)
        closeButton.tintColor = UIColor.white.withAlphaComponent(0.85)
        closeButton.accessibilityLabel = "关闭面板"
        closeButton.addTarget(self, action: #selector(close), for: .touchUpInside)
        panel.addSubview(closeButton)
        table.backgroundColor = .clear
        table.contentInsetAdjustmentBehavior = .never
        table.insetsContentViewsToSafeArea = false
        table.separatorStyle = .none
        table.rowHeight = UITableView.automaticDimension
        table.estimatedRowHeight = 58
        table.dataSource = self
        table.delegate = self
        table.register(LumaTrackCell.self, forCellReuseIdentifier: "track")
        panel.addSubview(table)
        if kind == .audio {
            for (i, track) in tracks.enumerated() {
                let (title, codec, language) = Self.metadata(track, fallback: "音轨 \(i + 1)")
                let channels = (track["channels"] as? NSNumber)?.intValue ?? 0
                let parts = [codec, title == language ? "" : language, channels > 0 ? "\(channels) 声道" : ""].filter { !$0.isEmpty }
                rows.append((title, parts.joined(separator: " · "), i))
            }
            if rows.isEmpty { rows.append(("暂无可用音轨", "", nil)) }
        } else {
            rows.append(("关闭字幕", "", -2))
            for (i, track) in tracks.enumerated() {
                let (title, codec, language) = Self.metadata(track, fallback: "字幕 \(i + 1)")
                let external = (track["isExternal"] as? Bool) == true
                let detail = [codec, title == language ? "" : language, external ? "外挂" : "内嵌"].filter { !$0.isEmpty }.joined(separator: " · ")
                rows.append((title, detail, i))
            }
            if tracks.isEmpty { rows.append(("暂无可选字幕", "", -999)) }
            rows.append(("导入本地字幕", "", -1))
        }
        let swipe = UISwipeGestureRecognizer(target: self, action: #selector(close))
        swipe.direction = .right
        panel.addGestureRecognizer(swipe)
        accessibilityViewIsModal = true
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    private static func metadata(_ track: [String: Any], fallback: String) -> (String, String, String) {
        let codec = Self.clean(track["codec"] as? String ?? "", fallback: "").uppercased()
        let tag = (track["language"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let language = Self.language(tag)
        let raw = Self.clean(track["rawName"] as? String ?? "", fallback: "")
        let redundant = [tag, codec.lowercased(), language.lowercased(), "und", tag == "eng" || tag == "en" ? "english" : ""]
        let tokens = raw.lowercased().components(separatedBy: CharacterSet.alphanumerics.inverted)
        let named = tokens.contains { !$0.isEmpty && !redundant.contains($0) }
        let title = named ? raw : (language.isEmpty || tag == "und" ? fallback : language)
        return (title, codec, language)
    }
    private static func clean(_ text: String, fallback: String) -> String {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, trimmed.uppercased() != "UND" else { return fallback }
        return trimmed
    }
    private static func language(_ text: String) -> String {
        let value = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !value.isEmpty else { return "" }
        let languages = ["eng":"英语", "en":"英语", "zho":"中文", "chi":"中文", "zh":"中文", "jpn":"日语", "ja":"日语", "kor":"韩语", "ko":"韩语", "yue":"粤语", "und":"未知语言"]
        return languages[value.lowercased()] ?? value.uppercased()
    }
    override func layoutSubviews() {
        super.layoutSubviews()
        backdrop.frame = bounds
        let safe = bounds.inset(by: safeAreaInsets)
        let width = floor(min(max(1, safe.width - 24), min(320, max(230, bounds.width * 0.28))))
        let top = safe.minY + max(12, min(55, safe.height * 0.13))
        let limit = max(0, safe.maxY - top - 24 - 68)
        var content: CGFloat = 0
        for i in rows.indices {
            content += rowHeight(i, width: width)
            if content > limit { break }
        }
        let height = min(content, limit)
        let right = max(20, safeAreaInsets.right)
        shadow.frame = CGRect(x: opened ? bounds.maxX - right - width : bounds.maxX + 32,
                              y: top, width: width, height: height + 68)
        shadow.layer.shadowPath = UIBezierPath(roundedRect: shadow.bounds, cornerRadius: 22).cgPath
        panel.frame = shadow.bounds
        glass.frame = panel.bounds
        tint.frame = panel.bounds
        titleLabel.frame = CGRect(x: 22, y: 15, width: width - 80, height: 28)
        closeButton.frame = CGRect(x: width - 52, y: 7, width: 44, height: 44)
        closeDisc.frame = closeButton.frame.insetBy(dx: 8, dy: 8)
        let resized = table.bounds.width != width
        table.frame = CGRect(x: 0, y: 56, width: width, height: height)
        table.isScrollEnabled = content > limit
        if resized { table.reloadData() }
    }
    func present(in host: UIView) {
        DispatchQueue.main.async { [weak self] in self?.refreshSelection() }
        frame = host.bounds
        autoresizingMask = [.flexibleWidth, .flexibleHeight]
        host.addSubview(self)
        layoutIfNeeded()
        opened = true
        UIView.animate(withDuration: 0.24, delay: 0, options: [.curveEaseOut, .beginFromCurrentState]) {
            self.backdrop.alpha = 1
            self.setNeedsLayout(); self.layoutIfNeeded()
        }
    }
    func dismiss() { close() }
    @objc private func close() {
        guard opened else { return }
        opened = false
        UIView.animate(withDuration: 0.2, animations: { self.backdrop.alpha = 0; self.setNeedsLayout(); self.layoutIfNeeded() }) { _ in self.removeFromSuperview(); self.onDismiss?() }
    }
}

extension LumaTrackPanel: UITableViewDataSource, UITableViewDelegate {
    func tableView(_ tableView: UITableView, numberOfRowsInSection section: Int) -> Int { rows.count }
    func tableView(_ tableView: UITableView, cellForRowAt indexPath: IndexPath) -> UITableViewCell {
        let cell = tableView.dequeueReusableCell(withIdentifier: "track", for: indexPath) as! LumaTrackCell
        let row = rows[indexPath.row]
        let isDisabled = row.index == -999 || row.index == nil
        let isAction = row.index == -1
        cell.apply(title: row.title, detail: row.detail, selected: selectedIndex == row.index && !isDisabled && !isAction, disabled: isDisabled, action: isAction, subtitleHint: row.index == -999)
        return cell
    }
    func tableView(_ tableView: UITableView, heightForRowAt indexPath: IndexPath) -> CGFloat {
        return rowHeight(indexPath.row, width: tableView.bounds.width)
    }
    private func rowHeight(_ index: Int, width: CGFloat) -> CGFloat {
        if rows[index].index == -999 { return 40 }
        let row = rows[index]
        let textWidth = max(1, width - 24 - 28 - 26)
        let titleRect = (row.title as NSString).boundingRect(with: CGSize(width: textWidth, height: .greatestFiniteMagnitude), options: [.usesLineFragmentOrigin, .usesFontLeading], attributes: [.font: UIFont.systemFont(ofSize: 15, weight: .medium)], context: nil)
        let titleLines = max(1, Int(ceil(titleRect.height / 18)))
        let detailLines: Int
        if row.detail.isEmpty { detailLines = 0 }
        else {
            let detailRect = (row.detail as NSString).boundingRect(with: CGSize(width: textWidth, height: .greatestFiniteMagnitude), options: [.usesLineFragmentOrigin, .usesFontLeading], attributes: [.font: UIFont.systemFont(ofSize: 12, weight: .regular)], context: nil)
            detailLines = max(1, Int(ceil(detailRect.height / 15)))
        }
        return max(54, 28 + CGFloat(titleLines * 18) + (detailLines > 0 ? CGFloat(detailLines * 15 + 3) : 0))
    }
    func tableView(_ tableView: UITableView, didSelectRowAt indexPath: IndexPath) {
        let index = rows[indexPath.row].index
        if index == -1 { onImport?(); return }
        guard let index, index != -999 else { return }
        onSelect?(index)
        selectedIndex = readSelection()
        tableView.reloadData()
    }
}

private final class LumaTrackCell: UITableViewCell {
    private let card = UIView()
    private let name = UILabel()
    private let detail = UILabel()
    private let mark = UIImageView()
    override init(style: UITableViewCell.CellStyle, reuseIdentifier: String?) {
        super.init(style: style, reuseIdentifier: reuseIdentifier)
        backgroundColor = .clear; selectionStyle = .none
        card.layer.cornerRadius = 12
        contentView.addSubview(card); card.addSubview(name); card.addSubview(detail); card.addSubview(mark)
        name.numberOfLines = 0
        detail.font = .systemFont(ofSize: 12, weight: .regular); detail.textColor = UIColor.white.withAlphaComponent(0.62); detail.numberOfLines = 0
    }
    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }
    func apply(title: String, detail text: String, selected: Bool, disabled: Bool, action: Bool, subtitleHint: Bool) {
        name.text = title; detail.text = text; detail.isHidden = text.isEmpty
        name.font = subtitleHint ? .systemFont(ofSize: 13, weight: .regular) : .systemFont(ofSize: 15, weight: .medium)
        name.textColor = UIColor.white.withAlphaComponent(subtitleHint ? 0.45 : (disabled ? 0.48 : 1))
        card.backgroundColor = selected ? UIColor.white.withAlphaComponent(0.08) : .clear
        isUserInteractionEnabled = !disabled
        accessibilityTraits = disabled ? [.staticText] : (selected ? [.button, .selected] : [.button])
        if disabled { card.backgroundColor = .clear }
        mark.isHidden = !selected && !action
        mark.contentMode = .center
        mark.image = UIImage(systemName: action ? "doc.badge.plus" : "checkmark", withConfiguration: UIImage.SymbolConfiguration(pointSize: 16, weight: .regular))
        mark.tintColor = action ? UIColor(red: 1, green: 0.38, blue: 0.32, alpha: 1) : .white
        if action { name.textColor = UIColor(red: 1, green: 0.38, blue: 0.32, alpha: 1) }
        setNeedsLayout()
    }
    override func layoutSubviews() {
        super.layoutSubviews()
        let inset: CGFloat = 14
        card.frame = CGRect(x: 12, y: 3, width: contentView.bounds.width - 24, height: contentView.bounds.height - 6)
        let markWidth: CGFloat = 26
        name.frame = CGRect(x: inset, y: detail.isHidden ? 0 : 10, width: card.bounds.width - inset * 2 - markWidth, height: name.sizeThatFits(CGSize(width: card.bounds.width - inset * 2 - markWidth, height: .greatestFiniteMagnitude)).height)
        if detail.isHidden { name.center.y = card.bounds.midY }
        else { detail.frame = CGRect(x: inset, y: name.frame.maxY + 3, width: card.bounds.width - inset * 2 - markWidth, height: detail.sizeThatFits(CGSize(width: card.bounds.width - inset * 2 - markWidth, height: .greatestFiniteMagnitude)).height) }
        mark.frame = CGRect(x: card.bounds.width - 36, y: (card.bounds.height - 22) / 2, width: 22, height: 22)
    }
}
