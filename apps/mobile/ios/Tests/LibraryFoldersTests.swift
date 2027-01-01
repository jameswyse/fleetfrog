import Foundation
import Testing
@testable import MobileNavigation

@MainActor private func shown(_ folders: LibraryFolders) -> [String] {
    folders.rows.map { row in
        let name = switch row.content {
        case .entry(let entry): entry.id
        case .empty: "(empty)"
        case .more(let pager): pager.problem == nil ? "(more)" : "(problem)"
        }
        return String(repeating: "-", count: row.depth) + name
    }
}

@MainActor @Test func foldersOpenInPlaceAndPageSeparately() async {
    var online = true
    let folders = LibraryFolders { folder, cursor in
        guard online else { throw HubError.connection }
        switch (folder, cursor) {
        case (nil, nil): return LibraryPage(rows: [madeUpEntry("Maps", folder: true), madeUpEntry("Plans", folder: true)], next: nil)
        case ("Maps", nil): return LibraryPage(rows: [madeUpEntry("Coast", folder: true), madeUpEntry("a")], next: "2")
        case ("Maps", "2"): return LibraryPage(rows: [madeUpEntry("b")], next: nil)
        default: return LibraryPage(rows: [], next: nil)
        }
    }
    #expect(shown(folders) == ["(more)"])
    await folders.reload()
    #expect(shown(folders) == ["Maps", "Plans"])
    await folders.toggle(madeUpEntry("Maps", folder: true))
    await folders.toggle(madeUpEntry("Coast", folder: true))
    #expect(shown(folders) == ["Maps", "-Coast", "--(empty)", "-a", "-(more)", "Plans"])
    guard case .more(let pager) = folders.rows[4].content else { Issue.record("Expected another page"); return }
    await pager.loadMore()
    #expect(shown(folders) == ["Maps", "-Coast", "--(empty)", "-a", "-b", "Plans"])
    await folders.refresh()
    #expect(shown(folders) == ["Maps", "-Coast", "--(empty)", "-a", "-b", "Plans"])
    await folders.reload()
    #expect(shown(folders) == ["Maps", "-Coast", "--(empty)", "-a", "-(more)", "Plans"])
    online = false
    await folders.toggle(madeUpEntry("Plans", folder: true))
    #expect(shown(folders).suffix(2) == ["Plans", "-(problem)"])
    await folders.toggle(madeUpEntry("Maps", folder: true))
    #expect(shown(folders) == ["Maps", "Plans", "-(problem)"])
    #expect(Set(folders.rows.map(\.id)).count == folders.rows.count)
}

@MainActor @Test func refreshingStopsAtTheFirstLostConnection() async {
    var online = true
    var asked: [String?] = []
    var missing: String?
    let folders = LibraryFolders { folder, _ in
        asked.append(folder)
        guard online else { throw HubError.connection }
        if folder != nil && folder == missing { throw HubError.missing }
        return LibraryPage(rows: folder == nil ? [madeUpEntry("Maps", folder: true), madeUpEntry("Plans", folder: true)] : [], next: nil)
    }
    await folders.reload()
    await folders.toggle(madeUpEntry("Maps", folder: true))
    await folders.toggle(madeUpEntry("Plans", folder: true))
    asked = []
    missing = "Plans"
    await folders.reload()
    #expect(asked.count == 3)
    asked = []
    online = false
    await folders.reload()
    #expect(asked == [nil])
    #expect(shown(folders) == ["Maps", "-(empty)", "Plans", "-(problem)", "(problem)"])
}

@MainActor @Test func reopeningAFolderShowsWhatItHeldThenRefreshesOnceItIsOld() async {
    var asked: [String?] = []
    var file = "old"
    var time = Date(timeIntervalSince1970: 0)
    let folders = LibraryFolders(now: { time }) { folder, _ in
        asked.append(folder)
        switch folder {
        case nil: return LibraryPage(rows: [madeUpEntry("Maps", folder: true), madeUpEntry("Coast", folder: true)], next: nil)
        case "Maps": return LibraryPage(rows: [madeUpEntry("Coast", folder: true)], next: nil)
        default: return LibraryPage(rows: [madeUpEntry(file)], next: nil)
        }
    }
    await folders.reload()
    await folders.toggle(madeUpEntry("Maps", folder: true))
    await folders.toggle(madeUpEntry("Coast", folder: true))
    asked = []
    await folders.reload()
    #expect(asked.count == 3)
    await folders.toggle(madeUpEntry("Maps", folder: true))
    file = "new"
    asked = []
    await folders.toggle(madeUpEntry("Maps", folder: true))
    #expect(asked.isEmpty)
    #expect(shown(folders) == ["Maps", "-Coast", "--old", "Coast", "-old"])
    await folders.toggle(madeUpEntry("Maps", folder: true))
    time += LibraryFolders.freshFor
    await folders.toggle(madeUpEntry("Maps", folder: true))
    #expect(asked == ["Maps", "Coast"])
    #expect(shown(folders) == ["Maps", "-Coast", "--new", "Coast", "-new"])
}

