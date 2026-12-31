import Charts
import SwiftUI

struct Performance: View {
    struct Report: Decodable {
        let until: String
        let readings: [MachineSample]
    }

    struct Point: Identifiable {
        let id: Date
        let value: Double
        let segment: Int
    }

    enum Period: String, CaseIterable {
        case live, hour, day, week

        var title: String {
            switch self { case .live: "Live"; case .hour: "1 h"; case .day: "24 h"; case .week: "7 d" }
        }

        var length: TimeInterval {
            switch self { case .live: 60; case .hour: 3600; case .day: 86400; case .week: 604800 }
        }

        var gap: TimeInterval {
            switch self { case .live: 30; case .hour: 150; case .day: 1500; case .week: 9000 }
        }
    }

    enum Metric: String, CaseIterable {
        case cpu = "CPU", ram = "Memory", gpu = "GPU", temperature = "Temperature"
        case download = "Received", upload = "Sent"

        var nameInSentence: String { self == .cpu || self == .gpu ? rawValue : rawValue.lowercased() }

        var key: KeyPath<MachineSample, Double?> {
            switch self {
            case .cpu: \.cpu
            case .ram: \.memory
            case .gpu: \.gpu
            case .temperature: \.temperature
            case .download: \.receivedBytesPerSecond
            case .upload: \.sentBytesPerSecond
            }
        }

        func display(_ value: Double?) -> String {
            guard let value else { return "–" }
            switch self {
            case .temperature: return value.formatted(.number.precision(.fractionLength(0))) + " °C"
            case .upload, .download:
                guard let bytes = Int64(exactly: value.rounded()) else { return "–" }
                return ByteCountFormatter.string(fromByteCount: bytes, countStyle: .file) + "/s"
            default: return value.formatted(.percent.precision(.fractionLength(0)))
            }
        }
    }

    let hub: Hub
    let machine: Fleet.Machine
    let live: [MachineSample]?
    let connecting: Bool
    let refresh: Int
    @Environment(\.scenePhase) private var phase
    @Environment(\.dynamicTypeSize) private var size
    @State private var choice: Period?
    @State private var metric = Metric.cpu
    @State private var history: Report?
    @State private var frozen: [MachineSample]?
    @State private var focus: Date?
    @State private var failed = false
    @State private var retry = 0

    private var period: Period { choice ?? (live != nil && machine.online ? .live : .day) }
    private var stacked: Bool { size >= .xxxLarge }
    private var samples: [MachineSample] { period == .live ? frozen ?? live ?? [] : history?.readings ?? [] }

    private var baseline: MachineSample? {
        guard let at = machine.sampledAt else { return nil }
        let ram = machine.memory.flatMap { total in total > 0 ? machine.usedMemory.map { $0 / total } : nil }
        return MachineSample(at: at, cpu: machine.cpu, memory: ram, gpu: machine.gpu, temperature: machine.temperature,
                             receivedBytesPerSecond: nil, sentBytesPerSecond: nil)
    }

    private var snapshot: MachineSample? {
        if period == .live { return samples.isEmpty ? baseline : nil }
        return MachineReadout.latest(baseline: baseline, stream: machine.online ? live?.last : nil)
    }

    private var loadingHistory: Bool { period != .live && history == nil && !failed }

