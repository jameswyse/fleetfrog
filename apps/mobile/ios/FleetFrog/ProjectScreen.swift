import SwiftUI

struct ProjectRow: View {
    let project: Projects.Project
    let color: Color
    @Environment(\.rowHeight) private var height

    var body: some View {
        let compact = height == .compact
        let side: CGFloat = compact ? 30 : 42
        HStack(spacing: 12) {
            ProjectGlyph(icon: project.icon, color: color, picture: compact ? 20 : 30, symbol: compact ? 18 : 24)
                .frame(width: side, height: side)
                .background(color.opacity(0.12), in: RoundedRectangle(cornerRadius: compact ? 9 : 12))
            VStack(alignment: .leading, spacing: compact ? 1 : 5) {
                Text(project.name).font(height.title).foregroundStyle(Color.ink)
                let repos = project.repositories == 1 ? "1 repo" : "\(project.repositories) repos"
                let problems = project.problems == 1 ? "1 open problem" : "\(project.problems) open problems"
                Text(project.problems > 0 ? repos + " · " + problems : repos)
                    .font(height.detail).foregroundStyle(.secondary)
            }
        }
        .padding(.vertical, compact ? 0 : 5)
        .accessibilityElement(children: .combine)
    }
}

struct ProjectScreen: View {
    let hub: Hub
    let project: Projects.Project
    let group: Fleet.Group?
    @Environment(\.scenePhase) private var phase
    @Environment(\.dynamicTypeSize) private var size
    @State private var page = PageLoad<Content>()
    @State private var recentFiles = PageLoad<[LibraryEntry]>()
    @State private var scrolled = false
    @State private var destination: Destination?

    private enum Destination: Hashable {
        case repos, pulls, problems, workarounds
    }

    private enum Content {
        case legacy(Issues)
        case overview(ProjectOverview)
    }

    private var path: String { "/projects/" + project.id }
    private var color: Color { .group(group?.color) }

    var body: some View {
        ListWithoutLines {
            RefreshProblem(problem: page.problem, retry: load)
            HStack(spacing: 14) {
                ProjectGlyph(icon: project.icon, color: color, picture: 36)
                    .frame(width: 52, height: 52)
                    .background(color.opacity(0.13), in: RoundedRectangle(cornerRadius: 15))
                VStack(alignment: .leading, spacing: 3) {
                    if let group { Text(group.name).font(.subheadline.weight(.medium)).foregroundStyle(color) }
                    Text(project.name).font(.title.bold()).fixedSize(horizontal: false, vertical: true)
                        .onScrollVisibilityChange { scrolled = !$0 }
                }
            }
            .listRowBackground(Color.card)
            switch page.value {
            case .overview(let overview): summary(overview)
            case .legacy(let issues):
                links(issues.links ?? [])
                if issues.problems.isEmpty {
                    Text("No open problems")
                } else {
                    Section("Open problems") {
                        ForEach(issues.problems) { ProblemLink(problem: $0) }
                        if issues.more > 0 { Text("\(issues.more) more in the dashboard") }
                    }.listRowBackground(Color.card)
                }
            case .none:
                if page.problem == nil { ProgressView().frame(maxWidth: .infinity) }
            }
        }
        .projectListStyle()
        .navigationTitle(scrolled ? project.name : "").navigationBarTitleDisplayMode(.inline)
        .navigationDestination(item: $destination) { target in
            switch target {
            case .repos: RepoList(hub: hub, path: path + "/repos")
            case .pulls: ProjectPulls(hub: hub, path: path + "/pull-requests")
            case .problems: ProblemList(hub: hub, path: path, filter: .all)
            case .workarounds: ProblemList(hub: hub, path: path, filter: .workarounds)
            }
        }
        .task(id: phase) { if phase == .active { await load() } }
        .onLibraryUpdate { edit in
            if let files = recentFiles.value { recentFiles.show(files.compactMap(edit.applied)) }
        } reread: { _ in
            if recentFiles.value != nil { await loadFiles() }
        }
        .refreshable { await load() }
    }

