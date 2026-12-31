import Foundation
import Testing
@testable import MobileNavigation

private func batch(_ time: String, _ fields: String) throws -> LiveBatch {
    let line = """
    {"at":"2026-01-01T00:\(time).000Z","changed":[{"machineId":"fern",\(fields)}]}
    """
    return try JSONDecoder().decode(LiveBatch.self, from: Data(line.utf8))
}

@Test func liveReadingsUseOnlyThisRowAndStopWhenTheHubStops() throws {
    var live = LiveReadings()
    let first = try batch("00:00", #""stopped":false,"cpu":0.42,"usedMemory":64,"sentBytesPerSecond":0"#)
    live.apply(first, capacities: ["fern": 128])
    #expect(live.samples["fern"]?.last?.memory == 0.5)
    #expect(live.samples["fern"]?.last?.sentBytesPerSecond == 0)
    live.apply(try batch("00:02", #""stopped":false,"cpu":null,"usedMemory":32"#), capacities: [:])
    #expect(live.samples["fern"]?.last?.cpu == nil)
    #expect(live.samples["fern"]?.last?.memory == nil)
    live.apply(try batch("01:00", #""stopped":false,"cpu":0"#), capacities: [:])
    #expect(live.samples["fern"]?.count == 2)
    #expect(live.samples["fern"]?.last?.cpu == 0)
    live.apply(try batch("01:10", #""stopped":true"#), capacities: [:])
    #expect(live.samples["fern"] == nil)
}

@Test func heartbeatsAdvanceTheWindowAndRetainOnlyActiveMachines() throws {
    var live = LiveReadings()
    live.apply(try batch("00:00", #""stopped":false,"cpu":0.98"#), capacities: [:])
    live.apply(try batch("00:02", #""stopped":false,"cpu":0.12"#), capacities: [:])
    for time in ["00:17", "00:32", "00:47", "01:02", "01:17"] {
        live.apply(LiveBatch(at: "2026-01-01T00:\(time).000Z", changed: []), capacities: [:])
    }
    #expect(live.samples["fern"]?.last?.at == "2026-01-01T00:01:17.000Z")
    #expect(live.samples["fern"]?.compactMap(\.cpu) == [0.12, 0.12, 0.12, 0.12])
    live.apply(try batch("01:18", #""stopped":true"#), capacities: [:])
    live.apply(LiveBatch(at: "2026-01-01T00:01:33.000Z", changed: []), capacities: [:])
    #expect(live.samples.isEmpty)
}

@Test func sandboxCountCanBeUnknownEvenWithRetainedRows() throws {
    let data = Data("""
    {"count":null,"providers":[{"provider":"fly","name":"Fly.io","failure":"Offline","sandboxes":[
        {"id":"pond","name":"Pond","awake":false,"state":"stopped","vcpus":0.5}
    ]}]}
    """.utf8)
    let report = try JSONDecoder().decode(SandboxReport.self, from: data)
    #expect(report.count == nil)
    #expect(report.providers.first?.sandboxes.first?.state == "stopped")
}

@Test func historyDistinguishesTheLatestReadingFromPeriodAndCursorValues() throws {
    let snapshot = MachineSample(at: "2026-01-01T00:09:00.000Z", cpu: 0.5, memory: nil, gpu: 0.47, temperature: 90,
                                 receivedBytesPerSecond: nil, sentBytesPerSecond: nil)
    let bucket = MachineSample(at: "2026-01-01T00:00:00.000Z", cpu: 0.1, memory: 0.8, gpu: nil, temperature: 55,
                               receivedBytesPerSecond: nil, sentBytesPerSecond: nil)
    let first = MachineSample(at: "2025-12-31T23:50:00.000Z", cpu: nil, memory: 0.6, gpu: nil, temperature: 45,
                              receivedBytesPerSecond: nil, sentBytesPerSecond: nil)
    let loading = MachineReadout(samples: [], snapshot: snapshot, live: false)
    #expect(loading.value(\.temperature) == 90)
    let history = MachineReadout(samples: [first, bucket], snapshot: snapshot, live: false)
    #expect(history.snapshot?.temperature == 90)
    #expect(history.value(\.temperature) == 50)
    let end = try #require(instant(snapshot.at))
    let chart = history.chart(\.temperature, until: end.addingTimeInterval(-30), length: 3600)
    #expect(chart.peak == 90)
    #expect(chart.range.upperBound == end.addingTimeInterval(-30))
    #expect(instant(chart.samples.last?.at) == chart.range.upperBound)
    var fast = snapshot
    fast.at = "2026-01-01T02:09:00.000Z"
    let skewed = MachineReadout(samples: [first, bucket], snapshot: fast, live: false)
    let fixed = skewed.chart(\.temperature, until: end, length: 3600)
    #expect(fixed.range.upperBound == end)
    #expect(instant(fixed.samples.last?.at) == end)
    #expect(fixed.peak == 90)
    #expect(chart.samples.map(\.temperature) == [45, 55, 90])
    #expect(history.chart(\.memory, until: end, length: 3600).peak == 0.8)
    var older = snapshot
    older.at = "2025-12-31T23:09:00.000Z"
    let offline = MachineReadout(samples: [first, bucket], snapshot: older, live: false)
    let past = offline.chart(\.temperature, until: end, length: 3600)
    #expect(past.peak == 55)
    #expect(past.samples.map(\.temperature) == [45, 55])
    var coincident = snapshot
    coincident.at = bucket.at
    let same = MachineReadout(samples: [first, bucket], snapshot: coincident, live: false)
    #expect(same.chart(\.temperature, until: end, length: 3600).samples.map(\.temperature) == [45, 90])
    #expect(history.value(\.cpu) == 0.1)
    #expect(history.value(\.gpu) == 0.47)
    #expect(history.chart(\.gpu, until: end, length: 3600).peak == nil)
    let live = MachineReadout(samples: [first, bucket], snapshot: nil, live: true)
    #expect(live.value(\.temperature) == 55)
    #expect(live.chart(\.temperature, until: end, length: 60).peak == nil)
    #expect(chart.selected(at: chart.range.upperBound, gap: 1500)?.temperature == 90)
    let at = try #require(instant(bucket.at))
    let selected = chart.selected(at: at, gap: 1500)
    #expect(selected?.temperature == 55)
    #expect(selected?.gpu == nil)
    #expect(chart.selected(at: at.addingTimeInterval(-1800), gap: 1500) == nil)
    #expect(same.chart(\.temperature, until: end, length: 3600).selected(at: at, gap: 1500)?.temperature == 90)
}

@Test func draggingPastTheFinalOfflineReadingClearsTheSelectedTimestamp() throws {
    let last = MachineSample(at: "2026-01-01T09:45:00.000Z", cpu: 0.4, memory: nil, gpu: nil,
                             temperature: nil, receivedBytesPerSecond: nil, sentBytesPerSecond: nil)
    let at = try #require(instant(last.at))
    let history = MachineReadout(samples: [last], snapshot: last, live: false)
    let chart = history.chart(\.cpu, until: at.addingTimeInterval(900), length: 86400)

    #expect(chart.selected(at: at, gap: 1500)?.at == last.at)
    #expect(chart.selected(at: at.addingTimeInterval(750), gap: 1500)?.at == last.at)
    #expect(chart.selected(at: chart.range.upperBound, gap: 1500) == nil)
}

@Test func historyOnLiveHubsUsesTheLatestReadingBeforeAndAfterTheStreamStarts() throws {
    func sample(_ at: String, _ temperature: Double?) -> MachineSample {
        MachineSample(at: "2026-01-01T00:\(at).000Z", cpu: nil, memory: nil, gpu: nil, temperature: temperature,
                      receivedBytesPerSecond: nil, sentBytesPerSecond: nil)
    }

    let bucket = sample("00:00", 55)
    let baseline = sample("09:00", 90)
    let stream = sample("09:30", 95)
    let until = try #require(instant(baseline.at))
    for (length, gap) in [(3600.0, 150.0), (86400, 1500), (604800, 9000)] {
        for live in [[MachineSample](), [stream]] {
            let latest = MachineReadout.latest(baseline: baseline, stream: live.last)
            let history = MachineReadout(samples: [bucket], snapshot: latest, live: false)
            let chart = history.chart(\.temperature, until: until, length: length)
            let expected = live.isEmpty ? 90.0 : 95.0
            #expect(history.value(\.temperature) == 55)
            #expect(history.snapshot?.temperature == expected)
            #expect(chart.peak == expected)
            #expect(chart.samples.last?.temperature == expected)
            #expect(chart.range.upperBound == until)
            #expect(chart.selected(at: until, gap: gap)?.temperature == expected)
        }
    }
    let boundary = sample("09:35", 70)
    let history = MachineReadout(samples: [bucket, boundary], snapshot: stream, live: false)
    let edge = try #require(instant(boundary.at))
    let chart = history.chart(\.temperature, until: edge, length: 86400)
    #expect(chart.samples.last?.at == stream.at)
    #expect(chart.selected(at: edge, gap: 1500)?.temperature == 95)
    #expect(history.value(\.temperature) == 62.5)
    #expect(MachineReadout.latest(baseline: baseline, stream: bucket)?.temperature == 90)
    #expect(MachineReadout.latest(baseline: baseline, stream: sample("09:30", nil))?.temperature == nil)
}
