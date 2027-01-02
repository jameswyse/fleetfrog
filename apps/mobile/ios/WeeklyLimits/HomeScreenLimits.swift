import SwiftUI
import WidgetKit

struct FreshnessText: View {
    let freshness: LimitsBoard.Freshness?

    var body: some View {
        switch freshness {
        case .current(let date):
            Text(date, format: .dateTime.hour().minute())
                .accessibilityLabel("Updated " + date.formatted(date: .omitted, time: .shortened))
        case .old(let age): Text("Updated " + age)
        case nil: EmptyView()
        }
    }
}

extension LimitsBoard.Row {
    var fill: Color { reading.muted ? .secondary : .brand(tool) }
    var figure: Color { reading.muted ? .secondary : reading.tone.color ?? .ink }
}

private struct SpokenLimit: ViewModifier {
    let row: LimitsBoard.Row
    @Environment(\.redactionReasons) private var redaction

    func body(content: Content) -> some View {
        content.accessibilityElement(children: .ignore)
            .accessibilityLabel(redaction.contains(.privacy) ? row.name : row.spoken)
    }
}

extension View {
    func spoken(_ row: LimitsBoard.Row) -> some View { modifier(SpokenLimit(row: row)) }
}

struct NoLimits: View {
    let signedOut: Bool
    @Environment(\.widgetFamily) private var family

    var body: some View {
        let words = signedOut ? "Open FleetFrog to see your limits" : "No limits for these providers"
        switch family {
        case .accessoryInline: Text(signedOut ? "Open FleetFrog" : "Choose providers")
        case .accessoryCircular: Text("–").font(.title2).accessibilityLabel(words)
        default: Text(words).font(.footnote).foregroundStyle(.secondary)
        }
    }
}

struct SmallLimit: View {
    let row: LimitsBoard.Row

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 6) {
                AgentMark(tool: row.tool, size: 17)
                Text(row.name).font(.subheadline.weight(.semibold))
            }
            if let limit = row.limit { Text(limit).font(.caption).foregroundStyle(.secondary).padding(.top, 2) }
            Spacer(minLength: 4)
            HStack(alignment: .firstTextBaseline, spacing: 4) {
                Text(row.percentage).font(.largeTitle.weight(.bold).monospacedDigit()).foregroundStyle(row.figure)
                if row.reading.left != nil { Text("left").font(.subheadline).foregroundStyle(.secondary) }
            }.privacySensitive()
            LimitBar(left: row.reading.left.map { $0 / 100 }, timeLeft: row.reading.timeLeft, color: row.fill, height: 6)
                .widgetAccentable().privacySensitive().padding(.vertical, 7)
            Text(row.problem ?? row.reading.note.flatMap { row.reading.left == nil ? $0 : nil }
                 ?? (row.resetsIn == "–" ? " " : "Resets in " + row.resetsIn))
                .font(.caption).foregroundStyle(.secondary)
        }
        .lineLimit(1).minimumScaleFactor(0.7)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
        .dynamicTypeSize(...DynamicTypeSize.xLarge)
        .spoken(row)
    }
}

struct LimitsTable: View {
    let board: LimitsBoard
    let otherLines: Int

    var body: some View {
        let others = board.others(fittingLines: otherLines)
        LimitsColumn(title: nil, freshness: board.freshness, rows: board.main, groups: others,
                     columns: LimitColumns(main: board.main, others: others.flatMap(\.rows)))
    }
}

struct WideLimits: View {
    let board: LimitsBoard
    let otherLines: Int

    var body: some View {
        let others = board.others(fittingLines: otherLines)
        let columns = LimitColumns(main: board.main, others: others.flatMap(\.rows))
        HStack(alignment: .top, spacing: 32) {
            LimitsColumn(title: nil, freshness: others.isEmpty ? board.freshness : nil, rows: board.main, groups: [], columns: columns)
            if let first = others.first {
                LimitsColumn(title: first.id, freshness: board.freshness, rows: first.rows,
                             groups: Array(others.dropFirst()), columns: columns)
            }
        }
    }
}

