import Foundation

struct LibraryEntry: Codable, Identifiable, Hashable, Sendable {
    let id: String
    var name: String
    let project: String?
    let path: [String]
    var pinned: Bool
    let changedAt: String
    let folder: Folder?
    let contents: Contents?
    let previewUrl: String?
    var icon, iconUrl, parent, description: String?
    var archived: Archived?

    struct Archived: Codable, Hashable, Sendable {}

    struct Folder: Codable, Hashable, Sendable {
        let keepTogether: Bool
        let files: Int
    }

    struct Contents: Codable, Hashable, Sendable {
        let version: Int
        let kind: String
        let size, files: Int
        let missing: Bool
        let savedAt: String
        let lead: Lead?
    }

    struct Lead: Codable, Hashable, Sendable {
        let path: String
        let size: Int
        let mediaType: String
    }

    var opensAsFolder: Bool { folder?.keepTogether == false }
    var isProjectFolder: Bool { folder != nil && project != nil && path.isEmpty }
}

struct LibraryItem: Codable, Equatable, Sendable {
    var entry: LibraryEntry
    let version: Int?
    let lead: String?
    let files: [LibraryFile]

    var opening: Opening {
        let present = files.filter { !$0.deleted }
        guard let file = present.first(where: { $0.path == lead }) ?? present.first else { return .nothing }
        let images = present.filter { $0.viewer == .image || $0.viewer == .drawing }
        return entry.contents?.kind == "gallery" && images.count > 1 ? .images(images) : .file(file)
    }

    func current(_ file: LibraryFile) -> LibraryFile? {
        let present = files.filter { !$0.deleted }
        return present.first { $0.itemId != nil && $0.itemId == file.itemId } ?? present.first { $0.path == file.path }
    }

    func readingID(of file: LibraryFile) -> [String?] {
        let usesOtherFiles = [.website, .markdown].contains(file.viewer)
        return [file.path, file.sha256, usesOtherFiles ? version.map(String.init) : nil]
    }

    func keepingFiles(from saved: LibraryItem) -> LibraryItem {
        let held = saved.files.filter { !$0.missing && !$0.deleted }
        return LibraryItem(entry: entry, version: version, lead: lead, files: files.map { file in
            guard file.missing, !file.deleted,
                  let copy = held.first(where: { $0.sha256 == file.sha256 })
                    ?? held.first(where: { $0.itemId != nil && $0.itemId == file.itemId })
                    ?? held.first(where: { $0.path == file.path && ($0.itemId == nil || file.itemId == nil) })
            else { return file }
            return LibraryFile(path: file.path, size: copy.size, mediaType: copy.mediaType, sha256: copy.sha256,
                               missing: false, deleted: false, url: copy.url, itemId: file.itemId)
        })
    }

    enum Opening: Equatable {
        case nothing
        case file(LibraryFile)
        case images([LibraryFile])
    }
}

struct LibraryFile: Codable, Identifiable, Hashable, Sendable {
    let path: String
    let size: Int
    let mediaType: String
    let sha256: String?
    let missing, deleted: Bool
    let url: String?
    var itemId: String?

    private enum CodingKeys: String, CodingKey {
        case path, size, mediaType, sha256, missing, deleted, url, itemId = "id"
    }

    var id: String { path }
    var name: String { path.split(separator: "/").last.map(String.init) ?? path }

    enum Viewer: Equatable {
        case markdown, text, image, drawing, pdf, website, video, unknown, unsupported
    }

    var isLarge: Bool { size > 20_000_000 }

    static let largestText = 2_000_000
    private static let largestImage = 50_000_000
    private static let textTypes: Set = ["application/json", "application/toml", "application/xml", "application/yaml"]

    var viewer: Viewer {
        switch mediaType {
        case "image/svg+xml": .drawing
        case "application/pdf": .pdf
        case "text/html": .website
        case "video/mp4", "video/quicktime": .video
        case _ where mediaType.hasPrefix("image/"): size <= Self.largestImage ? .image : .unsupported
        case _ where size > Self.largestText: .unsupported
        case "text/markdown": .markdown
        case _ where mediaType.hasPrefix("text/") || Self.textTypes.contains(mediaType): .text
        case "application/octet-stream": .unknown
        default: .unsupported
        }
    }
}

func readableText(_ data: Data) -> String? {
    guard !data.contains(0), var text = String(data: data, encoding: .utf8) else { return nil }
    if text.hasPrefix("\u{FEFF}") { text.removeFirst() }
    return text
}

func isStreamingPlaylist(_ data: Data) -> Bool {
    data.prefix(4096).range(of: Data("#EXTM3U".utf8)) != nil
}

func libraryRemoval(status: Int, body: Data) -> HubError? {
    struct Reply: Decodable { let reason: String }
    guard status == 404, let reply = try? JSONDecoder().decode(Reply.self, from: body) else { return nil }
    return switch reply.reason {
    case "LibraryItemUnavailable": .removed
    case "LibraryVersionUnavailable": .versionRemoved
    default: nil
    }
}
