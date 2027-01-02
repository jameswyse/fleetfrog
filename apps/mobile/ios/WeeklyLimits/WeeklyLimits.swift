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
        return LimitsEntry(date: now, limits: saved.plans.isEmpty && context.isPreview ? .sample(at: now) : saved, chosen: choice.chosen)
    }

    func timeline(for choice: ChooseLimits, in context: Context) async -> Timeline<LimitsEntry> {
        let now = Date.now
        let limits = SavedLimits.read()
        let schedule = limits.schedule(after: now, choosing: choice.chosen, most: ChooseLimits.most(in: context.family),
                                       otherLines: context.family.otherLines)
        return Timeline(entries: schedule.dates.map { LimitsEntry(date: $0, limits: limits, chosen: choice.chosen) },
                        policy: limits.plans.isEmpty ? .never : .after(schedule.reload))
    }
}

extension WidgetFamily {
    func otherLines(after main: Int) -> Int {
        switch self {
        case .systemLarge: 11 - main
        case .systemExtraLarge: 9
        default: 0
        }
    }
}

struct LimitsWidgetView: View {
    let entry: LimitsEntry
    @Environment(\.widgetFamily) private var family

    var body: some View {
        let board = LimitsBoard(entry.limits, choosing: entry.chosen, most: ChooseLimits.most(in: family), at: entry.date)
        Group {
            if let first = board.main.first {
                switch family {
                case .systemSmall: SmallLimit(row: first)
                case .systemMedium, .systemLarge: LimitsTable(board: board, otherLines: family.otherLines(after: board.main.count))
                case .accessoryInline: InlineLimit(row: first, freshness: board.freshness)
                case .accessoryCircular: CircularLimit(row: first)
                case .accessoryRectangular: RectangularLimits(board: board)
                default: WideLimits(board: board, otherLines: family.otherLines(after: board.main.count))
                }
            } else {
                NoLimits(signedOut: entry.limits.plans.isEmpty)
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
