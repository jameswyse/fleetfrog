import Foundation
import os
import Testing
@testable import MobileNavigation

private let pond = HubSignIn(origin: "https://pond.example", token: "first")
private let day: TimeInterval = 86_400

private func item(_ id: String, _ texts: [String: String], version: Int = 1) -> LibraryItem {
    let files = texts.keys.sorted().map { listedFile($0, texts[$0] ?? "") }
    return LibraryItem(entry: madeUpEntry(id), version: version, lead: files.first?.path, files: files)
}

private struct Shelf {
    let folder = scratchFolder()
    let clock = OSAllocatedUnfairLock(initialState: Date(timeIntervalSince1970: 1_800_000_000))
    let store: OfflineStore

    init() {
        store = OfflineStore(root: folder) { [clock] in clock.withLock { $0 } }
    }

    var now: Date { clock.withLock { $0 } }
    func wait(days: Double) { clock.withLock { $0 += days * day } }
    func signIn(_ signIn: HubSignIn = pond, account: String = "kit") async throws {
        try await store.signedIn(signIn, account: account, until: now + 30 * day)
    }
    func save(_ id: String, _ texts: [String: String] = ["field.md": "Field notes"], version: Int = 1, as signIn: HubSignIn = pond) async throws {
        try await store.save(item(id, texts, version: version), signIn) { try received(texts[$0.path] ?? "") }
    }
    func names(_ signIn: HubSignIn = pond) async -> [String] { await store.items(signIn).map(\.entry.id) }
    func text(_ path: String, _ contents: String, in id: String, as signIn: HubSignIn = pond) async -> String? {
        guard let copy = await store.copy(of: listedFile(path, contents), in: id, signIn) else { return nil }
        defer { try? FileManager.default.removeItem(at: copy) }
        return try? String(contentsOf: copy, encoding: .utf8)
    }
    func stored() -> [String] {
        (FileManager.default.enumerator(atPath: folder.path)?.allObjects as? [String] ?? []).filter { $0.hasSuffix(".md") }
    }
    func remove() { try? FileManager.default.removeItem(at: folder) }
}

@Test func savedFilesLockThirtyDaysAfterTheLastReply() async throws {
    let shelf = Shelf()
    defer { shelf.remove() }
    try await shelf.signIn()
    try await shelf.save("notes")
    shelf.wait(days: 20)
    await shelf.store.heard(.renewed(until: shelf.now + 30 * day), from: pond)
    shelf.wait(days: 29)
    #expect(await shelf.text("field.md", "Field notes", in: "notes") == "Field notes")
    shelf.wait(days: 2)
    #expect(await shelf.store.access(pond) == .locked)
    #expect(await shelf.names() == [])
    #expect(await shelf.text("field.md", "Field notes", in: "notes") == nil)
    #expect(shelf.stored().count == 1)
    let again = HubSignIn(origin: pond.origin, token: "second")
    try await shelf.signIn(again)
    #expect(await shelf.names(again) == ["notes"])
    #expect(await shelf.names() == [])
}

@Test func anEndedSignInLocksAndADisconnectRemoves() async throws {
    let shelf = Shelf()
    defer { shelf.remove() }
    try await shelf.signIn()
    try await shelf.save("notes")
    await shelf.store.heard(.disconnected, from: HubSignIn(origin: pond.origin, token: "older"))
    #expect(await shelf.names() == ["notes"])
    await shelf.store.heard(.ended, from: pond)
    #expect(await shelf.store.access(pond) == .locked && shelf.stored().count == 1)
    await shelf.store.heard(.disconnected, from: pond)
    #expect(shelf.stored().isEmpty)
    #expect(await shelf.store.access(pond) == .unknown)
}

@Test func signingInAgainKeepsFilesForTheSameAccountOnly() async throws {
    let shelf = Shelf()
    defer { shelf.remove() }
    try await shelf.signIn()
    try await shelf.save("notes")
    try await shelf.store.signInReplaced(pond.origin)
    await shelf.store.heard(.disconnected, from: pond)
    #expect(await shelf.names() == [] && shelf.stored().count == 1)
    let second = HubSignIn(origin: pond.origin, token: "second")
    try await shelf.signIn(second)
    #expect(await shelf.names(second) == ["notes"])
    let other = HubSignIn(origin: pond.origin, token: "third")
    try await shelf.signIn(other, account: "fern")
    #expect(await shelf.names(other) == [] && shelf.stored().isEmpty)
}

