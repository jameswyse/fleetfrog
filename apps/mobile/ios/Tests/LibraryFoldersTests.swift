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

@MainActor @Test func reopeningAFolderRefreshesWhatIsOpenInsideItOnce() async {
    var asked: [String?] = []
    var file = "old"
    let folders = LibraryFolders { folder, _ in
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
    await folders.toggle(madeUpEntry("Maps", folder: true))
    #expect(shown(folders) == ["Maps", "-Coast", "--new", "Coast", "-new"])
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
