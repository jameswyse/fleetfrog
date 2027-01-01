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

    let root: LibraryPager
    private(set) var expanded: Set<String> = []
    private var folders: [String: LibraryPager] = [:]
    private let read: @MainActor (_ folder: String?, _ cursor: String?) async throws -> LibraryPage

    init(_ read: @escaping @MainActor (_ folder: String?, _ cursor: String?) async throws -> LibraryPage) {
        self.read = read
        root = LibraryPager { try await read(nil, $0) }
    }

    var rows: [Row] { rows(in: root, at: "", depth: 0) }

    func toggle(_ folder: LibraryEntry) async {
        guard folder.opensAsFolder else { return }
        if expanded.remove(folder.id) != nil { return }
        expanded.insert(folder.id)
        await load(pager(for: folder.id)) { _ in true }
    }

    func reload() async { await load(root) { _ in true } }

    func refresh() async { await load(root) { !$0.hasLaterPages } }

    func apply(_ edit: LibraryEdit) { ([root] + folders.values).forEach { $0.apply(edit) } }

    func reread() async { await load(root, reading: { await $0.reread() }) { _ in true } }

    private func load(_ start: LibraryPager, reading read: (LibraryPager) async -> Void = { await $0.reload() },
                      where stale: (LibraryPager) -> Bool) async {
        var pagers = [start]
        var seen: Set<ObjectIdentifier> = []
        while let pager = pagers.popLast() {
            guard seen.insert(ObjectIdentifier(pager)).inserted else { continue }
            if stale(pager) {
                await read(pager)
                if let problem = pager.problem, problem != HubError.missing.rawValue { return }
            }
            pagers += openFolders(in: pager).map(pager(for:))
        }
    }

    private func openFolders(in pager: LibraryPager) -> [String] {
        (pager.rows ?? []).filter { $0.opensAsFolder && expanded.contains($0.id) }.map(\.id)
    }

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
        if pager.rows == nil || pager.next != nil || pager.problem != nil {
            result.append(Row(id: place + "/more", depth: depth, content: .more(pager)))
        } else if pager.rows?.isEmpty == true {
            result.append(Row(id: place + "/empty", depth: depth, content: .empty))
        }
        return result
    }
}
