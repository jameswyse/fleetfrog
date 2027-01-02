import SwiftUI

struct LibraryScreen: View {
    let hub: Hub
    let reconnect: () -> Void
    @Environment(\.horizontalSizeClass) private var width
    @Environment(\.scenePhase) private var phase
    @Environment(\.tabReturn) private var tabReturn
    @AppStorage("libraryView") private var view = Mode.recent
    @State private var recent = PageLoad<LibraryRecent>()
    @State private var folders: LibraryFolders
    @State private var results: Results?
    @State private var text = ""
    @State private var kind: LibrarySearch.Kind?
    @State private var selection: LibraryEntry?
    @State private var openGroups: Set<String> = []
    @Environment(OfflineLibrary.self) private var offline
    @Environment(LibraryEdits.self) private var edits
    @Environment(\.lowDataMode) private var lowData
    @Environment(\.accessibilityReduceMotion) private var reduce
    @AppStorage(RowHeight.key) private var height = RowHeight.comfortable

    private enum Mode: String, CaseIterable {
        case recent = "Recent", folders = "Folders", offline = "Offline"
    }

    private struct Results {
        let search: LibrarySearch
        let files: LibraryFolders
    }

    init(hub: Hub, reconnect: @escaping () -> Void) {
        self.hub = hub
        self.reconnect = reconnect
        _folders = State(initialValue: LibraryFolders { try await hub.libraryFolder($0, after: $1) })
    }

    private var search: LibrarySearch? { view == .offline ? nil : LibrarySearch(text: text, kind: kind) }
    private var searching: Bool { search != nil && results?.search != search }

    var body: some View {
        NavigationSplitView {
            ListWithoutLines(selection: width == .regular ? nil : $selection) {
                if search != nil {
                    if let results { found(results.files).opacity(searching ? 0.4 : 1) }
                } else {
                    Picker("View", selection: $view) {
                        ForEach(Mode.allCases, id: \.self) { Text($0.rawValue) }
                    }
                    .pickerStyle(.segmented).listRowBackground(Color.clear).listRowInsets(EdgeInsets())
                    switch view {
                    case .recent: activity
                    case .folders: tree(folders) { entry, _ in [entry.kindName, entry.opensAsFolder ? nil : entry.changed] }
                    case .offline: OfflineFiles(text: text, kinds: kind?.kinds, reconnect: reconnect) { entry in
                        row(entry) { LibraryRow(hub: hub, entry: entry, detail: [place(entry), entry.archived == nil ? entry.kindName : "Archived"]) }
                    }
                    }
                }
            }
            .listStyle(.insetGrouped)
            .overlay { if searching { ProgressView() } }
            .scrollContentBackground(.hidden).background(Color.shore)
            .contentMargins(.top, 0, for: .scrollContent)
            .listSectionSpacing(16)
            .searchable(text: $text, prompt: view == .offline ? "Search saved files" : "Search files")
            .navigationTitle("Library")
            .toolbarTitleDisplayMode(.inlineLarge)
            .toolbar(removing: .sidebarToggle)
            .toolbar {
                ToolbarItemGroup(placement: .topBarTrailing) {
                    Menu {
                        Picker("Type", selection: $kind) {
                            Text("All types").tag(LibrarySearch.Kind?.none)
                            ForEach(LibrarySearch.Kind.allCases, id: \.self) { Text($0.rawValue).tag(Optional($0)) }
                        }
                    } label: {
                        Label("Type", systemImage: kind == nil ? "line.3.horizontal.decrease" : "line.3.horizontal.decrease.circle.fill")
                    }
                    .accessibilityValue(kind?.rawValue ?? "All types")
                    RowHeightButton()
                    AccountButton()
                }
            }
            .navigationLinkIndicatorVisibility(.hidden)
            .followsRowHeight()
            .refreshable { await load(pulled: true) }
            .navigationSplitViewColumnWidth(360)
        } detail: {
            NavigationStack {
                if let selection {
                    LibraryItemScreen(hub: hub, entry: selection)
                } else {
                    ContentUnavailableView("Choose a file", systemImage: "books.vertical")
                        .frame(maxWidth: .infinity, maxHeight: .infinity).background(Color.shore)
                }
            }.id(selection.map { "\($0.id)/\($0.contents?.version ?? 0)" })
        }
        .navigationSplitViewStyle(.balanced)
        .onChange(of: tabReturn) { if width == .compact { selection = nil } }
        .task(id: search) {
            guard let search else {
                results = nil
                return
            }
            guard searching else { return }
            if !text.isEmpty { do { try await Task.sleep(for: .milliseconds(280)) } catch { return } }
            let found = LibraryFolders { folder, cursor in
                if let folder { return try await hub.libraryFolder(folder, after: cursor) }
                var page = search
                page.after = cursor
                return try await hub.searchLibrary(page)
            }
            found.allowReadingAhead(!lowData)
            await found.reload()
            if !Task.isCancelled { results = Results(search: search, files: found) }
        }
        .onLibraryUpdate { edit in
            if let value = recent.value { recent.show(value.applying(edit)) }
            folders.apply(edit)
            results?.files.apply(edit)
            selection = selection.flatMap(edit.applied)
        } reread: { _ in
            await recent.load { try await hub.read("/library/recent", as: LibraryRecent.self) }
            if folders.root.rows != nil { await folders.reread() }
            await results?.files.reread()
        }
        .task(id: Refresh(mode: view, active: phase == .active, listed: search == nil)) { if phase == .active { await load() } }
        .onChange(of: lowData, initial: true) {
            folders.allowReadingAhead(!lowData)
            results?.files.allowReadingAhead(!lowData)
            if view == .recent { Task { await readFoldersAhead() } }
        }
    }