    var body: some View {
        let readout = MachineReadout(samples: samples, snapshot: snapshot, live: period == .live)
        let metrics = Metric.allCases.filter { item in
            (period == .live && (item == .download || item == .upload)) ||
                readout.snapshot?[keyPath: item.key] != nil || readout.samples.contains { $0[keyPath: item.key] != nil }
        }
        let active = metrics.contains(metric) ? metric : metrics.first ?? .cpu
        let until = instant(period == .live ? samples.last?.at : history?.until) ?? .now
        let chart = readout.chart(active.key, until: until, length: period.length)
        let selected = focus.flatMap { chart.selected(at: $0, gap: period.gap) }

        if !machine.online || machine.outdated {
            Section {
                if !machine.online {
                    Label {
                        let layout = stacked ? AnyLayout(VStackLayout(alignment: .leading)) : AnyLayout(HStackLayout(spacing: 4))
                        layout {
                            Text("Offline")
                            if let date = instant(machine.sampledAt) {
                                let age = Text(.currentDate, format: Date.AnchoredRelativeFormatStyle(anchor: date))
                                Text("\(stacked ? "" : "· ")Last reading \(age)")
                                    .font(stacked ? .footnote : .body)
                                    .opacity(selected == nil ? 1 : 0)
                                    .accessibilityHidden(selected != nil)
                            }
                        }
                    } icon: {
                        Image(systemName: "wifi.slash").foregroundStyle(Color.warning)
                    }
                }
                if machine.outdated { Label("Agent update available", systemImage: "arrow.down.circle") }
            }
        }
        Section {
            Picker("Performance", selection: Binding(get: { period }, set: { choice = $0 })) {
                ForEach(Period.allCases, id: \.self) { item in
                    if item != .live || live != nil { Text(item.title).tag(item) }
                }
            }.pickerStyle(.segmented).accessibilityIdentifier("Performance")
            if failed {
                Text("Couldn't load history").foregroundStyle(.secondary)
                Button("Try again") { retry += 1 }
            }
            if (period == .live && connecting && frozen == nil) || (loadingHistory && snapshot == nil) {
                ProgressView().frame(maxWidth: .infinity)
            } else if !samples.isEmpty || baseline != nil {
                readings(readout, metrics: metrics, active: active, chart: chart, selected: selected)
            } else if !failed {
                Text(period == .live ? "No live readings" : "No readings in this period").foregroundStyle(.secondary)
            }
        }
        .task(id: "\(machine.id)/\(period.rawValue)/\(phase == .active)/\(refresh)/\(retry)") {
            guard phase == .active, period != .live else { return }
            guard UUID(uuidString: machine.id) != nil else { failed = true; return }
            let network = live == nil ? "" : "?network=1"
            let path = "/machines/\(machine.id)/\(period.rawValue)\(network)"
            while !Task.isCancelled {
                do {
                    let result = try await hub.read(path, as: Report.self)
                    guard !Task.isCancelled else { return }
                    history = result
                    failed = false
                } catch { if !Task.isCancelled { failed = true } }
                try? await Task.sleep(for: .seconds(60))
            }
        }
        .onChange(of: period) { history = nil; focus = nil; frozen = nil; failed = false }
    }

    private func readings(_ readout: MachineReadout, metrics: [Metric], active: Metric,
                          chart: MachineChart, selected: MachineSample?) -> some View {
        func value(_ metric: Metric) -> Double? {
            focus == nil ? readout.value(metric.key) : selected?[keyPath: metric.key]
        }
        let latest = readout.snapshot?[keyPath: active.key]
        let label = focus != nil || period == .live ? active.rawValue : (chart.peak == nil ? "Last " : "Average ") + active.nameInSentence
        let timestamp = focus == nil ? frozen?.last?.at : selected?.at
        let layout = stacked ? AnyLayout(VStackLayout(alignment: .leading)) : AnyLayout(HStackLayout())
        return VStack(alignment: .leading, spacing: 14) {
            layout {
                VStack(alignment: .leading, spacing: 3) {
                    Group {
                        if let at = instant(timestamp) {
                            let time = Date.FormatStyle.dateTime.hour().minute()
                            Text("\(label) · \(at, format: period == .live ? time.second() : time.weekday())")
                        } else {
                            Text(label)
                        }
                    }
                    .font(.subheadline).foregroundStyle(.secondary).monospacedDigit()
                    .lineLimit(stacked ? 2 : 1, reservesSpace: true)
                    .minimumScaleFactor(0.7)
                    Text(active.display(value(active))).font(.title.bold()).monospacedDigit()
                        .lineLimit(1).minimumScaleFactor(0.7)
                }
                if !stacked { Spacer() }
                if let peak = chart.peak {
                    VStack(alignment: stacked ? .leading : .trailing, spacing: 4) {
                        if let latest { Text("Last \(active.display(latest))") }
                        Text("Peak \(active.display(peak))")
                    }.font(.subheadline).monospacedDigit()
                }
                if period == .live && (!samples.isEmpty || frozen != nil) {
                    Button(frozen == nil ? "Pause" : "Resume", systemImage: frozen == nil ? "pause.fill" : "play.fill") {
                        frozen = frozen == nil ? samples : nil
                        focus = nil
                    }.buttonStyle(.borderless)
                }
            }
            if machine.online, let date = instant(readout.snapshot?.at),
               (samples.isEmpty && readout.snapshot?[keyPath: active.key] != nil) || (period != .live && date.timeIntervalSinceNow < -180) {
                let age = Text(.currentDate, format: Date.AnchoredRelativeFormatStyle(anchor: date))
                Text("Last reading \(age)").font(.footnote).foregroundStyle(.secondary)
                    .opacity(selected == nil ? 1 : 0)
                    .accessibilityHidden(selected != nil)
            }
            if loadingHistory {
                ProgressView().frame(maxWidth: .infinity)
            } else if samples.contains(where: { $0[keyPath: active.key] != nil }) {
                graph(active, samples: chart.samples, sample: selected, range: chart.range)
            } else if !failed && period != .live {
                Text("No readings in this period").foregroundStyle(.secondary)
            }
            let columns = stacked ? 1 : 2
            Grid(horizontalSpacing: 8, verticalSpacing: 8) {
                ForEach(Array(stride(from: 0, to: metrics.count, by: columns)), id: \.self) { start in
                    GridRow {
                        ForEach(metrics[start...].prefix(columns), id: \.self) { item in
                            tile(item, active: active, value: value(item))
                        }
                    }
                }
            }
        }.padding(.vertical, 6)
    }

