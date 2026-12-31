import SwiftUI

extension View {
    func projectListStyle() -> some View {
        listStyle(.insetGrouped)
            .contentMargins(.top, 4, for: .scrollContent)
            .listSectionSpacing(14)
            .scrollContentBackground(.hidden).background(Color.shore)
    }
}

private struct ProjectList<Row: Identifiable & Decodable, Content: View>: View {
    let hub: Hub
    let path: String
    let empty: String
    @ViewBuilder var row: (Row, @escaping () async -> Void) -> Content
    @State private var index = 0
    @State private var page = PageLoad<ProjectPage<Row>>()
    @Environment(\.scenePhase) private var phase

    var body: some View {
        List {
            RefreshProblem(problem: page.problem, retry: load)
            if let value = page.value {
                if value.partial == true { Text("Some pull requests may be missing.").foregroundStyle(.secondary) }
                if value.rows.isEmpty && value.partial != true { Text(empty).foregroundStyle(.secondary) }
                ForEach(value.rows) { item in row(item, load) }.listRowBackground(Color.card)
                if index < value.lastPage {
                    Button("Next page") { move(to: index + 1) }
                }
            } else if page.problem == nil {
                ProgressView().frame(maxWidth: .infinity)
            }
        }
        .id(index)
        .projectListStyle()
        .toolbar {
            if let value = page.value, value.lastPage > 0 || index > 0 {
                ToolbarItem(placement: .topBarTrailing) {
                    Menu {
                        Picker("Page", selection: Binding(get: { index }, set: move)) {
                            ForEach(0...value.lastPage, id: \.self) { Text("Page \($0 + 1)").tag($0) }
                        }
                    } label: {
                        Text("\(index + 1) of \(value.lastPage + 1)").monospacedDigit()
                    }.accessibilityLabel("Page \(index + 1) of \(value.lastPage + 1)")
                }
            }
        }
        .task(id: index) { await load() }
        .onChange(of: phase) { _, next in if next == .active { Task { await load() } } }
        .refreshable { await load() }
    }

    private func move(to number: Int) {
        guard number != index else { return }
        page = PageLoad()
        index = number
    }

    private func load() async {
        let selected = index
        let query = (path.contains("?") ? "&" : "?") + "page=\(selected)"
        await page.load { try await hub.read(path + query, as: ProjectPage<Row>.self) }
        if selected == index, let value = page.value, selected > value.lastPage {
            move(to: value.lastPage)
        }
    }
}

struct ProblemList: View {
    enum Filter: String, CaseIterable {
        case all, open, fixed, dismissed, workarounds
    }

    let hub: Hub
    let path: String
    @State var filter: Filter

    var body: some View {
        let workarounds = filter == .workarounds
        ProjectList(hub: hub, path: path + (workarounds ? "/workarounds" : "/problems?status=" + filter.rawValue),
                    empty: workarounds ? "No workarounds" : "No problems") { (problem: Issues.Problem, _) in
            ProblemLink(problem: problem)
        }
        .id(filter)
        .navigationTitle(workarounds ? "Workarounds" : "Problems")
        .toolbar {
            if !workarounds {
                ToolbarItem(placement: .topBarTrailing) {
                    Menu {
                        Picker("Status", selection: $filter) {
                            ForEach(Filter.allCases.filter { $0 != .workarounds }, id: \.self) {
                                Text($0.rawValue.capitalized).tag($0)
                            }
                        }
                    } label: {
                        Label(filter.rawValue.capitalized, systemImage: "line.3.horizontal.decrease")
                    }
                }
            }
        }
    }
}

struct ProblemLink: View {
    let problem: Issues.Problem

    var showStatus = true

    private func metadata(showStatus: Bool) -> String {
        let count = problem.reports == 1 ? "1 report" : "\(problem.reports) reports"
        let time = instant(problem.reportedAt)?.formatted(.relative(presentation: .numeric))
        return [showStatus ? problem.status?.capitalized : nil, count, time].compactMap { $0 }.joined(separator: " · ")
    }

    var body: some View {
        NavigationLink {
            List {
                VStack(alignment: .leading, spacing: 14) {
                    Text(problem.title).font(.title2.bold())
                    Text(metadata(showStatus: true)).font(.subheadline).foregroundStyle(.secondary)
                    MarkdownDetail(text: problem.description, blocks: problem.descriptionBlocks)
                    if problem.workaround != nil {
                        Text("Workaround").font(.headline).padding(.top, 6)
                        MarkdownDetail(text: problem.workaround, blocks: problem.workaroundBlocks)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.vertical, 6)
                .listRowBackground(Color.card)
            }
            .projectListStyle()
            .navigationTitle("Problem")
        } label: {
            HStack(spacing: 12) {
                if problem.status == "open" || problem.status == nil {
                    Image(systemName: "exclamationmark.triangle").foregroundStyle(Color.warning).accessibilityHidden(true)
                }
                VStack(alignment: .leading, spacing: 6) {
                    Text(problem.title).font(.headline).fixedSize(horizontal: false, vertical: true)
                    Text(metadata(showStatus: showStatus)).font(.subheadline).foregroundStyle(.secondary)
                }
            }.padding(.vertical, 6)
        }
    }
}

struct ProjectPulls: View {
    let hub: Hub
    let path: String

    var body: some View {
        ProjectList(hub: hub, path: path, empty: "No open pull requests") { (pull: Pulls.Pull, retry) in
            NavigationLink {
                PullDetail(hub: hub, pull: pull, problem: nil, retry: retry)
            } label: {
                PullRow(pull: pull)
            }.navigationLinkIndicatorVisibility(.hidden)
        }.navigationTitle("Pull requests")
    }
}

struct RepoList: View {
    let hub: Hub
    let path: String

    var body: some View {
        ProjectList(hub: hub, path: path, empty: "No repos") { (repo: ProjectRepo, _) in
            NavigationLink {
                List {
                    Text(repo.label).font(.title2.bold()).textSelection(.enabled)
                    if let branch = repo.defaultBranch { LabeledContent("Default branch", value: branch) }
                    ForEach(repo.copies) { copy in
                        Section {
                            VStack(alignment: .leading, spacing: 8) {
                                if let branch = copy.branch { Text(branch).font(.body.monospaced()) }
                                if !copy.state.isEmpty { Text(copy.state.joined(separator: " · ")) }
                                Text(copy.path).font(.subheadline.monospaced()).foregroundStyle(.secondary)
                                if let date = instant(copy.observedAt) {
                                    TimelineView(.everyMinute) { _ in
                                        Text("Last seen \(date.formatted(.relative(presentation: .numeric)))")
                                            .font(.footnote).foregroundStyle(.secondary)
                                    }
                                }
                            }.textSelection(.enabled).padding(.vertical, 5)
                        } header: {
                            Text(copy.online ? copy.machine : copy.machine + " · Offline").font(.headline).textCase(nil)
                        }.listRowBackground(Color.card)
                    }
                    if let url = projectLink(repo.url) {
                        Link(destination: url) { Label("Open repo", systemImage: "arrow.up.right") }
                    }
                }
                .projectListStyle()
                .navigationTitle("Repo")
            } label: {
                VStack(alignment: .leading, spacing: 6) {
                    Text(repo.label).font(.headline)
                    if let copy = repo.copies.first {
                        Text(([copy.machine] + copy.state).joined(separator: " · ")).font(.subheadline).foregroundStyle(.secondary)
                    }
                    if repo.copies.count > 1 { Text("\(repo.copies.count) copies").font(.footnote).foregroundStyle(.secondary) }
                }.padding(.vertical, 6)
            }
        }.navigationTitle("Repos")
    }
}
