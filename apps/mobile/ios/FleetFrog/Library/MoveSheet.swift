import SwiftUI

private enum Destination: Hashable {
    case folder(LibraryEntry)
    case project(id: String, name: String)

    var place: LibraryPlace {
        switch self {
        case .folder(let entry): .folder(entry.id)
        case .project(let id, _): .project(id)
        }
    }

    var name: String {
        switch self {
        case .folder(let entry): entry.name
        case .project(_, let name): name
        }
    }

    var path: String {
        switch self {
        case .folder(let entry): (entry.path + [entry.name]).joined(separator: " / ")
        case .project(_, let name): name
        }
    }
}

struct MoveSheet: View {
    let hub: Hub
    @State private var entry: LibraryEntry
    @State private var path: [Destination] = []
    @State private var problem: String?
    @State private var sharing: LibrarySharing?
    @State private var movedTo: LibraryEntry?
    @State private var unanswered: LibraryEdit?
    @State private var moving = false
    @Environment(LibraryEdits.self) private var edits
    @Environment(\.dismiss) private var dismiss

    init(hub: Hub, entry: LibraryEntry) {
        self.hub = hub
        _entry = State(initialValue: entry)
    }

    private var isAlreadyHere: Bool {
        guard let place = path.last?.place else { return entry.folder != nil && entry.parent == nil }
        return place == entry.parent.map { .folder($0) }
    }

    private var canStayHere: Bool { entry.folder != nil || !path.isEmpty }

    var body: some View {
        NavigationStack(path: $path) {
            DestinationList(hub: hub, moving: entry, inside: nil)
                .navigationDestination(for: Destination.self) { DestinationList(hub: hub, moving: entry, inside: $0) }
        }
        .environment(\.cancelMove) { dismiss() }
        .safeAreaInset(edge: .bottom) { if canStayHere || problem != nil { footer } }
        .disabled(moving)
        .onChange(of: path) { problem = nil }
        .onChange(of: problem) { if let problem { AccessibilityNotification.Announcement(problem).post() } }
        .interactiveDismissDisabled(moving)
        .onDisappear { edits.forgetLost() }
        .sharingQuestion($sharing) { question in
            moving = true
            unanswered = question.request.edit
            await finish(edits.agree(to: question))
        }
        .alert(movedTo.map { "\($0.name) is now in \($0.path.isEmpty ? "the top level" : $0.path.joined(separator: " / "))." } ?? "",
               isPresented: Binding(get: { movedTo != nil }, set: { if !$0 { movedTo = nil } }), presenting: movedTo) { latest in
            Button("Move") {
                entry = latest
                Task { await move() }
            }
            Button("Cancel", role: .cancel) { entry = latest }
        }
    }

    private var footer: some View {
        VStack(alignment: .leading, spacing: 10) {
            if let problem { Label(problem, systemImage: "exclamationmark.circle").font(.subheadline).foregroundStyle(.red) }
            if isAlreadyHere && unanswered == nil {
                Text(path.isEmpty ? "Already at the top level" : "Already in this folder").foregroundStyle(.secondary).frame(maxWidth: .infinity, minHeight: 46)
            } else if canStayHere {
                Button { Task { await move() } } label: {
                    Group { if moving { ProgressView() } else { Text("Move").bold() } }
                        .foregroundStyle(Color.pond(0xffffff, 0x0f1a15)).frame(maxWidth: .infinity, minHeight: 32)
                }
                .buttonStyle(.borderedProminent)
            }
        }
        .padding(.horizontal, 20).padding(.vertical, 12)
        .background(.regularMaterial)
    }

    private func move() async {
        problem = nil
        moving = true
        let to = path.last
        let action = LibraryEdit.Action.move(to: to?.place ?? .top, name: to?.name ?? "the top level")
        if let unanswered, unanswered.action != action {
            guard let latest = await edits.latest(entry) else {
                problem = LibraryEdits.unreachable
                moving = false
                return
            }
            self.unanswered = nil
            guard unanswered.explains(latest) else {
                moving = false
                movedTo = latest
                return
            }
            entry = latest
            if isAlreadyHere { return dismiss() }
        }
        let edit = LibraryEdit(entry: entry, action: action)
        let outcome = await edits.perform(edit)
        if case .failed = outcome { unanswered = edit }
        await finish(outcome)
    }

