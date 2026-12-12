import AppKit

// MARK: - 待发送队列

/// 排队中的一条 prompt。
struct QueuedPrompt: Equatable, Codable {
    let id: Int
    var text: String
    var isWhiteboard = false
    let attachments: [PromptAttachment]

    init(id: Int, text: String, isWhiteboard: Bool = false, attachments: [PromptAttachment] = []) {
        self.id = id
        self.text = text
        self.isWhiteboard = isWhiteboard
        self.attachments = attachments
    }

    private enum CodingKeys: String, CodingKey { case id, text, isWhiteboard, images, attachments }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        id = try container.decode(Int.self, forKey: .id)
        text = try container.decode(String.self, forKey: .text)
        isWhiteboard = try container.decodeIfPresent(Bool.self, forKey: .isWhiteboard) ?? false
        if let items = try container.decodeIfPresent([PromptAttachment].self, forKey: .attachments) {
            attachments = items
        } else {
            let legacy = try container.decodeIfPresent([PromptImage].self, forKey: .images) ?? []
            attachments = legacy.map(PromptAttachment.image)
        }
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(id, forKey: .id)
        try container.encode(text, forKey: .text)
        try container.encode(isWhiteboard, forKey: .isWhiteboard)
        if attachments.files.isEmpty {
            try container.encode(attachments.images, forKey: .images)
        } else {
            try container.encode(attachments, forKey: .attachments)
        }
    }

    var displayText: String {
        if !text.isEmpty || attachments.isEmpty { return text }
        if attachments.files.isEmpty { return "（\(attachments.count) 张图片）" }
        return attachments.map(\.name).joined(separator: "、")
    }
}

/// AppKit's begin-edit notification arrives on the first change; hold dispatch from focus onward.
final class QueuedPromptTextField: NSTextField {
    var onEditorFocus: (() -> Void)?

    override func mouseDown(with event: NSEvent) {
        onEditorFocus?()
        super.mouseDown(with: event)
    }

    override func selectText(_ sender: Any?) {
        super.selectText(sender)
        if currentEditor() != nil { onEditorFocus?() }
    }

    override func becomeFirstResponder() -> Bool {
        let accepted = super.becomeFirstResponder()
        if accepted { onEditorFocus?() }
        return accepted
    }
}

/// 符号插队、文字原位编辑、右侧删除；每行始终对应同一条指令。
final class QueuedPromptRow: NSView, NSTextFieldDelegate {
    static let height: CGFloat = 24

    var onTap: (() -> Void)?
    var onEdit: ((String) -> Void)?
    var onDelete: (() -> Void)?
    var onEditing: ((Bool) -> Void)?
    private(set) var isEditing = false
    private var committedText = ""

    private let symbolLabel = NSButton(title: "↳", target: nil, action: nil)
    private let textLabel = QueuedPromptTextField(string: "")
    private let deleteButton = NSButton(title: "×", target: nil, action: nil)
    private var tracking: NSTrackingArea?
    private var hovered = false {
        didSet { if hovered != oldValue { updateBackground() } }
    }

