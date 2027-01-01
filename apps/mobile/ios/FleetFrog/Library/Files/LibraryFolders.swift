import Foundation
import Observation

@MainActor @Observable
final class LibraryFolders {
    struct Row: Identifiable {
        enum Content {
            case entry(LibraryEntry)
            case empty
            case more(LibraryPager)
        }

        let id: String
        let depth: Int
        let content: Content
    }

    static let freshFor: TimeInterval = 30
    static let readsAtOnce = 2

    let root: LibraryPager
    private(set) var expanded: Set<String> = []
    private(set) var opening: Set<String> = []
    @ObservationIgnored private var folders: [String: LibraryPager] = [:]
    @ObservationIgnored private var readAt: [String: Date] = [:]
    @ObservationIgnored private var reading: [String: Task<Void, Never>] = [:]
    @ObservationIgnored private var onScreen: Set<String> = []
    @ObservationIgnored private var waiting: [String] = []
    @ObservationIgnored private var allowsReadingAhead = true
    private let read: @MainActor (_ folder: String?, _ cursor: String?) async throws -> LibraryPage
    private let now: () -> Date

    init(now: @escaping () -> Date = Date.init,
         _ read: @escaping @MainActor (_ folder: String?, _ cursor: String?) async throws -> LibraryPage) {
        self.read = read
        self.now = now
        root = LibraryPager { try await read(nil, $0) }
    }

    var rows: [Row] { rows(in: root, at: "", depth: 0) }

    func isOpen(_ folder: LibraryEntry) -> Bool { expanded.contains(folder.id) || opening.contains(folder.id) }

    func isLoading(_ folder: LibraryEntry) -> Bool {
        guard isOpen(folder), let pager = folders[folder.id] else { return false }
        return pager.rows == nil && pager.problem == nil
    }

    func toggle(_ folder: LibraryEntry, changing rows: (() -> Void) -> Void = { $0() }) async {
        guard folder.opensAsFolder else { return }
        let id = folder.id
        if opening.remove(id) != nil { return }
        if expanded.contains(id) { return rows { expanded.remove(id) } }
        let pager = pager(for: id)
        if pager.rows == nil {
            opening.insert(id)
            await read(id).value
            guard opening.remove(id) != nil else { return }
            rows { expanded.insert(id) }
        } else {
            rows { expanded.insert(id) }
            if !isFresh(id) || pager.problem != nil { await read(id).value }
        }
        await load(id) { !self.isFresh($0) }
    }

    func appeared(_ folder: LibraryEntry) {
        guard folder.opensAsFolder else { return }
        onScreen.insert(folder.id)
        readAhead([folder.id])
    }

    func disappeared(_ folder: LibraryEntry) {
        onScreen.remove(folder.id)
        waiting.removeAll { $0 == folder.id }
    }

    func allowReadingAhead(_ allowed: Bool) {
        allowsReadingAhead = allowed
        if allowed { readAhead(onScreen) } else { waiting = [] }
    }

    func reload() async { await readAll { _ in true } }

    func refresh() async { await readAll { !self.pager(at: $0).hasLaterPages } }

    func apply(_ edit: LibraryEdit) { ([root] + folders.values).forEach { $0.apply(edit) } }

    func reread() async { await readAll(reading: { await $0.reread() }) { _ in true } }

    private func readAll(reading read: (LibraryPager) async -> Void = { await $0.reload() },
                         where stale: (String?) -> Bool) async {
        readAt = [:]
        guard await load(nil, reading: read, where: stale) else { return }
        folders = folders.filter { expanded.contains($0.key) || onScreen.contains($0.key) || reading[$0.key] != nil }
        readAhead(onScreen.filter { folders[$0]?.rows == nil })
    }

    @discardableResult
    private func load(_ start: String?, reading read: (LibraryPager) async -> Void = { await $0.reload() },
                      where stale: (String?) -> Bool) async -> Bool {
        var places = [start]
        var seen: Set<String?> = []
        while let place = places.popLast() {
            guard seen.insert(place).inserted else { continue }
            let pager = pager(at: place)
            if stale(place) {
                await read(pager)
                if let place { readAt[place] = now() }
                if let problem = pager.problem, problem != HubError.missing.rawValue { return false }
            }
            places += openFolders(in: pager)
        }
        return true
    }

    private func readAhead(_ ids: some Sequence<String>) {
        guard allowsReadingAhead else { return }
        for id in ids where !expanded.contains(id) && reading[id] == nil && !waiting.contains(id) && !isFresh(id) {
            waiting.append(id)
        }
        startWaiting()
    }

    private func startWaiting() {
        while reading.count < Self.readsAtOnce, let id = waiting.popLast() { _ = read(id) }
    }

    private func read(_ id: String) -> Task<Void, Never> {
        if let task = reading[id] { return task }
        waiting.removeAll { $0 == id }
        let pager = pager(for: id)
        let task = Task { [weak self] in
            await pager.reload()
            self?.finished(id, pager)
        }
        reading[id] = task
        return task
    }

    private func finished(_ id: String, _ pager: LibraryPager) {
        reading[id] = nil
        if folders[id] === pager { readAt[id] = now() }
        if let problem = pager.problem, problem != HubError.missing.rawValue { waiting = [] }
        startWaiting()
    }

    private func isFresh(_ place: String?) -> Bool {
        guard let place, let read = readAt[place] else { return false }
        return now().timeIntervalSince(read) < Self.freshFor
    }

    private func openFolders(in pager: LibraryPager) -> [String] {
        (pager.rows ?? []).filter { $0.opensAsFolder && expanded.contains($0.id) }.map(\.id)
    }

    private func pager(at place: String?) -> LibraryPager { place.map(pager(for:)) ?? root }

    private func pager(for folder: String) -> LibraryPager {
        if let known = folders[folder] { return known }
        let pager = LibraryPager { [read] in try await read(folder, $0) }
        folders[folder] = pager
        return pager
    }

    private func rows(in pager: LibraryPager, at place: String, depth: Int, inside ancestors: Set<String> = []) -> [Row] {
        var result: [Row] = []
        for entry in pager.rows ?? [] where !ancestors.contains(entry.id) {
            let id = place + "/" + entry.id
            result.append(Row(id: id, depth: depth, content: .entry(entry)))
            if entry.opensAsFolder, expanded.contains(entry.id), let inside = folders[entry.id] {
                result += rows(in: inside, at: id, depth: depth + 1, inside: ancestors.union([entry.id]))
            }
        }
        if pager.next != nil || pager.problem != nil || pager.rows == nil && depth == 0 {
            result.append(Row(id: place + "/more", depth: depth, content: .more(pager)))
        } else if pager.rows?.isEmpty == true {
            result.append(Row(id: place + "/empty", depth: depth, content: .empty))
        }
        return result
    }
}
