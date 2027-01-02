import SwiftUI

extension Color {
    static let card = pond(0xffffff, 0x1d211e)
}

extension Dashboard {
    static func symbol(_ name: String) -> UIImage? {
        icons[name].flatMap { Data(base64Encoded: $0) }.flatMap(UIImage.init)
    }
}

struct ProjectGlyph: View {
    let icon: String?
    let color: Color
    var picture: CGFloat = 24
    var symbol: CGFloat = 24

    var body: some View {
        let name = icon ?? "box"
        if let data = Dashboard.picture(name), let image = UIImage(data: data) {
            Image(uiImage: image).resizable().scaledToFit().frame(width: picture, height: picture)
                .clipShape(RoundedRectangle(cornerRadius: 5)).accessibilityHidden(true)
        } else if let image = Dashboard.symbol(name) {
            Image(uiImage: image).renderingMode(.template).resizable().scaledToFit()
                .frame(width: symbol, height: symbol).foregroundStyle(color).accessibilityHidden(true)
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

    @ViewBuilder var size: some View {
        HStack(spacing: 5) {
            if let additions {
                Text("+\(additions)").foregroundStyle(Color.group("green"))
                    .accessibilityLabel(additions == 1 ? "1 line added" : "\(additions) lines added")
            }
            if let deletions {
                Text("−\(deletions)").foregroundStyle(Color.group("red"))
                    .accessibilityLabel(deletions == 1 ? "1 line removed" : "\(deletions) lines removed")
            }
        }.monospacedDigit().fontWeight(.semibold)
    }

    var headlineColor: Color { stale ? .warning : color }

    func check(_ result: String?) -> (title: String, symbol: String?, color: Color) {
        switch result {
        case "FAILURE", "ERROR": ("Checks failed", "xmark.circle", .group("red"))
        case "failed": ("Actions failed", "xmark.circle", .group("red"))
        case "EXPECTED": ("Checks pending", "clock", .secondary)
        case "PENDING": ("Checks running", "clock", .secondary)
        case "running": ("Actions running", "clock", .secondary)
        case "SUCCESS": ("Checks passed", "checkmark.circle", .group("green"))
        case "passed": ("Actions passed", "checkmark.circle", .group("green"))
        case "partial": ("Actions incomplete", nil, .secondary)
        case "skipped": ("Actions skipped", nil, .secondary)
        case "none": ("No Actions runs", nil, .secondary)
        case nil where updatedAt != nil: ("No checks reported", nil, .secondary)
        default: ("Checks unavailable", nil, .secondary)
        }
    }

    func checkLabel(_ result: String?) -> some View {
        let check = check(result)
        return HStack(spacing: 5) {
            if let symbol = check.symbol { Image(systemName: symbol).accessibilityHidden(true) }
            Text(check.title)
        }.foregroundStyle(check.color)
    }
}

struct PullRow: View {
    let pull: Pulls.Pull
    @Environment(\.rowHeight) private var height

    var body: some View {
        let compact = height == .compact
        VStack(alignment: .leading, spacing: compact ? 3 : 8) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(pull.reference).layoutPriority(1).fixedSize(horizontal: false, vertical: true)
                if let opened = instant(pull.openedAt) {
                    Spacer(minLength: 0)
                    Text("Opened \(opened.formatted(.relative(presentation: .numeric)))")
                        .multilineTextAlignment(.trailing)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .font(height.note).foregroundStyle(.secondary)
            Text(pull.title).font(height.title).fixedSize(horizontal: false, vertical: true)
            pull.checkLabel(pull.checkStatus).font(height.detail)
            ViewThatFits(in: .horizontal) {
                HStack {
                    Text(pull.headline).foregroundStyle(pull.headlineColor).fixedSize()
                    Spacer(minLength: 12)
                    pull.size.fixedSize()
                }
                VStack(alignment: .leading) {
                    Text(pull.headline).foregroundStyle(pull.headlineColor)
                    pull.size
                }
            }.font(height.detail)
        }
        .padding(.vertical, compact ? 0 : 6)
        .accessibilityElement(children: .combine)
    }
}

struct PullDetail: View {
    let hub: Hub
    let pull: Pulls.Pull
    let problem: String?
    let retry: () async -> Void
    @Environment(\.horizontalSizeClass) private var width
    @State private var scrolled = false

    @ViewBuilder private func external<Content: View>(_ url: URL?, label: String, @ViewBuilder content: () -> Content) -> some View {
        if let url {
            Link(destination: url) {
                HStack(spacing: 10) {
                    content().frame(maxWidth: .infinity, alignment: .leading)
                    Image(systemName: "arrow.up.right").foregroundStyle(Color.linkBlue).accessibilityHidden(true)
                }.foregroundStyle(Color.ink).contentShape(Rectangle())
            }.accessibilityLabel(label)
        } else {
            content()
        }
    }

    private func reviewers(_ names: [String], label: String, color: Color) -> some View {
        ForEach(names, id: \.self) { name in
            external(pull.link, label: "\(name), \(label). Open conversation on GitHub") {
                LabeledContent(name) { Text(label).foregroundStyle(color) }
            }
        }
    }

    var body: some View {
        ListWithoutLines {
            if let problem {
                Section { RefreshProblem(problem: problem, retry: retry) }.listRowBackground(Color.card)
            }
            VStack(alignment: .leading, spacing: 8) {
                Text([pull.reference, pull.author].compactMap { $0 }.joined(separator: " · ")).font(.subheadline).foregroundStyle(.secondary)
                Text(pull.title).font(.title2.bold()).fixedSize(horizontal: false, vertical: true).onScrollVisibilityChange { scrolled = !$0 }
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Image(systemName: "arrow.triangle.branch").foregroundStyle(Color.linkBlue).accessibilityHidden(true)
                    Text(pull.branch).font(.system(.subheadline, design: .monospaced))
                        .fixedSize(horizontal: false, vertical: true)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .textSelection(.enabled)
                }
                .accessibilityElement(children: .ignore)
                .accessibilityLabel("Branch \(pull.branch)")
                let dates = [
                    instant(pull.openedAt).map { "Opened " + $0.formatted(.relative(presentation: .numeric, unitsStyle: .abbreviated)) },
                    instant(pull.updatedAt).map { "Updated " + $0.formatted(.relative(presentation: .numeric, unitsStyle: .abbreviated)) }
                ].compactMap { $0 }
                if !dates.isEmpty { Text(dates.joined(separator: " · ")).font(.footnote).foregroundStyle(.secondary) }
                ViewThatFits(in: .horizontal) {
                    HStack {
                        Text(pull.headline).font(.headline).foregroundStyle(pull.headlineColor).fixedSize()
                        Spacer()
                        pull.size.fixedSize()
                    }
                    VStack(alignment: .leading) {
                        Text(pull.headline).font(.headline).foregroundStyle(pull.headlineColor)
                        pull.size
                    }
                }
            }
            .listRowInsets(EdgeInsets(top: 6, leading: 8, bottom: 6, trailing: 8)).listRowBackground(Color.clear)
            if pull.stale, let read = instant(pull.readAt) {
                Section {
                    Text("Last checked \(read.formatted(.relative(presentation: .numeric)))").foregroundStyle(Color.warning)
                }.listRowBackground(Color.card)
            }
            if !pull.blockers.isEmpty {
                Section("Merge status") {
                    Text(pull.blockers.joined(separator: ". ") + ".").fixedSize(horizontal: false, vertical: true)
                }.listRowInsets(EdgeInsets(top: 7, leading: 16, bottom: 7, trailing: 16)).listRowBackground(Color.card)
            }
            Section("Checks") {
                ForEach(pull.checkResults, id: \.self) { result in
                    external(pull.checksLink, label: "\(pull.check(result).title). Open checks on GitHub") {
                        pull.checkLabel(result)
                    }
                }
            }.listRowInsets(EdgeInsets(top: 7, leading: 16, bottom: 7, trailing: 16)).listRowBackground(Color.card)
            if pull.comments != nil || pull.reviewers?.hasDetails == true {
                Section("Reviews") {
                    if let reviews = pull.reviewers {
                        reviewers(reviews.changesRequested, label: "Changes requested", color: .warning)
                        reviewers(reviews.approved, label: "Approved", color: .group("green"))
                        reviewers(reviews.awaitingReview, label: "Awaiting review", color: .secondary)
                        if reviews.partial { Text("Some reviews may be missing.").foregroundStyle(.secondary) }
                    }
                    if let comments = pull.comments {
                        external(pull.link, label: "Comments, \(comments). Open conversation on GitHub") {
                            LabeledContent("Comments", value: comments.formatted())
                        }
                    }
                }.listRowInsets(EdgeInsets(top: 7, leading: 16, bottom: 7, trailing: 16)).listRowBackground(Color.card)
            }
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
                }.listRowInsets(EdgeInsets(top: 7, leading: 16, bottom: 7, trailing: 16)).listRowBackground(Color.card)
            }
            if let link = pull.link {
                Link(destination: link) {
                    Label("Open on GitHub", systemImage: "arrow.up.right").labelStyle(.titleAndIcon)
                        .foregroundStyle(Color.shore)
                        .frame(maxWidth: width == .regular ? nil : .infinity)
                }.buttonStyle(.borderedProminent).controlSize(.large).frame(maxWidth: .infinity).listRowInsets(EdgeInsets(top: 5, leading: 0, bottom: 4, trailing: 0)).listRowBackground(Color.clear)
            }
        }
        .refreshable { await retry() }
        .contentMargins(.top, 0, for: .scrollContent)
        .listSectionSpacing(6)
        .environment(\.defaultMinListRowHeight, 44)
        .environment(\.defaultMinListHeaderHeight, 26)
        .scrollContentBackground(.hidden).background(Color.shore)
        .navigationTitle(scrolled ? pull.reference : "").navigationBarTitleDisplayMode(.inline)
    }
}
