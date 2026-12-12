import AppKit
import QuickLookThumbnailing
import QuickLookUI

/// NSTextView is the drag destination over the text itself. Keep ordinary text edits native.
class AttachmentTextView: NSTextView {
    weak var attachmentStrip: ComposerAttachmentStrip? {
        didSet {
            registerForDraggedTypes(Array(Set(registeredDraggedTypes + ComposerAttachmentStrip.types)))
        }
    }

    // Keep Paste available in the Edit menu when the pasteboard has no text.
    override var readablePasteboardTypes: [NSPasteboard.PasteboardType] {
        super.readablePasteboardTypes + ComposerAttachmentStrip.types
    }

    override func paste(_ sender: Any?) {
        if isEditable, attachmentStrip?.receive(.general, drop: false) == true { return }
        super.paste(sender)
    }

    override func draggingEntered(_ sender: NSDraggingInfo) -> NSDragOperation {
        if isEditable, attachmentStrip?.accepts(sender.draggingPasteboard) == true { return .copy }
        return super.draggingEntered(sender)
    }

    override func draggingUpdated(_ sender: NSDraggingInfo) -> NSDragOperation {
        if isEditable, attachmentStrip?.accepts(sender.draggingPasteboard) == true { return .copy }
        return super.draggingUpdated(sender)
    }

    override func prepareForDragOperation(_ sender: NSDraggingInfo) -> Bool {
        if isEditable, attachmentStrip?.accepts(sender.draggingPasteboard) == true { return true }
        return super.prepareForDragOperation(sender)
    }

    override func performDragOperation(_ sender: NSDraggingInfo) -> Bool {
        if isEditable, attachmentStrip?.receive(sender.draggingPasteboard, drop: true) == true { return true }
        return super.performDragOperation(sender)
    }
}

/// Shared by both glass composers and the dock. Errors occupy this row only until dismissed or edited.
final class ComposerAttachmentStrip: NSScrollView {
    static let types: [NSPasteboard.PasteboardType] = [.fileURL, .png, .tiff]
    static let height: CGFloat = 56
    var onChange: (() -> Void)?
    var onFolderDrop: ((URL) -> Void)?
    var isRemote: (() -> Bool)?
    var enabled = true
    private(set) var items: [PromptAttachment] = []
    private let row = NSView()
    private let notice = NSButton()
    private var tiles: [AttachmentThumbnail] = []
    private var revealEnd = false

    override init(frame: NSRect) {
        super.init(frame: frame)
        drawsBackground = false
        borderType = .noBorder
        hasHorizontalScroller = true
        autohidesScrollers = true
        scrollerStyle = .overlay
        documentView = row
        isHidden = true
        notice.isHidden = true
        notice.isBordered = false
        notice.font = .systemFont(ofSize: 12)
        notice.image = NSImage(systemSymbolName: "xmark.circle", accessibilityDescription: "关闭")
        notice.imagePosition = .imageTrailing
        notice.cell?.lineBreakMode = .byTruncatingMiddle
        notice.target = self
        notice.action = #selector(dismissNotice)
        row.addSubview(notice)
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    private static func urls(_ pasteboard: NSPasteboard) -> [URL] {
        (pasteboard.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL]) ?? []
    }

    func accepts(_ pasteboard: NSPasteboard) -> Bool {
        guard enabled else { return false }
        let urls = Self.urls(pasteboard)
        if !urls.isEmpty { return onFolderDrop != nil || urls.contains { !$0.hasDirectoryPath } }
        return PromptImage.hasImageData(pasteboard)
    }

    @discardableResult
    func receive(_ pasteboard: NSPasteboard, drop: Bool) -> Bool {
        guard enabled else { return false }
        let urls = Self.urls(pasteboard)
        if !urls.isEmpty {
            let files = urls.filter { !$0.hasDirectoryPath && RootView.droppedFolder(from: [$0]) == nil }
            if !files.isEmpty { add(files); return true }
            guard drop, let folder = RootView.droppedFolder(from: urls), let onFolderDrop else { return false }
            onFolderDrop(folder)
            return true
        }
        guard PromptImage.hasImageData(pasteboard) else { return false }
        guard let image = PromptImage.image(from: pasteboard) else {
            showIssue("无法添加图片")
            return true
        }
        append([.image(image)])
        return true
    }