@MainActor private final class HeldReads {
    private(set) var asked: [String?] = []
    private var held: [String?: [CheckedContinuation<Void, Never>]] = [:]

    func wait(_ folder: String?) async {
        asked.append(folder)
        if folder != nil { await withCheckedContinuation { held[folder, default: []].append($0) } }
    }

    func answer(_ folder: String) async {
        held.removeValue(forKey: folder)?.forEach { $0.resume() }
        await settle()
    }
}

@MainActor private func settle() async {
    for _ in 0..<20 { await Task.yield() }
}

@MainActor private func heldFolders(_ reads: HeldReads, names: [String] = ["Maps", "Plans", "Tides"],
                                    now: @escaping () -> Date = Date.init,
                                    online: @escaping () -> Bool = { true }) async -> LibraryFolders {
    let folders = LibraryFolders(now: now) { folder, _ in
        await reads.wait(folder)
        guard online() else { throw HubError.connection }
        return LibraryPage(rows: folder == nil ? names.map { madeUpEntry($0, folder: true) } : [madeUpEntry("in " + (folder ?? ""))], next: nil)
    }
    await folders.reload()
    return folders
}

@MainActor @Test func foldersOnScreenAreReadAheadTwoAtATime() async {
    let reads = HeldReads()
    let folders = await heldFolders(reads)
    for name in ["Maps", "Plans", "Tides"] { folders.appeared(madeUpEntry(name, folder: true)) }
    folders.appeared(madeUpEntry("Maps", folder: true))
    folders.appeared(madeUpEntry("a file"))
    await settle()
    #expect(reads.asked == [nil, "Maps", "Plans"])
    await reads.answer("Maps")
    #expect(reads.asked == [nil, "Maps", "Plans", "Tides"])
    await reads.answer("Plans")
    await reads.answer("Tides")
    await folders.toggle(madeUpEntry("Tides", folder: true))
    #expect(reads.asked.count == 4)
    #expect(shown(folders) == ["Maps", "Plans", "Tides", "-in Tides"])
}

@MainActor @Test func foldersThatLeaveTheScreenAreNotReadAhead() async {
    let reads = HeldReads()
    let folders = await heldFolders(reads)
    for name in ["Maps", "Plans", "Tides"] { folders.appeared(madeUpEntry(name, folder: true)) }
    folders.disappeared(madeUpEntry("Tides", folder: true))
    await settle()
    await reads.answer("Maps")
    await reads.answer("Plans")
    #expect(reads.asked == [nil, "Maps", "Plans"])
}

@MainActor @Test func aTappedFolderWaitsForTheReadAlreadyUnderWay() async {
    let reads = HeldReads()
    let folders = await heldFolders(reads)
    let maps = madeUpEntry("Maps", folder: true)
    folders.appeared(maps)
    await settle()
    let tap = Task { await folders.toggle(maps) }
    await settle()
    #expect(folders.isOpen(maps) && folders.isLoading(maps))
    #expect(shown(folders) == ["Maps", "Plans", "Tides"])
    await reads.answer("Maps")
    await tap.value
    #expect(!folders.isLoading(maps))
    #expect(reads.asked == [nil, "Maps"])
    #expect(shown(folders) == ["Maps", "-in Maps", "Plans", "Tides"])
}

@MainActor @Test func tappingAgainBeforeAFolderArrivesLeavesItClosed() async {
    let reads = HeldReads()
    let folders = await heldFolders(reads)
    let maps = madeUpEntry("Maps", folder: true)
    let first = Task { await folders.toggle(maps) }
    await settle()
    await folders.toggle(maps)
    #expect(!folders.isOpen(maps))
    await reads.answer("Maps")
    await first.value
    #expect(shown(folders) == ["Maps", "Plans", "Tides"])
    await folders.toggle(maps)
    #expect(reads.asked == [nil, "Maps"])
    #expect(shown(folders) == ["Maps", "-in Maps", "Plans", "Tides"])
}

