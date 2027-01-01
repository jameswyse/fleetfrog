import Foundation
import Observation

typealias LibraryPage = HubPage<LibraryEntry>
typealias LibraryPager = HubPager<LibraryEntry>

struct HubPage<Row: Decodable & Sendable>: Decodable, Sendable {
    let rows: [Row]
    let next: String?

    static func query(after cursor: String?) -> String {
        guard let cursor else { return "" }
        return "?after=" + (cursor.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? "")
    }
}

@MainActor @Observable
final class HubPager<Row: Identifiable & Decodable & Sendable> {
    fileprivate(set) var rows: [Row]?
    private(set) var next: String?
    private(set) var problem: String?
    private(set) var loading = false
    private(set) var hasLaterPages = false

    private let read: @MainActor (String?) async throws -> HubPage<Row>
    private var generation = 0
    private var failed: String?

    init(_ read: @escaping @MainActor (String?) async throws -> HubPage<Row>) { self.read = read }

    func reload() async { await load(after: nil) }

    func reread() async { await load(after: nil, atLeast: rows?.count ?? 0) }

    func loadMore() async {
        guard !loading, let next else { return }
        await load(after: next)
    }

    func retry() async { await load(after: failed) }

    private func load(after cursor: String?, atLeast wanted: Int = 0) async {
        generation += 1
        let current = generation
        loading = true
        problem = nil
        failed = cursor
        defer { if current == generation { loading = false } }
        do {
            var start = cursor
            var page: HubPage<Row>
            do { page = try await read(cursor) } catch HubError.cursor where cursor != nil {
                guard current == generation else { return }
                start = nil
                page = try await read(nil)
            }
            try Task.checkCancellation()
            guard current == generation else { return }
            let earlier = start == nil ? [] : rows ?? []
            let known = Set(earlier.map(\.id))
            var found = earlier + page.rows.filter { !known.contains($0.id) }
            while let following = page.next, found.count < wanted {
                start = following
                page = try await read(following)
                try Task.checkCancellation()
                guard current == generation else { return }
                let known = Set(found.map(\.id))
                found += page.rows.filter { !known.contains($0.id) }
            }
            rows = found
            next = page.next
            hasLaterPages = start != nil
        } catch {
            guard current == generation else { return }
            if Task.isCancelled || error is CancellationError {
                if rows == nil { problem = "Loading stopped." }
                return
            }
            if (error as? HubError) == .expired {
                rows = nil
                next = nil
            }
            problem = error.localizedDescription
        }
    }
}

extension HubPager<LibraryEntry> {
    func apply(_ edit: LibraryEdit) { rows = rows?.compactMap(edit.applied) }
}
