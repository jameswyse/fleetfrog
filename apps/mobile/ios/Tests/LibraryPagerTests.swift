import Foundation
import Testing
@testable import MobileNavigation

func madeUpEntry(_ id: String, folder: Bool = false) -> LibraryEntry {
    LibraryEntry(id: id, name: id, project: nil, path: [], pinned: false, changedAt: "2026-12-31T00:00:00.000Z",
                 folder: folder ? .init(keepTogether: false, files: 1) : nil, contents: nil, previewUrl: nil)
}

@MainActor @Test func pagesPassTheCursorBackUnchanged() async {
    var asked: [String?] = []
    let pager = LibraryPager { cursor in
        asked.append(cursor)
        return cursor == nil ? LibraryPage(rows: [madeUpEntry("a"), madeUpEntry("b")], next: "x+/=.y")
            : LibraryPage(rows: [madeUpEntry("b"), madeUpEntry("c")], next: nil)
    }
    await pager.reload()
    await pager.loadMore()
    await pager.loadMore()
    #expect(asked == [nil, "x+/=.y"])
    #expect(pager.rows?.map(\.id) == ["a", "b", "c"])
    #expect(LibraryPage.query(after: "x+/=.y") == "?after=x%2B%2F%3D%2Ey")
}

@MainActor @Test func refusedCursorsRestartFromTheFirstPage() async {
    var asked: [String?] = []
    let pager = LibraryPager { cursor in
        asked.append(cursor)
        if cursor != nil { throw HubError.cursor }
        return LibraryPage(rows: [madeUpEntry(asked.count == 1 ? "old" : "new")], next: asked.count == 1 ? "stale" : nil)
    }
    await pager.reload()
    await pager.loadMore()
    #expect(asked == [nil, "stale", nil])
    #expect(pager.rows?.map(\.id) == ["new"])
    #expect(pager.next == nil && pager.problem == nil)
}

@MainActor @Test func failedPagesKeepEarlierRowsAndRetry() async {
    var online = true
    let pager = LibraryPager { cursor in
        guard online else { throw HubError.connection }
        return LibraryPage(rows: [madeUpEntry(cursor ?? "first")], next: cursor == nil ? "second" : nil)
    }
    await pager.reload()
    online = false
    await pager.loadMore()
    #expect(pager.rows?.map(\.id) == ["first"] && pager.problem != nil && pager.next == "second")
    online = true
    await pager.loadMore()
    #expect(pager.rows?.map(\.id) == ["first", "second"] && pager.problem == nil)
}

@MainActor @Test func retryRepeatsTheRequestThatFailed() async {
    var asked: [String?] = []
    var online = true
    let pager = LibraryPager { cursor in
        asked.append(cursor)
        guard online else { throw HubError.connection }
        return LibraryPage(rows: [madeUpEntry(cursor ?? "first")], next: "more")
    }
    await pager.reload()
    online = false
    await pager.reload()
    online = true
    await pager.retry()
    #expect(asked == [nil, nil, nil])
    online = false
    await pager.loadMore()
    online = true
    await pager.retry()
    #expect(asked == [nil, nil, nil, "more", "more"])
}

@Test func documentLinksStayInsideTheItem() {
    let files = [listedFile("guide/map 1.png", "Map"), listedFile("cover.png", "Cover")]
    #expect(linkedFile("map%201.png", from: "guide/read.md", in: files)?.path == "guide/map 1.png")
    #expect(linkedFile("./../cover.png?raw=1", from: "guide/read.md", in: files)?.path == "cover.png")
    for link in ["../../cover.png", "https://example.test/cover.png", "/cover.png", "file:cover.png", "", "none.png"] {
        #expect(linkedFile(link, from: "guide/read.md", in: files) == nil)
    }
}

@Test func versionsAreReadAsTheHubSendsThem() throws {
    let body = #"{"rows":[{"version":3,"kind":"document","size":1024,"files":1,"missing":false,"savedAt":"2027-01-01T12:00:00.000Z","note":"New scale","by":null}],"next":"3"}"#
    let page = try JSONDecoder().decode(HubPage<LibraryVersion>.self, from: Data(body.utf8))
    #expect(page.rows == [LibraryVersion(version: 3, savedAt: "2027-01-01T12:00:00.000Z", missing: false, note: "New scale", by: nil)])
    #expect(page.next == "3")
}