@MainActor @Test func lowDataModeReadsAFolderOnlyWhenItIsTapped() async {
    let reads = HeldReads()
    let folders = await heldFolders(reads)
    let maps = madeUpEntry("Maps", folder: true)
    folders.allowReadingAhead(false)
    folders.appeared(maps)
    folders.appeared(madeUpEntry("Plans", folder: true))
    await settle()
    #expect(reads.asked == [nil])
    let tap = Task { await folders.toggle(maps) }
    await settle()
    await reads.answer("Maps")
    await tap.value
    #expect(reads.asked == [nil, "Maps"])
    folders.allowReadingAhead(true)
    await settle()
    #expect(reads.asked == [nil, "Maps", "Plans"])
}

@MainActor @Test func refreshingLeavesClosedFoldersToBeReadWhenTheyAreOpened() async {
    var asked: [String?] = []
    var file = "old"
    let folders = LibraryFolders { folder, _ in
        asked.append(folder)
        return LibraryPage(rows: folder == nil ? ["Maps", "Plans"].map { madeUpEntry($0, folder: true) } : [madeUpEntry(file)], next: nil)
    }
    await folders.reload()
    let maps = madeUpEntry("Maps", folder: true), plans = madeUpEntry("Plans", folder: true)
    folders.appeared(maps)
    folders.appeared(plans)
    await settle()
    folders.disappeared(plans)
    file = "new"
    asked = []
    await folders.refresh()
    await settle()
    #expect(asked == [nil])
    await folders.toggle(maps)
    #expect(asked == [nil, "Maps"])
    await folders.toggle(plans)
    #expect(asked == [nil, "Maps", "Plans"])
    #expect(shown(folders) == ["Maps", "-new", "Plans", "-new"])
}

@MainActor @Test func refreshingReadsAheadTheFoldersOnScreenThatHoldNothing() async {
    var asked: [String?] = []
    var online = false
    let folders = LibraryFolders { folder, _ in
        asked.append(folder)
        if folder != nil && !online { throw HubError.connection }
        return LibraryPage(rows: folder == nil ? ["Maps", "Plans", "Tides"].map { madeUpEntry($0, folder: true) } : [madeUpEntry("a")], next: nil)
    }
    await folders.reload()
    for name in ["Maps", "Plans", "Tides"] { folders.appeared(madeUpEntry(name, folder: true)) }
    await settle()
    online = true
    asked = []
    await folders.refresh()
    await settle()
    #expect(asked.count == 4)
    asked = []
    await folders.refresh()
    await settle()
    #expect(asked == [nil])
}

@MainActor @Test func aFolderStillBeingReadWhenARefreshLandsOpensWithItsRows() async {
    let reads = HeldReads()
    let folders = await heldFolders(reads)
    let maps = madeUpEntry("Maps", folder: true)
    folders.appeared(maps)
    await settle()
    folders.disappeared(maps)
    await folders.refresh()
    folders.appeared(maps)
    let tap = Task { await folders.toggle(maps) }
    await settle()
    await reads.answer("Maps")
    await tap.value
    #expect(reads.asked == [nil, "Maps", nil])
    #expect(shown(folders) == ["Maps", "-in Maps", "Plans", "Tides"])
}

@MainActor @Test func aFolderWaitingToBeReadAgainOpensWithWhatItHeldAndIsReadOnce() async {
    let reads = HeldReads()
    var time = Date(timeIntervalSince1970: 0)
    let folders = await heldFolders(reads, now: { time })
    let maps = madeUpEntry("Maps", folder: true), plans = madeUpEntry("Plans", folder: true), tides = madeUpEntry("Tides", folder: true)
    for round in 0..<2 {
        for folder in [maps, plans, tides] {
            folders.disappeared(folder)
            folders.appeared(folder)
        }
        await settle()
        if round == 0 {
            for name in ["Maps", "Plans", "Tides"] { await reads.answer(name) }
            time += LibraryFolders.freshFor
        }
    }
    #expect(reads.asked == [nil, "Maps", "Plans", "Tides", "Maps", "Plans"])
    let waiting = Task { await folders.toggle(tides) }
    let underWay = Task { await folders.toggle(maps) }
    await settle()
    #expect(shown(folders) == ["Maps", "-in Maps", "Plans", "Tides", "-in Tides"])
    for name in ["Maps", "Plans", "Tides"] { await reads.answer(name) }
    await waiting.value
    await underWay.value
    #expect(reads.asked == [nil, "Maps", "Plans", "Tides", "Maps", "Plans", "Tides"])
}

