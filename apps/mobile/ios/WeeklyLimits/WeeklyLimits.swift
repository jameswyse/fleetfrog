import SwiftUI
import WidgetKit

struct Reading: TimelineEntry {
    let date: Date
    let plans: [WeeklySnapshot.Plan]
}

struct Provider: TimelineProvider {
    func placeholder(in context: Context) -> Reading {
        Reading(date: .now, plans: [])
    }

    func getSnapshot(in context: Context, completion: @escaping (Reading) -> Void) {
        completion(Reading(date: .now, plans: WeeklySnapshot.read().plans))
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<Reading>) -> Void) {
        let plans = WeeklySnapshot.read().plans
        let now = Date()
        let resets = Set(plans.compactMap(\.resetsAt).filter { $0 > now })
        let entries = ([now] + resets.sorted()).map { Reading(date: $0, plans: plans) }
        completion(Timeline(entries: entries, policy: .never))
    }
}

struct WeeklyView: View {
    let reading: Reading
    @Environment(\.colorScheme) private var scheme

    @Environment(\.widgetFamily) private var family

    var body: some View {
        Group {
            if family == .systemMedium { medium } else { compact }
        }
        .lineLimit(1).minimumScaleFactor(0.8)
        .containerBackground(.background, for: .widget)
        .widgetURL(WeeklySnapshot.link)
    }

    private var compact: some View {
        let lock = family == .accessoryRectangular
        return VStack(alignment: .leading, spacing: lock ? 1 : 6) {
            Text("Weekly limits").font(lock ? .caption.bold() : .headline)
            if reading.plans.isEmpty { Text("Open Usage to update").font(.caption) }
            ForEach(reading.plans.prefix(lock ? 1 : 2)) { plan in
                VStack(alignment: .leading, spacing: 2) {
                    HStack {
                        Text(plan.name)
                        Spacer(minLength: 4)
                        if let reset = plan.resetsAt, reset <= reading.date {
                            Text("Refresh")
                        } else {
                            Text(plan.left / 100, format: .percent.precision(.fractionLength(0...1)))
                                .bold().layoutPriority(1).accessibilityLabel("\(plan.left.formatted())% left")
                        }
                    }
                    if !lock, (plan.resetsAt ?? .distantFuture) > reading.date {
                        ProgressView(value: plan.left, total: 100)
                            .tint(plan.left <= 10 ? .orange : .teal).accessibilityHidden(true)
                    }
                }.font(.subheadline).accessibilityElement(children: .combine).privacySensitive()
            }
            if let at = reading.plans.prefix(lock ? 1 : 2).map(\.readAt).min() {
                Text("As of \(at.formatted(.dateTime.day().month(.abbreviated).hour().minute()))")
                    .font(.caption2).foregroundStyle(.secondary)
            }
        }
    }

    private var medium: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text("Weekly limits").font(.headline)
                Spacer()
                if let at = reading.plans.map(\.readAt).min() {
                    Text("As of \(at.formatted(.dateTime.month(.abbreviated).day().hour().minute()))")
                        .font(.caption).foregroundStyle(.secondary)
                }
            }
            if reading.plans.isEmpty { Text("Open Usage to update").font(.subheadline) }
            ForEach(reading.plans) { plan in
                HStack {
                    Text(plan.name)
                    Spacer()
                    if let reset = plan.resetsAt, reset <= reading.date {
                        Text("Open to update").foregroundStyle(.secondary)
                    } else {
                        if let reset = plan.resetsAt {
                            Text(reset.formatted(.dateTime.weekday(.abbreviated).hour().minute()))
                                .font(.caption).foregroundStyle(.secondary)
                        }
                        let amber = scheme == .dark ? Color.orange : Color(red: 0.63, green: 0.26, blue: 0)
                        Text("\(plan.left.formatted(.number.precision(.fractionLength(0...1))))% left")
                            .bold().foregroundStyle(plan.left <= 10 ? amber : Color.primary)
                    }
                }.font(.subheadline).accessibilityElement(children: .combine).privacySensitive()
            }
        }
    }
}

@main
struct WeeklyLimits: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: WeeklySnapshot.kind, provider: Provider()) { reading in
            WeeklyView(reading: reading)
        }
        .configurationDisplayName("Weekly limits")
        .description("See how much is left for up to three plans. Open Usage to refresh.")
        .supportedFamilies([.systemSmall, .systemMedium, .accessoryRectangular])
    }
}
