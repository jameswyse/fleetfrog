import SwiftUI

struct RichBlock: View {
    let block: Conversation.Block

    private var richText: AttributedString {
        var result = AttributedString()
        for item in block.spans {
            var run = AttributedString(item.text)
            switch item.style {
            case "code":
                run.inlinePresentationIntent = .code
                run.backgroundColor = Color.pond(0xe0eeee, 0x274344)
            case "strong": run.inlinePresentationIntent = .stronglyEmphasized
            case "emphasis": run.inlinePresentationIntent = .emphasized
            case "strikethrough": run.inlinePresentationIntent = .strikethrough
            default: break
            }
            if let href = item.href, let link = URL(string: href),
               ["https", "http"].contains(link.scheme), link.host != nil {
                run.link = link
            }
            result += run
        }
        return result
    }

    var body: some View {
        let inset = max(0, min(5, block.depth ?? 0))
        HStack(alignment: .firstTextBaseline, spacing: 5) {
            if inset > 0 {
                Text(block.marker ?? "").foregroundStyle(Color.reeds).frame(minWidth: 18)
            }
            switch block.kind {
            case "code":
                CodeText(bodyText: block.spans.map(\.text).joined())
            case "table":
                if let rows = block.rows {
                    ScrollView(.horizontal) {
                        Grid(alignment: .leading, horizontalSpacing: 18, verticalSpacing: 10) {
                            ForEach(rows.indices, id: \.self) { index in
                                GridRow {
                                    ForEach(rows[index].indices, id: \.self) { cell in
                                        Text(rows[index][cell]).fontWeight(index == 0 ? .semibold : .regular)
                                    }
                                }
                            }
                        }.font(.subheadline).padding(12).textSelection(.enabled)
                    }.background(Color.pond(0xe4eae7, 0x24302b), in: RoundedRectangle(cornerRadius: 12))
                }
            case "heading":
                let font: Font = block.level == 1 ? .title.bold() : block.level == 2 ? .title2.bold() : .headline
                Text(richText).font(font).accessibilityAddTraits(.isHeader).textSelection(.enabled)
            case "quote":
                Text(richText).foregroundStyle(.secondary).padding(.leading, 12).textSelection(.enabled)
                    .overlay(alignment: .leading) { Capsule().fill(Color.reeds).frame(width: 3) }
            case "rule":
                VStack { Divider() }
            default:
                Text(richText).lineSpacing(4).textSelection(.enabled)
            }
        }.padding(.leading, CGFloat(max(0, inset - 1)) * 16)
    }
}
