import SwiftUI

extension OfflineStore {
    static let shared = OfflineStore(root: URL.applicationSupportDirectory.appending(path: "Offline Library", directoryHint: .isDirectory))
}

extension Hub {
    var signIn: HubSignIn { HubSignIn(origin: origin, token: token) }

    func identify() async throws {
        struct Account: Decodable { let accountId, expiresAt: String }
        let account = try await read("/sign-in", as: Account.self)
        guard let until = instant(account.expiresAt) else { throw HubError.reply }
        try await OfflineStore.shared.signedIn(signIn, account: account.accountId, until: until)
    }
}

@MainActor @Observable
final class OfflineLibrary {
    struct Failure {
        let name, problem: String
    }

    let hub: Hub
    private(set) var items: [LibraryItem] = []
    private(set) var access = OfflineAccess.unknown
    private(set) var saving: Set<String> = []
    private(set) var ready = false
    private(set) var timesLocked = 0
    private(set) var problem: String?
    var failure: Failure?
    @ObservationIgnored var unfinishedTrash: [LibraryEdit] = []
    private var trashed: [LibraryEdit] = []
    @ObservationIgnored private var checked: Date?
    private let files = OfflineStore.shared

    init(hub: Hub) { self.hub = hub }

    var shown: [LibraryEntry] { trashed.reduce(items.map(\.entry)) { entries, trash in entries.compactMap(trash.applied) } }

    func trashed(_ edit: LibraryEdit, undone: Bool) {
        if undone { trashed.removeAll { $0 == edit } } else { trashed.append(edit) }
    }

    func holds(_ id: String) -> Bool { items.contains { $0.entry.id == id } }

    func read() async {
        guard UIApplication.shared.isProtectedDataAvailable else { return }
        let earlier = access
        access = await files.access(hub.signIn)
        if case .open = earlier, [.locked, .unknown].contains(access) {
            LibraryCache.clear()
            timesLocked += 1
            failure = nil
        }
        items = await files.items(hub.signIn)
        ready = true
    }

    func refresh(straightAway: Bool = false) async {
        if await files.access(hub.signIn) == .unknown { try? await hub.identify() }
        await read()
        if !straightAway, let checked, checked.timeIntervalSinceNow > -900 { return }
        var failure: (any Error)?
        var reachedHub = true
        var unconfirmed: [LibraryEntry] = []
        for saved in items {
            let item: LibraryItem
            do { item = try await latest(saved) } catch let error as HubError where [.removed, .missing, .reply].contains(error) {
                if holds(saved.entry.id) { unconfirmed.append(saved.entry) }
                continue
            } catch {
                failure = error
                reachedHub = false
                break
            }
            do { try await replace(saved, with: item) } catch {
                if holds(saved.entry.id) { failure = error }
                continue
            }
            await saveIcon(of: item.entry)
        }
        if Task.isCancelled { return }
        if reachedHub { trashed = trashed.stillHiding(unconfirmed, unfinished: unfinishedTrash) }
        if failure == nil || straightAway { problem = failure?.localizedDescription }
        let checkAgain = !reachedHub || (straightAway && failure != nil)
        checked = checkAgain || items.isEmpty ? nil : .now
    }

    func update(_ saved: LibraryItem, found: (LibraryItem) -> Void = { _ in }) async throws -> LibraryItem {
        let item = try await latest(saved)
        found(item)
        try await replace(saved, with: item)
        Task { await saveIcon(of: item.entry) }
        return await files.item(saved.entry.id, hub.signIn) ?? item
    }

    func recheck(_ entry: LibraryEntry) async {
        if entry.opensAsFolder {
            if !items.isEmpty { await refresh(straightAway: true) }
        } else if let saved = items.first(where: { $0.entry.id == entry.id }) {
            _ = try? await update(saved)
        }
    }

