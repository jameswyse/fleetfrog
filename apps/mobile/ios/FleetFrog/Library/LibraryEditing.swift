import Network
import SwiftUI

extension LibraryEdits {
    fileprivate convenience init(hub: Hub, offline: OfflineLibrary) {
        self.init(access: LastLibraryAccess.read(hub),
                  unanswered: UnansweredEdits(place: .applicationSupportDirectory.appending(path: "Library edits.json"), signIn: hub.signInDigest),
                  service: Service(
                    access: {
                        let access = try await hub.libraryAccess()
                        LastLibraryAccess.save(access, for: hub)
                        return access
                    },
                    send: { await hub.changeLibrary($0) },
                    latest: { try await hub.latest($0, named: $1) },
                    changed: { request in
                        switch request.edit.action {
                        case .trash: offline.trashed(request.edit, undone: request.undoes != nil)
                        case .pin where request.edit.entry.opensAsFolder: break
                        default: Task { await offline.recheck(request.edit.entry) }
                        }
                    }))
    }
}

private enum LastLibraryAccess {
    private static let key = "libraryAccess"

    static func read(_ hub: Hub) -> LibraryEditAccess {
        let saved = UserDefaults.standard.dictionary(forKey: key)?[hub.origin] as? String
        return saved.flatMap(LibraryEditAccess.init) ?? .hidden
    }

    static func save(_ access: LibraryEditAccess, for hub: Hub) {
        var saved = UserDefaults.standard.dictionary(forKey: key) ?? [:]
        saved[hub.origin] = access.rawValue
        UserDefaults.standard.set(saved, forKey: key)
    }
}

private enum LibrarySheet: Identifiable {
    case edit(LibraryEntry)
    case move(LibraryEntry)

    var id: String {
        switch self {
        case .edit(let entry): "edit/" + entry.id
        case .move(let entry): "move/" + entry.id
        }
    }
}

extension EnvironmentValues {
    @Entry var lowDataMode = false
    @Entry fileprivate var libraryHub: Hub?
    @Entry fileprivate var librarySheet: Binding<LibrarySheet?> = .constant(nil)
    @Entry fileprivate var connectAgain: () -> Void = {}
}

struct LibraryEditScope<Content: View>: View {
    let hub: Hub
    let offline: OfflineLibrary
    let reconnect: () -> Void
    private let content: Content
    @State private var edits: LibraryEdits
    @State private var comments: CommentsByItem
    @State private var sheet: LibrarySheet?
    @State private var network: NWPath?
    @Environment(\.scenePhase) private var phase

    init(hub: Hub, offline: OfflineLibrary, reconnect: @escaping () -> Void, @ViewBuilder content: () -> Content) {
        self.hub = hub
        self.offline = offline
        self.reconnect = reconnect
        self.content = content()
        _edits = State(initialValue: LibraryEdits(hub: hub, offline: offline))
        _comments = State(initialValue: CommentsByItem(hub: hub))
    }

    var body: some View {
        content
            .environment(\.librarySheet, $sheet)
            .environment(\.connectAgain, reconnect)
            .environment(\.libraryHub, hub)
            .environment(\.lowDataMode, network?.isConstrained ?? true)
            .sheet(item: $sheet) { sheet in
                switch sheet {
                case .edit(let entry): EditEntrySheet(entry: entry)
                case .move(let entry): MoveSheet(hub: hub, entry: entry)
                }
            }
            .sharingQuestion(Bindable(edits).sharing) { await edits.share($0) }
            .environment(edits)
            .environment(comments)
            .onChange(of: edits.unfinishedTrash, initial: true) { earlier, unfinished in
                offline.unfinishedTrash = unfinished
                if earlier.contains(where: { !unfinished.contains($0) }) { Task { await offline.refresh(straightAway: true) } }
            }
            .task(id: phase) {
                guard phase == .active else { return }
                for await network in NWPathMonitor() {
                    self.network = network
                    if network.status == .satisfied { await edits.check() } else { edits.disconnected() }
                }
            }
    }
}

