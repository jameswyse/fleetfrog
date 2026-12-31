import SwiftUI
import Charts

struct Performance: View {
    struct Sample: Decodable {
        let at: String
        let cpu, memory, gpu, temperature: Double?
    }
    struct Report: Decodable {
        let until: String
        let readings: [Sample]
    }
    struct Point: Identifiable {
        let id: Date
        let value: Double
        let segment: Int
    }
    enum Period: String, CaseIterable {
        case hour, day, week
        var length: TimeInterval {
            switch self { case .hour: 3600; case .day: 86400; case .week: 604800 }
        }
        var gap: TimeInterval {
            switch self { case .hour: 150; case .day: 1500; case .week: 9000 }
        }
    }
    let hub: Hub
    let machine: Fleet.Machine
    let refresh: Int
    @Environment(\.scenePhase) private var phase
    @State private var period = Period.day
    @State private var samples = [Sample]()
    @State private var until = Date()
    @State private var focus: Date?
    private var cursor: Date? {
        guard let focus else { return nil }
        let nearest = samples.compactMap { instant($0.at) }.min { abs($0.timeIntervalSince(focus)) < abs($1.timeIntervalSince(focus)) }
        guard let nearest, abs(nearest.timeIntervalSince(focus)) <= period.gap / 2 else { return nil }
        return nearest
    }
    @State private var failed = false
    @State private var waiting = true
    @State private var retry = 0

    var body: some View {
        Section {
            Picker("History", selection: $period) {
                ForEach(Period.allCases, id: \.self) { Text($0.rawValue.capitalized) }
            }.pickerStyle(.segmented)
            if failed {
                Text("Couldn't load history").foregroundStyle(.secondary)
                Button("Try again") { retry += 1 }
            }
            series("CPU", \.cpu, machine.cpu, .linkBlue)
            series("Memory", \.memory, memory, .group("green"))
            series("Graphics", \.gpu, machine.gpu, .group("violet"))
            series("Temperature", \.temperature, machine.temperature, .warning)
        } header: {
            HStack {
                Text("Performance")
                Spacer()
                if let focus = cursor ?? focus {
                    Text(focus, format: .dateTime.weekday().hour().minute())
                }
            }.textCase(nil).font(.headline).foregroundStyle(Color.ink)
        }
        .task(id: "\(machine.id)/\(period.rawValue)/\(phase == .active)/\(refresh)/\(retry)") {
            guard phase == .active else { return }
            guard UUID(uuidString: machine.id) != nil else { waiting = false; failed = true; return }
            let range = period
            while !Task.isCancelled {
                do {
                    let result = try await hub.read("/machines/\(machine.id)/\(range.rawValue)", as: Report.self)
                    guard !Task.isCancelled else { return }
                    until = instant(result.until) ?? .now
                    samples = result.readings
                    failed = false
                } catch { if !Task.isCancelled { failed = true } }
                if !Task.isCancelled { waiting = false }
                try? await Task.sleep(for: .seconds(60))
            }
        }
        .onChange(of: period) { samples = []; focus = nil; failed = false; waiting = true }
    }

    private var memory: Double? {
        if let total = machine.memory, total > 0, let used = machine.usedMemory { return used / total }
        return nil
    }

    @ViewBuilder
    private func series(_ name: String, _ key: KeyPath<Sample, Double?>, _ latest: Double?, _ color: Color) -> some View {
        let points = points(key)
        let temperature = key == \Sample.temperature
        let selected = cursor.flatMap { date in points.first { $0.id == date } }
        if latest != nil || !points.isEmpty {
            let current = focus == nil ? latest ?? points.last?.value : selected?.value
            VStack(alignment: .leading, spacing: 7) {
                HStack(alignment: .firstTextBaseline) {
                    Text(name).font(.headline)
                    Spacer()
                    Text(current.map { value in
                        temperature ? value.formatted(.number.precision(.fractionLength(0))) + " °C"
                            : value.formatted(.percent.precision(.fractionLength(0)))
                    } ?? "–")
                        .font(.title3.bold()).monospacedDigit().foregroundStyle(color)
                }
                if points.count > 1 {
                    Chart {
                        ForEach(points) { point in
                            AreaMark(x: .value("Time", point.id), y: .value(name, point.value), series: .value("Series", point.segment))
                                .foregroundStyle(LinearGradient(colors: [color.opacity(0.25), color.opacity(0.015)], startPoint: .top, endPoint: .bottom))
                            LineMark(x: .value("Time", point.id), y: .value(name, point.value), series: .value("Series", point.segment))
                                .foregroundStyle(color).lineStyle(StrokeStyle(lineWidth: 1.8, lineJoin: .round))
                        }
                        if let selected {
                            RuleMark(x: .value("Time", selected.id)).foregroundStyle(.secondary)
                            PointMark(x: .value("Time", selected.id), y: .value(name, selected.value)).foregroundStyle(color)
                        }
                    }
                    .chartXScale(domain: until.addingTimeInterval(-period.length)...until)
                    .chartYScale(domain: temperature ? 0...max(100, points.map(\.value).max() ?? 0) : 0...1)
                    .chartYAxis(.hidden)
                    .chartXAxis {
                        AxisMarks(values: .automatic(desiredCount: 4)) {
                            AxisGridLine()
                            AxisValueLabel(format: period == .week ? .dateTime.weekday() : .dateTime.hour().minute())
                        }
                    }
                    .chartXSelection(value: $focus)
                    .frame(height: 94)
                    .accessibilityLabel(name + " history")
                } else if waiting {
                    Color.clear.frame(height: 94)
                }
            }
            .padding(.vertical, 6)
            .sensoryFeedback(.selection, trigger: name == "CPU" ? selected?.id : nil)
        }
    }

    private func points(_ key: KeyPath<Sample,Double?>) -> [Point] {
        var result = [Point]()
        var segment = 0
        for sample in samples {
            guard let value = sample[keyPath: key], let date = instant(sample.at) else { continue }
            if let previous = result.last, date.timeIntervalSince(previous.id) > period.gap { segment += 1 }
            result.append(Point(id: date, value: value, segment: segment))
        }
        return result
    }
}
