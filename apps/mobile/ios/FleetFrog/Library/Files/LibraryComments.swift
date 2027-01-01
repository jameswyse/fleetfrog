import Foundation
import Observation

struct LibraryComment: Codable, Identifiable, Equatable, Sendable {
    let id: String
    let version: Int?
    let text, at: String
    let editedAt: String?
    var resolvedAt: String?
    let by: String?
}

struct CommentDraft: Codable, Equatable, Sendable {
    var id = UUID().uuidString.lowercased()
    var text = ""
    var unansweredText: String?
}

struct NewComment: Encodable, Equatable, Sendable {
    let comment, text: String
    let version: Int?
}

enum CommentsReply: Sendable {
    case comments([LibraryComment])
    case failed(LibraryReply)

    init(status: Int, body: Data) {
        struct List: Decodable { let rows: [LibraryComment] }
        let reply = LibraryReply(status: status, body: body)
        if case .changed = reply {
            self = (try? JSONDecoder().decode(List.self, from: body)).map { .comments($0.rows) } ?? .failed(.lost)
        } else {
            self = .failed(reply)
        }
    }
}

@MainActor @Observable
final class CommentsByItem {
    @ObservationIgnored private var opened: [String: LibraryComments] = [:]
    @ObservationIgnored private let service: @MainActor (_ item: String) -> LibraryComments.Service

    init(_ service: @escaping @MainActor (_ item: String) -> LibraryComments.Service) { self.service = service }

    subscript(item: String) -> LibraryComments {
        if let comments = opened[item] { return comments }
        let comments = LibraryComments(service(item))
        opened[item] = comments
        return comments
    }
}

@MainActor @Observable
final class LibraryComments {
    struct Service {
        let load: @MainActor () async -> CommentsReply
        let add: @MainActor (NewComment) async -> CommentsReply
        let resolve: @MainActor (_ comment: String, Bool) async -> CommentsReply
        let draft: @MainActor () async -> CommentDraft?
        let keep: @MainActor (CommentDraft) async -> Void
    }

    private(set) var rows: [LibraryComment]?
    private(set) var problem: String?
    private(set) var loadProblem: String?
    private(set) var adding = false
    private(set) var resolving = false
    private(set) var isReadOnly = false
    private(set) var draft = CommentDraft()
    private(set) var added: String?

    @ObservationIgnored private let service: Service
    @ObservationIgnored private var changes = 0
    @ObservationIgnored private var failedToResolve: (id: String, resolved: Bool)?
    @ObservationIgnored private var keeping: Task<Void, Never>?

    init(_ service: Service) { self.service = service }

    var open: [LibraryComment] { (rows ?? []).filter { $0.resolvedAt == nil } }
    var resolved: [LibraryComment] { (rows ?? []).filter { $0.resolvedAt != nil } }
    var sending: Bool { adding || resolving }
    var canSend: Bool { !sending && !trimmed.isEmpty }

    private var trimmed: String { draft.text.trimmingCharacters(in: .whitespacesAndNewlines) }

    func write(_ text: String) {
        guard text != draft.text else { return }
        draft.text = text
        problem = nil
        keep()
    }

    func closed() { problem = nil }

    func load() async {
        await restoreDraft()
        guard !sending else { return }
        let before = changes, reply = await service.load()
        guard before == changes else { return }
        switch reply {
        case .comments(let latest):
            show(latest)
        case .failed(let reply):
            loadProblem = switch reply {
            case .refused: HubError.missing.rawValue
            case .ended: HubError.expired.rawValue
            default: "Couldn't load the comments. Check your connection and try again."
            }
        }
    }

    func send(version: Int?) async {
        guard canSend else { return }
        let text = trimmed
        guard text.utf16.count <= 10_000 else {
            problem = "Enter a comment of up to 10,000 characters."
            return
        }
        adding = true
        changes += 1
        defer { adding = false }
        problem = nil
        failedToResolve = nil
        if let earlier = draft.unansweredText, earlier != text {
            let id = draft.id
            guard case .comments(let latest) = await service.load() else { return say(.lost, "add the comment") }
            show(latest)
            if latest.contains(where: { $0.id == id }) {
                problem = "Your earlier comment was added."
                return
            }
        }
        draft.unansweredText = text
        await keep()?.value
        switch await service.add(NewComment(comment: draft.id, text: text, version: version)) {
        case .comments(let latest):
            added = draft.id
            show(latest)
            draft = CommentDraft()
        case .failed(let reply):
            if case .lost = reply {} else { draft = CommentDraft(text: draft.text) }
            say(reply, "add the comment")
        }
        keep()
    }

    func resolve(_ comment: LibraryComment, _ resolved: Bool) async {
        guard !sending else { return }
        resolving = true
        changes += 1
        defer { resolving = false }
        problem = nil
        failedToResolve = nil
        let before = rows
        rows = rows?.map { row in
            guard row.id == comment.id else { return row }
            var changed = row
            changed.resolvedAt = resolved ? comment.at : nil
            return changed
        }
        switch await service.resolve(comment.id, resolved) {
        case .comments(let latest): show(latest)
        case .failed(let reply):
            rows = before
            if case .refused = reply, case .comments(let latest) = await service.load() {
                show(latest)
                if !latest.contains(where: { $0.id == comment.id }) { return }
            }
            failedToResolve = (comment.id, resolved)
            say(reply, resolved ? "resolve the comment" : "reopen the comment")
        }
    }

    private func say(_ reply: LibraryReply, _ action: String) {
        switch reply {
        case .changed: problem = nil
        case .readOnly: isReadOnly = true
        case .ended: problem = HubError.expired.rawValue
        case .lost: problem = "Couldn't \(action). Check your connection and try again."
        case .refused(let refusal):
            problem = switch refusal.reason {
            case "NotAllowed": refusal.message()
            case "LibraryItemUnavailable": "Couldn't \(action). \(HubError.missing.rawValue)"
            default: "Couldn't \(action)."
            }
        }
    }

    private func show(_ latest: [LibraryComment]) {
        rows = latest
        loadProblem = nil
        if let failed = failedToResolve, latest.contains(where: { $0.id == failed.id && ($0.resolvedAt != nil) == failed.resolved }) {
            failedToResolve = nil
            problem = nil
        }
        guard let sent = draft.unansweredText, latest.contains(where: { $0.id == draft.id }) else { return }
        problem = nil
        draft = sent == trimmed ? CommentDraft() : CommentDraft(text: draft.text)
        keep()
    }

    private func restoreDraft() async {
        guard draft.text.isEmpty else { return }
        await keeping?.value
        if let kept = await service.draft(), draft.text.isEmpty { draft = kept }
    }

    @discardableResult private func keep() -> Task<Void, Never>? {
        let earlier = keeping, latest = draft
        keeping = Task {
            await earlier?.value
            if latest == draft { await service.keep(latest) }
        }
        return keeping
    }
}