private struct LimitsColumn: View {
    let title: String?
    let freshness: LimitsBoard.Freshness?
    let rows: [LimitsBoard.Row]
    let groups: [LimitsBoard.Group]
    let columns: LimitColumns

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(alignment: .firstTextBaseline) {
                ZStack(alignment: Alignment(horizontal: .leading, vertical: .firstTextBaseline)) {
                    Text("Limits").font(.subheadline.weight(.semibold)).opacity(title == nil ? 1 : 0)
                        .accessibilityHidden(title != nil)
                    if let title { GroupTitle(title: title) }
                }
                Spacer()
                FreshnessText(freshness: freshness).font(.caption).foregroundStyle(.secondary)
            }
            LimitHeadings(columns: columns)
            LimitRows(rows: rows, columns: columns, named: title == nil)
            ForEach(groups) { group in
                GroupTitle(title: group.id).padding(.top, 10)
                LimitRows(rows: group.rows, columns: columns)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .dynamicTypeSize(...DynamicTypeSize.xLarge)
    }
}

private struct GroupTitle: View {
    let title: String

    var body: some View {
        Text(title).font(.caption.weight(.semibold)).foregroundStyle(.secondary)
    }
}

private struct LimitColumns {
    let names: [String]
    let limits: [String]
    let percentages: [String]
    let resets: [String]

    init(main: [LimitsBoard.Row], others: [LimitsBoard.Row]) {
        let rows = main + others
        names = Set(rows.map(\.name)).sorted()
        limits = Set(main.compactMap(\.limit)).sorted()
        percentages = Set(rows.map(\.percentage)).sorted()
        resets = Set(rows.map(\.resetsIn)).sorted()
    }
}

private struct ColumnCell: View {
    let heading: String?
    let values: [String]
    let shown: String?
    let font: Font
    var alignment: Alignment = .trailing
    var widths: [String] = []

    var body: some View {
        ZStack(alignment: alignment) {
            if let heading { Text(heading).font(.caption2).opacity(shown == nil ? 1 : 0) }
            ForEach(values, id: \.self) { Text($0).font(font).opacity($0 == shown ? 1 : 0) }
            ForEach(widths, id: \.self) { Text($0).font(.caption2).frame(height: 0).hidden() }
        }
        .monospacedDigit().fixedSize()
    }
}

private struct LimitHeadings: View {
    let columns: LimitColumns

    var body: some View {
        HStack(spacing: 9) {
            Spacer()
            ColumnCell(heading: "Left", values: columns.percentages, shown: nil, font: .footnote.weight(.semibold))
            ColumnCell(heading: "Resets in", values: columns.resets, shown: nil, font: .caption)
        }
        .foregroundStyle(.secondary).accessibilityHidden(true)
    }
}

private struct LimitRows: View {
    let rows: [LimitsBoard.Row]
    let columns: LimitColumns
    var named = false

    var body: some View {
        ForEach(rows) { row in
            let limit = named ? row.limit : nil
            HStack(spacing: 9) {
                AgentMark(tool: row.tool, size: 15).frame(width: 15)
                VStack(alignment: .leading, spacing: 0) {
                    ColumnCell(heading: nil, values: columns.names, shown: row.name, font: .footnote.weight(.semibold),
                               alignment: .leading, widths: columns.limits)
                        .foregroundStyle(row.reading.muted ? .secondary : Color.ink)
                    if let limit { Text(limit).font(.caption2).foregroundStyle(.secondary).fixedSize() }
                }
                LimitBar(left: row.reading.left.map { $0 / 100 }, timeLeft: row.reading.timeLeft, color: row.fill, height: 6)
                    .widgetAccentable().privacySensitive()
                ColumnCell(heading: "Left", values: columns.percentages, shown: row.percentage, font: .footnote.weight(.semibold))
                    .foregroundStyle(row.figure).privacySensitive()
                ColumnCell(heading: "Resets in", values: columns.resets, shown: row.resetsIn, font: .caption)
                    .foregroundStyle(.secondary)
            }
            .frame(minHeight: limit == nil ? 20 : 30, maxHeight: limit == nil ? 30 : 36)
            .spoken(row)
        }
    }
}
