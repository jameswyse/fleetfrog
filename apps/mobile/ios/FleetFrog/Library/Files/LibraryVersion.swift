struct LibraryVersion: Decodable, Identifiable, Equatable, Sendable {
    let version: Int
    let savedAt: String
    let missing: Bool
    let note, by: String?

    var id: Int { version }
}
