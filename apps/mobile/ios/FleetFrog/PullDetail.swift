import SwiftUI

extension Color {
    static let card = pond(0xffffff, 0x1d211e)
}

struct ProjectGlyph: View {
    let icon: String?
    let color: Color

    var body: some View {
        let name = icon ?? "box"
        if let data = Dashboard.picture(name), let image = UIImage(data: data) {
            Image(uiImage: image).resizable().scaledToFit().frame(width: 24, height: 24).accessibilityHidden(true)
        } else if let png = Dashboard.icons[name], let data = Data(base64Encoded: png), let image = UIImage(data: data) {
            Image(uiImage: image).renderingMode(.template).resizable().scaledToFit()
                .frame(width: 24, height: 24).foregroundStyle(color).accessibilityHidden(true)
        } else {
            Image(systemName: "folder").foregroundStyle(color).accessibilityHidden(true)
        }
    }
}

extension Pulls.Pull {
    var color: Color {
        if draft || state == "Awaiting review" || state == "Merge state unknown" { return .secondary }
        if state == "Review requested" { return .linkBlue }
        return ["changes-requested", "conflicts", "blocked", "behind"].contains(status ?? "") ? .warning : .group("green")
    }

    @ViewBuilder var summary: some View {
        checkLabel.font(.caption.weight(.medium))
        if state != "Open" {
            Text(state).font(.caption).foregroundStyle(color)
        }
    }

    @ViewBuilder var checkLabel: some View {
        switch actions ?? checks {
        case "passed": Text("\(Image(systemName: "checkmark.circle")) Actions passed").foregroundStyle(Color.group("green"))
        case "failed": Text("\(Image(systemName: "xmark.circle")) Actions failed").foregroundStyle(Color.group("red"))
        case "running": Text("\(Image(systemName: "clock")) Actions running").foregroundStyle(.secondary)
        case "partial": Text("Actions incomplete").foregroundStyle(.secondary)
        case "skipped": Text("Actions skipped").foregroundStyle(.secondary)
        case "none": Text("No Actions runs").foregroundStyle(.secondary)
        case "needs-access", "unavailable": Text("Checks unavailable").foregroundStyle(.secondary)
        case "SUCCESS": Text("\(Image(systemName: "checkmark.circle")) Checks passed").foregroundStyle(Color.group("green"))
        case "FAILURE", "ERROR": Text("\(Image(systemName: "xmark.circle")) Checks failed").foregroundStyle(Color.group("red"))
        case "EXPECTED": Text("\(Image(systemName: "clock")) Checks pending").foregroundStyle(.secondary)
        case "PENDING": Text("\(Image(systemName: "clock")) Checks running").foregroundStyle(.secondary)
        default: EmptyView()
        }
    }
}

struct PullDetail: View {
    let hub: Hub
    let pull: Pulls.Pull
    let problem: String?
    @Environment(\.horizontalSizeClass) private var width
    @State private var scrolled = false

    @ViewBuilder private var changes: some View {
        if let added = pull.additions, let removed = pull.deletions {
            HStack {
                Text("+\(added)").foregroundStyle(Color.group("green")).accessibilityLabel("\(added) lines added")
                Text("−\(removed)").foregroundStyle(Color.group("red")).accessibilityLabel("\(removed) lines removed")
            }.monospacedDigit()
        }
        if let updated = instant(pull.updatedAt) {
            Text("Updated " + updated.formatted(.relative(presentation: .numeric))).font(.subheadline).foregroundStyle(.secondary)
        }
    }

    var body: some View {
        List {
            RefreshProblem(problem: problem)
            Section {
                VStack(alignment: .leading, spacing: 10) {
                    Text(pull.title).font(.title2.bold()).onScrollVisibilityChange { scrolled = !$0 }
                    Text([pull.id, pull.author.map { "@" + $0 }].compactMap { $0 }.joined(separator: " · "))
                        .foregroundStyle(.secondary).font(.subheadline)
                    Text(pull.state).font(.subheadline.weight(.medium)).foregroundStyle(pull.color)
                        .padding(.horizontal, 12).padding(.vertical, 5).background(pull.color.opacity(0.12), in: Capsule())
                }
                .listRowInsets(EdgeInsets(top: 5, leading: 0, bottom: 4, trailing: 0)).listRowBackground(Color.clear)
            }
            Section {
                pull.checkLabel
                HStack(spacing: 6) {
                    Image(systemName: "arrow.triangle.branch").foregroundStyle(Color.reeds).frame(width: 18)
                    Text(pull.branch).font(.system(.subheadline, design: .monospaced)).textSelection(.enabled)
                }
                if pull.additions != nil && pull.deletions != nil || instant(pull.updatedAt) != nil {
                    ViewThatFits(in: .horizontal) {
                        HStack { changes }.fixedSize()
                        VStack(alignment: .leading, spacing: 5) { changes }
                    }
                }
                if pull.stale { Text("Reading out of date").foregroundStyle(Color.warning) }
            }.listRowBackground(Color.card)
            if let copies = pull.copies, !copies.isEmpty {
                Section("Local work") {
                    ForEach(copies.indices, id: \.self) { index in
                        let copy = copies[index]
                        VStack(alignment: .leading, spacing: 6) {
                            Text([copy.machine, copy.state].compactMap { $0 }.joined(separator: " · "))
                            if let session = copy.session {
                                NavigationLink { SessionScreen(hub: hub, session: session) } label: {
                                    Text(session.name).foregroundStyle(Color.linkBlue).font(.subheadline)
                                }
                            }
                        }
                    }
                }.listRowBackground(Color.card)
            }
            if let link = pull.link {
                Link(destination: link) {
                    Text("Open on GitHub").frame(maxWidth: width == .regular ? nil : .infinity)
                }.buttonStyle(.borderedProminent).controlSize(.large).frame(maxWidth: .infinity).listRowInsets(EdgeInsets(top: 5, leading: 0, bottom: 4, trailing: 0)).listRowBackground(Color.clear)
            }
        }
        .contentMargins(.top, 8, for: .scrollContent)
        .listSectionSpacing(14)
        .scrollContentBackground(.hidden).background(Color.shore)
        .navigationTitle(scrolled ? pull.id : "").navigationBarTitleDisplayMode(.inline)
    }
}
