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
        .frame(maxWidth: .infinity, alignment: .trailing)
    }
}

struct CommentsSheet: View {
    let entry: LibraryEntry
    let version: Int?
    @State private var comments: LibraryComments
    @State private var showsResolved = false
    @FocusState private var writing: Bool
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
                    } else if comments.problem == nil {
                        ProgressView().frame(maxWidth: .infinity).listRowBackground(Color.clear)
                    } else {
                        Button("Try again") { Task { await comments.load() } }.listRowBackground(Color.card)
                    }
                }
                .onChange(of: comments.added) { _, added in withAnimation { list.scrollTo(added, anchor: .bottom) } }
            }
            .listStyle(.insetGrouped)
            .scrollContentBackground(.hidden).background(Color.shore)
            .scrollDismissesKeyboard(.interactively)
            .refreshable { await comments.load() }
            .safeAreaInset(edge: .bottom, spacing: 0) { composer }
            .navigationTitle("Comments").navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Close", systemImage: "xmark") { dismiss() } }
            }
        }
        .presentationDetents([.medium, .large]).presentationBackground(Color.shore)
        .task { await comments.load() }
        .onChange(of: comments.problem) { _, problem in if let problem { AccessibilityNotification.Announcement(problem).post() } }
        .onChange(of: comments.isReadOnly) { Task { await edits.check() } }
    }

    private func row(_ comment: LibraryComment) -> some View {
        let isResolved = comment.resolvedAt != nil
        let action = isResolved ? "Reopen" : "Resolve", symbol = isResolved ? "arrow.uturn.backward" : "checkmark"
        return HStack(alignment: .top, spacing: 8) {
            VStack(alignment: .leading, spacing: 4) {
                Text(comment.by ?? "You").font(.subheadline.bold())
                Text(details(of: comment)).font(.footnote).foregroundStyle(.secondary)
                Text(comment.text).textSelection(.enabled).padding(.top, 2)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityElement(children: .combine)
            if edits.access == .allowed {
                Button(action, systemImage: symbol) { Task { await comments.resolve(comment, !isResolved) } }
                    .labelStyle(.iconOnly).buttonStyle(.plain).foregroundStyle(.secondary)
                    .frame(width: 44, height: 44).contentShape(Rectangle()).hoverEffect(.highlight)
                    .padding(.trailing, -12).padding(.top, -8)
                    .disabled(comments.sending)
            }
        }
        .padding(.vertical, 4)
        .opacity(isResolved ? 0.7 : 1)
        .listRowBackground(Color.card)
    }

    private func details(of comment: LibraryComment) -> String {
        let time = instant(comment.at).map { $0.timeIntervalSinceNow > -60 ? "Just now" : $0.formatted(.relative(presentation: .numeric)) }
        let older = comment.version.flatMap { $0 == version ? nil : "Version \($0)" }
        return [time, older, comment.editedAt == nil ? nil : "Edited"].compactMap(\.self).joined(separator: " · ")
    }

    private var composer: some View {
        VStack(alignment: .leading, spacing: 8) {
            if let problem = comments.problem {
                Label(problem, systemImage: "exclamationmark.circle").font(.subheadline).foregroundStyle(.red)
            }
            if edits.access == .allowed {
                HStack(alignment: .bottom, spacing: 8) {
                    TextField("Add a comment", text: Binding(get: { comments.draft.text }, set: comments.write), axis: .vertical)
                        .lineLimit(1...6).focused($writing)
                        .padding(.horizontal, 14).padding(.vertical, 10)
                        .background(Color.card, in: RoundedRectangle(cornerRadius: 20))
                        .disabled(comments.sending)
                    Button { Task { await comments.send(version: version) } } label: {
                        Group {
                            if comments.sending { ProgressView() } else { Image(systemName: "arrow.up.circle.fill").font(.title) }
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
        .padding(.horizontal, 16).padding(.vertical, 8)
        .background(Color.shore)
    }
}
