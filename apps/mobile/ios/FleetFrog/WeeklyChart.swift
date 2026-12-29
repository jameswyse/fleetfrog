import Charts
import SwiftUI

struct AgentMark: View {
    let tool: String
    @Environment(\.colorScheme) private var scheme
    var body: some View {
        let names = ["codex": "openai", "claude-code": "anthropic", "deepseek": "deepseek", "grok-build": "xai", "pi": "pi", "opencode": "opencode", "kimi-code": "kimi", "antigravity": "google", "zcode": "zai"]
        if let mark = names[tool] {
            Art("agent_" + mark + (scheme == .dark ? "_night" : "_day"))
                .frame(width: 25, height: 25)
        }
    }

    static func color(_ tool: String?) -> Color {
        switch tool {
        case "codex": .pond(0x048568, 0x3fc8a1)
        case "claude-code": .pond(0xc85a35, 0xd97757)
        case "grok-build": .ink
        case "deepseek": .linkBlue
        case "antigravity": .pond(0xa52a69, 0xee8fbb)
        case "opencode": .pond(0x895c2a, 0xe5b675)
        case "pi": .pond(0x00869b, 0x62d6e6)
        case "kimi-code": .pond(0x657322, 0xb8ca64)
        case "zcode": .pond(0xa13730, 0xec857d)
        default: .group("violet")
        }
    }
}

private func money(_ cost: Double?, _ unpriced: Double?) -> String {
    guard let cost else { return "–" }
    let prefix = (unpriced ?? 0) > 0 ? "≥" : cost > 0 && cost < 0.01 ? "<" : ""
    return prefix + (prefix == "<" ? 0.01 : cost).formatted(.currency(code: "USD").presentation(.narrow))
}

private func amount(_ tokens: Double) -> String {
    tokens.formatted(.number.notation(.compactName).precision(.significantDigits(1...3)))
}

extension Usage {
    func ordered(_ cost: Bool) -> [Agent] {
        agents.sorted { (cost ? $0.cost ?? 0 : $0.tokens) > (cost ? $1.cost ?? 0 : $1.tokens) }
    }
}

struct WeeklyChart: View {
    let usage: Usage
    var agent: Usage.Agent?
    @Environment(\.horizontalSizeClass) private var width
    @Binding var cost: Bool
    @Binding var selected: String?
    @Environment(\.accessibilityReduceMotion) private var reduce