    override init(frame frameRect: NSRect) {
        super.init(frame: frameRect)
        wantsLayer = true
        layer?.cornerRadius = 8
        layer?.cornerCurve = .continuous
        updateBackground()

        symbolLabel.font = .systemFont(ofSize: 12)
        symbolLabel.isBordered = false
        symbolLabel.contentTintColor = .tertiaryLabelColor
        symbolLabel.target = self
        symbolLabel.action = #selector(sendNow)
        symbolLabel.toolTip = "中断并优先执行"
        symbolLabel.alignment = .center
        addSubview(symbolLabel)

        textLabel.isBordered = false
        textLabel.drawsBackground = false
        textLabel.isEditable = true
        textLabel.isSelectable = true
        textLabel.focusRingType = .none
        textLabel.delegate = self
        textLabel.onEditorFocus = { [weak self] in self?.beginEditing() }
        textLabel.setAccessibilityLabel("编辑排队指令")
        textLabel.font = .systemFont(ofSize: 12.5)
        textLabel.textColor = .secondaryLabelColor
        textLabel.lineBreakMode = .byTruncatingTail
        textLabel.maximumNumberOfLines = 1
        addSubview(textLabel)

        deleteButton.isBordered = false
        deleteButton.font = .systemFont(ofSize: 14)
        deleteButton.contentTintColor = .tertiaryLabelColor
        deleteButton.target = self
        deleteButton.action = #selector(deletePrompt)
        deleteButton.toolTip = "移除"
        deleteButton.setAccessibilityLabel("删除排队指令")
        addSubview(deleteButton)
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    func setText(_ value: String, placeholder: String? = nil) {
        guard !isEditing else { return }
        committedText = value
        textLabel.placeholderString = value.isEmpty ? placeholder : nil
        textLabel.stringValue = value
        symbolLabel.setAccessibilityLabel("立即执行 " + (placeholder ?? value))
    }

    private func beginEditing() {
        guard !isEditing else { return }
        isEditing = true
        onEditing?(true)
    }

    func control(_ control: NSControl, textShouldBeginEditing fieldEditor: NSText) -> Bool {
        beginEditing()
        return true
    }

    func controlTextDidBeginEditing(_ notification: Notification) { beginEditing() }

    func controlTextDidEndEditing(_ notification: Notification) { finishEditing() }

    private func finishEditing(cancel: Bool = false) {
        guard isEditing else { return }
        let value = textLabel.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
        isEditing = false
        if !cancel && !value.isEmpty && value != committedText {
            committedText = value
            onEdit?(value)
        }
        textLabel.stringValue = committedText
        onEditing?(false)
    }

    func control(_ control: NSControl, textView: NSTextView, doCommandBy commandSelector: Selector) -> Bool {
        guard !textView.hasMarkedText() else { return false }
        if commandSelector == #selector(NSResponder.insertNewline(_:)) {
            textLabel.stringValue = textView.string
            finishEditing()
            textView.string = committedText
            window?.makeFirstResponder(nil)
            return true
        }
        if commandSelector == #selector(NSResponder.cancelOperation(_:)) {
            finishEditing(cancel: true)
            textView.string = committedText
            window?.makeFirstResponder(nil)
            return true
        }
        return false
    }

    func cancelEditing() {
        let editor = textLabel.currentEditor()
        finishEditing(cancel: true)
        if let editor { editor.string = committedText; window?.makeFirstResponder(nil) }
    }

    @objc private func sendNow() {
        let editor = textLabel.currentEditor()
        finishEditing()
        if let editor { editor.string = committedText; window?.makeFirstResponder(nil) }
        onTap?()
    }
    @objc private func deletePrompt() { cancelEditing(); onDelete?() }

    override func layout() {
        super.layout()
        let inset: CGFloat = 8
        let symbolWidth: CGFloat = 14
        let gap: CGFloat = 6
        let labelHeight: CGFloat = 17
        let y = (bounds.height - labelHeight) / 2
        symbolLabel.frame = NSRect(x: inset, y: y, width: symbolWidth, height: labelHeight)
        let textX = inset + symbolWidth + gap
        let deleteWidth: CGFloat = 18
        textLabel.frame = NSRect(x: textX, y: y, width: max(0, bounds.width - textX - inset - deleteWidth - gap), height: labelHeight)
        deleteButton.frame = NSRect(x: max(textX, bounds.width - inset - deleteWidth), y: y, width: deleteWidth, height: labelHeight)
    }

    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        if let tracking { removeTrackingArea(tracking) }
        let area = NSTrackingArea(
            rect: .zero,
            options: [.mouseEnteredAndExited, .activeInActiveApp, .inVisibleRect],
            owner: self,
            userInfo: nil
        )
        addTrackingArea(area)
        tracking = area
    }

    override func resetCursorRects() {
        addCursorRect(symbolLabel.frame, cursor: .pointingHand)
        addCursorRect(deleteButton.frame, cursor: .pointingHand)
        addCursorRect(textLabel.frame, cursor: .iBeam)
    }

    override func mouseEntered(with event: NSEvent) { hovered = true }
    override func mouseExited(with event: NSEvent) { hovered = false }

    override func viewDidChangeEffectiveAppearance() {
        super.viewDidChangeEffectiveAppearance()
        updateBackground()
    }

    private func updateBackground() {
        layer?.backgroundColor = (hovered ? ThemeColors.hover : NSColor.clear).cgColor
    }
}

