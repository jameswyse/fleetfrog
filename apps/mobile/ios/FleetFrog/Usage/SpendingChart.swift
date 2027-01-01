import Charts
import SwiftUI

struct SpendingChart: View {
    struct Comparison {
        let change: Double
        let before: UsageAmount
        let period: String
    }

    private struct Bar: Identifiable {
        let start: String
        let color: SeriesColor
        let value: Double
        var id: String { "\(start)/\(color)" }
    }

    let report: UsageReport
    let slots: UsageSlots
    let total: UsageAmount
    let colors: [String?: SeriesColor]
    let only: Set<String?>?
    let comparison: Comparison?
    @Binding var measure: UsageMeasure
    @Binding var selected: String?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.dynamicTypeSize) private var textSize
    @ScaledMetric(relativeTo: .caption) private var labelWidth: CGFloat = 46
    @State private var width: CGFloat = 338
    private let dates = UsageDates()

    private var shown: UsageMeasure { report.measure(measure) }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            let layout = textSize >= .accessibility1 ? AnyLayout(VStackLayout(spacing: 4)) : AnyLayout(HStackLayout(spacing: 4))
            layout { ForEach(UsageMeasure.allCases, id: \.self, content: figure) }
                .padding(.horizontal, -8)
            ZStack { detail }.frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
            chart
        }
        .padding(.vertical, 8)
    }

    private func figure(_ option: UsageMeasure) -> some View {
        Button { measure = option } label: {
            VStack(alignment: .leading, spacing: 2) {
                Text(option.title).font(.footnote).foregroundStyle(.secondary)
                Text(option == .cost && report.cost == nil ? "–" : UsageFigures.text(total, option))
                    .font(.title.bold()).monospacedDigit().contentTransition(.numericText())
            }
            .lineLimit(1).minimumScaleFactor(0.6)
            .padding(.horizontal, 10).padding(.vertical, 8)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(option == shown ? Color.shore : .clear, in: .rect(cornerRadius: 12))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(option == .cost && report.cost == nil)
        .accessibilityLabel(option.title)
        .accessibilityValue(option == .cost && report.cost == nil ? "Not reported" : UsageFigures.spoken(total, option))
        .accessibilityAddTraits(option == shown ? .isSelected : [])
    }

    @ViewBuilder private var detail: some View {
        if let selected {
            HStack(spacing: 0) {
                step("Previous", "chevron.left", by: -1, unless: slots.selectable.first)
                Text(dates.full(selected)).font(.subheadline.weight(.medium)).frame(minWidth: 88)
                step("Next", "chevron.right", by: 1, unless: slots.selectable.last)
                Spacer()
                Button("Clear selection", systemImage: "xmark") { self.selected = nil }
                    .labelStyle(.iconOnly).buttonStyle(.borderless).frame(width: 44, height: 44)
            }.padding(.horizontal, -12)
        } else if let comparison {
            let before = UsageFigures.text(comparison.before, shown) + (shown == .tokens ? " tokens " : " ") + comparison.period
            Text("\(UsageFigures.change(comparison.change)) · \(before)")
                .font(.subheadline).foregroundStyle(.secondary).monospacedDigit()
                .accessibilityLabel((comparison.change < 0 ? "Down " : "Up ") + UsageFigures.share(abs(comparison.change)) + ", " + before)
        }
    }

    private func step(_ name: String, _ image: String, by offset: Int, unless end: String?) -> some View {
        Button(name, systemImage: image) { selected = slots.stepped(from: selected, by: offset) }
            .labelStyle(.iconOnly).buttonStyle(.borderless).frame(width: 44, height: 44)
            .disabled(selected == end)
    }

    private var bars: [Bar] {
        slots.starts.flatMap { start in
            slots.groups(at: start).filter { only?.contains($0.key) != false }
                .reduce(into: [SeriesColor: Double]()) { $0[colors[$1.key] ?? .rest, default: 0] += $1.value.value(shown) }
                .sorted { $0.key < $1.key }
                .map { Bar(start: start, color: $0.key, value: $0.value) }
        }
    }

    private var chart: some View {
        let bars = bars
        let top = slots.starts.map { slots.total(at: $0, of: only).value(shown) }.max() ?? 0
        let short = slots.starts.count <= 7
        let room = (width - 48) / (short ? labelWidth * 0.75 : labelWidth)
        let labelled = Set(slots.labelled(fitting: max(1, Int(room))))
        return Chart {
            ForEach(bars) { bar in
                BarMark(x: .value("Date", bar.start), y: .value(shown.title, bar.value), width: .ratio(0.7))
                    .foregroundStyle(Color.series(bar.color))
                    .opacity(selected == nil || selected == bar.start ? 1 : 0.32)
                    .accessibilityHidden(true)
            }
        }
        .chartXScale(domain: slots.starts)
        .chartYScale(domain: 0...max(1e-10, top))
        .chartXAxis {
            AxisMarks(values: slots.starts) { tick in
                if let start = tick.as(String.self), labelled.contains(start) {
                    AxisValueLabel { Text(dates.axis(start, among: slots.starts.count)).lineLimit(1).fixedSize() }
                }
            }
        }
        .chartYAxis {
            AxisMarks(position: .leading, values: .automatic(desiredCount: 3)) { tick in
                AxisGridLine()
                if let value = tick.as(Double.self) { AxisValueLabel { Text(UsageFigures.axis(value, shown)) } }
            }
        }
        .chartXSelection(value: Binding { selected } set: { start in
            if start.map(slots.selectable.contains) != false { selected = start }
        })
        .chartGesture { proxy in
            SpatialTapGesture().onEnded { tap in
                let start: String? = proxy.value(atX: tap.location.x)
                selected = start == selected || start.map(slots.selectable.contains) == false ? nil : start
            }
        }
        .frame(height: 170)
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
        .animation(reduceMotion ? nil : .easeOut(duration: 0.24), value: measure)
        .sensoryFeedback(.selection, trigger: selected)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(shown.title)
        .accessibilityValue(selected.map { dates.full($0) + ", " + UsageFigures.spoken(slots.total(at: $0, of: only), shown) }
            ?? UsageDates().span(report.days))
        .accessibilityAdjustableAction { direction in
            selected = slots.stepped(from: selected, by: direction == .increment ? 1 : -1)
        }
    }
}
