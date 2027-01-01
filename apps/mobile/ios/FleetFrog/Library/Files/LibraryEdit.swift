import Foundation

enum LibraryPlace: Codable, Hashable, Sendable {
    case top
    case folder(String)
    case project(String)

    fileprivate var address: [String: String]? {
        switch self {
        case .top: nil
        case .folder(let id): ["folder": id]
        case .project(let id): ["project": id]
        }
    }

    fileprivate func holds(_ entry: LibraryEntry) -> Bool {
        switch self {
        case .top: entry.parent == nil
        case .folder(let id): entry.parent == id
        case .project(let id): entry.project == id && entry.path.count == 1
        }
    }
}

struct LibraryEdit: Codable, Hashable, Sendable {
    enum Action: Codable, Hashable, Sendable {
        case pin(Bool)
        case details(name: String, description: String?)
        case move(to: LibraryPlace, name: String)
        case archive, restore, trash
    }

    let entry: LibraryEntry
    let action: Action

    var steps: [LibraryStep] {
        let id = entry.id
        switch action {
        case .pin(let pinned): return [.pin(id, pinned)]
        case .details(let name, let description):
            return (name == entry.name ? [] : [.rename(id, name, was: entry.name)])
                + (description == entry.description ? [] : [.describe(id, description, was: entry.description)])
        case .move(let place, _): return [.move(id, place, was: entry.parent)]
        case .archive: return [.archive(id)]
        case .restore: return [.restore(id)]
        case .trash: return [.trash(id)]
        }
    }

    func applied(to other: LibraryEntry) -> LibraryEntry? {
        if takesAway && (other.id == entry.id || holds(other)) { return nil }
        guard other.id == entry.id else { return other }
        var changed = other
        switch action {
        case .pin(let pinned): changed.pinned = pinned
        case .details(let name, let description):
            changed.name = name
            changed.description = description
        case .move, .archive, .restore, .trash: break
        }
        return changed
    }

    func explains(_ latest: LibraryEntry) -> Bool {
        switch action {
        case .details(let name, let description):
            [entry.name, name].contains(latest.name) && [entry.description, description].contains(latest.description)
        case .move(let place, _): latest.parent == entry.parent || place.holds(latest)
        case .pin, .archive, .restore, .trash: true
        }
    }

    private var takesAway: Bool { action == .archive || action == .trash }

    private func holds(_ other: LibraryEntry) -> Bool {
        entry.opensAsFolder && other.project == entry.project && other.path.starts(with: entry.path + [entry.name])
    }

    var done: String? {
        switch action {
        case .pin: nil
        case .details: "Saved"
        case .move(.top, _): "Moved to the top level"
        case .move(_, let name): "Moved to \(name)"
        case .archive: "Archived"
        case .restore: "Restored"
        case .trash: "Moved to Trash"
        }
    }

    var couldNot: String {
        let name = entry.name
        return switch action {
        case .pin(true): "Couldn't pin \(name)."
        case .pin(false): "Couldn't unpin \(name)."
        case .details: "Couldn't edit \(name)."
        case .move(.top, _): "Couldn't move \(name) to the top level."
        case .move(_, let place): "Couldn't move \(name) to \(place)."
        case .archive: "Couldn't archive \(name)."
        case .restore: "Couldn't restore \(name)."
        case .trash: "Couldn't move \(name) to the Trash."
        }
    }
}

extension [LibraryEdit] {
    func stillHiding(_ unconfirmed: [LibraryEntry], unfinished: [LibraryEdit]) -> [LibraryEdit] {
        filter { trash in unfinished.contains(trash) || unconfirmed.contains { trash.applied(to: $0) == nil } }
    }
}

enum LibraryStep: Encodable, Hashable, Sendable {
    case pin(String, Bool)
    case rename(String, String, was: String)
    case describe(String, String?, was: String?)
    case move(String, LibraryPlace, was: String?)
    case archive(String), restore(String), trash(String)

    private enum Field: String, CodingKey { case tag = "_tag", id, pinned, name, description, to, was }

