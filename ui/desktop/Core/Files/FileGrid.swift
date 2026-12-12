import AppKit

/// The local Office environment supplies openpyxl. A failed import leaves Quick Look available.
final class FileGrid: NSView, NSTableViewDataSource, NSTableViewDelegate {
    struct Sheet: Decodable {
        let sheets: [String]
        let rows: [[String]]
        let truncated: Bool
    }

    private let table = NSTableView()
    private let scroll = NSScrollView()
    private let sheets = NSPopUpButton()
    private let address = NSTextField()
    private let notice = NSTextField(labelWithString: "")
    private let url: URL
    private var sheet: Sheet?
    private var reader: Process?
    private(set) var stamp: String?

    static var interpreter: URL? {
        guard !PiPaths.isBundled, let cli = PiPaths.cliPath else { return nil }
        let runtime = PiPaths.nodeURL(for: cli).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        let python = runtime.appendingPathComponent("office/.venv/bin/python3")
        return FileManager.default.isExecutableFile(atPath: python.path) ? python : nil
    }

    init(url: URL) {
        self.url = url
        super.init(frame: .zero)
        table.dataSource = self
        table.delegate = self
        table.rowHeight = 23
        table.allowsMultipleSelection = true
        table.columnAutoresizingStyle = .noColumnAutoresizing
        table.backgroundColor = .clear
        table.gridStyleMask = [.solidVerticalGridLineMask, .solidHorizontalGridLineMask]
        table.gridColor = .separatorColor
        scroll.drawsBackground = false
        scroll.hasVerticalScroller = true
        scroll.hasHorizontalScroller = true
        scroll.documentView = table
        sheets.controlSize = .small
        sheets.target = self
        sheets.action = #selector(load)
        address.font = .monospacedSystemFont(ofSize: 11, weight: .regular)
        address.placeholderString = "A1:C12"
        address.toolTip = "引用范围"
        address.setAccessibilityLabel("引用单元格范围")
        notice.font = .systemFont(ofSize: 11)
        notice.textColor = .secondaryLabelColor
        notice.lineBreakMode = .byTruncatingTail
        [scroll, sheets, address, notice].forEach(addSubview)
        load()
    }
    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    override func layout() {
        super.layout()
        let top = max(0,bounds.height - 27)
        sheets.frame = NSRect(x: 4,y: top,width: max(0,bounds.width - 104),height: 24)
        address.frame = NSRect(x: bounds.width - 96,y: top + 2,width: 90,height: 20)
        let foot: CGFloat = notice.stringValue.isEmpty ? 0 : 20
        scroll.frame = NSRect(x: 0,y: foot,width: bounds.width,height: max(0,top - foot))
        notice.frame = NSRect(x: 6,y: 2,width: max(0,bounds.width - 12),height: foot)
    }

    override func viewWillMove(toSuperview newSuperview: NSView?) {
        if newSuperview == nil { cancel() }
        super.viewWillMove(toSuperview: newSuperview)
    }

    private func cancel() {
        if let reader, reader.isRunning { reader.terminate() }
        reader = nil
    }

