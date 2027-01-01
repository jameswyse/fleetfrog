import SwiftUI

extension LibraryComments {
    convenience init(hub: Hub, item: String) {
        let drafts = OfflineStore.shared
        self.init(Service(
            load: { await hub.comments(on: item) },
            add: { await hub.comments(on: item, body: try? JSONEncoder().encode($0)) },
            resolve: { await hub.comments(on: item, "/" + $0, body: try? JSONEncoder().encode(["resolved": $1])) },
            draft: { await drafts.draft(for: item, hub.signIn) },
            keep: { await drafts.keep($0, for: item, hub.signIn) }))
    }
}

struct CommentsLine: View {
    let entry: LibraryEntry
    let version: Int?
    let comments: LibraryComments
    @Environment(LibraryEdits.self) private var edits
    @Environment(\.librarySheet) private var sheet

    var body: some View {
        Button { sheet.wrappedValue = .comments(entry, version: version, comments) } label: {
            HStack(spacing: 6) {
                Image(systemName: "bubble").accessibilityHidden(true)
                Text("Comments")
                if !comments.open.isEmpty { Text(comments.open.count.formatted()).bold().foregroundStyle(Color.ink) }
            }
            .font(.subheadline).foregroundStyle(.secondary)
            .padding(.horizontal, 18).frame(minHeight: 44).contentShape(Rectangle())
        }
        .buttonStyle(.plain).hoverEffect(.highlight)
        .accessibilityElement(children: .combine)
        .disabled(!edits.connected).opacity(edits.connected ? 1 : 0.5)
        .frame(maxWidth: .infinity, alignment: .trailing)
    }
}

struct CommentsSheet: View {
    let entry: LibraryEntry
    let version: Int?
    @State private var comments: LibraryComments
    @State private var showsResolved = false
    @Environment(LibraryEdits.self) private var edits
    @Environment(\.connectAgain) private var connectAgain
    @Environment(\.dismiss) private var dismiss

    init(hub: Hub, entry: LibraryEntry, version: Int?, comments: LibraryComments?) {
        self.entry = entry
        self.version = version
        _comments = State(initialValue: comments ?? LibraryComments(hub: hub, item: entry.id))
    }

