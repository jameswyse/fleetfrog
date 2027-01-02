import SwiftUI

private extension Color {
    static let earlierVersion = pond(0xe2f3e0, 0x1b3022)
}

struct EarlierVersion {
    let number: Int
    let canViewLatest: Bool
    let viewLatest: () -> Void
}

struct ReadingLine: View {
    let version: Int?
    let isLatest: Bool
    let earlier: EarlierVersion?
    let comments: LibraryComments
    let showVersions, showComments: () -> Void
    @Environment(LibraryEdits.self) private var edits

    var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 20) {
                versionShown
                if version != nil { Spacer(minLength: 0) }
                CommentsButton(comments: comments, open: showComments)
                if version == nil { Spacer(minLength: 0) }
            }
            VStack(alignment: .leading, spacing: 0) {
                versionShown
                CommentsButton(comments: comments, open: showComments)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .font(.subheadline).foregroundStyle(.secondary)
        .padding(.horizontal, 18)
        .buttonStyle(.plain)
        .background(earlier == nil ? Color.clear : Color.earlierVersion, ignoresSafeAreaEdges: .horizontal)
    }

    @ViewBuilder private var versionShown: some View {
        if let version {
            HStack(spacing: 20) {
                Button(action: showVersions) { VersionLabel(number: version, isLatest: isLatest, isEarlier: earlier != nil) }
                    .hoverEffect(.highlight).accessibilityHint("Shows all versions")
                    .disabled(!edits.connected).opacity(edits.connected ? 1 : 0.5)
                if let earlier { ViewLatestButton(earlier: earlier) }
            }
        }
    }
}

struct EarlierVersionLine: View {
    let earlier: EarlierVersion

    var body: some View {
        HStack(spacing: 20) {
            VersionLabel(number: earlier.number, isEarlier: true)
            ViewLatestButton(earlier: earlier)
        }
        .font(.subheadline).buttonStyle(.plain)
        .padding(.horizontal, 18)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.earlierVersion, ignoresSafeAreaEdges: .horizontal)
    }
}

private struct VersionLabel: View {
    let number: Int
    var isLatest = false
    let isEarlier: Bool

    var body: some View {
        Label(isLatest ? "Version \(number) · Latest" : "Version \(number)", systemImage: "clock.arrow.circlepath")
            .accessibilityLabel(isLatest ? "Version \(number), Latest" : "Version \(number)")
            .fontWeight(isEarlier ? .semibold : .regular)
            .foregroundStyle(isEarlier ? Color.ink : Color.secondary)
            .frame(minHeight: 44).contentShape(Rectangle())
    }
}

private struct ViewLatestButton: View {
    let earlier: EarlierVersion

    var body: some View {
        Button(action: earlier.viewLatest) {
            Text("View latest").foregroundStyle(Color.linkBlue).frame(minHeight: 44).contentShape(Rectangle())
        }
        .hoverEffect(.highlight)
        .disabled(!earlier.canViewLatest).opacity(earlier.canViewLatest ? 1 : 0.5)
    }
}

struct VersionsSheet: View {
    let name: String
    let viewing: Int?
    let versions: HubPager<LibraryVersion>
    let open: (_ version: Int) -> Void
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            ScrollViewReader { list in
                ListWithoutLines { LibraryPagerRows(pager: versions, empty: "No versions", row: row) }
                    .onAppear { if let viewing { list.scrollTo(viewing, anchor: .center) } }
            }
                .listStyle(.insetGrouped)
                .scrollContentBackground(.hidden).background(Color.shore)
                .contentMargins(.top, 8, for: .scrollContent)
                .refreshable { await versions.reread() }
                .navigationTitle("Versions").navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    TitleWithDetail(title: "Versions", detail: name)
                    ToolbarItem(placement: .cancellationAction) { Button("Close", systemImage: "xmark") { dismiss() } }
                }
        }
        .presentationDetents([.medium, .large]).presentationBackground(Color.shore)
        .task { await versions.reread() }
    }

    private func row(_ saved: LibraryVersion) -> some View {
        let isLatest = saved.version == versions.rows?.first?.version
        return Button {
            dismiss()
            if saved.version != viewing { open(saved.version) }
        } label: {
            HStack(spacing: 12) {
                VStack(alignment: .leading, spacing: 4) {
                    HStack(spacing: 8) {
                        Text("Version \(saved.version)").fontWeight(.semibold)
                        if isLatest { Text("Latest").font(.subheadline).foregroundStyle(.secondary) }
                    }
                    Text(details(of: saved)).font(.footnote).foregroundStyle(.secondary)
                    if let note = saved.note, !note.isEmpty { Text(note).font(.subheadline).padding(.top, 2) }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                if saved.version == viewing { Image(systemName: "checkmark").foregroundStyle(Color.linkBlue).accessibilityHidden(true) }
            }
            .padding(.vertical, 4).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(saved.version == viewing ? .isSelected : [])
        .disabled(saved.missing).opacity(saved.missing ? 0.5 : 1)
    }

    private func details(of saved: LibraryVersion) -> String {
        [instant(saved.savedAt)?.formatted(.relative(presentation: .numeric)), saved.by ?? "You", saved.missing ? "Missing" : nil]
            .compactMap(\.self).joined(separator: " · ")
    }
}

struct TitleWithDetail: ToolbarContent {
    let title: String
    let detail: String

    var body: some ToolbarContent {
        ToolbarItem(placement: .principal) {
            VStack(spacing: 0) {
                Text(title).font(.headline).lineLimit(1).truncationMode(.middle)
                Text(detail).font(.caption).foregroundStyle(.secondary).lineLimit(1).truncationMode(.middle)
            }
            .accessibilityElement(children: .combine).accessibilityAddTraits(.isHeader)
        }
    }
}
