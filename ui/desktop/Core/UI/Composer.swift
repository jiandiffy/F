import AppKit
import UniformTypeIdentifiers

// MARK: - 模型 / 思考强度选择

final class AgentOptionsBar: NSView {
    var onModelClick: (() -> Void)?
    var onThinkingClick: (() -> Void)?

    private let modelButton = NSButton()
    private let thinkingButton = NSButton()
    private let dot = NSTextField(labelWithString: "·")
    private let fontSize: CGFloat = 11
    private var modelText = "pi"
    private var thinkingText = "high"

    override init(frame frameRect: NSRect) {
        super.init(frame: frameRect)

        dot.font = .systemFont(ofSize: fontSize)
        dot.textColor = .tertiaryLabelColor
        dot.isEditable = false
        dot.isSelectable = false
        dot.isBordered = false
        dot.drawsBackground = false
        addSubview(dot)

        for button in [modelButton, thinkingButton] {
            button.isBordered = false
            button.bezelStyle = .inline
            button.font = .systemFont(ofSize: fontSize)
            button.contentTintColor = .secondaryLabelColor
            button.cell?.lineBreakMode = .byTruncatingTail
            button.cell?.truncatesLastVisibleLine = true
            addSubview(button)
        }
        modelButton.target = self
        modelButton.action = #selector(modelTapped)
        thinkingButton.target = self
        thinkingButton.action = #selector(thinkingTapped)

        setModel("pi")
        setThinking("high")
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    override func layout() {
        super.layout()

        let height: CGFloat = 16
        let gap: CGFloat = 5
        modelButton.sizeToFit()
        thinkingButton.sizeToFit()
        dot.sizeToFit()

        let available = max(0, bounds.width - dot.frame.width - thinkingButton.frame.width - gap * 2)
        let modelWidth = min(modelButton.frame.width, 200, available)
        let total = modelWidth + dot.frame.width + thinkingButton.frame.width + gap * 2
        var x = max(0, bounds.width - total)

        modelButton.frame = NSRect(x: x, y: floor((bounds.height - height) / 2), width: modelWidth, height: height)
        x += modelWidth + gap

        dot.frame = NSRect(
            x: x,
            y: floor((bounds.height - dot.frame.height) / 2),
            width: dot.frame.width,
            height: dot.frame.height
        )
        x += dot.frame.width + gap

        thinkingButton.frame = NSRect(
            x: x,
            y: floor((bounds.height - height) / 2),
            width: max(0, min(thinkingButton.frame.width, bounds.width - x)),
            height: height
        )
    }

    func fittingWidth() -> CGFloat {
        modelButton.sizeToFit()
        thinkingButton.sizeToFit()
        dot.sizeToFit()
        return min(modelButton.frame.width, 200) + dot.frame.width + thinkingButton.frame.width + 12
    }

    func setModel(_ name: String) {
        modelText = name
        modelButton.attributedTitle = NSAttributedString(string: name, attributes: [
            .font: NSFont.systemFont(ofSize: fontSize),
            .foregroundColor: NSColor.secondaryLabelColor,
        ])
        needsLayout = true
    }

    func setThinking(_ level: String) {
        thinkingText = level
        thinkingButton.attributedTitle = NSAttributedString(string: level, attributes: [
            .font: NSFont.systemFont(ofSize: fontSize),
            .foregroundColor: NSColor.secondaryLabelColor,
        ])
        needsLayout = true
    }

    override func viewDidChangeEffectiveAppearance() {
        super.viewDidChangeEffectiveAppearance()
        setModel(modelText)
        setThinking(thinkingText)
        dot.textColor = .tertiaryLabelColor
    }

    func popUpModelMenu(_ menu: NSMenu) {
        menu.popUp(positioning: nil, at: NSPoint(x: modelButton.frame.minX, y: modelButton.frame.minY - 2), in: self)
    }

    func popUpThinkingMenu(_ menu: NSMenu) {
        menu.popUp(positioning: nil, at: NSPoint(x: thinkingButton.frame.minX, y: thinkingButton.frame.minY - 2), in: self)
    }

    @objc private func modelTapped() { onModelClick?() }
    @objc private func thinkingTapped() { onThinkingClick?() }
}

// MARK: - 玻璃输入框

/// Enter 发送，Shift+Enter 换行（输入法组合中不触发发送）
final class ComposerTextView: AttachmentTextView {
    // Each prompt editor owns its undo history, not the window's file editors
    // or another project's composer.
    private let inputUndoManager = UndoManager()
    override var undoManager: UndoManager? { inputUndoManager }
    var onPlainReturn: (() -> Void)?
    var onCommandReturn: (() -> Void)?
    var onHistory: ((Bool) -> Bool)?

