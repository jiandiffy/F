import AppKit
import AVKit
import PDFKit
import QuickLookUI
import UniformTypeIdentifiers
import WebKit

// MARK: - pi 会话记录

struct PiChat {
    let id: String
    let title: String
    let date: Date
    let path: URL
    let cwd: String?
}

enum PiHistory {
    /// 可能的 pi agent 目录，按优先级排列
    static func agentDirectory() -> URL? {
        let fm = FileManager.default
        var candidates: [String] = []

        if !PiPaths.isBundled, let configured = Bundle.main.object(forInfoDictionaryKey: "PiAgentDir") as? String,
           !configured.isEmpty {
            candidates.append(configured)
        }
        if let override = UserDefaults.standard.string(forKey: "PiAgentDir"), !override.isEmpty {
            candidates.append(override)
        }
        if let env = ProcessInfo.processInfo.environment["PI_CODING_AGENT_DIR"], !env.isEmpty {
            candidates.append(env)
        }

        let home = fm.homeDirectoryForCurrentUser.path
        candidates += [
            PiPaths.defaultAgentDirectory.path,
            "\(home)/Library/Application Support/F/agent",
            "\(home)/.pi/agent",
        ]

        for candidate in candidates {
            let expanded = (candidate as NSString).expandingTildeInPath
            let sessions = URL(fileURLWithPath: expanded, isDirectory: true)
                .appendingPathComponent("sessions", isDirectory: true)
            var isDir: ObjCBool = false
            if fm.fileExists(atPath: sessions.path, isDirectory: &isDir), isDir.boolValue {
                return sessions
            }
        }
        return nil
    }

    /// Resolve old source paths after moving session data out of the runtime.
    static func canonicalSessionPath(_ path: String, sessionsRoot: URL? = nil) -> String {
        let fm = FileManager.default
        let existing = URL(fileURLWithPath: path).resolvingSymlinksInPath().standardizedFileURL
        if fm.fileExists(atPath: existing.path) { return existing.path }
        guard let sessions = (sessionsRoot ?? agentDirectory())?.standardizedFileURL else { return path }
        for marker in ["/pi/agent/sessions/", "/runtime/agent/agent/sessions/", "/runtime/agent/state/sessions/"] {
            guard let range = path.range(of: marker) else { continue }
            let candidate = sessions.appendingPathComponent(String(path[range.upperBound...])).standardizedFileURL
            if candidate.path.hasPrefix(sessions.path + "/") { return candidate.resolvingSymlinksInPath().standardizedFileURL.path }
        }
        return path
    }

    static func load() -> [PiChat] {
        guard let root = agentDirectory(),
              let enumerator = FileManager.default.enumerator(
                at: root,
                includingPropertiesForKeys: [.contentModificationDateKey],
                options: [.skipsHiddenFiles, .skipsPackageDescendants]
              )
        else { return [] }

        var chats: [PiChat] = []
        for case let url as URL in enumerator where url.pathExtension == "jsonl" {
            let date = (try? url.resourceValues(forKeys: [.contentModificationDateKey]))?
                .contentModificationDate ?? Date.distantPast
            guard let header = readHeader(url) else { continue }
            chats.append(PiChat(id: header.id, title: header.title, date: date, path: url, cwd: header.cwd))
        }
        return chats.sorted { $0.date > $1.date }
    }

    /// 读取会话文件开头，取出会话 id 和第一条用户消息
    private static func readHeader(_ url: URL) -> (id: String, title: String, cwd: String?)? {
        guard let handle = try? FileHandle(forReadingFrom: url) else { return nil }
        defer { try? handle.close() }

        var id = url.deletingPathExtension().lastPathComponent
        var cwd: String?
        func title(_ line: Data) -> String? {
            guard !line.isEmpty, let raw = try? JSONSerialization.jsonObject(with: line),
                  let object = raw as? [String: Any] else { return nil }
            switch object["type"] as? String {
            case "session":
                if let sessionID = object["id"] as? String { id = sessionID }
                if let directory = object["cwd"] as? String { cwd = directory }
            case "message":
                guard let message = object["message"] as? [String: Any], message["role"] as? String == "user" else { return nil }
                let content = message["content"]
                if let text = textContent(content), !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                    return makeTitle(from: text)
                }
                if let parts = content as? [[String: Any]], parts.contains(where: { $0["type"] as? String == "image" }) {
                    return "图片"
                }
            default: break
            }
            return nil
        }

