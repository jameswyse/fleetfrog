import SwiftUI

struct ProjectFileLink: View {
    let hub: Hub
    let entry: LibraryEntry

    var body: some View {
        NavigationLink {
            LibraryItemScreen(hub: hub, entry: entry)
        } label: {
            LibraryRow(hub: hub, entry: entry, detail: [entry.kindName, entry.changed])
        }
        .libraryActions(entry)
    }
}

struct ProjectFiles: View {
    let hub: Hub
    @State private var pager: LibraryPager

    init(hub: Hub, path: String) {
        self.hub = hub
        _pager = State(initialValue: LibraryPager { cursor in
            try await hub.read(path + "/library/recent" + LibraryPage.query(after: cursor), as: LibraryPage.self)
        })
    }

    var body: some View {
        ListWithoutLines {
            LibraryPagerRows(pager: pager, empty: "No files") { ProjectFileLink(hub: hub, entry: $0) }
        }
        .projectListStyle()
        .navigationTitle("Files")
        .task { if pager.rows == nil { await pager.reload() } }
        .refreshable { await pager.reload() }
        .onLibraryUpdate { edit in pager.apply(edit) } reread: { _ in await pager.reread() }
    }
}

struct LibraryPagerRows<Item: Identifiable & Decodable & Sendable, Row: View>: View {
    let pager: HubPager<Item>
    let empty: String
    @ViewBuilder var row: (Item) -> Row

    var body: some View {
        if let rows = pager.rows {
            if rows.isEmpty && pager.problem == nil { Text(empty).foregroundStyle(.secondary).listRowBackground(Color.card) }
            ForEach(rows, content: row).listRowBackground(Color.card)
        }
        if pager.problem != nil {
            RefreshProblem(problem: pager.problem) { await pager.retry() }.listRowBackground(Color.card)
        } else {
            LibraryPagerEnd(pager: pager)
        }
    }
}

struct LibraryPagerEnd<Item: Identifiable & Decodable & Sendable>: View {
    let pager: HubPager<Item>

    var body: some View {
        if pager.rows == nil {
            ProgressView().frame(maxWidth: .infinity).listRowBackground(Color.clear)
        } else if let next = pager.next {
            ProgressView().frame(maxWidth: .infinity).listRowBackground(Color.clear)
                .onChange(of: pager.loading, initial: true) { _, loading in
                    if !loading { Task { await pager.loadMore() } }
                }
                .id(next)
        }
    }
}
