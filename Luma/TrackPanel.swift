import UIKit

/// 横屏播放轨道选择面板：仅编排真实内核轨道和用户选择结果。
final class LumaTrackPanel: UIView {
    enum Kind { case audio, subtitles }
    var onSelect: ((Int?) -> Void)?
    var onImport: (() -> Void)?
    private let kind: Kind
    private var rows: [(title: String, detail: String, index: Int?)] = []
    private var selectedIndex: Int?
    private let backdrop = UIControl()
    private let panel = UIView()
    private let table = UITableView(frame: .zero, style: .plain)
    private let titleLabel = UILabel()
    private let closeButton = UIButton(type: .system)
    private var opened = false

    init(kind: Kind, tracks: [[String: Any]], selectedIndex: Int? = nil) {
        self.kind = kind
        super.init(frame: .zero)
        self.selectedIndex = selectedIndex
        backgroundColor = .clear
        backdrop.backgroundColor = UIColor.black.withAlphaComponent(0.48)
        backdrop.addTarget(self, action: #selector(close), for: .touchUpInside)
        addSubview(backdrop)
        panel.backgroundColor = UIColor(red: 0.075, green: 0.085, blue: 0.105, alpha: 0.98)
        panel.layer.cornerRadius = 18
        panel.layer.maskedCorners = [.layerMinXMinYCorner, .layerMinXMaxYCorner]
        panel.clipsToBounds = true
        addSubview(panel)
        titleLabel.text = kind == .audio ? "音轨" : "字幕"
        titleLabel.font = .systemFont(ofSize: 18, weight: .semibold)
        titleLabel.textColor = .white
        panel.addSubview(titleLabel)
        closeButton.setImage(UIImage(systemName: "xmark", withConfiguration: UIImage.SymbolConfiguration(pointSize: 16, weight: .regular)), for: .normal)
        closeButton.tintColor = UIColor.white.withAlphaComponent(0.85)
        closeButton.accessibilityLabel = "关闭面板"
        closeButton.addTarget(self, action: #selector(close), for: .touchUpInside)
        panel.addSubview(closeButton)
        table.backgroundColor = .clear
        table.separatorStyle = .none
        table.rowHeight = UITableView.automaticDimension
        table.estimatedRowHeight = 58
        table.dataSource = self
        table.delegate = self
        table.register(LumaTrackCell.self, forCellReuseIdentifier: "track")
        panel.addSubview(table)
        if kind == .audio {
            for (i, track) in tracks.enumerated() {
                let title = Self.clean(track["title"] as? String ?? "", fallback: "音轨 \(i + 1)")
                let codec = Self.clean(track["codec"] as? String ?? "", fallback: "").uppercased()
                let language = Self.language(track["language"] as? String ?? "")
                let channels = (track["channels"] as? NSNumber)?.intValue ?? 0
                let parts = [codec, language, channels > 0 ? "\(channels) 声道" : ""].filter { !$0.isEmpty }
                rows.append((title, parts.joined(separator: " · "), i))
            }
            if rows.isEmpty { rows.append(("暂无可用音轨", "", nil)) }
        } else {
            rows.append(("关闭字幕", "", -2))
            for (i, track) in tracks.enumerated() {
                let title = Self.clean(track["title"] as? String ?? "", fallback: "字幕 \(i + 1)")
                let codec = Self.clean(track["codec"] as? String ?? "", fallback: "").uppercased()
                let language = Self.language(track["language"] as? String ?? "")
                let external = (track["isExternal"] as? Bool) == true
                let detail = [codec, language, external ? "外挂" : "内嵌"].filter { !$0.isEmpty }.joined(separator: " · ")
                rows.append((title, detail, i))
            }
            if tracks.isEmpty { rows.append(("暂无可选字幕", "", -999)) }
            rows.append(("导入本地字幕…", "", -1))
        }
        let swipe = UIScreenEdgePanGestureRecognizer(target: self, action: #selector(edgeSwipe(_:)))
        swipe.edges = .right
        addGestureRecognizer(swipe)
        accessibilityViewIsModal = true
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    private static func clean(_ text: String, fallback: String) -> String {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, trimmed.uppercased() != "UND" else { return fallback }
        return trimmed
    }
    private static func language(_ text: String) -> String {
        let value = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !value.isEmpty else { return "" }
        return value.uppercased() == "UND" ? "未知语言" : value.uppercased()
    }
    override func layoutSubviews() {
        super.layoutSubviews()
        backdrop.frame = bounds
        let width = min(390, bounds.width * 0.42)
        let x = opened ? bounds.width - width : bounds.width
        panel.frame = CGRect(x: x, y: 0, width: width, height: bounds.height)
        titleLabel.frame = CGRect(x: 22, y: safeAreaInsets.top + 16, width: width - 90, height: 28)
        closeButton.frame = CGRect(x: width - 58, y: safeAreaInsets.top + 8, width: 44, height: 44)
        table.frame = CGRect(x: 0, y: titleLabel.frame.maxY + 12, width: width, height: bounds.height - titleLabel.frame.maxY - 12 - safeAreaInsets.bottom)
    }
    func present(in host: UIView) {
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
    @objc private func close() {
        guard opened else { return }
        opened = false
        UIView.animate(withDuration: 0.2, animations: { self.backdrop.alpha = 0; self.setNeedsLayout(); self.layoutIfNeeded() }) { _ in self.removeFromSuperview() }
    }
    @objc private func edgeSwipe(_ gesture: UIScreenEdgePanGestureRecognizer) {
        if gesture.state == .ended && gesture.translation(in: self).x < -45 { close() }
    }
}

extension LumaTrackPanel: UITableViewDataSource, UITableViewDelegate {
    func tableView(_ tableView: UITableView, numberOfRowsInSection section: Int) -> Int { rows.count }
    func tableView(_ tableView: UITableView, cellForRowAt indexPath: IndexPath) -> UITableViewCell {
        let cell = tableView.dequeueReusableCell(withIdentifier: "track", for: indexPath) as! LumaTrackCell
        let row = rows[indexPath.row]
        let isDisabled = row.index == -999
        let isAction = row.index == -1
        cell.apply(title: row.title, detail: row.detail, selected: selectedIndex == row.index && row.index != nil && row.index! >= 0, disabled: isDisabled, action: isAction)
        return cell
    }
    func tableView(_ tableView: UITableView, heightForRowAt indexPath: IndexPath) -> CGFloat {
        let row = rows[indexPath.row]
        let textWidth = max(140, tableView.bounds.width - 12 - 36 - 26)
        let titleRect = (row.title as NSString).boundingRect(with: CGSize(width: textWidth, height: .greatestFiniteMagnitude), options: [.usesLineFragmentOrigin, .usesFontLeading], attributes: [.font: UIFont.systemFont(ofSize: 15, weight: .medium)], context: nil)
        let titleLines = max(1, Int(ceil(titleRect.height / 18)))
        let detailLines: Int
        if row.detail.isEmpty { detailLines = 0 }
        else {
            let detailRect = (row.detail as NSString).boundingRect(with: CGSize(width: textWidth, height: .greatestFiniteMagnitude), options: [.usesLineFragmentOrigin, .usesFontLeading], attributes: [.font: UIFont.systemFont(ofSize: 12, weight: .regular)], context: nil)
            detailLines = max(1, Int(ceil(detailRect.height / 15)))
        }
        return max(58, 20 + CGFloat(titleLines * 18) + (detailLines > 0 ? CGFloat(detailLines * 15 + 3) : 0))
    }
    func tableView(_ tableView: UITableView, didSelectRowAt indexPath: IndexPath) {
        let index = rows[indexPath.row].index
        if index == -1 { onImport?(); return }
        guard index != -999 else { return }
        selectedIndex = index
        tableView.reloadData()
        onSelect?(index)
    }
}

private final class LumaTrackCell: UITableViewCell {
    private let card = UIView()
    private let name = UILabel()
    private let detail = UILabel()
    private let mark = UIImageView(image: UIImage(systemName: "checkmark", withConfiguration: UIImage.SymbolConfiguration(pointSize: 15, weight: .semibold)))
    override init(style: UITableViewCell.CellStyle, reuseIdentifier: String?) {
        super.init(style: style, reuseIdentifier: reuseIdentifier)
        backgroundColor = .clear; selectionStyle = .none
        card.layer.cornerRadius = 12
        contentView.addSubview(card); card.addSubview(name); card.addSubview(detail); card.addSubview(mark)
        name.font = .systemFont(ofSize: 15, weight: .medium); name.textColor = .white; name.numberOfLines = 0
        detail.font = .systemFont(ofSize: 12, weight: .regular); detail.textColor = UIColor.white.withAlphaComponent(0.62); detail.numberOfLines = 0
    }
    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }
    func apply(title: String, detail text: String, selected: Bool, disabled: Bool, action: Bool) {
        name.text = title; detail.text = text; detail.isHidden = text.isEmpty
        name.textColor = UIColor.white.withAlphaComponent(disabled ? 0.48 : 1)
        card.backgroundColor = selected ? UIColor.white.withAlphaComponent(0.15) : UIColor.white.withAlphaComponent(0.045)
        mark.isHidden = !selected
        if action { name.textColor = UIColor(red: 1, green: 0.38, blue: 0.32, alpha: 1) }
        setNeedsLayout()
    }
    override func layoutSubviews() {
        super.layoutSubviews()
        let inset: CGFloat = 18
        card.frame = CGRect(x: 12, y: 3, width: contentView.bounds.width - 24, height: contentView.bounds.height - 6)
        let markWidth: CGFloat = mark.isHidden ? 0 : 26
        name.frame = CGRect(x: inset, y: detail.isHidden ? 0 : 10, width: card.bounds.width - inset * 2 - markWidth, height: name.sizeThatFits(CGSize(width: card.bounds.width - inset * 2 - markWidth, height: .greatestFiniteMagnitude)).height)
        if detail.isHidden { name.center.y = card.bounds.midY }
        else { detail.frame = CGRect(x: inset, y: name.frame.maxY + 3, width: card.bounds.width - inset * 2 - markWidth, height: detail.sizeThatFits(CGSize(width: card.bounds.width - inset * 2 - markWidth, height: .greatestFiniteMagnitude)).height) }
        mark.frame = CGRect(x: card.bounds.width - 42, y: (card.bounds.height - 22) / 2, width: 22, height: 22)
    }
}