    private struct Refresh: Equatable {
        let mode: Mode
        let active: Bool
        let listed: Bool
    }

    private func load(pulled: Bool = false) async {
        defer { if !edits.connected { Task { await edits.check() } } }
        if search != nil {
            guard !searching, let files = results?.files else { return }
            return pulled ? await files.reload() : await files.refresh()
        }
        switch view {
        case .recent:
            await recent.load { try await hub.read("/library/recent", as: LibraryRecent.self) }
            if width == .regular && selection == nil {
                selection = recent.value?.rows.lazy.flatMap(\.entries).first { $0.contents != nil }
            }
        case .offline: if pulled { await offline.refresh(straightAway: true) } else { await offline.read() }
        case .folders: if pulled { await folders.reload() } else { await folders.refresh() }
        }
    }

    private func readFoldersAhead() async {
        if !lowData && folders.root.rows == nil && !folders.root.loading { await folders.refresh() }
    }

    @ViewBuilder private func found(_ results: LibraryFolders) -> some View {
        if results.root.rows?.isEmpty == true && results.root.problem == nil {
            if searching {
                EmptyView()
            } else if text.trimmingCharacters(in: .whitespaces).isEmpty {
                ContentUnavailableView("No \(kind?.rawValue.lowercased() ?? "files")", systemImage: "books.vertical").listRowBackground(Color.clear)
            } else {
                ContentUnavailableView.search(text: text).listRowBackground(Color.clear)
            }
        } else {
            tree(results) { entry, depth in depth == 0 ? [place(entry), entry.changed] : [entry.kindName, entry.changed] }
        }
    }

