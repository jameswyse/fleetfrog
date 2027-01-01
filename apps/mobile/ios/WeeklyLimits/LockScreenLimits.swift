import SwiftUI
import WidgetKit

struct InlineLimit: View {
    let row: LimitsBoard.Row
    let freshness: LimitsBoard.Freshness?

    var body: some View {
        Group {
            if case .old(let age) = freshness {
                Text("\(row.name) \(row.percentage), \(age)")
            } else {
                Text("\(row.name) \(row.percentage)" + (row.reading.left == nil ? "" : " left"))
            }
        }.privacySensitive()
    }
}

struct CircularLimit: View {
    let row: LimitsBoard.Row
    let freshness: LimitsBoard.Freshness?

    var body: some View {
        Gauge(value: row.reading.left ?? 0, in: 0...100) {
            Text(row.name)
        } currentValueLabel: {
            VStack(spacing: 0) {
                AgentMark(tool: row.tool, size: 13)
                Text(row.percentage).font(.system(size: 14, weight: .semibold)).monospacedDigit()
                if case .old(let age) = freshness { Text(age).font(.system(size: 8)) }
            }.minimumScaleFactor(0.7).lineLimit(1)
        }
        .gaugeStyle(.accessoryCircularCapacity)
        .privacySensitive()
        .accessibilityElement(children: .combine)
    }
}

struct RectangularLimits: View {
    let board: LimitsBoard

    var body: some View {
        Grid(alignment: .leading, horizontalSpacing: 6, verticalSpacing: 3) {
            ForEach(board.main) { row in
                GridRow {
                    AgentMark(tool: row.tool, size: 14)
                    Text(row.name).frame(maxWidth: .infinity, alignment: .leading)
                    Text(row.percentage).fontWeight(.semibold).monospacedDigit().gridColumnAlignment(.trailing).privacySensitive()
                        .accessibilityLabel(row.reading.left == nil ? "Waiting for a new reading" : row.percentage + " left")
                    Text(row.resetsIn).font(.caption).foregroundStyle(.secondary).gridColumnAlignment(.trailing)
                }.font(.footnote.weight(.medium))
            }
            if case .old = board.freshness {
                FreshnessText(freshness: board.freshness).font(.caption2).foregroundStyle(.secondary)
            }
        }
        .lineLimit(1).minimumScaleFactor(0.7)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}
