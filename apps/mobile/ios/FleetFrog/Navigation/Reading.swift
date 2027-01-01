struct Conversation: Decodable {
    let steps: [Step]?
    struct Step: Decodable, Identifiable {
        let ordinal: Int
        let name, summary: String
        let failed: Bool
        var id: Int { ordinal }
    }

    let messages: [Message]
    let next, previous: Int?
    let canJump: Bool?
    struct Block: Decodable {
        let kind: String
        let marker: String?
        let depth: Int?
        let spans: [Span]
        let rows: [[String]]?
        var level: Int?

        struct Span: Decodable {
            let text: String
            let style, href: String?
        }
    }

    struct Message: Decodable, Identifiable {
        let blocks: [Block]?
        let ordinal: Int
        let speaker, text: String
        let sender, senderTool: String?
        let truncated: Bool
        var id: Int { ordinal }
    }
}

struct Issues: Decodable {
    let problems: [Problem]
    let more: Int
    let links: [Link]?
    struct Link: Decodable, Identifiable {
        let id, label, detail: String
        let url: String?
    }
    struct Problem: Decodable, Identifiable {
        let id, title: String
        let description, workaround, status: String?
        let reports: Int
        let reportedAt: String?
        let descriptionBlocks, workaroundBlocks: [Conversation.Block]?
    }
}