    func add(_ urls: [URL]) {
        guard enabled else { return }
        var pending: [PromptAttachment] = []
        var issue: String?
        for url in urls {
            if items.count + pending.count >= PromptAttachment.maximumCount {
                issue = Self.limitMessage
                break
            }
            let file = PromptFile(path: url.path)
            guard url.isFileURL, file.isReadable else { issue = "无法读取“\(file.name)”"; continue }
            if PromptImage.isImageFile(url) {
                guard let image = PromptImage.load(url: url) else { issue = "无法添加“\(file.name)”"; continue }
                pending.append(.image(image))
            } else if isRemote?() == true {
                issue = "SSH 项目无法读取本机文件"
            } else {
                pending.append(.file(file))
            }
        }
        append(pending, issue: issue)
    }

    private static var limitMessage: String { "最多添加 \(PromptAttachment.maximumCount) 个附件" }

    func append(_ additions: [PromptAttachment], issue: String? = nil) {
        var next = items
        var warning = issue
        var bytes = items.images.reduce(0) { $0 + $1.base64.utf8.count }
        for item in additions {
            guard next.count < PromptAttachment.maximumCount else { warning = Self.limitMessage; break }
            if case .image(let image) = item {
                let size = image.base64.utf8.count
                guard bytes + size <= PromptImage.maximumTotalBytes else { warning = "图片总大小超限"; continue }
                bytes += size
            }
            next.append(item)
        }
        update(next, issue: warning)
    }

    func validate() -> Bool {
        guard let issue = items.issue(remote: isRemote?() == true) else { return true }
        showIssue(issue)
        return false
    }

    func showIssue(_ issue: String) { update(items, issue: issue) }
    @objc private func dismissNotice() { update(items) }

    func update(_ next: [PromptAttachment], issue: String? = nil) {
        revealEnd = next.count > items.count || issue != nil
        let prefix = zip(items, next).prefix(while: { $0 == $1 }).count
        tiles.suffix(from: prefix).forEach { $0.removeFromSuperview() }
        tiles.removeLast(tiles.count - prefix)
        items = next
        for index in prefix..<next.count {
            let tile = AttachmentThumbnail(item: next[index])
            tile.onRemove = { [weak self] in
                guard let self else { return }
                var remaining = self.items
                remaining.remove(at: index)
                self.update(remaining)
            }
            row.addSubview(tile)
            tiles.append(tile)
        }
        notice.title = issue ?? ""
        notice.isHidden = issue == nil
        notice.toolTip = issue
        isHidden = next.isEmpty && issue == nil
        needsLayout = true
        onChange?()
    }

    override func layout() {
        super.layout()
        let width = max(0, contentSize.width)
        let height = max(0, contentSize.height)
        var x: CGFloat = 0
        for tile in tiles {
            let w = min(tile.preferredWidth, width)
            tile.frame = NSRect(x: x, y: max(0, (height - 44) / 2), width: w, height: min(44, height))
            x += w + 8
        }
        if !notice.isHidden {
            let w = min(width, notice.fittingSize.width + 12)
            notice.frame = NSRect(x: x, y: max(0, (height - 22) / 2), width: w, height: 22)
            x += w + 8
        }
        row.frame = NSRect(x: 0, y: 0, width: max(width, x - 8), height: height)
        if revealEnd && width > 0 {
            contentView.scroll(to: NSPoint(x: max(0, row.frame.width - width), y: 0))
            reflectScrolledClipView(contentView)
            revealEnd = false
        }
    }
}

/// Each request belongs to one immutable tile. Removing the tile cancels pending previews.
private final class AttachmentThumbnail: NSView {
    var onRemove: (() -> Void)?
    private let imageView = NSImageView()
    private let label = NSTextField(labelWithString: "")
    private let removeButton = NSButton()
    private var request: QLThumbnailGenerator.Request?
    private let attachment: PromptAttachment
    private var preview: NSPopover?
    var preferredWidth: CGFloat { label.isHidden ? 48 : min(184, label.intrinsicContentSize.width + 72) }