@Test(arguments: ["kit", "fern"]) func aRetiredSignInCannotTakeBackTheFiles(from account: String) async throws {
    let shelf = Shelf()
    defer { shelf.remove() }
    let earlier = HubSignIn(origin: pond.origin, token: "earlier")
    try await shelf.signIn(earlier, account: account)
    try await shelf.store.signInReplaced(pond.origin)
    try await shelf.signIn(earlier, account: account)
    await shelf.store.retire(earlier)
    try await shelf.signIn()
    try await shelf.save("notes")
    try await shelf.signIn(earlier, account: account)
    #expect(await shelf.names() == ["notes"])
    #expect(await shelf.store.access(earlier) == .unknown)
}

@Test func aRemovalFoundWithAnotherSignInOrHubDeletesNothing() async throws {
    let shelf = Shelf()
    defer { shelf.remove() }
    let earlier = HubSignIn(origin: pond.origin, token: "earlier")
    let lake = HubSignIn(origin: "https://lake.example", token: "first")
    try await shelf.signIn(earlier, account: "fern")
    for hub in [pond, lake] {
        try await shelf.signIn(hub)
        try await shelf.save("notes", as: hub)
    }
    await shelf.store.remove("notes", earlier)
    await shelf.store.remove("notes", HubSignIn(origin: "https://marsh.example", token: "first"))
    #expect(shelf.stored().count == 2)
    await shelf.store.remove("notes", pond)
    #expect(await shelf.names() == [] && shelf.stored().count == 1)
    #expect(await shelf.names(lake) == ["notes"])
}

@Test func signingOutRemovesOnlyThatHub() async throws {
    let shelf = Shelf()
    defer { shelf.remove() }
    let lake = HubSignIn(origin: "https://lake.example", token: "first")
    for hub in [pond, lake] {
        try await shelf.signIn(hub)
        try await shelf.save("notes", as: hub)
    }
    await shelf.store.keepOnly([lake.origin])
    #expect(await shelf.names() == [] && shelf.stored().count == 1)
    #expect(await shelf.names(lake) == ["notes"])
}

@Test func aFailedUpdateKeepsTheEarlierCopy() async throws {
    let shelf = Shelf()
    defer { shelf.remove() }
    try await shelf.signIn()
    try await shelf.save("notes", ["a.md": "One", "b.md": "Two"])
    await #expect(throws: HubError.connection) {
        try await shelf.store.save(item("notes", ["a.md": "New", "b.md": "Newer"], version: 2), pond) { file in
            guard file.path == "a.md" else { throw HubError.connection }
            return try received("New")
        }
    }
    #expect(await shelf.store.item("notes", pond)?.version == 1)
    #expect(await shelf.text("a.md", "One", in: "notes") == "One")
    try await shelf.save("notes", ["a.md": "New"], version: 2)
    #expect(await shelf.store.item("notes", pond)?.version == 2)
    #expect(shelf.stored().count == 1)
    await shelf.store.remove("notes", pond)
    #expect(shelf.stored().isEmpty)
}

@Test func signingOutWhileSavingLeavesNothingBehind() async throws {
    let shelf = Shelf()
    defer { shelf.remove() }
    try await shelf.signIn()
    await #expect(throws: OfflineError.interrupted) {
        try await shelf.store.save(item("notes", ["a.md": "One", "b.md": "Two"]), pond) { [store = shelf.store] file in
            await store.keepOnly([])
            return try received(file.path == "a.md" ? "One" : "Two")
        }
    }
    #expect((try? FileManager.default.contentsOfDirectory(atPath: shelf.folder.path)) ?? [] == [])
}

