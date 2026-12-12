import Foundation

struct ExplorationMember: Decodable {
    let label: String
    let state: String
    let childId: String?
    let finding: String?
    let evidence: [String]?
    let uncertainty: String?
    let next: String?
    let elapsedMs: Int?

    var details: [String] {
        var rows: [String] = []
        if let finding, !finding.isEmpty { rows.append(finding) }
        for source in evidence ?? [] where !source.isEmpty { rows.append("依据 · " + source) }
        if let uncertainty, !uncertainty.isEmpty { rows.append("待核对 · " + uncertainty) }
        if let next, !next.isEmpty { rows.append("下一步 · " + next) }
        return rows
    }

    var summary: String {
        let names = ["queued": "等待", "running": "进行中", "completed": "已完成", "error": "未完成", "aborted": "已停止"]
        let time = elapsedMs.map { "  ·  " + String(max(1, $0 / 1000)) + " 秒" } ?? ""
        return String(label.prefix(45)) + "  ·  " + (names[state] ?? "待核对") + time
    }
}

struct OpenTask: Decodable {
    let id: String
    let title: String
    let step: String
}

struct LogSubscription: Decodable {
    let id: String
    let title: String
}

struct ActionReceipt: Decodable {
    let kind: String
    let id: String
}

/// One snapshot per conversation. A dispatch with no final acknowledgement is never auto-replayed.
struct TaskInbox: Codable {
    let version: Int
    let queued: [QueuedPrompt]
    let dispatched: [QueuedPrompt]

    static func read(_ url: URL) throws -> TaskInbox? {
        guard FileManager.default.fileExists(atPath: url.path) else { return nil }
        let data = try Data(contentsOf: url)
        let value = try JSONDecoder().decode(Self.self, from: data)
        let ids = (value.queued + value.dispatched).map(\.id)
        guard value.version == 1, ids.allSatisfy({ $0 >= 0 && $0 < Int.max }),
              Set(ids).count == ids.count else { throw CocoaError(.fileReadCorruptFile) }
        return value
    }

    func save(_ url: URL) throws {
        if queued.isEmpty && dispatched.isEmpty {
            if FileManager.default.fileExists(atPath: url.path) { try FileManager.default.removeItem(at: url) }
            return
        }
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true,
                                                attributes: [.posixPermissions: 0o700])
        try JSONEncoder().encode(self).write(to: url, options: .atomic)
        try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: url.path)
    }
}