    @ViewBuilder private var activity: some View {
        if let problem = recent.problem {
            ListProblem(problem: problem, reconnect: reconnect) { await load() }
        }
        if recent.value == nil && recent.problem != nil && !offline.shown.isEmpty {
            Section {
                ForEach(offline.shown) { entry in
                    row(entry) { LibraryRow(hub: hub, entry: entry, detail: [place(entry), entry.kindName]) }
                }
            } header: {
                Text("Saved offline").font(.headline).textCase(nil)
            }
        }
        if let value = recent.value {
            if value.rows.isEmpty { Text("No recent files").foregroundStyle(.secondary).listRowBackground(Color.card) }
            ForEach(value.periods()) { period in
                Section {
                    ForEach(period.rows) { item in
                        if item.entries.count == 1, let entry = item.entries.first {
                            row(entry) { LibraryRow(hub: hub, entry: entry, detail: [place(entry), when(item)]) }
                        } else if let first = item.entries.first {
                            let open = openGroups.contains(item.id)
                            Disclosure(open: open) {
                                unfolding { if open { openGroups.remove(item.id) } else { openGroups.insert(item.id) } }
                            } label: {
                                LibraryRow(hub: hub, entry: first, title: item.groupName, detail: [place(first), when(item)])
                            }
                            if open {
                                ForEach(item.entries) { entry in
                                    row(entry) { LibraryRow(hub: hub, entry: entry, detail: [entry.kindName]).padding(.leading, 20) }
                                }
                            }
                        }
                    }
                } header: {
                    Text(period.id).font(.headline).textCase(nil)
                }
            }
        } else if recent.problem == nil {
            ProgressView().frame(maxWidth: .infinity).listRowBackground(Color.clear)
        }
    }

    private func tree(_ folders: LibraryFolders, detail: @escaping (LibraryEntry, Int) -> [String?]) -> some View {
        Section {
            ForEach(folders.rows) { item in
                let depth = item.depth, inset = CGFloat(min(depth, 5)) * 20
                switch item.content {
                case .entry(let entry):
                    if entry.opensAsFolder {
                        Disclosure(open: folders.isOpen(entry), loading: folders.isLoading(entry)) {
                            Task { await folders.toggle(entry, changing: unfolding) }
                        } label: {
                            LibraryRow(hub: hub, entry: entry, detail: detail(entry, depth)).padding(.leading, inset)
                        }
                        .libraryActions(entry)
                        .onAppear { folders.appeared(entry) }
                        .onDisappear { folders.disappeared(entry) }
                    } else {
                        row(entry) { LibraryRow(hub: hub, entry: entry, detail: detail(entry, depth)).padding(.leading, inset) }
                    }
                case .empty:
                    Text(depth == 0 ? "No files" : "This folder is empty").foregroundStyle(.secondary)
                        .padding(.leading, inset).listRowBackground(Color.card)
                case .more(let pager):
                    PagerEnd(pager: pager, reconnect: reconnect)
                }
            }
        }
    }

    private func unfolding(_ change: () -> Void) {
        withAnimation(reduce ? nil : .snappy(duration: 0.25), change)
    }

    private func place(_ entry: LibraryEntry) -> String { entry.path.joined(separator: " / ") }

    private func when(_ item: LibraryRecent.Activity) -> String? {
        guard let time = instant(item.at)?.formatted(.relative(presentation: .numeric)) else { return nil }
        return switch item.why {
        case "opened": "Opened " + time
        case "shown": "Shown in chat " + time
        default: time
        }
    }

    private func row(_ entry: LibraryEntry, @ViewBuilder label: () -> some View) -> some View {
        opening(entry, label: label).listRowInsets(height.insets).libraryActions(entry)
    }

    @ViewBuilder private func opening(_ entry: LibraryEntry, @ViewBuilder label: () -> some View) -> some View {
        if entry.contents == nil {
            label().listRowBackground(Color.card)
        } else if width == .regular {
            let chosen = selection?.id == entry.id
            Button { selection = entry } label: {
                label().frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .hoverEffect(.highlight)
            .accessibilityAddTraits(chosen ? .isSelected : [])
            .listRowBackground(SelectionBackground(selected: chosen))
        } else {
            NavigationLink(value: entry, label: label).listRowBackground(Color.card)
        }
    }
}

private struct OfflineFiles<Row: View>: View {
    let text: String
    let kinds: [String]?
    let reconnect: () -> Void
    @ViewBuilder let row: (LibraryEntry) -> Row
    @Environment(OfflineLibrary.self) private var offline