    // Secondary click must not open editing/lookup menus or change the selection.
    // The native responder chain still owns Command-C/V/X/Z and text input.
    override func menu(for event: NSEvent) -> NSMenu? { nil }
    override func rightMouseDown(with event: NSEvent) {}
    override func mouseDown(with event: NSEvent) {
        guard !event.modifierFlags.contains(.control) else { return }
        super.mouseDown(with: event)
    }

    /// Only borrow arrows at the first/last visual line; ordinary multiline editing stays native.
    private func atHistoryBoundary(older: Bool) -> Bool {
        let selection = selectedRange()
        guard selection.length == 0 else { return false }
        if string.isEmpty { return true }
        guard let manager = layoutManager, let container = textContainer else { return false }
        manager.ensureLayout(for: container)
        let length = (string as NSString).length
        if selection.location == length, string.hasSuffix("\n") { return !older }
        let glyph = manager.glyphIndexForCharacter(at: min(selection.location, length - 1))
        let line = manager.lineFragmentRect(forGlyphAt: glyph, effectiveRange: nil)
        let edge = older ? 0 : manager.numberOfGlyphs - 1
        let boundary = manager.lineFragmentRect(forGlyphAt: edge, effectiveRange: nil)
        return abs(line.minY - boundary.minY) < 1
    }

    override func keyDown(with event: NSEvent) {
        let isReturn = event.keyCode == 36 || event.keyCode == 76
        let modifiers = event.modifierFlags.intersection([.shift, .option, .command, .control])
        if (event.keyCode == 126 || event.keyCode == 125), modifiers.isEmpty, !hasMarkedText(),
           atHistoryBoundary(older: event.keyCode == 126), onHistory?(event.keyCode == 126) == true {
            return
        }
        if isReturn, modifiers == .command, !hasMarkedText() {
            onCommandReturn?()
            return
        }
        if isReturn, modifiers.isEmpty, !hasMarkedText() {
            onPlainReturn?()
            return
        }
        super.keyDown(with: event)
    }
}

final class GlassComposer: NSView, NSTextViewDelegate {
    var draftText: String {
        get { textView.string }
        set {
            historyIndex = nil
            replaceInput(newValue)
        }
    }
    var history: PromptHistory? {
        didSet {
            historyIndex = nil; historyDraft = ""
            if oldValue !== history {
                // Rebinding a project/session preserves its displayed draft, but
                // old editing actions must not cross that history boundary.
                textView.breakUndoCoalescing()
                textView.undoManager?.removeAllActions()
            }
        }
    }
    private var historyIndex: Int?
    private var historyDraft = ""
    private(set) var modelName = "pi"
    private(set) var thinkingLevel = "high"
    var onOptionsChanged: ((String, String) -> Void)?
    var canSend = true {
        didSet {
            attachmentButton.isEnabled = canSend
            attachmentStrip.enabled = canSend
        }
    }
    var isRemote: (() -> Bool)? {
        didSet { attachmentStrip.isRemote = isRemote }
    }
    var showsOptions = true {
        didSet { optionsBar.isHidden = !showsOptions; needsLayout = true }
    }
    var onSend: ((String, [PromptAttachment]) -> Void)?
    var onSupplement: ((String, [PromptAttachment]) -> Void)?
    var onTaskMenu: ((GlassComposer, NSButton) -> Void)?
    var isWorking = false { didSet { supplementButton.isHidden = !isWorking; needsLayout = true } }
    private let taskButton = NSButton()
    private let supplementButton = NSButton()
    /// 拖入文件夹时交回宿主，保持原来的“拖文件夹新建对话”。
    var onFolderDrop: ((URL) -> Void)? {
        didSet { attachmentStrip.onFolderDrop = onFolderDrop }
    }
    var onSizeChange: (() -> Void)?
    var onModelClick: (() -> Void)?
    var onThinkingClick: (() -> Void)?
    /// 点击队列前的符号：打断当前任务并立即发送这条。
    var onQueueTap: ((Int) -> Void)?
    var onQueueEdit: ((Int, String) -> Void)?
    var onQueueDelete: ((Int) -> Void)?
    var onQueueEditing: ((Int, Bool) -> Void)?
    var onEmptySubmit: (() -> Void)?