/// 输入框上方摞起来的待发送列表。
final class PromptQueueView: NSView {
    static let rowGap: CGFloat = 2
    static let maxRows = 4
    private final class Document: NSView { override var isFlipped: Bool { true } }

    var onTap: ((Int) -> Void)?
    var onEdit: ((Int, String) -> Void)?
    var onDelete: ((Int) -> Void)?
    var onEditing: ((Int, Bool) -> Void)?
    private(set) var items: [QueuedPrompt] = []
    private(set) var paused = false
    private var rows: [QueuedPromptRow] = []
    private let scrollView = NSScrollView()
    private let document = Document()
    private let pauseHint = NSTextField(labelWithString: "已暂停 · 回车继续")

    override var isFlipped: Bool { true }

    override init(frame frameRect: NSRect) {
        super.init(frame: frameRect)
        scrollView.drawsBackground = false
        scrollView.hasVerticalScroller = true
        scrollView.autohidesScrollers = true
        scrollView.scrollerStyle = .overlay
        scrollView.borderType = .noBorder
        scrollView.documentView = document
        addSubview(scrollView)
        pauseHint.font = .systemFont(ofSize: 10.5)
        pauseHint.textColor = .tertiaryLabelColor
        pauseHint.lineBreakMode = .byTruncatingTail
        pauseHint.isHidden = true
        addSubview(pauseHint)
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    func update(_ newItems: [QueuedPrompt], paused: Bool = false) {
        // Preserve row identity and its field editor when another prompt arrives.
        let existing = Dictionary(uniqueKeysWithValues: zip(items, rows).map { ($0.0.id, $0.1) })
        let retained = Set(newItems.map(\.id))
        for item in items where !retained.contains(item.id) {
            existing[item.id]?.cancelEditing()
            existing[item.id]?.removeFromSuperview()
        }
        items = newItems
        self.paused = paused
        pauseHint.isHidden = !paused || newItems.isEmpty
        rows = newItems.map { item in
            let row = existing[item.id] ?? QueuedPromptRow(frame: .zero)
            row.setText(item.text, placeholder: item.displayText)
            row.onTap = { [weak self] in self?.onTap?(item.id) }
            row.onEdit = { [weak self] text in self?.onEdit?(item.id, text) }
            row.onDelete = { [weak self] in self?.onDelete?(item.id) }
            row.onEditing = { [weak self] editing in self?.onEditing?(item.id, editing) }
            if row.superview == nil { document.addSubview(row) }
            return row
        }
        needsLayout = true
    }

    func height(forWidth width: CGFloat) -> CGFloat {
        let count = min(rows.count, Self.maxRows)
        guard count > 0 else { return 0 }
        return CGFloat(count) * QueuedPromptRow.height + CGFloat(count - 1) * Self.rowGap + (paused ? 20 : 0)
    }

    override func layout() {
        super.layout()
        let hint: CGFloat = paused && !items.isEmpty ? 20 : 0
        scrollView.frame = NSRect(x: 0, y: 0, width: bounds.width, height: max(0, bounds.height - hint))
        document.frame = NSRect(x: 0, y: 0, width: scrollView.contentSize.width,
                                height: max(scrollView.contentSize.height, CGFloat(rows.count) * (QueuedPromptRow.height + Self.rowGap)))
        for (index, row) in rows.enumerated() {
            row.frame = NSRect(x: 0, y: CGFloat(index) * (QueuedPromptRow.height + Self.rowGap),
                               width: document.bounds.width, height: QueuedPromptRow.height)
        }
        pauseHint.frame = NSRect(x: 8, y: max(0, bounds.height - hint + 2), width: max(0, bounds.width - 16), height: 17)
    }
}