    private var found: [LibraryEntry] {
        let term = text.trimmingCharacters(in: .whitespacesAndNewlines)
        return offline.shown.filter { entry in
            (term.isEmpty || entry.name.localizedStandardContains(term))
                && (kinds == nil || kinds?.contains(entry.contents?.kind ?? "file") == true)
        }
    }

    var body: some View {
        if offline.access == .locked {
            ContentUnavailableView {
                Label("Saved files are locked", systemImage: "lock")
            } description: {
                Text("Sign in again to open them.")
            } actions: {
                Button("Sign in again", action: reconnect)
            }.listRowBackground(Color.clear).listRowSeparator(.hidden)
        } else if !offline.ready {
            ProgressView().frame(maxWidth: .infinity).listRowBackground(Color.clear).listRowSeparator(.hidden)
        } else if offline.shown.isEmpty {
            ContentUnavailableView("No saved files", systemImage: "arrow.down.circle", description: Text("Open a file and choose Save offline."))
                .listRowBackground(Color.clear).listRowSeparator(.hidden)
        } else if found.isEmpty && text.isEmpty {
            ContentUnavailableView.search.listRowBackground(Color.clear).listRowSeparator(.hidden)
        } else if found.isEmpty {
            ContentUnavailableView.search(text: text).listRowBackground(Color.clear).listRowSeparator(.hidden)
        } else {
            if offline.problem != nil {
                Section { RefreshProblem(problem: offline.problem) { await offline.refresh(straightAway: true) } }.listRowBackground(Color.card)
            }
            Section {
                if case .open(let until) = offline.access, until.timeIntervalSinceNow < 7 * 86_400 {
                    Label("These files lock on \(until.formatted(.dateTime.day().month(.wide))). Open FleetFrog while connected to keep them available.",
                          systemImage: "lock").font(.subheadline).listRowBackground(Color.card)
                }
                ForEach(found) { row($0) }
            }
        }
    }
}

private struct Disclosure<Content: View>: View {
    let open: Bool
    var loading = false
    let toggle: () -> Void
    @ViewBuilder var label: () -> Content
    @Environment(\.accessibilityReduceMotion) private var reduce
    @Environment(\.rowHeight) private var height
    @State private var waiting = false

    var body: some View {
        Button(action: toggle) {
            HStack {
                label()
                Spacer(minLength: 8)
                ZStack {
                    if loading && waiting {
                        ProgressView().controlSize(.small)
                    } else {
                        Image(systemName: "chevron.forward").font(.footnote.bold()).foregroundStyle(.tertiary)
                            .rotationEffect(.degrees(open ? 90 : 0))
                            .animation(reduce ? nil : .snappy(duration: 0.25), value: open)
                    }
                }.frame(width: 16).accessibilityHidden(true)
            }.contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityValue(loading ? "Loading" : open ? "Expanded" : "Collapsed")
        .listRowBackground(Color.card)
        .listRowInsets(height.insets)
        .task(id: loading) {
            waiting = false
            guard loading else { return }
            do { try await Task.sleep(for: .milliseconds(400)) } catch { return }
            waiting = true
        }
    }
}

private struct ListProblem: View {
    let problem: String
    let reconnect: () -> Void
    let retry: () async -> Void

    var body: some View {
        Section {
            if problem == HubError.expired.rawValue {
                Text(problem)
                Button("Sign in again", action: reconnect)
            } else {
                RefreshProblem(problem: problem, retry: retry)
            }
        }.listRowBackground(Color.card)
    }
}

private struct PagerEnd: View {
    let pager: LibraryPager
    let reconnect: () -> Void

    var body: some View {
        if let problem = pager.problem {
            ListProblem(problem: problem, reconnect: reconnect) { await pager.retry() }
        } else {
            LibraryPagerEnd(pager: pager)
        }
    }
}