    private let glass: NSView
    private let shade = NSView()
    private let scrollView = NSScrollView()
    private let textView = ComposerTextView(frame: .zero)
    private let optionsBar = AgentOptionsBar()
    private let queueView = PromptQueueView()
    private let attachmentStrip = ComposerAttachmentStrip()
    private let attachmentButton = NSButton()
    private let font = NSFont.systemFont(ofSize: 13.5)

    var attachments: [PromptAttachment] { attachmentStrip.items }
    var attachmentCount: Int { attachments.count }
    var draft: ComposerDraft {
        get { ComposerDraft(text: draftText, attachments: attachments) }
        set {
            draftText = newValue.text
            attachmentStrip.update(newValue.attachments)
        }
    }

    override init(frame frameRect: NSRect) {
        glass = makeGlassView(cornerRadius: 22, material: .hudWindow)
        super.init(frame: frameRect)

        glass.frame = bounds
        glass.autoresizingMask = [.width, .height]
        addSubview(glass)
        // 玻璃可能映出浅色画布，深色模式下给文字和预览保留足够对比度。
        shade.wantsLayer = true
        shade.layer?.backgroundColor = NSColor.black.withAlphaComponent(0.66).cgColor
        shade.layer?.cornerRadius = 22
        shade.isHidden = !ThemeColors.isDark(effectiveAppearance)
        addSubview(shade)

        scrollView.drawsBackground = false
        scrollView.hasVerticalScroller = true
        scrollView.autohidesScrollers = true
        scrollView.scrollerStyle = .overlay
        scrollView.borderType = .noBorder
        scrollView.documentView = textView
        addSubview(scrollView)

        optionsBar.onModelClick = { [weak self] in self?.onModelClick?() }
        optionsBar.onThinkingClick = { [weak self] in self?.onThinkingClick?() }
        addSubview(optionsBar)

        queueView.onTap = { [weak self] id in self?.onQueueTap?(id) }
        queueView.onEdit = { [weak self] id, text in self?.onQueueEdit?(id, text) }
        queueView.onDelete = { [weak self] id in self?.onQueueDelete?(id) }
        queueView.onEditing = { [weak self] id, editing in self?.onQueueEditing?(id, editing) }
        addSubview(queueView)

        attachmentButton.image = NSImage(systemSymbolName: "paperclip", accessibilityDescription: "添加文件")
        attachmentButton.isBordered = false
        attachmentButton.contentTintColor = .secondaryLabelColor
        attachmentButton.toolTip = "添加文件"
        attachmentButton.setAccessibilityLabel("添加文件")
        attachmentButton.target = self
        attachmentButton.action = #selector(chooseFiles)
        addSubview(attachmentButton)
        for (button, icon, title, action) in [
            (taskButton, "slider.horizontal.3", "任务与协作", #selector(showTaskMenu)),
            (supplementButton, "arrow.turn.down.right", "补充到当前任务（⌘↩）", #selector(sendSupplement))
        ] {
            button.isBordered = false
            button.image = NSImage(systemSymbolName: icon, accessibilityDescription: title)
            button.contentTintColor = .secondaryLabelColor
            button.toolTip = title
            button.setAccessibilityLabel(title)
            button.target = self
            button.action = action
            addSubview(button)
        }
        supplementButton.isHidden = true
        attachmentStrip.onChange = { [weak self] in
            self?.needsLayout = true
            self?.onSizeChange?()
        }
        addSubview(attachmentStrip)
        registerForDraggedTypes(ComposerAttachmentStrip.types)

        textView.isRichText = false
        textView.allowsUndo = true
        textView.drawsBackground = false
        textView.font = font
        textView.textColor = .labelColor
        textView.insertionPointColor = .labelColor
        textView.textContainerInset = NSSize(width: 14, height: 11)
        textView.isVerticallyResizable = true
        textView.isHorizontallyResizable = false
        textView.autoresizingMask = [.width]
        textView.minSize = NSSize(width: 0, height: 0)
        textView.maxSize = NSSize(width: CGFloat.greatestFiniteMagnitude, height: CGFloat.greatestFiniteMagnitude)
        // 自己管理容器宽度：containerSize 必须减去左右 inset，否则每行右侧会被裁掉。
        textView.textContainer?.widthTracksTextView = false
        textView.textContainer?.containerSize = NSSize(width: 0, height: CGFloat.greatestFiniteMagnitude)
        textView.isAutomaticQuoteSubstitutionEnabled = false
        textView.isAutomaticDashSubstitutionEnabled = false
        textView.isAutomaticTextReplacementEnabled = false
        textView.isContinuousSpellCheckingEnabled = false
        textView.delegate = self
        textView.onPlainReturn = { [weak self] in self?.submit() }
        textView.onCommandReturn = { [weak self] in self?.sendSupplement() }
        textView.onHistory = { [weak self] older in self?.recallHistory(older: older) ?? false }
        textView.attachmentStrip = attachmentStrip
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    override func viewDidChangeEffectiveAppearance() {
        super.viewDidChangeEffectiveAppearance()
        shade.isHidden = !ThemeColors.isDark(effectiveAppearance)
    }

    override func layout() {
        super.layout()
        attachmentButton.frame = NSRect(x: 13, y: 5, width: 24, height: 22)
        taskButton.frame = NSRect(x: 40, y: 5, width: 24, height: 22)
        supplementButton.frame = NSRect(x: 67, y: 5, width: 24, height: 22)
        let barWidth = min(optionsBar.fittingWidth(), max(0, bounds.width - (isWorking ? 107 : 80)))
        optionsBar.frame = NSRect(x: bounds.width - barWidth - 12, y: 7, width: barWidth, height: 18)

        let scrollY: CGFloat = 29
        // 排队项排在文字输入区上方，整个玻璃随之变高
        let queued = min(queueHeight(forWidth: bounds.width), max(0, bounds.height - 74 - attachmentHeight))
        glass.frame = NSRect(x: 0, y: 0, width: bounds.width, height: max(0, bounds.height - queued))
        shade.frame = glass.frame
        if queued > 0 {
            queueView.frame = NSRect(x: 12, y: bounds.height - queued + 4,
                                     width: max(0, bounds.width - 24), height: max(0, queued - 8))
        } else {
            queueView.frame = .zero
        }
        let stripHeight = attachmentHeight
        let top = glass.frame.maxY - 6
        attachmentStrip.frame = NSRect(x: 14, y: top - stripHeight, width: max(0, bounds.width - 28), height: stripHeight)
        scrollView.frame = NSRect(x: 6, y: scrollY, width: max(0, bounds.width - 12),
                                  height: max(0, top - stripHeight - scrollY))

        let width = scrollView.contentView.bounds.width
        if width > 0 {
            let inset = textView.textContainerInset.width
            let usable = max(1, width - inset * 2)
            if abs(textView.frame.width - width) > 0.5 {
                textView.frame.size.width = width
            }
            if abs((textView.textContainer?.containerSize.width ?? 0) - usable) > 0.5 {
                textView.textContainer?.containerSize = NSSize(width: usable, height: CGFloat.greatestFiniteMagnitude)
            }
        }
        syncTextHeight()
    }

    func height(forWidth width: CGFloat) -> CGFloat {
        // 与 layout() 保持同一套换算：scrollView 左右各 6pt + 文本容器左右 inset。
        let inset = textView.textContainerInset
        let textWidth = max(1, width - 12 - inset.width * 2)
        let string = textView.string.isEmpty ? " " : textView.string
        let bounds = NSAttributedString(string: string, attributes: [.font: font]).boundingRect(
            with: NSSize(width: textWidth, height: CGFloat.greatestFiniteMagnitude),
            options: [.usesLineFragmentOrigin, .usesFontLeading]
        )
        let chrome = 29 + 6 + inset.height * 2
        return min(180, max(74, ceil(bounds.height) + chrome + 1)) + attachmentHeight + queueHeight(forWidth: width)
    }

    private var attachmentHeight: CGFloat { attachmentStrip.isHidden ? 0 : ComposerAttachmentStrip.height }

    /// 排队区额外占用的高度（0 表示没有排队项）。
    private func queueHeight(forWidth width: CGFloat) -> CGFloat {
        let inner = queueView.height(forWidth: max(1, width - 24))
        return inner > 0 ? inner + 8 : 0
    }

    func setQueue(_ items: [QueuedPrompt], paused: Bool = false) {
        guard items != queueView.items || paused != queueView.paused else { return }
        queueView.update(items, paused: paused)
        needsLayout = true
        onSizeChange?()
    }

    func layoutFrame(in bounds: NSRect) -> NSRect {
        let width = min(640, max(0, bounds.width - 96))
        return NSRect(x: max(12, bounds.width - width - 24), y: 20,
                      width: width, height: min(height(forWidth: width), max(74 + attachmentHeight, bounds.height - 104)))
    }

    func setModel(_ name: String) {
        modelName = name
        optionsBar.setModel(name)
        needsLayout = true
        onOptionsChanged?(modelName, thinkingLevel)
    }

    func setThinking(_ level: String) {
        thinkingLevel = level
        optionsBar.setThinking(level)
        needsLayout = true
        onOptionsChanged?(modelName, thinkingLevel)
    }

    func popUpModelMenu(_ menu: NSMenu) {
        optionsBar.popUpModelMenu(menu)
    }

    func popUpThinkingMenu(_ menu: NSMenu) {
        optionsBar.popUpThinkingMenu(menu)
    }

    func focus() {
        window?.makeFirstResponder(textView)
    }

    private func syncTextHeight() {
        guard let layoutManager = textView.layoutManager,
              let container = textView.textContainer else { return }
        layoutManager.ensureLayout(for: container)
        let used = layoutManager.usedRect(for: container).height + textView.textContainerInset.height * 2
        let height = max(used, scrollView.contentView.bounds.height)
        if abs(textView.frame.height - height) > 0.5 {
            textView.frame.size.height = height
        }
    }

    private func replaceInput(_ text: String) {
        // Saved drafts, history recall, send and project changes replace the
        // document without generating undoable user edits. Old ranges must not
        // survive that replacement or they can restore another draft/crash.
        textView.breakUndoCoalescing()
        textView.string = text
        textView.undoManager?.removeAllActions()
        textView.setSelectedRange(NSRange(location: (text as NSString).length, length: 0))
        syncTextHeight()
        textView.scrollRangeToVisible(textView.selectedRange())
        onSizeChange?()
    }

    @discardableResult
    private func recallHistory(older: Bool) -> Bool {
        guard let history, !history.entries.isEmpty else { return false }
        if historyIndex == nil {
            guard older else { return false }
            historyDraft = textView.string
            historyIndex = history.entries.count
        }
        let next = min(history.entries.count, max(0, historyIndex! + (older ? -1 : 1)))
        if next == history.entries.count {
            replaceInput(historyDraft)
            historyIndex = nil
        } else {
            historyIndex = next
            replaceInput(history.entries[next])
        }
        return true
    }

    func textDidChange(_ notification: Notification) {
        // Editing a recalled prompt starts a new draft; Down must not discard the edit.
        historyIndex = nil
        syncTextHeight()
        // 到高度上限后，保持光标所在行可见（否则换行后视觉上停在上一行）。
        textView.scrollRangeToVisible(textView.selectedRange())
        onSizeChange?()
    }

    @objc private func showTaskMenu() {
        guard canSend else { return }
        onTaskMenu?(self, taskButton)
    }

    @objc private func sendSupplement() { submit(supplement: isWorking) }

    private func submit(supplement: Bool = false) {
        guard canSend, attachmentStrip.validate() else { return }
        let text = textView.string.trimmingCharacters(in: .whitespacesAndNewlines)
        let items = attachments
        guard !text.isEmpty || !items.isEmpty else { onEmptySubmit?(); return }
        guard let send = supplement ? onSupplement : onSend else { return }
        if !text.isEmpty { history?.record(text) }
        draft = ComposerDraft()
        send(text, items)
    }

    func restoreAttachments(_ items: [PromptAttachment]) { attachmentStrip.append(items) }
    func clearAttachments() { attachmentStrip.update([]) }

    func relocateFiles(from source: URL, to target: URL) {
        let moved = attachments.relocatingFiles(from: source, to: target)
        if attachments != moved { attachmentStrip.update(moved) }
    }

    @objc private func chooseFiles() {
        guard canSend, let window else { return }
        let panel = NSOpenPanel()
        panel.title = "添加文件"
        panel.prompt = "添加"
        panel.canChooseDirectories = false
        panel.canChooseFiles = true
        panel.allowsMultipleSelection = true
        if isRemote?() == true { panel.allowedContentTypes = [.image] }
        let owner = history
        panel.beginSheetModal(for: window) { [weak self] response in
            guard let self, self.history === owner, self.canSend, response == .OK else { return }
            self.attachmentStrip.add(panel.urls)
            self.focus()
        }
    }

    override func draggingEntered(_ sender: NSDraggingInfo) -> NSDragOperation {
        attachmentStrip.accepts(sender.draggingPasteboard) ? .copy : []
    }

    override func draggingUpdated(_ sender: NSDraggingInfo) -> NSDragOperation { draggingEntered(sender) }

    override func prepareForDragOperation(_ sender: NSDraggingInfo) -> Bool {
        attachmentStrip.accepts(sender.draggingPasteboard)
    }

    override func performDragOperation(_ sender: NSDraggingInfo) -> Bool {
        let received = attachmentStrip.receive(sender.draggingPasteboard, drop: true)
        if received && !isHiddenOrHasHiddenAncestor { focus() }
        return received
    }
}
