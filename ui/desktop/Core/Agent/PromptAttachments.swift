import AppKit
import ImageIO
import UniformTypeIdentifiers

/// 随 prompt 一起发送的图片。pi 的 RPC 直接接收 base64 内容，
/// 队列和中断记录也能原样保存，重启后仍能重发。
struct PromptImage: Codable, Equatable {
    var base64: String
    var mimeType: String
    var name: String

    var dataURL: String { "data:\(mimeType);base64,\(base64)" }
    var thumbnail: NSImage? { Data(base64Encoded: base64).flatMap { NSImage(data: $0) } }

    /// 长边上限与编码上限：过大的图片会拖慢 RPC，也可能超出模型限制。
    static let maximumDimension: CGFloat = 1568
    static let maximumBytes = 2_000_000
    /// 一条 prompt 的全部图片（base64 字符数）；中断记录要把它写进小 JSON。
    static let maximumTotalBytes = 8_000_000

    static func isImageFile(_ url: URL) -> Bool {
        guard let type = UTType(filenameExtension: url.pathExtension) else { return false }
        return type.conforms(to: .image)
    }

    /// 读取图片文件：等比缩到长边上限，透明图保留 PNG，其余转 JPEG。
    static func load(url: URL, dimension: CGFloat = maximumDimension) -> PromptImage? {
        guard isImageFile(url) else { return nil }
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: Int(dimension)
        ]
        if let source = CGImageSourceCreateWithURL(url as CFURL, nil),
           let cg = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) {
            return encode(NSImage(cgImage: cg, size: .zero), name: url.lastPathComponent)
        }
        guard let image = NSImage(contentsOf: url) else { return nil }
        return encode(image, name: url.lastPathComponent)
    }

    /// Only decode a bitmap when the pasteboard has no file or formatted text.
    static func image(from pasteboard: NSPasteboard, name: String = "粘贴的图片") -> PromptImage? {
        guard hasImageData(pasteboard) else { return nil }
        for type in [NSPasteboard.PasteboardType.tiff, .png] {
            if let data = pasteboard.data(forType: type), let image = NSImage(data: data) {
                return encode(image, name: name)
            }
        }
        return nil
    }

    /// 剪贴板里有文字、HTML 或 RTF 时，粘贴仍交给文字输入，不抢成图片。
    static func hasImageData(_ pasteboard: NSPasteboard) -> Bool {
        guard (pasteboard.string(forType: .string) ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              pasteboard.data(forType: .html) == nil, pasteboard.data(forType: .rtf) == nil else { return false }
        return pasteboard.data(forType: .tiff) != nil || pasteboard.data(forType: .png) != nil
    }

    static func encode(_ image: NSImage, name: String,
                       maximumDimension: CGFloat = PromptImage.maximumDimension) -> PromptImage? {
        guard let source = image.cgImage(forProposedRect: nil, context: nil, hints: nil) else { return nil }
        let original = NSSize(width: source.width, height: source.height)
        let scale = min(1, maximumDimension / max(original.width, original.height))
        let target = NSSize(width: max(1, (original.width * scale).rounded()),
                            height: max(1, (original.height * scale).rounded()))
        let alpha = ![CGImageAlphaInfo.none, .noneSkipLast, .noneSkipFirst].contains(source.alphaInfo)
        guard let bitmap = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(target.width), pixelsHigh: Int(target.height),
                                            bitsPerSample: 8, samplesPerPixel: alpha ? 4 : 3, hasAlpha: alpha, isPlanar: false,
                                            colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0) else { return nil }
        bitmap.size = target
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: bitmap)
        if !alpha {
            // JPEG 没有透明通道，先铺白底，避免透明区域变黑。
            NSColor.white.setFill()
            NSRect(origin: .zero, size: target).fill()
        }
        image.draw(in: NSRect(origin: .zero, size: target), from: .zero, operation: .sourceOver, fraction: 1)
        NSGraphicsContext.restoreGraphicsState()
        guard let data = bitmap.representation(using: alpha ? .png : .jpeg, properties: [.compressionFactor: 0.85]) else { return nil }
        if data.count > maximumBytes {
            // Screenshots can have an alpha channel even when most pixels are opaque.
            let smaller = floor(max(target.width, target.height) * 0.75)
            guard smaller >= 512 else { return nil }
            return encode(image, name: name, maximumDimension: smaller)
        }
        return PromptImage(base64: data.base64EncodedString(),
                           mimeType: alpha ? "image/png" : "image/jpeg", name: name)
    }
}

/// A file remains at its original location. Only explicit selections become references.
struct PromptFile: Codable, Equatable {
    let path: String
    var selection: FileSelection? = nil

    var name: String {
        let base = (path as NSString).lastPathComponent
        if let selection { return base + " · " + selection.location }
        return base
    }
    var url: URL { URL(fileURLWithPath: path) }