    @objc private func load() {
        cancel()
        sheet = nil
        stamp = nil
        table.reloadData()
        address.stringValue = ""
        let index = max(0,sheets.indexOfSelectedItem)
        guard let script = Bundle.main.url(forResource: "file-grid", withExtension: "py"),
              let version = try? FileSelection.stamp(for: url) else { unavailable(); return }
        let task = Process()
        task.executableURL = Self.interpreter ?? URL(fileURLWithPath: "/usr/bin/python3")
        task.arguments = ["-I","-B",script.path,url.path,String(index)]
        let pipe = Pipe()
        task.standardOutput = pipe
        task.standardError = FileHandle.nullDevice
        task.standardInput = FileHandle.nullDevice
        do { try task.run() } catch { unavailable(); return }
        reader = task
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            let data = pipe.fileHandleForReading.readDataToEndOfFile()
            task.waitUntilExit()
            let result = try? JSONDecoder().decode(Sheet.self, from: data)
            DispatchQueue.main.async {
                guard let self, self.reader === task else { return }
                self.reader = nil
                guard task.terminationStatus == 0, let result, result.sheets.indices.contains(index),
                      version == (try? FileSelection.stamp(for: self.url)) else { self.unavailable(); return }
                self.stamp = version
                self.display(result, index: index)
            }
        }
    }

    private func unavailable() {
        notice.stringValue = "无法读取表格，请在「更多」中打开原文件"
        needsLayout = true
    }

    private func display(_ result: Sheet, index: Int) {
        sheet = result
        sheets.removeAllItems()
        sheets.addItems(withTitles: result.sheets)
        sheets.selectItem(at: index)
        notice.stringValue = result.truncated ? "仅预览部分内容" : ""
        for column in table.tableColumns { table.removeTableColumn(column) }
        let width = result.rows.map(\.count).max() ?? 0
        for index in 0...width {
            let column = NSTableColumn(identifier: NSUserInterfaceItemIdentifier(String(index)))
            column.title = Self.column(index)
            column.width = index == 0 ? 38 : 112
            table.addTableColumn(column)
        }
        table.allowsColumnReordering = false
        table.reloadData()
        needsLayout = true
    }

    static func column(_ index: Int) -> String {
        guard index > 0 else { return "" }
        return column((index - 1) / 26) + String(UnicodeScalar(65 + (index - 1) % 26)!)
    }

    func numberOfRows(in tableView: NSTableView) -> Int { sheet?.rows.count ?? 0 }

    func tableView(_ tableView: NSTableView, objectValueFor tableColumn: NSTableColumn?, row: Int) -> Any? {
        guard let sheet, let column = Int(tableColumn?.identifier.rawValue ?? "") else { return nil }
        if column == 0 { return String(row + 1) }
        let cells = sheet.rows[row]
        return cells.indices.contains(column - 1) ? cells[column - 1] : ""
    }

    func reference() -> FileSelection? {
        guard let sheet, let stamp, let title = sheets.titleOfSelectedItem else { return nil }
        let value = address.stringValue.trimmingCharacters(in: .whitespaces).uppercased()
        var range = value
        if range.isEmpty {
            let first = table.selectedRowIndexes.first ?? 0
            let last = table.selectedRowIndexes.last ?? min(11, sheet.rows.count - 1)
            let lastColumn = Self.column(max(1, table.numberOfColumns - 1))
            range = "A\(first + 1):\(lastColumn)\(last + 1)"
        }
        guard let excerpt = Self.cells(sheet.rows, range: range) else { return nil }
        return FileSelection(location: title + "!" + range, text: excerpt, stamp: stamp)
    }

    static func cells(_ rows: [[String]], range: String) -> String? {
        func cell(_ token: Substring) -> (Int,Int)? {
            let name = token.prefix { $0.isASCII && $0.isUppercase }
            guard (1...2).contains(name.count), let row = Int(token.dropFirst(name.count)), row > 0, row <= rows.count else { return nil }
            let col = name.utf8.reduce(0) { $0 * 26 + Int($1) - 64 }
            guard col <= (rows.map(\.count).max() ?? 0) else { return nil }
            return (row - 1, col - 1)
        }
        let parts = range.split(separator: ":", omittingEmptySubsequences: false)
        guard (1...2).contains(parts.count), let lo = cell(parts[0]), let hi = cell(parts[parts.count - 1]),
              lo.0 <= hi.0, lo.1 <= hi.1 else { return nil }
        var indices = Array(lo.0...hi.0)
        if lo.0 > 0 { indices.insert(0, at: 0) }
        return indices.map { row in
            let data = rows[row]
            let cells = (lo.1...hi.1).map { data.indices.contains($0) ? data[$0] : "" }
            return String(row + 1) + "\t" + cells.joined(separator: "\t")
        }.joined(separator: "\n")
    }
}
