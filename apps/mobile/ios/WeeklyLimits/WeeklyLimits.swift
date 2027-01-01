import SwiftUI
import WidgetKit

struct LimitsEntry: TimelineEntry {
    let date: Date
    let limits: PlanLimits
    let chosen: [String]
}

struct LimitsTimeline: AppIntentTimelineProvider {
    func placeholder(in context: Context) -> LimitsEntry { LimitsEntry(date: .now, limits: .sample(at: .now), chosen: []) }

    func snapshot(for choice: ChooseLimits, in context: Context) async -> LimitsEntry {
        let now = Date.now
        let saved = SavedLimits.read()
        return entry(saved.plans.isEmpty && context.isPreview ? .sample(at: now) : saved, choice, at: now)
    }

    func timeline(for choice: ChooseLimits, in context: Context) async -> Timeline<LimitsEntry> {
        let now = Date.now
        let limits = SavedLimits.read()
        let dates = limits.plans.isEmpty ? [now] : [now] + limits.changes(after: now)
        return Timeline(entries: dates.map { entry(limits, choice, at: $0) }, policy: limits.plans.isEmpty ? .never : .atEnd)
    }

    private func entry(_ limits: PlanLimits, _ choice: ChooseLimits, at date: Date) -> LimitsEntry {
        LimitsEntry(date: date, limits: limits, chosen: choice.providers?.map(\.id) ?? [])
    }
}

struct LimitsWidgetView: View {
    let entry: LimitsEntry
    @Environment(\.widgetFamily) private var family

    private var most: Int {
        switch family {
        case .systemSmall, .accessoryInline, .accessoryCircular: 1
        case .accessoryRectangular: 2
        case .systemMedium: 3
        default: 6
        }
    }

    var body: some View {
        let board = LimitsBoard(entry.limits, choosing: entry.chosen, most: most, at: entry.date)
        Group {
            if let first = board.main.first {
                switch family {
                case .systemSmall: SmallLimit(row: first, freshness: board.freshness)
                case .systemMedium: LimitsTable(board: board, otherLines: 0)
                case .systemLarge: LimitsTable(board: board, otherLines: 11 - board.main.count)
                case .accessoryInline: InlineLimit(row: first, freshness: board.freshness)
                case .accessoryCircular: CircularLimit(row: first, freshness: board.freshness)
                case .accessoryRectangular: RectangularLimits(board: board)
                default: WideLimits(board: board)
                }
            } else {
                Text(entry.limits.plans.isEmpty ? "Open FleetFrog to see your limits" : "No limits for these providers")
                    .font(.footnote).foregroundStyle(.secondary)
            }
        }
        .containerBackground(for: .widget) { Color.pond(0xffffff, 0x1f2420) }
        .widgetURL(SavedLimits.link)
    }
}

@main
struct WeeklyLimits: Widget {
    var body: some WidgetConfiguration {
        AppIntentConfiguration(kind: SavedLimits.widget, intent: ChooseLimits.self, provider: LimitsTimeline()) {
            LimitsWidgetView(entry: $0)
        }
        .configurationDisplayName("Limits")
        .description("See how much of each plan is left and when it resets.")
        .supportedFamilies([.systemSmall, .systemMedium, .systemLarge, .systemExtraLarge,
                            .accessoryInline, .accessoryCircular, .accessoryRectangular])
    }
}
