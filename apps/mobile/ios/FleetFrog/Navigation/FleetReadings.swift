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
    let snapshot: MachineSample?

    init(samples: [MachineSample], snapshot: MachineSample?, focus: Date?, gap: TimeInterval) {
        guard let focus else {
            self.snapshot = snapshot
            sample = samples.last
            return
        }
        self.snapshot = nil
        sample = samples.compactMap { sample -> (MachineSample, TimeInterval)? in
            guard let date = instant(sample.at), abs(date.timeIntervalSince(focus)) <= gap / 2 else { return nil }
            return (sample, abs(date.timeIntervalSince(focus)))
        }.min { $0.1 < $1.1 }?.0
    }

    func value(_ key: KeyPath<MachineSample, Double?>) -> Double? {
        snapshot?[keyPath: key] ?? sample?[keyPath: key]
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