@MainActor @Test func aFolderWhoseLastReadFailedOpensWithWhatItHeldAndTriesAgain() async {
    let reads = HeldReads()
    var time = Date(timeIntervalSince1970: 0)
    var online = true
    let folders = await heldFolders(reads, now: { time }, online: { online })
    let maps = madeUpEntry("Maps", folder: true)
    folders.appeared(maps)
    await settle()
    await reads.answer("Maps")
    time += LibraryFolders.freshFor
    online = false
    folders.disappeared(maps)
    folders.appeared(maps)
    await settle()
    await reads.answer("Maps")
    online = true
    let tap = Task { await folders.toggle(maps) }
    await settle()
    #expect(shown(folders) == ["Maps", "-in Maps", "Plans", "Tides"])
    await reads.answer("Maps")
    await tap.value
    #expect(reads.asked == [nil, "Maps", "Maps", "Maps"])
    #expect(shown(folders) == ["Maps", "-in Maps", "Plans", "Tides"])
}

@MainActor @Test func readingAheadStopsAtTheFirstLostConnection() async {
    var asked: [String?] = []
    let folders = LibraryFolders { folder, _ in
        asked.append(folder)
        if folder != nil { throw HubError.connection }
        return LibraryPage(rows: ["Maps", "Plans", "Tides"].map { madeUpEntry($0, folder: true) }, next: nil)
    }
    await folders.reload()
    for name in ["Maps", "Plans", "Tides"] { folders.appeared(madeUpEntry(name, folder: true)) }
    await settle()
    #expect(asked.count == 3)
    #expect(shown(folders) == ["Maps", "Plans", "Tides"])
    await folders.toggle(madeUpEntry("Tides", folder: true))
    #expect(shown(folders) == ["Maps", "Plans", "Tides", "-(problem)"])
}

@MainActor @Test func searchResultsMayRepeatWhatAFolderHolds() async {
    let results = LibraryFolders { folder, _ in
        LibraryPage(rows: folder == nil ? [madeUpEntry("Maps", folder: true), madeUpEntry("a")] : [madeUpEntry("a")], next: nil)
    }
    await results.reload()
    await results.toggle(madeUpEntry("Maps", folder: true))
    #expect(shown(results) == ["Maps", "-a", "a"])
    #expect(Set(results.rows.map(\.id)).count == 3)
}

@Test func recentFilesKeepTheirOrderWithinEachPeriod() throws {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = try #require(TimeZone(identifier: "Australia/Brisbane"))
    let now = try #require(instant("2027-01-01T01:00:00.000Z"))
    func activity(_ at: String, _ count: Int = 1, kind: String = "image") -> LibraryRecent.Activity {
        let contents = LibraryEntry.Contents(version: 1, kind: kind, size: 1, files: 1, missing: false, savedAt: at, lead: nil)
        let entry = LibraryEntry(id: at, name: at, project: nil, path: [], pinned: false, changedAt: at, folder: nil, contents: contents, previewUrl: nil)
        return .init(at: at, why: "saved", entries: Array(repeating: entry, count: count))
    }
    let days = ["2026-12-31T14:00:00.000Z", "2026-12-31T13:59:00.000Z", "2026-12-25T02:00:00.000Z", "2026-12-24T02:00:00.000Z",
                "2026-12-02T02:00:00.000Z", "2026-12-01T02:00:00.000Z"]
    let periods = LibraryRecent(rows: days.map { activity($0) }).periods(now: now, calendar: calendar)
    #expect(periods.map(\.id) == ["Today", "Yesterday", "Previous 7 days", "Previous 30 days", "Earlier"])
    #expect(periods.map { $0.rows.map(\.at) } == [[days[0]], [days[1]], [days[2]], [days[3], days[4]], [days[5]]])
    #expect(activity(days[0], 3).groupName == "3 images")
    #expect(activity(days[0], 2, kind: "document").groupName == "2 files")
}

@Test func searchSendsOnlyWhatWasChosen() throws {
    func body(_ search: LibrarySearch?) throws -> String {
        let encoder = JSONEncoder()
        encoder.outputFormatting = .sortedKeys
        return String(decoding: try encoder.encode(try #require(search)), as: UTF8.self)
    }
    #expect(LibrarySearch(text: " \n\0", kind: nil) == nil)
    #expect(try body(LibrarySearch(text: " tide ", kind: nil)) == #"{"q":"tide"}"#)
    var images = try #require(LibrarySearch(text: "", kind: .images))
    images.after = "x.y"
    #expect(try body(images) == #"{"after":"x.y","kinds":["image","gallery"]}"#)
    #expect(try #require(LibrarySearch(text: String(repeating: "a", count: 300), kind: nil)?.q).count == 240)
}