    private func tile(_ item: Metric, active: Metric, value: Double?) -> some View {
        Button { metric = item } label: {
            VStack(alignment: .leading, spacing: 3) {
                Text(item.rawValue).font(.footnote).foregroundStyle(.secondary)
                Text(item.display(value)).font(.headline).monospacedDigit()
                    .lineLimit(1).minimumScaleFactor(0.7)
            }
            .padding(12).frame(maxWidth: .infinity, alignment: .leading)
            .background(item == active ? Color.pond(0xdaf2d8, 0x264831) : Color.shore, in: .rect(cornerRadius: 14))
            .overlay { if item == active { RoundedRectangle(cornerRadius: 14).stroke(Color.group("green"), lineWidth: 2) } }
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(item == active ? .isSelected : [])
    }

    private func graph(_ metric: Metric, samples: [MachineSample], sample: MachineSample?, range: ClosedRange<Date>) -> some View {
        let points = points(metric.key, samples: samples)
        let color = Color.group("green")
        let maximum = max(metric == .temperature ? 100 : 1, points.map(\.value).max() ?? 0)
        let marker = focus == nil ? points.last : points.first { $0.id == instant(sample?.at) }
        return Chart {
            ForEach(points) { point in
                AreaMark(x: .value("Time", point.id), y: .value(metric.rawValue, point.value), series: .value("Series", point.segment))
                    .foregroundStyle(LinearGradient(colors: [color.opacity(0.25), color.opacity(0.015)], startPoint: .top, endPoint: .bottom))
                LineMark(x: .value("Time", point.id), y: .value(metric.rawValue, point.value), series: .value("Series", point.segment))
                    .foregroundStyle(color).lineStyle(StrokeStyle(lineWidth: 2, lineJoin: .round))
            }
            if let marker {
                if focus != nil { RuleMark(x: .value("Time", marker.id)).foregroundStyle(.secondary) }
                PointMark(x: .value("Time", marker.id), y: .value(metric.rawValue, marker.value)).foregroundStyle(color)
            }
        }
        .chartXScale(domain: range)
        .chartYScale(domain: 0...maximum)
        .chartYAxis(.hidden)
        .chartXAxis {
            if period != .live {
                AxisMarks(values: .automatic(desiredCount: 4)) {
                    AxisGridLine()
                    AxisValueLabel(format: period == .week ? .dateTime.weekday() : .dateTime.hour().minute())
                }
            }
        }
        .chartXSelection(value: $focus)
        .frame(height: 150)
        .safeAreaInset(edge: .bottom, spacing: 6) {
            if period == .live {
                HStack {
                    Text("60s")
                    Spacer()
                    Text("30s")
                    Spacer()
                    Text(frozen == nil ? "Now" : "Paused")
                }.font(.caption).foregroundStyle(.secondary)
            }
        }
        .accessibilityLabel(metric.rawValue + " history")
    }

    private func points(_ key: KeyPath<MachineSample, Double?>, samples: [MachineSample]) -> [Point] {
        var result = [Point]()
        var segment = 0
        for sample in samples {
            guard let value = sample[keyPath: key], let date = instant(sample.at) else { segment += 1; continue }
            if period != .live, let previous = result.last, date.timeIntervalSince(previous.id) > period.gap { segment += 1 }
            result.append(Point(id: date, value: value, segment: segment))
        }
        return result
    }
}