    var body: some View {
        NavigationStack {
            ScrollViewReader { list in
                ListWithoutLines {
                    if let rows = comments.rows {
                        if rows.isEmpty { Text("No comments").foregroundStyle(.secondary).frame(maxWidth: .infinity).listRowBackground(Color.clear) }
                        ForEach(comments.open, content: row)
                        if !comments.resolved.isEmpty {
                            Section {
                                Button { withAnimation { showsResolved.toggle() } } label: {
                                    HStack {
                                        Text("Resolved")
                                        Text(comments.resolved.count.formatted())
                                        Spacer()
                                        Image(systemName: showsResolved ? "chevron.down" : "chevron.forward").font(.footnote.bold()).accessibilityHidden(true)
                                    }
                                    .foregroundStyle(.secondary).contentShape(Rectangle())
                                }
                                .buttonStyle(.plain).accessibilityValue(showsResolved ? "Expanded" : "Collapsed")
                                if showsResolved { ForEach(comments.resolved, content: row) }
                            }
                            .listRowBackground(Color.card)
                        }
                    } else if comments.loadProblem == nil {
                        ProgressView().frame(maxWidth: .infinity).listRowBackground(Color.clear)
                    } else {
                        Button("Try again") { Task { await load() } }.listRowBackground(Color.card)
                    }
                }
                .onChange(of: comments.added) { _, added in if let added { Task { await show(added, in: list) } } }
            }
            .listStyle(.insetGrouped)
            .scrollContentBackground(.hidden).background(Color.shore)
            .contentMargins(.top, 8, for: .scrollContent)
            .scrollDismissesKeyboard(.interactively)
            .refreshable { await load() }
            .safeAreaInset(edge: .bottom, spacing: 0) { composer }
            .navigationTitle("Comments").navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .principal) {
                    VStack(spacing: 0) {
                        Text("Comments").font(.headline)
                        Text(entry.name).font(.caption).foregroundStyle(.secondary).lineLimit(1).truncationMode(.middle)
                    }
                    .accessibilityElement(children: .combine).accessibilityAddTraits(.isHeader)
                }
                ToolbarItem(placement: .cancellationAction) { Button("Close", systemImage: "xmark") { dismiss() } }
            }
        }
        .presentationDetents([.medium, .large]).presentationBackground(Color.shore)
        .task {
            while !Task.isCancelled {
                await load()
                try? await Task.sleep(for: .seconds(15))
            }
        }
        .onDisappear(perform: comments.closed)
        .onChange(of: shownProblem) { _, problem in if let problem { AccessibilityNotification.Announcement(problem).post() } }
        .onChange(of: comments.isReadOnly) { Task { await edits.check() } }
    }

    private var shownProblem: String? { comments.problem ?? comments.loadProblem }

    private func load() async {
        if !edits.connected { await edits.check() }
        await comments.load()
    }

    private func show(_ added: String, in list: ScrollViewProxy) async {
        try? await Task.sleep(for: .milliseconds(150))
        withAnimation { list.scrollTo(added, anchor: .bottom) }
    }

    private func row(_ comment: LibraryComment) -> some View {
        let isResolved = comment.resolvedAt != nil
        let action = isResolved ? "Reopen" : "Resolve", symbol = isResolved ? "checkmark.circle.fill" : "circle"
        return HStack(alignment: .top, spacing: 8) {
            VStack(alignment: .leading, spacing: 4) {
                Text(comment.by ?? "You").font(.subheadline.bold())
                TimelineView(.periodic(from: .now, by: 30)) { _ in
                    Text(details(of: comment)).font(.footnote).foregroundStyle(.secondary)
                }
                Text(comment.text).textSelection(.enabled).padding(.top, 2)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityElement(children: .combine)
            if edits.access == .allowed {
                Button(action, systemImage: symbol) { Task { await comments.resolve(comment, !isResolved) } }
                    .labelStyle(.iconOnly).buttonStyle(.plain).foregroundStyle(.secondary)
                    .frame(width: 44, height: 44).contentShape(Rectangle()).hoverEffect(.highlight)
                    .padding(.trailing, -12).padding(.top, -8)
                    .disabled(comments.sending || !edits.connected)
            }
        }
        .padding(.vertical, 4)
        .listRowBackground(Color.card)
    }

    private func details(of comment: LibraryComment) -> String {
        let time = instant(comment.at).map { $0.timeIntervalSinceNow > -60 ? "Just now" : $0.formatted(.relative(presentation: .numeric)) }
        let older = comment.version.flatMap { $0 == version ? nil : "Version \($0)" }
        return [time, older, comment.editedAt == nil ? nil : "Edited"].compactMap(\.self).joined(separator: " · ")
    }

    private var composer: some View {
        VStack(alignment: .leading, spacing: 8) {
            if let problem = shownProblem {
                Label(problem, systemImage: "exclamationmark.circle").font(.subheadline).foregroundStyle(.red)
            }
            if edits.access == .allowed {
                HStack(alignment: .bottom, spacing: 8) {
                    TextField("Add a comment", text: Binding(get: { comments.draft.text }, set: comments.write), axis: .vertical)
                        .lineLimit(1...6)
                        .padding(.horizontal, 14).padding(.vertical, 10)
                        .background(Color.card, in: RoundedRectangle(cornerRadius: 20))
                        .disabled(comments.adding)
                    Button { Task { await comments.send(version: version) } } label: {
                        Group {
                            if comments.adding { ProgressView() } else { Image(systemName: "arrow.up.circle.fill").font(.title) }
                        }
                        .frame(width: 44, height: 44).contentShape(Rectangle())
                    }
                    .buttonStyle(.plain).foregroundStyle(comments.canSend ? Color.linkBlue : Color.secondary)
                    .disabled(!comments.canSend)
                    .accessibilityLabel("Add comment")
                }
            } else {
                Button(action: connectAgain) {
                    VStack(alignment: .leading) {
                        Text("Connect again").bold().foregroundStyle(Color.linkBlue)
                        Text("To add comments").font(.subheadline).foregroundStyle(.secondary)
                    }
                    .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading).contentShape(Rectangle())
                }
                .buttonStyle(.plain)
            }
        }
        .disabled(!edits.connected)
        .padding(.horizontal, 16).padding(.vertical, 8)
        .background(.regularMaterial)
    }
}