@Test func anUnreadableSignInRecordNeverDeletesFiles() async throws {
    let shelf = Shelf()
    defer { shelf.remove() }
    try await shelf.signIn()
    try await shelf.save("notes")
    let paths = FileManager.default.enumerator(atPath: shelf.folder.path)?.allObjects as? [String] ?? []
    let record = shelf.folder.appending(path: try #require(paths.first { $0.hasSuffix("access.json") }))
    await #expect(throws: OfflineError.interrupted) {
        try await shelf.store.save(item("map", ["map.md": "Map"]), pond) { _ in
            try FileManager.default.setAttributes([.posixPermissions: 0], ofItemAtPath: record.path)
            return try received("Map")
        }
    }
    await shelf.store.heard(.disconnected, from: pond)
    try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: record.path)
    #expect(await shelf.names() == ["notes"])
}

@Test func damagedCopiesAreNotUsedAndStayOutOfBackups() async throws {
    let shelf = Shelf()
    defer { shelf.remove() }
    try await shelf.signIn()
    try await shelf.save("notes")
    #expect(try shelf.folder.resourceValues(forKeys: [.isExcludedFromBackupKey]).isExcludedFromBackup == true)
    try Data("Changed".utf8).write(to: shelf.folder.appending(path: try #require(shelf.stored().first)))
    #expect(await shelf.text("field.md", "Field notes", in: "notes") == nil)
    try await shelf.save("notes")
    #expect(await shelf.text("field.md", "Field notes", in: "notes") == "Field notes")
}

@Test func hubRepliesSayWhatHappensToSavedFiles() {
    let until = "2027-01-31T23:59:59.999Z"
    #expect(OfflineStore.Reply(status: 200, expires: until, signIn: nil) == instant(until).map { .renewed(until: $0) })
    #expect(OfflineStore.Reply(status: 401, expires: nil, signIn: nil) == .ended)
    #expect(OfflineStore.Reply(status: 401, expires: nil, signIn: "disconnected") == .disconnected)
    for status in [200, 204, 404, 500, 502] { #expect(OfflineStore.Reply(status: status, expires: nil, signIn: "disconnected") == nil) }
}

@Test func aCopyRemovedWhileItSavesIsNotListed() async throws {
    let shelf = Shelf()
    defer { shelf.remove() }
    try await shelf.signIn()
    await #expect(throws: OfflineError.interrupted) {
        try await shelf.store.save(item("notes", ["a.md": "One", "b.md": "Two"]), pond) { [store = shelf.store] file in
            if file.path == "b.md" { await store.remove("notes", pond) }
            return try received(file.path == "a.md" ? "One" : "Two")
        }
    }
    #expect(await shelf.names() == [] && shelf.stored().isEmpty)
}

@Test func anUnfinishedSaveIsClearedAtTheNextLaunch() async throws {
    let shelf = Shelf()
    defer { shelf.remove() }
    try await shelf.signIn()
    try await shelf.save("notes")
    try await shelf.save("map", ["map.md": "Map"])
    let manifests = (FileManager.default.enumerator(atPath: shelf.folder.path)?.allObjects as? [String] ?? []).filter { $0.hasSuffix("item.json") }
    for path in manifests {
        let place = shelf.folder.appending(path: path)
        if try JSONDecoder().decode(LibraryItem.self, from: Data(contentsOf: place)).entry.id == "map" {
            try FileManager.default.removeItem(at: place)
        }
    }
    #expect(shelf.stored().count == 2)
    let now = shelf.now
    let relaunched = OfflineStore(root: shelf.folder) { now }
    #expect(await relaunched.items(pond).map(\.entry.id) == ["notes"] && shelf.stored().count == 1)
}

@Test func aCopyRemovedDuringItsUpdateStaysRemoved() async throws {
    let shelf = Shelf()
    defer { shelf.remove() }
    try await shelf.signIn()
    try await shelf.save("notes")
    await #expect(throws: OfflineError.interrupted) {
        try await shelf.store.save(item("notes", ["field.md": "New"], version: 2), pond) { [store = shelf.store] _ in
            await store.remove("notes", pond)
            return try received("New")
        }
    }
    #expect(await shelf.names() == [] && shelf.stored().isEmpty)
}

@Test func anUpdateNeverSavesAnItemThatWasRemovedBeforeItStarted() async throws {
    let shelf = Shelf()
    defer { shelf.remove() }
    try await shelf.signIn()
    await #expect(throws: OfflineError.interrupted) {
        try await shelf.store.save(item("notes", ["field.md": "New"], version: 2), pond, updating: true) { _ in try received("New") }
    }
    #expect(await shelf.names() == [] && shelf.stored().isEmpty)
}