    @ViewBuilder private func summary(_ overview: ProjectOverview) -> some View {
        let counts = overview.counts
        links(overview.links)
        let files = recentFiles.value ?? []
        if !files.isEmpty || recentFiles.problem != nil {
            Section {
                RefreshProblem(problem: recentFiles.problem, retry: loadFiles)
                ForEach(files.prefix(3)) { ProjectFileLink(hub: hub, entry: $0) }
                if files.count > 3 {
                    NavigationLink("See all files") { ProjectFiles(hub: hub, path: path) }
                }
            } header: {
                Text("Recent files").font(.headline).textCase(nil)
            }.listRowBackground(Color.card)
        }
        if counts.openProblems > 0 {
            Section {
                if let problem = overview.openProblem { ProblemLink(problem: problem, showStatus: false) }
                if counts.openProblems > 1 || overview.openProblem == nil {
                    NavigationLink("See all open problems (\(counts.openProblems))") {
                        ProblemList(hub: hub, path: path, filter: .open)
                    }
                }
            } header: {
                Text(counts.openProblems == 1 ? "Open problem" : "Open problems").textCase(nil).font(.headline)
            }.listRowBackground(Color.card)
        }
        let columns = Array(repeating: GridItem(.flexible(), spacing: 12), count: size.isAccessibilitySize ? 1 : 2)
        LazyVGrid(columns: columns, spacing: 12) {
            tile(.repos, "Repos", "books.vertical", counts.repositories)
            tile(.pulls, "Pull requests", "TabPRs", counts.pullRequests)
            tile(.problems, "Problems", "exclamationmark.triangle", counts.problems)
            tile(.workarounds, "Workarounds", "wrench.and.screwdriver", counts.workarounds)
        }
        .padding(.top, 14)
        .listRowBackground(Color.clear).listRowInsets(EdgeInsets()).listRowSeparator(.hidden)
    }

    private func tile(_ target: Destination, _ title: String, _ symbol: String, _ count: Int?) -> some View {
        Button { destination = target } label: {
            VStack(alignment: .leading, spacing: 7) {
                HStack {
                    Group {
                        if target == .pulls {
                            Image(symbol).renderingMode(.template).resizable().scaledToFit()
                        } else {
                            Image(systemName: symbol)
                        }
                    }.frame(width: 22, height: 22).foregroundStyle(color).accessibilityHidden(true)
                    Spacer(minLength: 5)
                    Text(count?.formatted() ?? "–")
                        .font(.title3.bold()).monospacedDigit()
                }
                Text(title).font(.subheadline.weight(.medium)).fixedSize(horizontal: false, vertical: true)
            }
            .padding(14).frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
            .background(Color.card, in: RoundedRectangle(cornerRadius: 18))
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(title)
            .accessibilityValue(count?.formatted() ?? "Unknown")
        }.buttonStyle(.plain)
    }

    @ViewBuilder private func links(_ items: [Issues.Link]) -> some View {
        if !items.isEmpty {
            Section {
                ForEach(items) { link in
                    if let url = projectLink(link.url) {
                        Link(destination: url) {
                            HStack {
                                linkText(link)
                                Spacer()
                                Image(systemName: "arrow.up.right").accessibilityHidden(true)
                            }
                        }.foregroundStyle(Color.linkBlue)
                    } else {
                        linkText(link).textSelection(.enabled)
                    }
                }
            } header: {
                Text("Links").font(.headline).textCase(nil)
            }.listRowBackground(Color.card)
        }
    }

    private func linkText(_ link: Issues.Link) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(link.label)
            if !link.detail.isEmpty && link.detail != link.label {
                Text(link.detail).font(.subheadline).foregroundStyle(Color(uiColor: .secondaryLabel))
            }
        }.padding(.vertical, 4)
    }

    private func load() async {
        await page.load {
            guard UUID(uuidString: project.id) != nil else { throw HubError.missing }
            let discovery = Hub(origin: hub.origin, token: "")
            let version = try await discovery.read("", as: MobileVersion.self)
            try Task.checkCancellation()
            if version.features?.contains("projectPages") == true {
                let hasLibrary = version.features?.contains("library") == true
                async let files: Void = { if hasLibrary { await loadFiles() } }()
                let overview = try await hub.read(path + "/overview", as: ProjectOverview.self)
                await files
                return .overview(overview)
            }
            return .legacy(try await hub.read(path, as: Issues.self))
        }
    }

    private func loadFiles() async {
        await recentFiles.load { try await hub.read(path + "/library/recent", as: LibraryPage.self).rows }
    }
}