    private func latest(_ saved: LibraryItem) async throws -> LibraryItem {
        do { return try await hub.libraryItem(saved.entry.id).keepingFiles(from: saved) } catch HubError.removed {
            let mayComeBack = unfinishedTrash.contains { $0.entry.opensAsFolder || $0.entry.id == saved.entry.id }
            if !mayComeBack { await remove(saved.entry.id) }
            throw HubError.removed
        }
    }

    private func replace(_ saved: LibraryItem, with item: LibraryItem) async throws {
        guard item != saved else { return }
        try await Task { try await store(item, updating: true) }.value
    }

    func save(_ item: LibraryItem) async {
        let locks = timesLocked
        do { try await store(item, updating: false) } catch {
            guard timesLocked == locks else { return }
            failure = Failure(name: item.entry.name, problem: error.localizedDescription)
            return
        }
        await saveIcon(of: item.entry)
    }

    private func store(_ item: LibraryItem, updating: Bool) async throws {
        let id = item.entry.id
        guard saving.insert(id).inserted else { return }
        defer { saving.remove(id) }
        do {
            if await files.access(hub.signIn) == .unknown { try await hub.identify() }
            let opened = LibraryCache.files(of: item, hub: hub)
            try await files.save(item, hub.signIn, updating: updating) { file in
                let copy = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
                try FileManager.default.copyItem(at: try await opened.open(file.path), to: copy)
                return copy
            }
        } catch {
            await read()
            throw error
        }
        await read()
    }

    private func saveIcon(of entry: LibraryEntry) async {
        guard let address = entry.iconUrl, await files.icon(of: entry, hub.signIn) == nil,
              let icon = try? await hub.picture(address) else { return }
        try? await files.saveIcon(icon, of: entry, hub.signIn)
    }

    func remove(_ id: String) async {
        await files.remove(id, hub.signIn)
        await read()
    }
}

struct OfflineScope<Content: View>: View {
    @State private var offline: OfflineLibrary
    @Environment(\.scenePhase) private var phase
    private let hub: Hub
    private let reconnect: () -> Void
    private let content: Content

    init(hub: Hub, reconnect: @escaping () -> Void, @ViewBuilder content: () -> Content) {
        _offline = State(initialValue: OfflineLibrary(hub: hub))
        self.hub = hub
        self.reconnect = reconnect
        self.content = content()
    }

    var body: some View {
        LibraryEditScope(hub: hub, offline: offline, reconnect: reconnect) { content }
            .id(offline.timesLocked)
            .environment(offline)
            .task(id: phase) { if phase == .active { await offline.refresh() } }
            .onReceive(NotificationCenter.default.publisher(for: OfflineStore.changed).receive(on: RunLoop.main)) { _ in
                Task { await offline.read() }
            }
            .alert("Couldn't save \(offline.failure?.name ?? "this file") offline",
                   isPresented: Binding(get: { offline.failure != nil }, set: { if !$0 { offline.failure = nil } })) {
                Button("OK", role: .cancel) {}
            } message: { Text(offline.failure?.problem ?? "") }
    }
}

struct SaveOfflineButton: View {
    let item: LibraryItem
    @Environment(OfflineLibrary.self) private var offline

    var body: some View {
        if offline.saving.contains(item.entry.id) {
            ProgressView().accessibilityLabel("Saving offline")
        } else if let saved = offline.items.first(where: { $0.entry.id == item.entry.id }) {
            let isCurrent = saved.version == item.version
            Menu {
                if !isCurrent { save }
                Button("Remove offline copy", systemImage: "trash", role: .destructive) {
                    Task { await offline.remove(item.entry.id) }
                }
            } label: {
                Label(isCurrent ? "Saved offline" : "Save offline", systemImage: isCurrent ? "arrow.down.circle.fill" : "arrow.down.circle")
            }
        } else if item.files.contains(where: { !$0.missing && !$0.deleted }) {
            save
        }
    }

    private var save: some View {
        Button("Save offline", systemImage: "arrow.down.circle") { Task { await offline.save(item) } }
    }
}