    func encode(to encoder: any Encoder) throws {
        var step = encoder.container(keyedBy: Field.self)
        func start(_ tag: String, _ id: String) throws {
            try step.encode(tag, forKey: .tag)
            try step.encode(id, forKey: .id)
        }
        switch self {
        case .pin(let id, let pinned):
            try start("Pin", id)
            try step.encode(pinned, forKey: .pinned)
        case .rename(let id, let name, let was):
            try start("Rename", id)
            try step.encode(name, forKey: .name)
            try step.encode(was, forKey: .was)
        case .describe(let id, let description, let was):
            try start("Describe", id)
            try step.encode(description, forKey: .description)
            try step.encode(was, forKey: .was)
        case .move(let id, let place, let was):
            try start("Move", id)
            try step.encode(place.address, forKey: .to)
            try step.encode(was, forKey: .was)
        case .archive(let id): try start("Archive", id)
        case .restore(let id): try start("Unarchive", id)
        case .trash(let id): try start("Trash", id)
        }
    }
}

struct LibraryRequest: Codable, Hashable, Identifiable, Sendable {
    var id = UUID().uuidString.lowercased()
    let edit: LibraryEdit
    var undoes: String?
    var accepted: [String]?

    struct Body: Encodable, Sendable {
        let change: String
        let steps: [LibraryStep]?
        let undo: String?
        let accepted: [String]?
    }

    var path: String { undoes == nil ? "/library/changes" : "/library/changes/undo" }
    var body: Body { Body(change: id, steps: undoes == nil ? edit.steps : nil, undo: undoes, accepted: accepted) }

    var couldNot: String { undoes == nil ? edit.couldNot : "Couldn't undo the change to \(edit.entry.name)." }
}

enum LibraryReply: Sendable {
    case changed
    case refused(LibraryRefusal)
    case readOnly, ended, lost

    init(status: Int, body: Data) {
        let refusal = (try? JSONDecoder().decode(LibraryRefusal.self, from: body)) ?? LibraryRefusal(reason: "")
        self = switch status {
        case 200...299: .changed
        case 401: .ended
        case 403 where refusal.reason == "SignInAgain": .readOnly
        case 500...: .lost
        default: .refused(refusal)
        }
    }
}

struct LibraryRefusal: Decodable, Equatable, Sendable {
    struct Item: Decodable, Equatable, Sendable {
        let id: String?
        let name: String
        var project: String?
        var to: Folder?
    }

    struct Folder: Decodable, Equatable, Sendable {
        let folder: String
        let path: [String]
    }

    struct Client: Decodable, Equatable, Sendable {
        let id: String
        let label: String?
    }

    let reason: String
    var name: String?
    var entries, items: [Item]?
    var clients: [Client]?

    func message(undoing: Bool = false, choosing: Bool = false) -> String {
        let first = entries?.first?.name ?? "This item"
        return switch reason {
        case "NotAllowed": "Access denied. Check which account you're using."
        case "NameTaken": "This folder already contains \"\(name ?? "that name")\". Choose a different name or location."
        case "InsideItself": "Choose a location outside this folder."
        case "KeptTogether": "\"\(name ?? "This folder")\" is already kept together. Choose another folder."
        case "FolderGone" where !choosing: "The folder is in the Archive or Trash. Restore it in the dashboard first."
        case "FolderGone", "FileNeedsFolder": "Choose an available folder."
        case "ProjectFolder": "Manage this folder from Projects."
        case "DeletedSince": "\"\(first)\" is no longer in the Trash, so this can't be undone."
        case "InAnotherProject":
            "Undo can't move \(first) back to \(entries?.first?.project ?? "its project"). Move it there yourself to check who can open it."
        case "ChangedSince" where undoing: "\"\(first)\" has changed since, so this can't be undone. Move or rename it yourself instead."
        case "NotFound" where undoing: "This can't be undone here. Check the Library in the dashboard."
        case "ChangedSince", "NotFound", "NotInThisState", "LibraryItemUnavailable":
            "This file or folder has changed. Refresh the Library and try again."
        default: "Couldn't change the Library."
        }
    }

    var sharing: String {
        let readers = (clients ?? []).map { $0.label ?? "Unnamed client" }.joined(separator: ", ")
        let shared = items ?? []
        return "\(readers) will gain access to \(shared.count == 1 ? shared[0].name : "\(shared.count) items")."
    }
}
