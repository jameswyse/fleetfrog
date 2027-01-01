import Foundation

struct LibraryRecent: Decodable, Sendable {
    private(set) var rows: [Activity]

    func applying(_ edit: LibraryEdit) -> LibraryRecent {
        var changed = self
        changed.rows = rows.compactMap { row in
            let entries = row.entries.compactMap(edit.applied)
            return entries.isEmpty ? nil : Activity(at: row.at, why: row.why, entries: entries)
        }
        return changed
    }

    struct Activity: Decodable, Identifiable, Hashable, Sendable {
        let at, why: String
        let entries: [LibraryEntry]

        var id: String { why + "/" + at + "/" + (entries.first?.id ?? "") }

        var groupName: String {
            let noun = entries.allSatisfy { $0.contents?.kind == "image" } ? "image" : "file"
            return entries.count == 1 ? "1 " + noun : "\(entries.count) \(noun)s"
        }
    }

    struct Period: Identifiable {
        let id: String
        let rows: [Activity]
    }

    func periods(now: Date = .now, calendar: Calendar = .current) -> [Period] {
        let names = rows.map { row in Self.period(instant(row.at) ?? now, now: now, calendar: calendar) }
        return ["Today", "Yesterday", "Previous 7 days", "Previous 30 days", "Earlier"].compactMap { name in
            let matching = zip(rows, names).filter { $0.1 == name }.map(\.0)
            return matching.isEmpty ? nil : Period(id: name, rows: matching)
        }
    }

    private static func period(_ date: Date, now: Date, calendar: Calendar) -> String {
        let days = calendar.dateComponents([.day], from: calendar.startOfDay(for: date), to: calendar.startOfDay(for: now)).day ?? 0
        return switch days {
        case ...0: "Today"
        case 1: "Yesterday"
        case ...7: "Previous 7 days"
        case ...30: "Previous 30 days"
        default: "Earlier"
        }
    }
}

struct LibrarySearch: Encodable, Hashable, Sendable {
    enum Kind: String, CaseIterable, Sendable {
        case documents = "Documents", tasks = "Task lists", images = "Images", video = "Video"
        case models = "3D models", websites = "Websites", files = "Other files"

        var kinds: [String] {
            switch self {
            case .documents: ["document"]
            case .tasks: ["tasks"]
            case .images: ["image", "gallery"]
            case .video: ["video"]
            case .models: ["model"]
            case .websites: ["website"]
            case .files: ["file"]
            }
        }
    }

    private(set) var q: String?
    private(set) var kinds: [String]?
    var after: String?

    init?(text: String, kind: Kind?) {
        let term = String(text.replacing("\0", with: "").trimmingCharacters(in: .whitespacesAndNewlines).prefix(240))
            .trimmingCharacters(in: .whitespacesAndNewlines)
        guard !term.isEmpty || kind != nil else { return nil }
        q = term.isEmpty ? nil : term
        kinds = kind?.kinds
    }
}