        // 大图可能占满首行。按完整 JSON 行解析，普通会话只需读取首个小块。
        var budget = PromptImage.maximumTotalBytes + 512 * 1024
        var line = Data()
        while budget > 0, let chunk = try? handle.read(upToCount: min(budget, 64 * 1024)), !chunk.isEmpty {
            budget -= chunk.count
            var start = chunk.startIndex
            while let end = chunk[start...].firstIndex(of: 10) {
                line.append(chunk[start..<end])
                if let name = title(line) { return (id, name, cwd ?? decodedProjectDirectory(url)) }
                line.removeAll(keepingCapacity: true)
                start = end + 1
            }
            line.append(chunk[start...])
        }
        guard let name = title(line) else { return nil }
        return (id, name, cwd ?? decodedProjectDirectory(url))
    }

    /// 旧会话可能没写 `cwd`，但 pi 会把工作目录编码在会话目录名里：
    /// `--Users-fanfy-Desktop-fy--` → `/Users/fanfy/Desktop/fy`。
    static func decodedProjectDirectory(_ sessionURL: URL) -> String? {
        let name = sessionURL.deletingLastPathComponent().lastPathComponent
        guard name.hasPrefix("--"), name.hasSuffix("--"), name.count > 4 else { return nil }
        let body = name.dropFirst(2).dropLast(2)
        let candidates = [
            "/" + body.replacingOccurrences(of: "-", with: "/"),
            "/" + body,
        ]
        return candidates.first { FileManager.default.fileExists(atPath: $0) }
    }

    static func textContent(_ content: Any?) -> String? {
        if let string = content as? String { return string }
        if let parts = content as? [[String: Any]] {
            var pieces: [String] = []
            for part in parts where part["type"] as? String == "text" {
                if let text = part["text"] as? String { pieces.append(text) }
            }
            return pieces.isEmpty ? nil : pieces.joined(separator: "\n")
        }
        return nil
    }

    static let whiteboardMarker = "[[F_WHITEBOARD]]"

    /// 白板指令会带一段给 Agent 的说明；界面和标题只展示用户真正说的话。
    static func stripWhiteboardPrompt(_ text: String) -> String {
        guard text.contains(whiteboardMarker) else { return text }
        if let range = text.range(of: "用户要求：") {
            return String(text[range.upperBound...]).trimmingCharacters(in: .whitespacesAndNewlines)
        }
        return text
            .replacingOccurrences(of: whiteboardMarker, with: "")
            .trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// 由用户的第一句话拟一个短标题（类似 Codex）
    static func makeTitle(from text: String) -> String {
        let prompt = FilePrompt.parse(text)
        var title = stripWhiteboardPrompt(prompt.text).replacingOccurrences(of: "\r", with: " ")
        if title.isEmpty, let name = prompt.names.first { return String(name.prefix(48)) }
        title = title.split(whereSeparator: { $0.isWhitespace }).joined(separator: " ")

        let fillers = ["请你", "请帮忙", "请帮我", "帮我", "帮忙", "麻烦", "能不能", "可以", "我想", "我要", "请"]
        var stripped = true
        while stripped {
            stripped = false
            for filler in fillers where title.hasPrefix(filler) {
                title.removeFirst(filler.count)
                title = title.trimmingCharacters(in: .whitespaces)
                stripped = true
                break
            }
        }

        if let index = title.firstIndex(where: { "。！？!?；;，,".contains($0) }) {
            let head = String(title[..<index]).trimmingCharacters(in: .whitespaces)
            if head.count >= 4 { title = head }
        }

        if title.count > 20 { title = String(title.prefix(20)) + "…" }
        return title.isEmpty ? "未命名对话" : title
    }

}

// MARK: - 自定义标题（Rename 后保存）

enum ChatTitles {
    private static let key = "ChatTitles"

    private static var map: [String: String] {
        get { UserDefaults.standard.dictionary(forKey: key) as? [String: String] ?? [:] }
        set { UserDefaults.standard.set(newValue, forKey: key) }
    }

    static func title(for id: String) -> String? { map[id] }

    static func set(_ title: String, for id: String) {
        var all = map
        all[id] = title
        map = all
    }

    static func remove(for id: String) {
        var all = map
        all.removeValue(forKey: id)
        map = all
    }
}

// MARK: - 会话内容

struct ChatMessage {
    enum Role { case user, assistant }
    let role: Role
    let text: String
    /// 用户随消息发送的图片；历史消息也能重新显示缩略图。
    var images: [PromptImage] = []
    var files: [String] = []
    var generatedID: UUID?

    var summary: String {
        var lines = files
        if generatedID != nil { lines.append("生成的图片") }
        if !images.isEmpty { lines.append("\(images.count) 张图片") }
        if !text.isEmpty { lines.append(text) }
        return lines.joined(separator: "\n")
    }
}

/// 本地原图只按当前对话内的 UUID 定位，不接受会话记录中的文件路径。
enum GeneratedImage {
    static func identifier(in result: [String: Any]) -> UUID? {
        guard let details = result["details"] as? [String: Any], let id = details["generatedID"] as? String else { return nil }
        return UUID(uuidString: id)
    }