extension View {
    func sharingQuestion(_ sharing: Binding<LibrarySharing?>, agree: @escaping (LibrarySharing) async -> Void) -> some View {
        alert(sharing.wrappedValue?.message ?? "",
              isPresented: Binding(get: { sharing.wrappedValue != nil }, set: { if !$0 { sharing.wrappedValue = nil } }),
              presenting: sharing.wrappedValue) { question in
            Button(question.button) { Task { await agree(question) } }
            Button("Cancel", role: .cancel) {}
        }
    }

    func libraryActions(_ entry: LibraryEntry) -> some View { modifier(LibraryRowActions(entry: entry)) }

    func onLibraryUpdate(apply: @escaping (LibraryEdit) -> Void, reread: @escaping (LibraryEdit?) async -> Void) -> some View {
        modifier(FollowsLibraryEdits(apply: apply, reread: reread))
    }
}

private struct FollowsLibraryEdits: ViewModifier {
    let apply: (LibraryEdit) -> Void
    let reread: (LibraryEdit?) async -> Void
    @Environment(LibraryEdits.self) private var edits
    @Environment(\.accessibilityReduceMotion) private var reduce

    func body(content: Content) -> some View {
        content.onChange(of: edits.update) { _, update in
            guard let update else { return }
            if let edit = update.edit { withAnimation(reduce ? nil : .default) { apply(edit) } }
            if update.settled { Task { await reread(update.edit) } }
        }
    }
}

private struct LibraryRowActions: ViewModifier {
    let entry: LibraryEntry
    @Environment(LibraryEdits.self) private var edits
    @Environment(\.libraryHub) private var hub
    @Environment(\.lowDataMode) private var lowData

    func body(content: Content) -> some View {
        if edits.access == .hidden {
            content
        } else {
            menu(content)
                .swipeActions(edge: .leading) {
                    if edits.ready && entry.archived == nil { PinButton(entry: entry).tint(Color.linkBlue) }
                }
                .swipeActions(edge: .trailing, allowsFullSwipe: false) {
                    if edits.ready && !entry.isProjectFolder {
                        Button("Move to Trash", systemImage: "trash") { act(.trash) }.tint(.red)
                    }
                }
        }
    }

    @ViewBuilder private func menu(_ content: Content) -> some View {
        if let hub, entry.contents != nil, !entry.opensAsFolder {
            content.contextMenu { LibraryActions(entry: entry) } preview: { LibraryPeek(hub: hub, entry: entry, fetches: !lowData) }
        } else {
            content.contextMenu { LibraryActions(entry: entry) }
        }
    }

    private func act(_ action: LibraryEdit.Action) {
        Task { await edits.run(LibraryEdit(entry: entry, action: action)) }
    }
}

struct LibraryMoreMenu: ToolbarContent {
    let entry: LibraryEntry
    @Environment(LibraryEdits.self) private var edits

    var body: some ToolbarContent {
        if edits.access != .hidden {
            ToolbarItem(placement: .topBarTrailing) {
                Menu { LibraryActions(entry: entry) } label: { Label("More", systemImage: "ellipsis") }
            }
        }
    }
}

private struct PinButton: View {
    let entry: LibraryEntry
    @Environment(LibraryEdits.self) private var edits

    var body: some View {
        Button(entry.pinned ? "Unpin" : "Pin", systemImage: entry.pinned ? "pin.slash" : "pin") {
            Task { await edits.run(LibraryEdit(entry: entry, action: .pin(!entry.pinned))) }
        }
    }
}

private struct LibraryActions: View {
    let entry: LibraryEntry
    @Environment(LibraryEdits.self) private var edits
    @Environment(\.librarySheet) private var sheet
    @Environment(\.connectAgain) private var connectAgain