    init(item: PromptAttachment) {
        attachment = item
        super.init(frame: .zero)
        wantsLayer = true
        layer?.cornerRadius = 10
        layer?.cornerCurve = .continuous
        imageView.imageScaling = .scaleProportionallyUpOrDown
        imageView.wantsLayer = true
        imageView.layer?.cornerRadius = 7
        imageView.layer?.masksToBounds = true
        imageView.setAccessibilityLabel(item.name)
        addSubview(imageView)
        toolTip = item.name
        switch item {
        case .image(let image):
            label.isHidden = true
            imageView.image = image.thumbnail
        case .file(let file):
            label.stringValue = file.name
            label.font = .systemFont(ofSize: 12)
            label.lineBreakMode = .byTruncatingMiddle
            label.maximumNumberOfLines = 1
            addSubview(label)
            imageView.image = NSImage(systemSymbolName: "doc", accessibilityDescription: nil)
            imageView.contentTintColor = .secondaryLabelColor
            if file.isReadable { loadThumbnail(file.url) }
        }
        removeButton.image = NSImage(systemSymbolName: "xmark.circle.fill", accessibilityDescription: "移除")
        removeButton.isBordered = false
        removeButton.contentTintColor = .secondaryLabelColor
        removeButton.target = self
        removeButton.action = #selector(remove)
        removeButton.toolTip = "移除"
        removeButton.setAccessibilityLabel("移除 \(item.name)")
        removeButton.wantsLayer = true
        removeButton.layer?.cornerRadius = 9
        addSubview(removeButton)
        refreshAppearance()
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    override func mouseDown(with event: NSEvent) {
        if let preview, preview.isShown { preview.close(); return }
        let content = NSViewController()
        switch attachment {
        case .file(let file):
            guard file.isReadable, let quick = QLPreviewView(frame: .zero, style: .compact) else { NSSound.beep(); return }
            quick.previewItem = file.url as NSURL
            quick.autostarts = true
            content.view = quick
        case .image(let image):
            guard let data = Data(base64Encoded: image.base64), let original = NSImage(data: data) else { return }
            let view = NSImageView()
            view.imageScaling = .scaleProportionallyUpOrDown
            view.image = original
            content.view = view
        }
        let popover = NSPopover()
        popover.contentViewController = content
        popover.behavior = .transient
        let size = window?.contentView?.bounds.size ?? NSSize(width: 600, height: 500)
        popover.contentSize = NSSize(width: min(560, max(160, size.width - 60)), height: min(420, max(120, size.height - 170)))
        preview = popover
        popover.show(relativeTo: bounds, of: self, preferredEdge: .maxY)
    }

    override func viewWillMove(toWindow newWindow: NSWindow?) {
        if newWindow == nil { preview?.close(); preview = nil }
        super.viewWillMove(toWindow: newWindow)
    }

    private func loadThumbnail(_ url: URL) {
        let request = QLThumbnailGenerator.Request(fileAt: url, size: NSSize(width: 36, height: 36),
                                                   scale: NSScreen.main?.backingScaleFactor ?? 2,
                                                   representationTypes: [.thumbnail, .lowQualityThumbnail])
        self.request = request
        QLThumbnailGenerator.shared.generateBestRepresentation(for: request) { [weak self] result, _ in
            guard let result else { return }
            DispatchQueue.main.async {
                self?.imageView.contentTintColor = nil
                self?.imageView.image = result.nsImage
            }
        }
    }

    deinit {
        if let request { QLThumbnailGenerator.shared.cancel(request) }
    }

    override func viewDidChangeEffectiveAppearance() {
        super.viewDidChangeEffectiveAppearance()
        refreshAppearance()
    }

    private func refreshAppearance() {
        effectiveAppearance.performAsCurrentDrawingAppearance {
            layer?.backgroundColor = NSColor.labelColor.withAlphaComponent(0.055).cgColor
            removeButton.layer?.backgroundColor = NSColor.controlBackgroundColor.cgColor
        }
    }

    override func layout() {
        super.layout()
        let isImage = label.isHidden
        let inset: CGFloat = isImage ? 2 : 5
        let size = max(0, bounds.height - 2 * inset)
        imageView.frame = NSRect(x: inset, y: inset, width: size, height: size)
        if !isImage { label.frame = NSRect(x: 43, y: 13, width: max(0, bounds.width - 67), height: 17) }
        let y = isImage ? bounds.height - 18 : (bounds.height - 18) / 2
        removeButton.frame = NSRect(x: max(0, bounds.width - 20), y: y, width: 18, height: 18)
    }

    @objc private func remove() { onRemove?() }
}
