import SwiftUI
import WidgetKit

struct InlineLimit: View {
    let row: LimitsBoard.Row
    let freshness: LimitsBoard.Freshness?

    var body: some View {
        let age: String? = if case .old(let age) = freshness { age } else { nil }
        let left = age == nil && row.limit == nil && row.reading.left != nil
        let figure = "\(row.name) \(row.percentage)" + (left ? " left" : "")
        Text([figure, age, row.limit].compactMap { $0 }.joined(separator: ", ")).privacySensitive()
    }
}

struct CircularLimit: View {
    let row: LimitsBoard.Row

    var body: some View {
        Gauge(value: row.reading.left ?? 0, in: 0...100) {
            Text(row.name)
        } currentValueLabel: {
            VStack(spacing: -1) {
                if Brand.of(tool: row.tool) == nil || row.needsName {
                    Text(row.name).font(.system(size: 9, weight: .semibold)).minimumScaleFactor(0.6)
                } else {
                    HStack(alignment: .firstTextBaseline, spacing: 1) {
                        AgentMark(tool: row.tool, size: 19)
                        if let account = row.account { Text(account).font(.system(size: 11, weight: .bold)) }
                    }
                }
                Text(row.percentage).font(.system(size: 13, weight: .semibold)).monospacedDigit()
            }.minimumScaleFactor(0.7).lineLimit(1)
        }
        .gaugeStyle(.accessoryCircularCapacity)
        .opacity(row.reading.muted ? 0.5 : 1)
        .privacySensitive()
        .spoken(row)
    }
}

struct RectangularLimits: View {
    let board: LimitsBoard

    var body: some View {
        ViewThatFits(in: .horizontal) {
            rows(shrinks: false)
            rows(shrinks: true)
        }
        .lineLimit(1)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    private func rows(shrinks: Bool) -> some View {
        let old = if case .old = board.freshness { true } else { false }
        let named = board.main.count + board.main.count { $0.limit != nil } + (old ? 1 : 0) <= 4
        return Grid(alignment: .leading, horizontalSpacing: 6, verticalSpacing: 3) {
            ForEach(board.main) { row in
                GridRow {
                    AgentMark(tool: row.tool, size: 14)
                    Text(row.name).minimumScaleFactor(0.6).fixedSize(horizontal: !shrinks, vertical: true)
                        .frame(maxWidth: .infinity, alignment: .leading).spoken(row)
                    Text(row.percentage).fontWeight(.semibold).monospacedDigit().fixedSize().gridColumnAlignment(.trailing)
                        .privacySensitive().accessibilityHidden(true)
                    Text(row.resetsIn).font(.caption2).foregroundStyle(.secondary).fixedSize().gridColumnAlignment(.trailing)
                        .accessibilityHidden(true)
                }.font(.footnote.weight(.medium))
                if named, let limit = row.limit {
                    Text(limit).foregroundStyle(.secondary).padding(.leading, 20).padding(.top, -3).accessibilityHidden(true)
                }
            }
            if old { FreshnessText(freshness: board.freshness).foregroundStyle(.secondary) }
        }
        .font(.caption2).minimumScaleFactor(0.7)
    }
}