    var body: some View {
        if edits.access == .readOnly {
            Button(action: connectAgain) {
                Label("Connect again", systemImage: "arrow.clockwise")
                Text("To organise the Library")
            }
            .disabled(!edits.connected)
        } else if edits.connected {
            actions
        } else {
            Section("Offline") { actions.disabled(true) }
        }
    }

    @ViewBuilder private var actions: some View {
        if entry.archived != nil {
            Button("Restore", systemImage: "arrow.uturn.backward") { act(.restore) }
        } else {
            PinButton(entry: entry)
            Button("Edit", systemImage: "pencil") { sheet.wrappedValue = .edit(entry) }
            if !entry.isProjectFolder {
                Button("Move to folder", systemImage: "folder") { sheet.wrappedValue = .move(entry) }
                Button("Archive", systemImage: "archivebox") { act(.archive) }
            }
        }
        if !entry.isProjectFolder {
            Divider()
            Button("Move to Trash", systemImage: "trash", role: .destructive) { act(.trash) }.tint(.red)
        }
    }

    private func act(_ action: LibraryEdit.Action) {
        Task { await edits.run(LibraryEdit(entry: entry, action: action)) }
    }
}

struct LibraryNoticeBar: View {
    @Environment(LibraryEdits.self) private var edits
    @Environment(\.connectAgain) private var connectAgain
    @Environment(\.accessibilityReduceMotion) private var reduce
    @Environment(\.accessibilityVoiceOverEnabled) private var voiceOver
    @Environment(\.accessibilitySwitchControlEnabled) private var switchControl

    private var stays: Bool { voiceOver || switchControl }

    var body: some View {
        ZStack {
            if let notice = edits.notice {
                bar(notice).id(notice.id).transition(reduce ? .opacity : .move(edge: .bottom).combined(with: .opacity))
            }
        }
        .animation(.easeOut(duration: 0.25), value: edits.notice)
        .onChange(of: edits.notice) { _, notice in
            if let notice { AccessibilityNotification.Announcement(notice.text).post() }
        }
    }

    private func bar(_ notice: LibraryNotice) -> some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 12) {
                Text(notice.text).fixedSize()
                Spacer(minLength: 12)
                buttons(notice)
            }
            VStack(alignment: .leading, spacing: 4) {
                Text(notice.text).fixedSize(horizontal: false, vertical: true).padding(.top, 8).padding(.trailing, 10)
                HStack {
                    Spacer()
                    buttons(notice)
                }
            }
        }
        .font(.subheadline)
        .foregroundStyle(Color.ink)
        .padding(.leading, 18).padding(.trailing, 8).padding(.vertical, 5)
        .frame(maxWidth: 480)
        .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 24))
        .shadow(color: .black.opacity(0.15), radius: 10, y: 3)
        .padding(.horizontal, 14)
        .padding(.bottom, 4)
        .task(id: [voiceOver, switchControl]) {
            guard notice.fades, !stays else { return }
            do { try await Task.sleep(for: .seconds(10)) } catch { return }
            edits.dismiss(notice)
        }
    }

    @ViewBuilder private func buttons(_ notice: LibraryNotice) -> some View {
        HStack(spacing: 0) {
            if let button = notice.button {
                Button(button.label) {
                    if case .connect = button { connectAgain() }
                    Task { await edits.press(notice) }
                }
                .font(.subheadline.bold()).foregroundStyle(Color.linkBlue)
                .padding(.horizontal, 10).frame(minHeight: 44).contentShape(Rectangle())
            }
            if !notice.fades || stays || notice.button == nil {
                Button { edits.dismiss(notice) } label: {
                    Image(systemName: "xmark").font(.footnote.bold()).foregroundStyle(.secondary).frame(width: 44, height: 44).contentShape(Rectangle())
                }
                .accessibilityLabel("Dismiss")
            }
        }
        .buttonStyle(.plain)
    }
}
