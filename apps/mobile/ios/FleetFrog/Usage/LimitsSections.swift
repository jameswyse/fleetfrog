import SwiftUI

struct LimitsSections: View {
    let limits: PlanLimits
    let titled: Bool

    var body: some View {
        if limits.plans.isEmpty {
            Section {
                ContentUnavailableView("No plan limits found", systemImage: "gauge.with.dots.needle.33percent")
                    .listRowBackground(Color.clear)
            }
        } else {
            TimelineView(.periodic(from: .now, by: 30)) { clock in
                HStack {
                    if titled { Text(UsageView.limits.rawValue).font(.title2.bold()).accessibilityAddTraits(.isHeader) }
                    Spacer()
                    if limits.marksTimeLeft(at: clock.date) { TimeLeftKey() }
                }.frame(minHeight: titled ? 44 : 0)
            }
            .listRowBackground(Color.clear).listRowInsets(EdgeInsets(top: 0, leading: 4, bottom: 0, trailing: 4))
            ForEach(limits.plans) { plan in
                Section { PlanCard(plan: plan, name: limits.name(plan)) }.listRowBackground(Color.card)
            }
        }
    }
}

private struct TimeLeftKey: View {
    var body: some View {
        HStack(spacing: 7) {
            LimitBar(left: nil, timeLeft: 0.5, color: .clear).frame(width: 28)
            Text("Time left").font(.subheadline).foregroundStyle(.secondary)
        }
        .accessibilityHidden(true)
    }
}

private struct PlanCard: View {
    let plan: PlanLimits.Plan
    let name: String
    @Environment(\.dynamicTypeSize) private var textSize

    var body: some View {
        TimelineView(LimitClock(plan: plan)) { clock in
            VStack(alignment: .leading, spacing: 16) {
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 10) { title; Spacer(minLength: 8); checked(clock.date) }
                    VStack(alignment: .leading, spacing: 4) {
                        HStack(spacing: 10) { title }
                        if textSize.isAccessibilitySize { planName }
                        checked(clock.date)
                    }.fixedSize(horizontal: false, vertical: true)
                }
                ForEach(plan.windows.indices, id: \.self) { index in
                    LimitWindowRow(title: plan.windows[index].title, reading: LimitReading(plan.windows[index], of: plan, at: clock.date),
                                   color: .series(Brand.of(tool: plan.tool)?.shades.first ?? .chart1))
                }
            }.padding(.vertical, 8)
        }
    }

    @ViewBuilder private var title: some View {
        AgentMark(tool: plan.tool)
        Text(name).font(.title3.bold()).accessibilityAddTraits(.isHeader)
        if !textSize.isAccessibilitySize { planName }
    }

    @ViewBuilder private var planName: some View {
        if let plan = plan.plan { Text(plan).font(.subheadline).foregroundStyle(.secondary) }
    }

    private func checked(_ now: Date) -> some View {
        let layout = textSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: 2)) : AnyLayout(HStackLayout(spacing: 6))
        return layout {
            if let problem = plan.problem(at: now) { Text(problem).foregroundStyle(Color.warning).fontWeight(.medium) }
            if let read = instant(plan.readAt) {
                Text(read, format: .relative(presentation: .numeric, unitsStyle: .abbreviated)).foregroundStyle(.secondary)
                    .id(now)
                    .accessibilityLabel("Checked " + read.formatted(.relative(presentation: .numeric)))
            }
        }.font(.subheadline).lineLimit(textSize.isAccessibilitySize ? nil : 1)
    }
}

private struct LimitClock: TimelineSchedule {
    let plan: PlanLimits.Plan

    func entries(from start: Date, mode: TimelineScheduleMode) -> AnyIterator<Date> {
        var next = start
        return AnyIterator {
            defer { next = plan.nextChange(after: next) }
            return next
        }
    }
}

private struct LimitWindowRow: View {
    let title: String
    let reading: LimitReading
    let color: Color

    private var tone: Color? {
        switch reading.tone {
        case .plain: nil
        case .ahead: .warning
        case .danger: .group("red")
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 7) {
            HStack(alignment: .firstTextBaseline) {
                Text(title).font(.body.weight(.medium))
                Spacer()
                if let percentage = reading.percentage {
                    Text(percentage + " left").font(.body.weight(.semibold)).monospacedDigit()
                        .foregroundStyle(reading.muted ? .secondary : tone ?? .ink)
                }
            }
            if let left = reading.left {
                LimitBar(left: left / 100, timeLeft: reading.timeLeft, color: reading.muted ? .secondary : color)
                    .accessibilityHidden(true)
            }
            if reading.note != nil || reading.resets != nil {
                ViewThatFits(in: .horizontal) {
                    HStack { note; Spacer(minLength: 12); resets }
                    VStack(alignment: .leading, spacing: 2) { note; resets }.fixedSize(horizontal: false, vertical: true)
                }.font(.subheadline)
            }
        }
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder private var note: some View {
        if let note = reading.note { Text(note).foregroundStyle(tone ?? .secondary) }
    }

    @ViewBuilder private var resets: some View {
        if let resets = reading.resets { Text(resets).foregroundStyle(.secondary) }
    }
}

struct LimitBar: View {
    let left: Double?
    let timeLeft: Double?
    let color: Color
    var height: CGFloat = 8

    var body: some View {
        GeometryReader { frame in
            ZStack(alignment: .leading) {
                Capsule().fill(Color.pond(0xe1e6e2, 0x363c38)).frame(height: height)
                if let left, left > 0 { Capsule().fill(color).frame(width: max(height, frame.size.width * min(1, left)), height: height) }
                if let timeLeft {
                    ZStack {
                        Rectangle().frame(width: 6, height: height).blendMode(.destinationOut)
                        Capsule().fill(Color.ink).frame(width: 2, height: height + 6)
                    }.offset(x: frame.size.width * min(max(timeLeft, 0), 1) - 3)
                }
            }.frame(height: height).compositingGroup()
        }.frame(height: height)
    }
}
