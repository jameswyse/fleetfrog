import Foundation
import Observation

enum LibraryEditAccess: String, Sendable { case hidden, readOnly, allowed }

struct LibraryUpdate: Equatable {
    let id = UUID()
    let edit: LibraryEdit?
    let settled: Bool
}

struct LibraryNotice: Identifiable, Equatable {
    enum Button: Equatable {
        case undo(LibraryRequest)
        case retry(LibraryRequest)
        case moveBack(LibraryEntry, LibraryPlace, name: String)
        case connect(String)

        var label: String {
            switch self {
            case .undo: "Undo"
            case .retry: "Try again"
            case .moveBack: "Move back"
            case .connect(let label): label
            }
        }

        fileprivate var request: LibraryRequest? {
            switch self {
            case .undo(let request), .retry(let request): request
            case .moveBack, .connect: nil
            }
        }
    }

    let id = UUID()
    let text: String
    var button: Button?

    var fades: Bool {
        switch button {
        case .undo, nil: true
        default: false
        }
    }
}

struct LibrarySharing: Identifiable, Equatable {
    let request: LibraryRequest
    let message: String

    var id: String { request.id }
    var button: String { request.undoes == nil ? "Move and share" : "Undo and share" }
}

struct UnansweredEdits {
    struct Saved: Codable, Equatable {
        let signIn: String
        let request: LibraryRequest
    }

    let place: URL
    let signIn: String

    func add(_ request: LibraryRequest) { write(read().filter { $0.request.id != request.id } + [Saved(signIn: signIn, request: request)]) }

    func remove(_ id: String) { write(read().filter { $0.request.id != id }) }

    func waiting() -> [LibraryRequest] {
        let saved = read()
        let current = saved.filter { $0.signIn == signIn }
        if current != saved { write(current) }
        return current.map(\.request)
    }

    private func read() -> [Saved] {
        (try? Data(contentsOf: place)).flatMap { try? JSONDecoder().decode([Saved].self, from: $0) } ?? []
    }

    private func write(_ saved: [Saved]) {
        if saved.isEmpty {
            try? FileManager.default.removeItem(at: place)
            return
        }
        try? FileManager.default.createDirectory(at: place.deletingLastPathComponent(), withIntermediateDirectories: true)
        #if os(iOS)
        try? JSONEncoder().encode(saved).write(to: place, options: [.atomic, .completeFileProtection])
        #else
        try? JSONEncoder().encode(saved).write(to: place, options: .atomic)
        #endif
    }
}

@MainActor @Observable
final class LibraryEdits {
    enum Outcome: Equatable {
        case done
        case sharing(LibrarySharing)
        case refused(LibraryRefusal)
        case failed(LibraryNotice)
    }

    struct Service {
        let access: @MainActor () async throws -> LibraryEditAccess
        let send: @MainActor (LibraryRequest) async -> LibraryReply
        let latest: @MainActor (LibraryEntry, _ name: String) async throws -> LibraryEntry?
        let changed: @MainActor (LibraryRequest) async -> Void
    }

    private(set) var access: LibraryEditAccess
    private(set) var connected = false
    private(set) var update: LibraryUpdate?
    private(set) var notice: LibraryNotice?
    var sharing: LibrarySharing?
    private var sending: [LibraryRequest] = []
    private var waiting: [LibraryRequest]

    @ObservationIgnored private let service: Service
    @ObservationIgnored private let unanswered: UnansweredEdits
    @ObservationIgnored private var lost: LibraryRequest?
    @ObservationIgnored private var delivery: Task<LibraryReply, Never>?
    @ObservationIgnored private var resumed = false

    init(access: LibraryEditAccess, unanswered: UnansweredEdits, service: Service) {
        self.access = access
        self.unanswered = unanswered
        self.service = service
        waiting = unanswered.waiting()
    }

    var ready: Bool { access == .allowed && connected }

    var unfinishedTrash: [LibraryEdit] {
        (waiting + sending + [sharing?.request, notice?.button?.request].compactMap(\.self)).map(\.edit).filter { $0.action == .trash }
    }

    func check() async {
        do {
            access = try await service.access()
            connected = true
        } catch is CancellationError {
            return
        } catch HubError.expired {
            connected = true
            return
        } catch {
            connected = false
            return
        }
        guard access == .allowed else {
            waiting = []
            return
        }
        guard !resumed else { return }
        resumed = true
        waiting = unanswered.waiting()
        var failures: [LibraryNotice] = []
        for request in waiting {
            if let failure = await resume(request) { failures.append(failure) }
            waiting.removeAll { $0.id == request.id }
        }
        if failures.count > 1 {
            notice = LibraryNotice(text: failures.map(\.text).joined(separator: " "))
        } else if let failure = failures.first {
            notice = failure
        }
    }

    func disconnected() { connected = false }

    func dismiss(_ shown: LibraryNotice) {
        guard notice?.id == shown.id else { return }
        notice = nil
        if case .retry = shown.button { forgetLost() }
    }

    func forgetLost() {
        guard lost != nil else { return }
        lost = nil
        update = LibraryUpdate(edit: nil, settled: true)
    }

