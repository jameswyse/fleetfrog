import Foundation

struct LiveBatch: Decodable {
    let at: String
    let changed: [Change]

    struct Change: Decodable {
        let machineId: String
        let stopped: Bool
        let cpu, usedMemory, gpu, temperature: Double?
        let receivedBytesPerSecond, sentBytesPerSecond: Double?
    }
}

struct MachineSample: Decodable {
    var at: String
    let cpu, memory, gpu, temperature: Double?
    let receivedBytesPerSecond, sentBytesPerSecond: Double?
}

struct MachineReadout {
    let sample: MachineSample?
    private let samples: [MachineSample]
    private let live: Bool
    private let selecting: Bool
    let snapshot: MachineSample?

    init(samples: [MachineSample], snapshot: MachineSample?, focus: Date?, gap: TimeInterval, live: Bool) {
        self.snapshot = snapshot
        self.samples = samples
        self.live = live
        selecting = focus != nil
        guard let focus else {
            sample = samples.last
            return
        }
        sample = samples.compactMap { sample -> (MachineSample, TimeInterval)? in
            guard let date = instant(sample.at), abs(date.timeIntervalSince(focus)) <= gap / 2 else { return nil }
            return (sample, abs(date.timeIntervalSince(focus)))
        }.min { $0.1 < $1.1 }?.0
    }

    func value(_ key: KeyPath<MachineSample, Double?>) -> Double? {
        if selecting { return sample?[keyPath: key] }
        if live || samples.isEmpty { return sample?[keyPath: key] ?? snapshot?[keyPath: key] }
        let values = samples.compactMap { $0[keyPath: key] }
        guard !values.isEmpty else { return snapshot?[keyPath: key] }
        return values.reduce(0, +) / Double(values.count)
    }

    func chart(_ key: KeyPath<MachineSample, Double?>, until: Date, length: TimeInterval)
        -> (range: ClosedRange<Date>, samples: [MachineSample], peak: Double?) {
        let range = until.addingTimeInterval(-length)...until
        guard !live, let peak = samples.compactMap({ $0[keyPath: key] }).max() else {
            return (range, samples, nil)
        }
        guard var snapshot, let value = snapshot[keyPath: key], let at = instant(snapshot.at), at > range.lowerBound else {
            return (range, samples, peak)
        }
        let latest = min(at, until)
        if at > until { snapshot.at = until.ISO8601Format(Date.ISO8601FormatStyle(includingFractionalSeconds: true)) }
        var plotted = samples
        if let index = plotted.lastIndex(where: { (instant($0.at) ?? .distantPast) <= latest }) {
            if instant(plotted[index].at) == latest {
                plotted[index] = snapshot
            } else {
                plotted.insert(snapshot, at: index + 1)
            }
        } else {
            plotted.insert(snapshot, at: 0)
        }
        return (range, plotted, max(peak, value))
    }
}

struct LiveReadings {
    private(set) var samples = [String: [MachineSample]]()

    mutating func apply(_ batch: LiveBatch, capacities: [String: Double]) {
        guard let now = instant(batch.at) else { return }
        let changed = Set(batch.changed.map(\.machineId))
        for id in samples.keys where !changed.contains(id) {
            guard var held = samples[id]?.last else { continue }
            held.at = batch.at
            append(held, for: id, now: now)
        }
        for change in batch.changed {
            let id = change.machineId
            if change.stopped {
                samples[id] = nil
                continue
            }
            let memory = capacities[id].flatMap { total in
                total > 0 ? change.usedMemory.map { $0 / total } : nil
            }
            let sample = MachineSample(at: batch.at, cpu: change.cpu, memory: memory,
                                       gpu: change.gpu, temperature: change.temperature,
                                       receivedBytesPerSecond: change.receivedBytesPerSecond,
                                       sentBytesPerSecond: change.sentBytesPerSecond)
            append(sample, for: id, now: now)
        }
    }

    private mutating func append(_ sample: MachineSample, for id: String, now: Date) {
        let cutoff = now.addingTimeInterval(-60)
        samples[id, default: []].removeAll {
            guard let at = instant($0.at) else { return true }
            return at <= cutoff || at >= now
        }
        samples[id, default: []].append(sample)
    }
}

struct SandboxReport: Decodable {
    let count: Int?
    let providers: [Provider]

    struct Provider: Decodable, Identifiable {
        let provider, name: String
        let readAt, failure: String?
        let sandboxes: [Sandbox]
        var id: String { provider }
    }

    struct Sandbox: Decodable, Identifiable {
        let id, name, state: String
        let awake: Bool
        let awakeSince: String?
        let vcpus: Double?
        let memoryBytes, diskBytes, cpu, memory, disk: Double?
        let dollarsPerHour, dollarsThisMonth: Double?
        let currency: String?
    }
}

func instant(_ iso: String?) -> Date? {
    guard let iso else { return nil }
    return try? Date(iso, strategy: Date.ISO8601FormatStyle(includingFractionalSeconds: true))
}
