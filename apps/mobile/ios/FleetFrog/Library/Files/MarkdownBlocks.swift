import Foundation

enum MarkdownBlocks {
    static func read(_ text: String) -> [Conversation.Block] {
        let options = AttributedString.MarkdownParsingOptions(
            interpretedSyntax: .full, failurePolicy: .returnPartiallyParsedIfPossible)
        guard let parsed = try? AttributedString(markdown: text, options: options) else {
            return [Conversation.Block(kind: "paragraph", marker: nil, depth: nil, spans: [span(text)], rows: nil)]
        }
        var blocks: [Draft] = []
        for run in parsed.runs {
            let place = run.presentationIntent?.components ?? []
            let text = String(parsed[run.range].characters)
            if let table = place.first(where: { if case .table = $0.kind { true } else { false } }) {
                if blocks.last?.id != table.identity { blocks.append(Draft(id: table.identity, kind: "table")) }
                blocks[blocks.count - 1].addCell(text, place: place)
                continue
            }
            let id = place.first?.identity ?? 0
            if blocks.last?.id != id { blocks.append(Draft(id: id, place: place, after: blocks)) }
            blocks[blocks.count - 1].spans.append(contentsOf: spans(text, run: run))
        }
        return blocks.map(\.block)
    }

    private static func span(_ text: String, style: String? = nil, href: String? = nil) -> Conversation.Block.Span {
        Conversation.Block.Span(text: text, style: style, href: href)
    }

    private static func spans(_ text: String, run: AttributedString.Runs.Run) -> [Conversation.Block.Span] {
        let inline = run.inlinePresentationIntent ?? []
        if inline.contains(.softBreak) { return [span(" ")] }
        if inline.contains(.lineBreak) { return [span("\n")] }
        let style: String? = inline.contains(.code) ? "code"
            : inline.contains(.stronglyEmphasized) ? "strong"
            : inline.contains(.emphasized) ? "emphasis"
            : inline.contains(.strikethrough) ? "strikethrough" : nil
        if let image = run.imageURL { return [span(text, style: "image", href: image.relativeString)] }
        return [span(text, style: style, href: run.link?.absoluteString)]
    }

    private struct Draft {
        let id: Int
        var kind = "paragraph"
        var marker: String?
        var depth: Int?
        var level: Int?
        var spans: [Conversation.Block.Span] = []
        private var item: Int?
        private var columns = 0
        private var rows: [(id: Int, cells: [String])] = []

        init(id: Int, kind: String) {
            self.id = id
            self.kind = kind
        }

        init(id: Int, place: [PresentationIntent.IntentType], after earlier: [Draft]) {
            self.id = id
            var ordered: Bool?
            var number = 0
            for part in place {
                switch part.kind {
                case .header(let size):
                    kind = "heading"
                    level = size
                case .codeBlock: kind = "code"
                case .thematicBreak: kind = "rule"
                case .blockQuote: if kind == "paragraph" { kind = "quote" }
                case .listItem(let ordinal):
                    if item == nil {
                        item = part.identity
                        number = ordinal
                    }
                case .orderedList:
                    ordered = ordered ?? true
                    depth = (depth ?? 0) + 1
                case .unorderedList:
                    ordered = ordered ?? false
                    depth = (depth ?? 0) + 1
                default: break
                }
            }
            if let item, !earlier.contains(where: { $0.item == item }) {
                marker = ordered == true ? "\(number)." : "•"
            }
        }

        mutating func addCell(_ text: String, place: [PresentationIntent.IntentType]) {
            var row = 0, column = 0
            for part in place {
                switch part.kind {
                case .table(let all): columns = all.count
                case .tableRow, .tableHeaderRow: row = part.identity
                case .tableCell(let index): column = index
                default: break
                }
            }
            if rows.last?.id != row { rows.append((row, Array(repeating: "", count: columns))) }
            if rows[rows.count - 1].cells.indices.contains(column) { rows[rows.count - 1].cells[column] += text }
        }

        var block: Conversation.Block {
            var marker = marker, spans = spans
            if let first = spans.first {
                for (box, shown) in [("[ ] ", "☐"), ("[x] ", "☑"), ("[X] ", "☑")] where marker != nil && first.text.hasPrefix(box) {
                    marker = shown
                    spans[0] = MarkdownBlocks.span(String(first.text.dropFirst(box.count)), style: first.style, href: first.href)
                }
                if kind == "quote", let alert = first.text.wholeMatch(of: /\[!([A-Z]+)\]\s*/) {
                    spans[0] = MarkdownBlocks.span(alert.1.capitalized, style: "strong")
                }
            }
            return Conversation.Block(kind: kind, marker: marker, depth: depth, spans: spans,
                                      rows: kind == "table" ? rows.map(\.cells) : nil, level: level)
        }
    }
}

func linkedFile(_ link: String, from document: String, in files: [LibraryFile]) -> LibraryFile? {
    let path = link.prefix { $0 != "?" && $0 != "#" }
    guard !path.isEmpty, !path.hasPrefix("/"), !link.contains(":"), let decoded = String(path).removingPercentEncoding else { return nil }
    var place = document.split(separator: "/").dropLast().map(String.init)
    for name in decoded.split(separator: "/") where name != "." {
        if name != ".." {
            place.append(String(name))
        } else if place.popLast() == nil {
            return nil
        }
    }
    let target = place.joined(separator: "/")
    return files.first { $0.path == target && !$0.missing && !$0.deleted }
}