@Test func filesTheHubLostStaySavedWhileOthersUpdate() async throws {
    func missing(_ file: LibraryFile) -> LibraryFile {
        LibraryFile(path: file.path, size: file.size, mediaType: file.mediaType, sha256: file.sha256, missing: true, deleted: false, url: nil)
    }
    let shelf = Shelf()
    defer { shelf.remove() }
    try await shelf.signIn()
    try await shelf.save("notes", ["a.md": "One", "b.md": "Two"])
    let saved = try #require(await shelf.store.item("notes", pond))
    let newer = item("notes", ["a.md": "Lost", "b.md": "New", "c.md": "Three"], version: 2)
    let reply = LibraryItem(entry: newer.entry, version: 2, lead: newer.lead, files: [missing(newer.files[0]), newer.files[1], missing(newer.files[2])])
    let kept = reply.keepingFiles(from: saved)
    try await shelf.store.save(kept, pond) { file in
        guard file.path == "b.md" else { throw HubError.connection }
        return try received("New")
    }
    #expect(await shelf.store.item("notes", pond) == kept && reply.keepingFiles(from: kept) == kept)
    #expect(await shelf.text("a.md", "One", in: "notes") == "One")
    #expect(await shelf.text("b.md", "New", in: "notes") == "New")
    #expect(kept.version == 2 && kept.files[2].missing)
}

@Test func aRenamedFileTheHubLostOpensUnderItsNewName() async throws {
    let shelf = Shelf()
    defer { shelf.remove() }
    try await shelf.signIn()
    try await shelf.save("notes", ["a.md": "One", "b.md": "Two"])
    let saved = try #require(await shelf.store.item("notes", pond))
    let renamed = listedFile("walks/track.md", "One")
    let lost = LibraryFile(path: renamed.path, size: renamed.size, mediaType: renamed.mediaType, sha256: renamed.sha256, missing: true, deleted: false, url: nil)
    let kept = LibraryItem(entry: saved.entry, version: 2, lead: lost.path, files: [lost, saved.files[1]]).keepingFiles(from: saved)
    try await shelf.store.save(kept, pond) { [store = shelf.store] file in
        guard let copy = await store.copy(of: file, in: "notes", pond) else { throw HubError.missing }
        return copy
    }
    #expect(kept.files[0].path == "walks/track.md" && !kept.files[0].missing)
    #expect(await shelf.text("walks/track.md", "One", in: "notes") == "One")
    #expect(await shelf.text("b.md", "Two", in: "notes") == "Two")
}

@Test func lostFilesMatchTheirSavedCopyByItemBeforePath() throws {
    func file(_ path: String, _ sha: String, id: String?, missing: Bool = false) -> LibraryFile {
        LibraryFile(path: path, size: 3, mediaType: "text/markdown", sha256: sha, missing: missing, deleted: false, url: nil, itemId: id)
    }
    func holding(_ files: [LibraryFile]) -> LibraryItem {
        LibraryItem(entry: madeUpEntry("notes"), version: 1, lead: nil, files: files)
    }
    let saved = holding([file("a.md", "first", id: "one")])
    let renamed = holding([file("b.md", "edited", id: "one", missing: true)]).keepingFiles(from: saved).files[0]
    #expect(renamed.path == "b.md" && renamed.sha256 == "first" && !renamed.missing)
    let unrelated = holding([file("a.md", "other", id: "two", missing: true)])
    #expect(unrelated.keepingFiles(from: saved) == unrelated)
    #expect(!holding([file("a.md", "other", id: nil, missing: true)]).keepingFiles(from: saved).files[0].missing)
    #expect(try JSONDecoder().decode(LibraryItem.self, from: JSONEncoder().encode(saved)) == saved)
    let listed = #"{"id":"one","version":3,"path":"a.md","size":3,"mediaType":"text/markdown","sha256":null,"missing":true,"deleted":false,"url":null}"#
    #expect(try JSONDecoder().decode(LibraryFile.self, from: Data(listed.utf8)).itemId == "one")
}