    func perform(_ edit: LibraryEdit) async -> Outcome {
        if let latest = sending.last(where: { $0.edit.entry.id == edit.entry.id }), latest.undoes == nil, latest.edit == edit { return .done }
        let repeated = lost.flatMap { $0.edit == edit && $0.undoes == nil ? $0 : nil }
        return await send(repeated ?? LibraryRequest(edit: edit))
    }

    func run(_ edit: LibraryEdit) async { await show(perform(edit)) }

    func agree(to sharing: LibrarySharing) async -> Outcome {
        await send(sharing.request)
    }

    func press(_ shown: LibraryNotice) async {
        guard notice?.id == shown.id else { return }
        notice = nil
        switch shown.button {
        case .undo(let request), .retry(let request): await show(send(request), undoing: request.undoes == nil ? nil : request)
        case .moveBack(let entry, let place, let name):
            do {
                guard let latest = try await service.latest(entry, entry.name) else {
                    notice = LibraryNotice(text: LibraryRefusal(reason: "NotFound").message())
                    return
                }
                await run(LibraryEdit(entry: latest, action: .move(to: place, name: name)))
            } catch {
                notice = LibraryNotice(text: Self.unreachable, button: shown.button)
            }
        case .connect, nil: break
        }
    }

    func share(_ agreed: LibrarySharing) async {
        await show(agree(to: agreed), undoing: agreed.request.undoes == nil ? nil : agreed.request)
    }

    func latest(_ entry: LibraryEntry, _ refusal: LibraryRefusal? = nil) async -> LibraryEntry? {
        try? await service.latest(entry, refusal?.entries?.first?.name ?? entry.name)
    }

    private func show(_ outcome: Outcome, undoing: LibraryRequest? = nil) async {
        switch outcome {
        case .done: break
        case .sharing(let question): sharing = question
        case .failed(let failure): notice = failure
        case .refused(let refusal):
            var button: LibraryNotice.Button?
            if let undoing, refusal.reason == "InAnotherProject", let folder = refusal.entries?.first?.to {
                button = .moveBack(undoing.edit.entry, .folder(folder.folder), name: folder.path.last ?? "its folder")
            }
            notice = LibraryNotice(text: refusal.message(undoing: undoing != nil), button: button)
        }
    }

    private func resume(_ request: LibraryRequest) async -> LibraryNotice? {
        switch await send(request) {
        case .done: return nil
        case .sharing(let question):
            sharing = question
            return nil
        case .failed(let failure):
            return LibraryNotice(text: request.couldNot + " " + (lost == nil ? failure.text : Self.tryAgain), button: failure.button)
        case .refused(let refusal):
            return LibraryNotice(text: request.couldNot + " " + refusal.message(undoing: request.undoes != nil))
        }
    }

    private func send(_ request: LibraryRequest) async -> Outcome {
        sending.append(request)
        defer { sending.removeAll { $0.id == request.id } }
        let pins = if case .pin = request.edit.action { true } else { false }
        if pins { update = LibraryUpdate(edit: request.edit, settled: false) }
        if !pins || triedAgain(request.edit.entry) { notice = nil }
        lost = nil
        unanswered.add(request)
        let reply = await deliver(request)
        unanswered.remove(request.id)
        if case .changed = reply {
            finish(request)
            await service.changed(request)
            return .done
        }
        if pins, case .pin(let pinned) = request.edit.action {
            update = LibraryUpdate(edit: LibraryEdit(entry: request.edit.entry, action: .pin(!pinned)), settled: true)
        }
        switch reply {
        case .changed: return .done
        case .refused(let refusal) where refusal.reason == "ConfirmSharing":
            var agreed = request
            agreed.accepted = refusal.clients?.map(\.id)
            return .sharing(LibrarySharing(request: agreed, message: refusal.sharing))
        case .refused(let refusal): return .refused(refusal)
        case .readOnly:
            access = .readOnly
            return .failed(LibraryNotice(text: "Connect again to organise the Library.", button: .connect("Connect again")))
        case .ended:
            return .failed(LibraryNotice(text: HubError.expired.rawValue, button: .connect("Sign in again")))
        case .lost:
            lost = request
            let failed = request.undoes == nil ? "change the Library" : "undo the change"
            return .failed(LibraryNotice(text: "Couldn't \(failed). " + Self.tryAgain, button: .retry(request)))
        }
    }

    static let unreachable = "Couldn't change the Library. " + tryAgain
    private static let tryAgain = "Check your connection and try again."

    private func triedAgain(_ entry: LibraryEntry) -> Bool {
        if case .retry(let request) = notice?.button { request.edit.entry.id == entry.id } else { false }
    }

    private func deliver(_ request: LibraryRequest) async -> LibraryReply {
        let earlier = delivery
        let latest = Task {
            _ = await earlier?.value
            return await service.send(request)
        }
        delivery = latest
        return await latest.value
    }

    private func finish(_ request: LibraryRequest) {
        update = LibraryUpdate(edit: request.undoes == nil ? request.edit : nil, settled: true)
        if request.undoes == nil, let done = request.edit.done {
            notice = LibraryNotice(text: done, button: .undo(LibraryRequest(edit: request.edit, undoes: request.id)))
        }
    }
}