    private func finish(_ outcome: LibraryEdits.Outcome) async {
        defer { moving = false }
        switch outcome {
        case .done: dismiss()
        case .sharing(let question): sharing = question
        case .failed(let notice): problem = notice.text
        case .refused(let refusal) where refusal.reason == "ChangedSince":
            guard let latest = await edits.latest(entry, refusal) else {
                problem = refusal.message()
                return
            }
            movedTo = latest
        case .refused(let refusal): problem = refusal.message(choosing: true)
        }
    }
}

extension EnvironmentValues {
    @Entry fileprivate var cancelMove: () -> Void = {}
}

private struct DestinationList: View {
    let hub: Hub
    let moving: LibraryEntry
    let inside: Destination?
    @State private var pager: LibraryPager
    @State private var projects: [Project] = []
    @State private var text = ""
    @State private var found: LibraryPager?
    @Environment(\.cancelMove) private var cancel

    private struct Project: Decodable, Identifiable { let id, name: String }
    private struct Projects: Decodable { let projects: [Project] }

    init(hub: Hub, moving: LibraryEntry, inside: Destination?) {
        self.hub = hub
        self.moving = moving
        self.inside = inside
        _pager = State(initialValue: LibraryPager { cursor in
            switch inside {
            case .folder(let entry): try await hub.libraryFolder(entry.id, after: cursor)
            case .project: LibraryPage(rows: [], next: nil)
            case nil: try await hub.libraryFolder(nil, after: cursor)
            }
        })
    }

    private var search: LibrarySearch? { LibrarySearch(text: text, kind: nil) }

    private var withoutFolder: [Project] {
        guard inside == nil, search == nil, let rows = pager.rows, pager.next == nil else { return [] }
        let known = Set(rows.compactMap(\.project))
        return projects.filter { !known.contains($0.id) }
    }

    var body: some View {
        if inside == nil {
            list.searchable(text: $text, placement: .navigationBarDrawer(displayMode: .always), prompt: "Search folders")
        } else {
            list
        }
    }

    private var list: some View {
        ListWithoutLines {
            let shown = search == nil ? pager : found
            Section {
                ForEach((shown?.rows ?? []).filter { $0.opensAsFolder && $0.id != moving.id }) { folder in
                    NavigationLink(value: Destination.folder(folder)) {
                        LibraryRow(hub: hub, entry: folder, detail: [search == nil ? folder.kindName : folder.path.joined(separator: " / ")])
                    }
                }
                ForEach(withoutFolder) { project in
                    NavigationLink(value: Destination.project(id: project.id, name: project.name)) {
                        LibraryRow(hub: hub, entry: .emptyFolder(project.id, named: project.name), detail: ["0 files"])
                    }
                }
                if let shown {
                    if shown.problem != nil { RefreshProblem(problem: shown.problem) { await shown.retry() } } else { LibraryPagerEnd(pager: shown) }
                    if shown.rows?.contains(where: { $0.opensAsFolder && $0.id != moving.id }) == false, shown.next == nil,
                       shown.problem == nil, withoutFolder.isEmpty {
                        Text("No folders").foregroundStyle(.secondary)
                    }
                }
            } header: {
                if search == nil, inside.map({ $0.path != $0.name }) ?? true { Text(inside?.path ?? "Top level").textCase(nil) }
            }
            .listRowBackground(Color.card)
        }
        .projectListStyle()
        .navigationLinkIndicatorVisibility(.hidden)
        .navigationTitle(inside?.name ?? "Move to folder")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar { ToolbarItem(placement: .topBarTrailing) { Button("Cancel", action: cancel) } }
        .task { if pager.rows == nil { await pager.reload() } }
        .task { if inside == nil { projects = (try? await hub.read("/projects", as: Projects.self).projects) ?? [] } }
        .task(id: search) {
            guard let search else { return found = nil }
            do { try await Task.sleep(for: .milliseconds(280)) } catch { return }
            let results = LibraryPager { cursor in
                var page = search
                page.after = cursor
                return try await hub.searchLibrary(page)
            }
            await results.reload()
            if !Task.isCancelled { found = results }
        }
    }
}

extension LibraryEntry {
    fileprivate static func emptyFolder(_ id: String, named name: String) -> LibraryEntry {
        LibraryEntry(id: id, name: name, project: id, path: [], pinned: false, changedAt: "",
                     folder: Folder(keepTogether: false, files: 0), contents: nil, previewUrl: nil)
    }
}
