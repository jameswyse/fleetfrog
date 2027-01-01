import CryptoKit
import Foundation
import Testing
@testable import MobileNavigation

func checksum(_ text: String) -> String {
    SHA256.hash(data: Data(text.utf8)).map { String(format: "%02x", $0) }.joined()
}

func listedFile(_ path: String, _ text: String, type: String = "text/plain", missing: Bool = false, sha256: String? = nil) -> LibraryFile {
    LibraryFile(path: path, size: text.utf8.count, mediaType: type, sha256: sha256 ?? checksum(text),
                missing: missing, deleted: false, url: "/mobile/v1/library/items/made-up/1/contents/file")
}

func scratchFolder() -> URL { FileManager.default.temporaryDirectory.appending(path: "library-tests-" + UUID().uuidString) }

func received(_ text: String) throws -> URL {
    let url = scratchFolder()
    try Data(text.utf8).write(to: url)
    return url
}

private actor Downloads {
    private(set) var count = 0
    private var replies: [String]
    init(_ replies: [String]) { self.replies = replies }

    func next() throws -> URL {
        count += 1
        guard !replies.isEmpty else { throw URLError(.notConnectedToInternet) }
        return try received(replies.removeFirst())
    }
}

@Test func filesOpenOnlyWhenTheChecksumMatches() async throws {
    let folder = scratchFolder()
    defer { try? FileManager.default.removeItem(at: folder) }
    let downloads = Downloads(["Changed on the way", "Field notes"])
    let files = ItemFiles([listedFile("notes/field.md", "Field notes")], in: folder) { _ in try await downloads.next() }
    await #expect(throws: LibraryFileError.damaged) { try await files.open("notes/field.md") }
    async let first = files.open("notes/field.md")
    async let second = files.open("notes/field.md")
    let (one, two) = try await (first, second)
    #expect(one == two && one.lastPathComponent == "field.md")
    #expect(try String(contentsOf: one, encoding: .utf8) == "Field notes")
    #expect(await downloads.count == 2)
}

@Test func storedFilesAreCheckedBeforeReuse() async throws {
    let folder = scratchFolder()
    defer { try? FileManager.default.removeItem(at: folder) }
    let file = listedFile("field.md", "Field notes")
    let downloads = Downloads(["Field notes", "Field notes"])
    let place = try await ItemFiles([file], in: folder) { _ in try await downloads.next() }.open("field.md")
    _ = try await ItemFiles([file], in: folder) { _ in try await downloads.next() }.open("field.md")
    #expect(await downloads.count == 1)
    try Data("Changed on disk".utf8).write(to: place)
    _ = try await ItemFiles([file], in: folder) { _ in try await downloads.next() }.open("field.md")
    #expect(await downloads.count == 2)
    #expect(try String(contentsOf: place, encoding: .utf8) == "Field notes")
}

@Test func filesOutsideTheManifestAreRefused() async {
    let files = ItemFiles([
        listedFile("index.html", "Home"),
        listedFile("gone.html", "Gone", missing: true),
        listedFile("..", "Parent"),
        listedFile("escape.html", "Escape", sha256: "../../escape")
    ], in: scratchFolder()) { _ in try received("Home") }
    for path in ["../index.html", "secret.txt", "", "gone.html", "..", "escape.html"] {
        await #expect(throws: LibraryFileError.unavailable) { try await files.open(path) }
    }
}

@Test func itemsOpenAtTheirLeadFile() throws {
    let reply = """
    {"entry":{"id":"a","name":"Shore guide","description":null,"parent":null,"project":null,"path":["Orchard"],"pinned":false,
    "changedAt":"2026-12-31T00:00:00.000Z","folder":{"keepTogether":true,"opensTo":null,"files":3},
    "contents":{"version":2,"kind":"KIND","size":9,"files":3,"missing":false,"lead":null,"savedAt":"2026-12-31T00:00:00.000Z"},
    "previewUrl":null},"version":2,"lead":"b.png","files":[
    {"id":null,"version":null,"path":"a.png","size":3,"mediaType":"image/png","sha256":null,"missing":false,"deleted":false,"url":null},
    {"id":null,"version":null,"path":"b.png","size":3,"mediaType":"image/png","sha256":null,"missing":false,"deleted":false,"url":null},
    {"id":null,"version":null,"path":"old.png","size":3,"mediaType":"image/png","sha256":null,"missing":false,"deleted":true,"url":null}]}
    """
    let website = try JSONDecoder().decode(LibraryItem.self, from: Data(reply.replacing("KIND", with: "website").utf8))
    #expect(website.opening == .file(website.files[1]))
    let gallery = try JSONDecoder().decode(LibraryItem.self, from: Data(reply.replacing("KIND", with: "gallery").utf8))
    #expect(gallery.opening == .images(Array(gallery.files.prefix(2))))
}

@Test func onlyTheHubsOwnReasonMeansAnItemWasRemoved() {
    let reason = Data(#"{"reason":"LibraryItemUnavailable"}"#.utf8)
    #expect(libraryItemRemoved(status: 404, body: reason))
    for (status, body) in [(404, Data()), (404, Data("Not found".utf8)), (404, Data(#"{"reason":"Other"}"#.utf8)),
                           (401, reason), (503, reason), (200, reason)] {
        #expect(!libraryItemRemoved(status: status, body: body))
    }
}

@Test func binaryFilesAreNotShownAsText() {
    #expect(readableText(Data("\u{FEFF}let tide = 1".utf8)) == "let tide = 1")
    #expect(readableText(Data([0x50, 0x4B, 0, 4])) == nil)
    #expect(readableText(Data([0xFF, 0xFE])) == nil)
}
