import SwiftUI

extension CommentsByItem {
    convenience init(hub: Hub) {
        self.init { item in
            LibraryComments.Service(
                load: {
                    if await OfflineStore.shared.access(hub.signIn) == .unknown { try? await hub.identify() }
                    return await hub.comments(on: item)
                },
                add: { await hub.comments(on: item, body: try? JSONEncoder().encode($0)) },
                resolve: { await hub.comments(on: item, "/" + $0, body: try? JSONEncoder().encode(["resolved": $1])) },
                draft: { await OfflineStore.shared.draft(for: item, hub.signIn) },
                keep: { await OfflineStore.shared.keep($0, for: item, hub.signIn) })
        }
    }
}

struct CommentsLine: View {
    let comments: LibraryComments
    let open: () -> Void
    @Environment(LibraryEdits.self) private var edits

    var body: some View {
        Button(action: open) {
            Label(count, systemImage: "bubble")
                .font(.subheadline).foregroundStyle(.secondary)
                .frame(minHeight: 44).contentShape(Rectangle())
        }
        .buttonStyle(.plain).hoverEffect(.highlight)
        .disabled(!edits.connected).opacity(edits.connected ? 1 : 0.5)
        .padding(.horizontal, 18)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var count: String {
        switch comments.open.count {
        case 0: "Comments"
        case 1: "1 comment"
        case let count: "\(count.formatted()) comments"
        }
    }
}

struct CommentsSheet: View {
    let name: String
    let version: Int?
    let comments: LibraryComments
    @State private var showsResolved = false
    @Environment(LibraryEdits.self) private var edits
    @Environment(\.dismiss) private var dismiss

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
                                        Text("\(comments.resolved.count.formatted()) resolved")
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
                    } else if unreachable == nil {
                        ProgressView().frame(maxWidth: .infinity).listRowBackground(Color.clear)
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
                        Text(name).font(.caption).foregroundStyle(.secondary).lineLimit(1).truncationMode(.middle)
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

    private var unreachable: String? { comments.loadProblem ?? (edits.connected ? nil : LibraryComments.unreachable) }
    private var canSend: Bool { comments.canSend && unreachable == nil }
    private var shownProblem: String? { unreachable ?? (comments.isTooLong ? "Comments can have up to 10,000 characters." : comments.problem) }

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
        let action = isResolved ? "Reopen" : "Resolve", symbol = isResolved ? "arrow.uturn.backward" : "checkmark.circle"
        return HStack(alignment: .top, spacing: 8) {
            VStack(alignment: .leading, spacing: 4) {
                TimelineView(.periodic(from: .now, by: 30)) { _ in
                    Text(details(of: comment)).font(.footnote).foregroundStyle(.secondary)
                }
                Text(comment.text).textSelection(.enabled)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityElement(children: .combine)
            if edits.access == .allowed {
                Button(action, systemImage: symbol) { Task { await comments.resolve(comment, !isResolved) } }
                    .labelStyle(.iconOnly).buttonStyle(.plain).foregroundStyle(.secondary)
                    .frame(width: 44, height: 44).contentShape(Rectangle()).hoverEffect(.highlight)
                    .padding(.trailing, -12).padding(.top, -8)
                    .disabled(comments.sending || unreachable != nil)
            }
        }
        .padding(.vertical, 4)
        .listRowBackground(Color.card)
    }

    private func details(of comment: LibraryComment) -> String {
        let time = instant(comment.at).map { $0.timeIntervalSinceNow > -60 ? "Just now" : $0.formatted(.relative(presentation: .numeric)) }
        let older = comment.version.flatMap { $0 == version ? nil : "Version \($0)" }
        return [comment.by ?? "You", time, older, comment.editedAt == nil ? nil : "Edited"].compactMap(\.self).joined(separator: " · ")
    }

    private var composer: some View {
        VStack(alignment: .leading, spacing: 8) {
            if let problem = shownProblem {
                HStack(spacing: 12) {
                    Label(problem, systemImage: "exclamationmark.circle").foregroundStyle(.red)
                    if unreachable != nil {
                        Spacer(minLength: 0)
                        Button("Try again") { Task { await load() } }.frame(minHeight: 44).contentShape(Rectangle())
                    }
                }
                .font(.subheadline)
            }
            if edits.access == .allowed {
                HStack(alignment: .bottom, spacing: 8) {
                    TextField("Add a comment", text: Binding(get: { comments.draft.text }, set: { comments.write($0) }), axis: .vertical)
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
                    .buttonStyle(.plain).foregroundStyle(canSend ? Color.linkBlue : Color.secondary)
                    .disabled(!canSend)
                    .accessibilityLabel("Send")
                }
                .disabled(unreachable != nil || comments.rows == nil)
            }
        }
        .padding(.horizontal, 16).padding(.vertical, edits.access == .allowed || shownProblem != nil ? 8 : 0)
        .background(.regularMaterial)
    }
}
