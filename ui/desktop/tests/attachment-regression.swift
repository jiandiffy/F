import AppKit

extension GlassComposer {
    func checkFileAttachments(_ image: PromptImage) throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: false)
        defer { try? FileManager.default.removeItem(at: dir) }
        let file = dir.appendingPathComponent("设计 #1 \"x\".md")
        let other = dir.appendingPathComponent("试验 数据.csv")
        try Data("local fixture".utf8).write(to: file)
        try Data("col\n1".utf8).write(to: other)
        let memberData = Data(#"{"label":"A","state":"completed","finding":"a","evidence":["source.txt:1"],"elapsedMs":2300}"#.utf8)
        let member = try JSONDecoder().decode(ExplorationMember.self, from: memberData)
        expect(member.details.contains("依据 · source.txt:1") && member.summary.hasSuffix("2 秒"), "completed exploration exposes evidence and measured time")
        let reference = dir.appendingPathComponent("source.txt")
        try Data("选中文本".utf8).write(to: reference)
        let selected = FileSelection(location: "L1", text: "选中文本", stamp: try FileSelection.stamp(for: reference))
        let document = PromptFile(path: reference.path, selection: selected)
        let excerpt: [PromptAttachment] = [.file(document)]
        let message = try FilePrompt.message("说明", files: [document])
        expect(FilePrompt.parse(message).names == ["source.txt · L1"] && FilePrompt.parse(message).text == "说明", "file selection in history")
        expect(excerpt.issue(remote: false) == nil, "selection stamp on initial dispatch")
        try Data("replacement".utf8).write(to: reference, options: .atomic)
        expect(excerpt.issue(remote: false) != nil, "outdated selection must not be dispatched")
        let inbox = dir.appendingPathComponent("queue/inbox.json")
        let snapshot = TaskInbox(version: 1, queued: [QueuedPrompt(id: 5, text: "later", attachments: excerpt)],
                                 dispatched: [QueuedPrompt(id: 4, text: "uncertain")])
        try snapshot.save(inbox)
        let inboxCopy = try TaskInbox.read(inbox)
        expect(inboxCopy?.queued.first?.attachments == excerpt && inboxCopy?.dispatched.first?.id == 4, "sent items remain separate after restart")
        try TaskInbox(version: 1, queued: [], dispatched: []).save(inbox)
        expect(!FileManager.default.fileExists(atPath: inbox.path), "settled queue removes its snapshot")
        let local = URL(string: "f-project://open/.%2Fsource.txt#L1")!
        expect(ConversationView.projectReference(local, root: dir)?.path == reference.resolvingSymlinksInPath().path, "open a user-clicked local reference")
        let link = dir.appendingPathComponent("escape.txt")
        try FileManager.default.createSymbolicLink(at: link, withDestinationURL: URL(fileURLWithPath: "/etc/hosts"))
        let outside = URL(string: "f-project://open/.%2Fescape.txt")!
        expect(ConversationView.projectReference(outside, root: dir) == nil, "symlinks cannot leave the project")
        let board = NSPasteboard.withUniqueName()
        defer { board.releaseGlobally() }
        board.setString("plain", forType: .string)
        board.setData(Data(base64Encoded: image.base64)!, forType: .png)
        expect(!attachmentStrip.receive(board, drop: false), "plain text paste stays native")
        board.clearContents()
        board.writeObjects([file as NSURL, other as NSURL])
        expect(attachmentStrip.receive(board, drop: false), "Finder multi-file paste")
        expect(attachments.map(\.name) == [file.lastPathComponent, other.lastPathComponent], "file order and names")
        restoreAttachments([.image(image)])
        draftText = "阅读"
        for width: CGFloat in [220, 640] {
            frame.size = NSSize(width: width, height: height(forWidth: width))
            appearance = NSAppearance(named: width == 220 ? .darkAqua : .aqua)
            layoutSubtreeIfNeeded()
            expect(attachmentStrip.frame.minY >= scrollView.frame.maxY && scrollView.frame.height > 30, "previews above visible editor")
            expect(attachmentButton.frame.maxX <= optionsBar.frame.minX, "paperclip clear of model switcher")
            if width == 220 {
                expect(attachmentStrip.documentView!.frame.width > attachmentStrip.contentSize.width, "narrow composer scrolls horizontally")
            }
        }
        let remove = attachmentStrip.documentView!.subviews.flatMap(\.subviews).compactMap { $0 as? NSButton }.first
        remove?.performClick(nil)
        expect(attachments.map(\.name) == [other.lastPathComponent, image.name], "only chosen file removed")
        let pending = QueuedPrompt(id: 8, text: draftText, isWhiteboard: true, attachments: attachments)
        let restored = try JSONDecoder().decode(QueuedPrompt.self, from: JSONEncoder().encode(pending))
        expect(pending == restored, "mixed queue survives interruption")
        let command = try restored.attachments.command(ConversationView.whiteboardPrompt(restored.text, project: dir))
        let raw = command["message"] as! String
        let parsed = FilePrompt.parse(raw)
        expect(parsed.names == [other.lastPathComponent] && PiHistory.stripWhiteboardPrompt(parsed.text) == draftText, "whiteboard payload round trip")
        expect((command["images"] as? [[String: String]])?.first?["data"] == image.base64, "inline image retained beside file")
        let fileOnly = try FilePrompt.message("", files: [PromptFile(path: file.path)])
        expect(PiHistory.makeTitle(from: fileOnly) == file.lastPathComponent, "attachment-only title hides transport metadata")
        let record: [String: Any] = ["type": "message", "message": ["role": "user", "content": fileOnly]]
        let log = dir.appendingPathComponent("session.jsonl")
        try JSONSerialization.data(withJSONObject: record).write(to: log)
        let history = PiConversation.load(from: log)
        expect(history.first?.files == [file.lastPathComponent] && history.first?.text.isEmpty == true, "attachment-only history")
        let imageID = UUID()
        let imageResult: [String: Any] = ["type": "message", "message": ["role": "toolResult", "toolName": "image_gen",
            "details": ["generatedID": imageID.uuidString], "isError": false]]
        try JSONSerialization.data(withJSONObject: imageResult).write(to: log)
        expect(PiConversation.load(from: log).first?.generatedID == imageID, "generated image reference survives reload")
        let output = dir.appendingPathComponent("generated")
        try FileManager.default.createDirectory(at: output, withIntermediateDirectories: false)
        let original = output.appendingPathComponent(imageID.uuidString.lowercased() + ".png")
        try Data(base64Encoded: image.base64)!.write(to: original)
        expect(GeneratedImage.preview(imageID, in: dir)?.hasPrefix("data:image/") == true, "generated image preview")
        try FileManager.default.removeItem(at: original)
        try FileManager.default.createSymbolicLink(at: original, withDestinationURL: file)
        expect(GeneratedImage.file(imageID, in: dir) == nil, "history never opens symlinks as generated images")
        let malformed = raw + "not a footer"
        expect(FilePrompt.parse(malformed).text == malformed, "malformed marker does not erase user text")
        var sent: [PromptAttachment] = []
        onSend = { _, items in sent = items }
        submit()
        expect(sent == pending.attachments && attachments.isEmpty && draftText.isEmpty, "mixed prompt sends and clears")
        isRemote = { true }
        attachmentStrip.add([file])
        expect(attachments.isEmpty, "local references never reach SSH sessions")
        isRemote = { false }
        expect(attachmentStrip.receive(board, drop: true), "file drop uses the same reader")
        try FileManager.default.removeItem(at: other)
        sent = []
        submit()
        expect(sent.isEmpty && attachmentCount == 2, "missing file preserves draft")
        clearAttachments()
        attachmentStrip.add([file])
        submit()
        expect(sent.map(\.name) == [file.lastPathComponent] && attachmentCount == 0, "file-only prompt")
        attachmentStrip.add(Array(repeating: file, count: PromptAttachment.maximumCount + 1))
        expect(attachmentCount == PromptAttachment.maximumCount, "bounded selection")
        let target = dir.appendingPathComponent("renamed")
        relocateFiles(from: dir, to: target)
        expect(attachments.files.allSatisfy { $0.path == target.appendingPathComponent(file.lastPathComponent).path },
               "renaming a project preserves the file references in its draft")
        expect(textView.readablePasteboardTypes.contains(.fileURL) && textView.readablePasteboardTypes.contains(.png),
               "native paste remains available for images and file URLs")
        clearAttachments()
        print("PASS: file input, narrow preview layout, removal, queue, history, SSH and missing files")
    }
}