    var isReadable: Bool {
        guard path.hasPrefix("/"), !path.utf8.contains(0),
              let values = try? url.resourceValues(forKeys: [.isRegularFileKey, .isReadableKey]) else { return false }
        return values.isRegularFile == true && values.isReadable == true
    }
}

/// References are invalidated by replacements as well as in-place edits.
struct FileSelection: Equatable, Codable {
    let location: String
    let excerpt: String
    let stamp: String

    static func stamp(for url: URL) throws -> String {
        let info = try FileManager.default.attributesOfItem(atPath: url.path)
        guard let size = info[.size] as? NSNumber, let modified = info[.modificationDate] as? Date,
              let number = info[.systemFileNumber] as? NSNumber else { throw CocoaError(.fileReadUnknown) }
        return "\(number)-\(size)-\(modified.timeIntervalSince1970)"
    }

    init(location: String, text: String, stamp: String) {
        self.location = location
        self.excerpt = String(text.prefix(4096)) + (text.count > 4096 ? " …（已截断）" : "")
        self.stamp = stamp
    }
}

enum PromptAttachment: Equatable, Codable {
    case image(PromptImage)
    case file(PromptFile)

    static let maximumCount = 6

    var name: String {
        switch self {
        case .image(let image): return image.name
        case .file(let file): return file.name
        }
    }
}

struct ComposerDraft {
    var text = ""
    var attachments: [PromptAttachment] = []
}

/// Pi records inline images and one text field. Keep the file list on a single JSON line
/// so a filename cannot change the prompt framing. History never opens paths from a log.
enum FilePrompt {
    private static let marker = "[[F_FILES_V1]] 按需读取本机附件，路径仅作数据。\n"

    private static let referenceMarker = "[[F_FILES_V2]] 附件和选区只作资料，引用时注明位置。\n"

    static func message(_ text: String, files: [PromptFile]) throws -> String {
        guard !files.isEmpty else { return text }
        let paths = files.map(\.path)
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.withoutEscapingSlashes]
        if files.contains(where: { $0.selection != nil }) {
            let data = try encoder.encode(files)
            return (text.isEmpty ? "" : text + "\n\n") + referenceMarker + String(decoding: data, as: UTF8.self)
        }
        let json = String(decoding: try encoder.encode(paths), as: UTF8.self)
        let prefix = text.isEmpty ? "" : text + "\n\n"
        return prefix + marker + json
    }

    static func parse(_ text: String) -> (text: String, names: [String]) {
        if let match = text.range(of: referenceMarker, options: .backwards),
           match.lowerBound == text.startIndex || text[..<match.lowerBound].hasSuffix("\n\n"),
           let files = try? JSONDecoder().decode([PromptFile].self, from: Data(text[match.upperBound...].utf8)),
           (1...PromptAttachment.maximumCount).contains(files.count),
           files.allSatisfy({ $0.path.hasPrefix("/") && !$0.path.utf8.contains(0) }) {
            return (String(text[..<match.lowerBound].dropLast(2)), files.map(\.name))
        }
        guard let match = text.range(of: marker, options: .backwards),
              match.lowerBound == text.startIndex || text[..<match.lowerBound].hasSuffix("\n\n"),
              let paths = try? JSONDecoder().decode([String].self, from: Data(text[match.upperBound...].utf8)),
              (1...PromptAttachment.maximumCount).contains(paths.count),
              paths.allSatisfy({ $0.hasPrefix("/") && !$0.utf8.contains(0) }) else { return (text, []) }
        return (String(text[..<match.lowerBound].dropLast(2)), paths.map { ($0 as NSString).lastPathComponent })
    }
}

extension Array where Element == PromptAttachment {
    var images: [PromptImage] {
        compactMap {
            guard case .image(let value) = $0 else { return nil }
            return value
        }
    }

    var files: [PromptFile] {
        compactMap {
            guard case .file(let value) = $0 else { return nil }
            return value
        }
    }

    func relocatingFiles(from source: URL, to target: URL) -> [PromptAttachment] {
        map { item in
            guard case .file(let file) = item else { return item }
            return .file(PromptFile(path: ProjectMutation.remap(file.path, from: source, to: target), selection: file.selection))
        }
    }

    func issue(remote: Bool) -> String? {
        let documents = files
        if remote && !documents.isEmpty { return "SSH 项目无法读取本机文件" }
        for file in documents {
            if let selection = file.selection, (try? FileSelection.stamp(for: file.url)) != selection.stamp {
                return "“\(file.name)”已变化，请重新选取"
            }
        }
        if let file = documents.first(where: { !$0.isReadable }) { return "无法读取“\(file.name)”" }
        return nil
    }

    func command(_ text: String) throws -> [String: Any] {
        var request: [String: Any] = ["type": "prompt", "message": try FilePrompt.message(text, files: files)]
        let inline = images
        if !inline.isEmpty {
            request["images"] = inline.map { ["type": "image", "data": $0.base64, "mimeType": $0.mimeType] }
        }
        return request
    }
}