    static func file(_ id: UUID, in directory: URL) -> URL? {
        let folder = directory.resolvingSymlinksInPath().appendingPathComponent("generated", isDirectory: true)
        let file = folder.appendingPathComponent(id.uuidString.lowercased() + ".png")
        guard let info = try? file.resourceValues(forKeys: [.isRegularFileKey, .fileSizeKey]),
              info.isRegularFile == true, let size = info.fileSize, size > 0, size <= 24 * 1024 * 1024,
              file.resolvingSymlinksInPath().standardizedFileURL == file.standardizedFileURL else { return nil }
        return file
    }

    static func preview(_ id: UUID, in directory: URL) -> String? {
        guard let url = file(id, in: directory) else { return nil }
        return PromptImage.load(url: url, dimension: 640)?.dataURL
    }
}

enum PiConversation {
    static func load(from url: URL) -> [ChatMessage] {
        guard let data = try? Data(contentsOf: url),
              let text = String(data: data, encoding: .utf8)
        else { return [] }

        let entries: [[String: Any]] = text.split(separator: "\n", omittingEmptySubsequences: true).compactMap {
            guard let data = String($0).data(using: .utf8) else { return nil }
            return (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
        }
        var messages: [ChatMessage] = []
        var reply: String?
        func finishReply() {
            if let reply { messages.append(ChatMessage(role: .assistant, text: reply)) }
            reply = nil
        }
        for object in activeBranch(entries) {
            guard object["type"] as? String == "message",
                  let message = object["message"] as? [String: Any] else { continue }
            switch message["role"] as? String {
            case "user":
                finishReply()
                let raw = PiHistory.textContent(message["content"]) ?? ""
                let images = userImages(message["content"])
                let prompt = FilePrompt.parse(raw)
                let text = PiHistory.stripWhiteboardPrompt(prompt.text)
                if !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !images.isEmpty || !prompt.names.isEmpty {
                    messages.append(ChatMessage(role: .user, text: text, images: images, files: prompt.names))
                }
            case "toolResult":
                if message["toolName"] as? String == "image_gen", message["isError"] as? Bool != true,
                   let id = GeneratedImage.identifier(in: message) {
                    messages.append(ChatMessage(role: .assistant, text: "", generatedID: id))
                }
            case "assistant":
                // A child completion can trigger another assistant message in the
                // same user turn. Show only the last completed answer, not the
                // tool-call preambles, partial/error responses or agent relays.
                reply = finalReply(message)
            default:
                break
            }
        }
        finishReply()
        return messages
    }

    /// 从会话内容里取出用户发送的图片。限制单张和总大小，
    /// 避免一条很长的会话把整段 base64 全部推进 WebView。
    static func userImages(_ content: Any?, perImageLimit: Int = 3_000_000, totalLimit: Int = 12_000_000) -> [PromptImage] {
        guard let parts = content as? [[String: Any]] else { return [] }
        var total = 0
        var images: [PromptImage] = []
        for part in parts where part["type"] as? String == "image" {
            guard let data = part["data"] as? String, let mimeType = part["mimeType"] as? String,
                  data.count <= perImageLimit, total + data.count <= totalLimit else { continue }
            total += data.count
            images.append(PromptImage(base64: data, mimeType: mimeType, name: "图片"))
        }
        return images
    }

    static func finalReply(_ message: [String: Any]) -> String? {
        guard message["role"] as? String == "assistant",
              message["customType"] == nil,
              message["stopReason"] == nil || message["stopReason"] as? String == "stop",
              !(message["content"] as? [[String: Any]] ?? []).contains(where: { $0["type"] as? String == "toolCall" }),
              let text = PiHistory.textContent(message["content"]),
              !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
        return text
    }

    /// Matches pi's persisted leaf: the last non-header entry, including metadata.
    /// Legacy linear logs have no parentId and must continue to display in file order.
    static func activeBranch(_ entries: [[String: Any]]) -> [[String: Any]] {
        let entries = entries.filter { $0["type"] as? String != "session" }
        guard entries.contains(where: { $0.keys.contains("parentId") }),
              let leaf = entries.last(where: { $0["id"] is String }) else { return entries }
        var byID: [String: [String: Any]] = [:]
        for entry in entries {
            if let id = entry["id"] as? String { byID[id] = entry }
        }
        var path: [[String: Any]] = [], visited = Set<String>()
        var current: [String: Any]? = leaf
        while let entry = current, let id = entry["id"] as? String, visited.insert(id).inserted {
            path.append(entry)
            current = (entry["parentId"] as? String).flatMap { byID[$0] }
        }
        return path.reversed()
    }
}
