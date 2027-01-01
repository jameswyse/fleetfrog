import Observation

@MainActor @Observable
final class LibraryFolders {
    enum Row: Identifiable {
        case entry(LibraryEntry, depth: Int)
        case empty(folder: String, depth: Int)
        case more(LibraryPager, folder: String, depth: Int)

        var id: String {
            switch self {
            case .entry(let entry, _): entry.id
            case .empty(let folder, _): "empty/" + folder
            case .more(_, let folder, _): "more/" + folder
            }
        }
    }

    let root: LibraryPager
    private(set) var expanded: Set<String> = []
    private var folders: [String: LibraryPager] = [:]
    private let read: @MainActor (_ folder: String?, _ cursor: String?) async throws -> LibraryPage

    init(_ read: @escaping @MainActor (_ folder: String?, _ cursor: String?) async throws -> LibraryPage) {
        self.read = read
        root = LibraryPager { try await read(nil, $0) }
    }

    var rows: [Row] { rows(in: root, folder: "", depth: 0) }

    func toggle(_ folder: LibraryEntry) async {
        guard folder.opensAsFolder else { return }
        if expanded.remove(folder.id) != nil { return }
        expanded.insert(folder.id)
        await pager(for: folder.id).reload()
    }

    func reload() async {
        await root.reload()
        var open = openFolders(in: root)
        while let folder = open.popLast() {
            let pager = pager(for: folder)
            await pager.reload()
            open += openFolders(in: pager)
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

    private func rows(in pager: LibraryPager, folder: String, depth: Int) -> [Row] {
        var result: [Row] = []
        for entry in pager.rows ?? [] {
            result.append(.entry(entry, depth: depth))
            if entry.opensAsFolder, expanded.contains(entry.id), let inside = folders[entry.id] {
                result += rows(in: inside, folder: entry.id, depth: depth + 1)
            }
        }
        if pager.rows == nil || pager.next != nil || pager.problem != nil {
            result.append(.more(pager, folder: folder, depth: depth))
        } else if pager.rows?.isEmpty == true {
            result.append(.empty(folder: folder, depth: depth))
        }
        return result
    }
}