@Test func aRenamedFileLeavesNoCopyUnderItsOldName() async throws {
    let shelf = Shelf()
    defer { shelf.remove() }
    try await shelf.signIn()
    try await shelf.save("notes", ["a.md": "One", "walks/a.md": "One", "b.md": "Two", "STRASSE.md": "Three"])
    try await shelf.save("notes", ["track.md": "One", "B.md": "Two", "straße.md": "Three"], version: 2)
    #expect(await shelf.text("track.md", "One", in: "notes") == "One")
    #expect(await shelf.text("B.md", "Two", in: "notes") == "Two")
    #expect(await shelf.text("straße.md", "Three", in: "notes") == "Three")
    #expect(shelf.stored().count == 3)
}

@Test func aFileDeletedOnTheHubIsNotKept() {
    let saved = item("notes", ["a.md": "One", "b.md": "Two"])
    let deleted = LibraryFile(path: "a.md", size: 3, mediaType: "text/markdown", sha256: nil, missing: true, deleted: true, url: nil)
    let reply = LibraryItem(entry: saved.entry, version: 2, lead: "b.md", files: [deleted, saved.files[1]])
    #expect(reply.keepingFiles(from: saved) == reply)
}

@Test func aChosenPictureIsSavedLockedAndReplacedWithItsFile() async throws {
    let shelf = Shelf()
    defer { shelf.remove() }
    try await shelf.signIn()
    func save(_ address: String?, _ picture: String?, updating: Bool = false) async throws -> LibraryEntry {
        var entry = madeUpEntry("notes")
        entry.iconUrl = address
        let file = listedFile("field.md", "Field notes")
        try await shelf.store.save(LibraryItem(entry: entry, version: 1, lead: file.path, files: [file]), pond,
                                   updating: updating) { _ in try received("Field notes") }
        if let picture { try await shelf.store.saveIcon(Data(picture.utf8), of: entry, pond) }
        return entry
    }
    let heron = try await save("/mobile/v1/library/icons/image:heron", "Heron")
    #expect(await shelf.store.icon(of: heron, pond) == Data("Heron".utf8))
    let otter = try await save("/mobile/v1/library/icons/image:otter", "Otter", updating: true)
    #expect(await shelf.store.icon(of: otter, pond) == Data("Otter".utf8))
    #expect(await shelf.store.icon(of: heron, pond) == nil)
    shelf.wait(days: 31)
    #expect(await shelf.store.icon(of: otter, pond) == nil)
    try await shelf.signIn()
    #expect(await shelf.store.icon(of: otter, pond) == Data("Otter".utf8))
    _ = try await save(nil, nil, updating: true)
    #expect(await shelf.store.icon(of: otter, pond) == nil)
    await shelf.store.remove("notes", pond)
    try await shelf.store.saveIcon(Data("Otter".utf8), of: otter, pond)
    #expect(await shelf.store.icon(of: otter, pond) == nil)
}

@Test func anOpenFileFollowsItsRenameAndKeepsItsPlaceWhenOthersChange() {
    func file(_ path: String, _ sha: String, id: String?) -> LibraryFile {
        LibraryFile(path: path, size: 3, mediaType: path.hasSuffix(".md") ? "text/markdown" : "text/css", sha256: sha,
                    missing: false, deleted: false, url: nil, itemId: id)
    }
    func holding(_ files: [LibraryFile], version: Int) -> LibraryItem {
        LibraryItem(entry: madeUpEntry("site"), version: version, lead: nil, files: files)
    }
    let shore = file("shore.css", "sand", id: "one"), notes = file("notes.md", "walk", id: "two")
    let first = holding([shore, notes], version: 1)
    let renamed = holding([file("shore.css", "rock", id: "three"), file("beach.css", "sand", id: "one"), notes], version: 2)
    #expect(renamed.current(shore)?.path == "beach.css")
    #expect(renamed.current(file("shore.css", "sand", id: nil))?.sha256 == "rock")
    #expect(holding([notes], version: 3).current(shore) == nil)
    let added = holding([shore, notes, file("new.css", "kelp", id: "four")], version: 2)
    #expect(added.readingID(of: shore) == first.readingID(of: shore))
    #expect(added.readingID(of: notes) != first.readingID(of: notes))
    #expect(renamed.readingID(of: file("shore.css", "rock", id: "one")) != first.readingID(of: shore))
}
