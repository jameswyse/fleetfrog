import Foundation
import Observation

struct LibraryPage: Decodable, Sendable {
    let rows: [LibraryEntry]
    let next: String?

    static func query(after cursor: String?) -> String {
        guard let cursor else { return "" }
        return "?after=" + (cursor.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? "")
    }
}

@MainActor @Observable
final class LibraryPager {
    private(set) var rows: [LibraryEntry]?
    private(set) var next: String?
    private(set) var problem: String?
    private(set) var loading = false
    private(set) var hasLaterPages = false

    private let read: @MainActor (String?) async throws -> LibraryPage
    private var generation = 0
    private var failed: String?

    init(_ read: @escaping @MainActor (String?) async throws -> LibraryPage) { self.read = read }

    func reload() async { await load(after: nil) }

    func loadMore() async {
        guard !loading, let next else { return }
        await load(after: next)
    }

    func retry() async { await load(after: failed) }

    private func load(after cursor: String?) async {
        generation += 1
        let current = generation
        loading = true
        problem = nil
        failed = cursor
        defer { if current == generation { loading = false } }
        do {
            var start = cursor
            let page: LibraryPage
            do { page = try await read(cursor) } catch HubError.cursor where cursor != nil {
                guard current == generation else { return }
                start = nil
                page = try await read(nil)
            }
            try Task.checkCancellation()
            guard current == generation else { return }
            let earlier = start == nil ? [] : rows ?? []
            let known = Set(earlier.map(\.id))
            rows = earlier + page.rows.filter { !known.contains($0.id) }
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
