struct Recent: Decodable {
    let sessions: [Session]
    struct Session: Decodable, Identifiable {
        let id, tool, machine: String
        let activeAt, title: String?
    }
}
