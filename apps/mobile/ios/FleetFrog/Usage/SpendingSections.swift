import SwiftUI

struct GroupingPicker: View {
    @Binding var grouping: UsageGrouping

    var body: some View {
        Section {
            Picker("Group by", selection: $grouping) {
                ForEach(UsageGrouping.allCases, id: \.self) { Text($0.title).tag($0) }
            }
            .pickerStyle(.segmented).listRowBackground(Color.clear).listRowInsets(EdgeInsets())
        } header: {
            Text("Group by").font(.headline).foregroundStyle(Color.ink).textCase(nil)
        }
    }
}

struct SpendingSections: View {
    let report: UsageReport
    let by: UsageGrouping
    let read: Date
    @Binding var grouping: UsageGrouping
    @Binding var measure: UsageMeasure
    @Binding var selected: String?

    var body: some View {
        let shown = report.measure(measure)
        let groups = report.largestFirst(shown)
        let colors = by.colors(largestFirst: groups.map(\.id))
        let slots = UsageSlots(report, at: read)
        let amounts = selected.map(slots.groups)
        let total = selected.map { slots.total(at: $0) } ?? report.amount

        if report.tokens == 0 {
            Section {
                ContentUnavailableView("No usage recorded in this period", systemImage: "chart.bar")
                    .listRowBackground(Color.clear)
            }
        } else {
            Section {
                SpendingChart(report: report, slots: slots, total: total, colors: colors, only: nil,
                              comparison: comparison(shown), measure: $measure, selected: $selected)
            }.listRowBackground(Color.card)
            GroupingPicker(grouping: $grouping)
            Section {
                ForEach(groups, id: \.id) { group in
                    NavigationLink(value: group) {
                        GroupRow(name: group.label ?? by.unnamed(group.id), id: group.id, by: by,
                                 color: colors[group.id] ?? .rest,
                                 amount: amounts.map { $0[group.id] ?? UsageAmount() } ?? group.amount, total: total, measure: shown)
                    }
                }
            }.listRowBackground(Color.card)
        }
        if report.uncounted > 0 {
            Text("Still counting usage for \(report.uncounted) session\(report.uncounted == 1 ? "" : "s").")
                .font(.subheadline).foregroundStyle(.secondary).listRowBackground(Color.clear)
        }
    }

    private func comparison(_ measure: UsageMeasure) -> SpendingChart.Comparison? {
        report.change(measure).map {
            SpendingChart.Comparison(change: $0, before: report.previous.amount, period: UsageFigures.previous(report.days, endingOn: UsageDays.day(read)))
        }
    }
}

private struct GroupRow: View {
    let name: String
    let id: String?
    let by: UsageGrouping
    let color: SeriesColor
    let amount: UsageAmount
    let total: UsageAmount
    let measure: UsageMeasure
    @Environment(\.dynamicTypeSize) private var textSize

    private var other: UsageMeasure { measure == .cost ? .tokens : .cost }

    var body: some View {
        let layout = textSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading)) : AnyLayout(HStackLayout(spacing: 12))
        layout {
            HStack(spacing: 12) {
                mark.frame(width: 25)
                VStack(alignment: .leading, spacing: 2) {
                    Text(name).font(.body.weight(.medium)).lineLimit(2)
                    Text(UsageFigures.text(amount, other) + (other == .tokens ? " tokens" : ""))
                        .font(.subheadline).foregroundStyle(.secondary)
                }
            }
            if !textSize.isAccessibilitySize { Spacer(minLength: 8) }
            VStack(alignment: textSize.isAccessibilitySize ? .leading : .trailing, spacing: 2) {
                Text(UsageFigures.text(amount, measure)).font(.body.weight(.semibold))
                Text(amount.share(of: total, measure).map(UsageFigures.share) ?? "–")
                    .font(.subheadline).foregroundStyle(.secondary)
            }
        }
        .monospacedDigit().padding(.vertical, 4)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(name)
        .accessibilityValue([UsageFigures.spoken(amount, measure), UsageFigures.spoken(amount, other),
                             amount.share(of: total, measure).map(UsageFigures.share)].compactMap { $0 }.joined(separator: ", "))
    }

    @ViewBuilder private var mark: some View {
        if by == .agent, let id, Brand.of(tool: id) != nil {
            AgentMark(tool: id)
        } else {
            Circle().fill(Color.series(color)).frame(width: 11, height: 11)
        }
    }
}

extension Color {
    static func series(_ color: SeriesColor) -> Color { .pond(color.day, color.night) }
}