    var body: some View {
        let dates = usage.dates
        let entries = (usage.daily ?? []).filter { agent == nil || agent?.tool == $0.tool }
        let order = usage.ordered(cost).map(\.tool)
        let items = entries.sorted { (order.firstIndex(of: $0.tool) ?? order.count) < (order.firstIndex(of: $1.tool) ?? order.count) }
        let totals = dates.map { day in items.filter { $0.day == day }.reduce(0.0) { $0 + value($1) } }
        let focus = items.filter { $0.day == selected }
        let tokens = selected == nil ? (agent?.tokens ?? usage.tokens) : focus.reduce(0) { $0 + $1.tokens }
        let dollars = selected == nil ? (agent == nil ? usage.cost : agent?.cost) :
            (focus.allSatisfy { $0.cost == nil } && tokens > 0 ? nil : focus.reduce(0) { $0 + ($1.cost ?? 0) })
        let missing = selected == nil ? (agent == nil ? usage.unpriced : agent?.unpriced) : focus.reduce(0.0) { $0 + ($1.unpriced ?? 0) }
        VStack(alignment: .leading, spacing: 12) {
            if usage.cost != nil && (agent == nil || width == .compact) {
                Picker("Measure", selection: $cost) {
                    Text("Tokens").tag(false)
                    Text("Est. cost (USD)").tag(true)
                }.pickerStyle(.segmented)
            }
            ViewThatFits(in: .horizontal) {
                HStack(alignment: .firstTextBaseline) {
                    headline(tokens, dollars, missing)
                }.fixedSize()
                VStack(alignment: .leading) { headline(tokens, dollars, missing) }
            }
            if let selected {
                if let date = instant(selected + "T12:00:00.000Z") {
                    Text(date, format: Date.FormatStyle(timeZone: .gmt).weekday(.wide).day().month(.wide))
                        .font(.footnote).foregroundStyle(.secondary)
                }
            } else if agent == nil, let previous = usage.previous {
                let old = cost ? previous.cost : previous.tokens
                let current = cost ? dollars : tokens
                if let old, old > 0, let current, !cost || (previous.unpriced == 0 && missing == 0) {
                    Text((current / old - 1).formatted(.percent.precision(.fractionLength(0)).sign(strategy: .always())) + " vs previous 7 days")
                        .font(.footnote).foregroundStyle(.secondary)
                }
            }
            if !dates.isEmpty && totals.contains(where: { $0 > 0 }) {
                Chart {
                    ForEach(items.indices, id: \.self) { index in
                        let item = items[index]
                        BarMark(x: .value("Date", item.day), y: .value(cost ? "USD" : "Tokens", value(item)), width: .ratio(0.6))
                            .foregroundStyle(AgentMark.color(item.tool))
                            .opacity(selected == nil || selected == item.day ? 1 : 0.32)
                            .accessibilityLabel(agentName(item.tool ?? "Other") + ", " + item.day)
                    }
                }
                .chartXScale(domain: dates)
                .chartYScale(domain: 0...(max(1e-10, totals.max() ?? 0) * 1.05))
                .chartXAxis {
                    AxisMarks(values: dates) { tick in
                        if let day = tick.as(String.self), let date = instant(day + "T12:00:00.000Z") {
                            AxisValueLabel { Text(date, format: Date.FormatStyle(timeZone: .gmt).weekday(.abbreviated)) }
                        }
                    }
                }
                .chartYAxis { AxisMarks(values: .automatic(desiredCount: 3)) { AxisGridLine() } }
                .chartXSelection(value: $selected)
                .chartGesture { proxy in
                    SpatialTapGesture().onEnded { tap in
                        let day: String? = proxy.value(atX: tap.location.x)
                        selected = day == selected ? nil : day
                    }
                }
                .frame(height: 100)
                .animation(reduce ? nil : .easeOut(duration: 0.24), value: cost)
                .sensoryFeedback(.selection, trigger: selected)
            }
        }.padding(.vertical, 7)
    }

    private func value(_ day: Usage.Day) -> Double { cost ? (day.cost ?? 0) : day.tokens }

    @ViewBuilder private func headline(_ tokens: Double, _ dollars: Double?, _ missing: Double?) -> some View {
        Text(cost ? money(dollars, missing) : amount(tokens)).font(.largeTitle.bold()).contentTransition(.numericText())
        Text(cost ? amount(tokens) + " tokens" : ("tokens" + (dollars == nil ? "" : " · " + money(dollars, missing))))
            .font(.subheadline).foregroundStyle(.secondary)
    }
}

struct AgentRow: View {
    let usage: Usage
    let agent: Usage.Agent
    let cost: Bool
    let selected: String?

    var body: some View {
        let items = (usage.daily ?? []).filter { $0.day == selected }
        let part = items.filter { $0.tool == agent.tool }
        let total = selected == nil ? (cost ? usage.cost ?? 0 : usage.tokens) :
            items.reduce(0) { $0 + (cost ? $1.cost ?? 0 : $1.tokens) }
        let value = selected == nil ? (cost ? agent.cost ?? 0 : agent.tokens) :
            part.reduce(0) { $0 + (cost ? $1.cost ?? 0 : $1.tokens) }
        let missing = selected == nil ? agent.unpriced : part.reduce(0) { $0 + ($1.unpriced ?? 0) }
        HStack {
            Circle().fill(AgentMark.color(agent.tool)).frame(width: 9, height: 9)
            Text(agentName(agent.tool ?? "Other")).font(.subheadline.weight(.medium))
            Spacer()
            if total > 0 && !(cost && (missing ?? 0) > 0 && value == 0) {
                Text(value > 0 && value / total < 0.01 ? "<1%" : (value / total).formatted(.percent.precision(.fractionLength(0)))).foregroundStyle(.secondary)
            }
            Text(cost ? money(value == 0 && (missing ?? 0) > 0 ? nil : value, missing) : amount(value))
                .fontWeight(.medium)
        }.font(.subheadline).accessibilityElement(children: .combine)
    }
}