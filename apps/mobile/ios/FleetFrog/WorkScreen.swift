import SwiftUI

struct RefreshProblem: View {
    let problem: String?
    let retry: () async -> Void

    var body: some View {
        if let problem {
            Text(problem)
            Button("Try again") { Task { await retry() } }
        }
    }
}

struct WorkScreen: View {
    let hub: Hub
    let work: Work
    let reconnect: () -> Void
    @Environment(\.horizontalSizeClass) private var width
    @Environment(\.scenePhase) private var phase
    @Environment(\.tabReturn) private var tabReturn
    @State private var page: WorkPage?
    @State private var selection: String?
    @FocusState private var focusedRow: String?
    @State private var tappedRow: String?
    @State private var problem: String?
    @State private var pullQuery = PullQuery()
    @State private var loadedQuery = PullQuery()
    @State private var detailedPulls = false
    @State private var search = ""
    @State private var generation = 0
    @State private var recentSessions = PageLoad<Recent>()

    @State private var cost = false
    @State private var day: String?
    @AppStorage(RowHeight.key) private var height = RowHeight.comfortable

    var body: some View {
        NavigationSplitView {
            ListWithoutLines(selection: width == .regular ? nil : $selection) {
                if detailedPulls {
                    Picker("Pull requests", selection: Binding(get: { pullQuery.filter }, set: { filter in
                        changeQuery(PullQuery(search: search, filter: filter))
                    })) {
                        ForEach(PullQuery.Filter.allCases, id: \.self) { Text($0.rawValue.capitalized).tag($0) }
                    }.pickerStyle(.segmented).listRowBackground(Color.clear).listRowInsets(EdgeInsets())
                }
                if let problem {
                    Section {
                        Text(problem)
                        if problem == HubError.expired.rawValue {
                            Button("Sign in again", action: reconnect)
                        } else {
                            Button("Try again") {
                                self.problem = nil
                                Task { await load() }
                            }
                        }
                    }.listRowBackground(Color.card)
                }
                if let page { rows(page) }
            }
            .overlay { if page == nil && problem == nil { ProgressView() } }
            .id(loadedQuery)
            .safeAreaInset(edge: .top, spacing: 0) {
                if detailedPulls {
                    Color.shore.frame(height: 20).overlay {
                        if page != nil, loadedQuery != pullQuery, problem == nil {
                            SearchProgress().id(pullQuery)
                        }
                    }
                }
            }
            .modifier(WorkSearch(query: $search, enabled: work != .usage))
            .listStyle(.insetGrouped)
            .scrollContentBackground(.hidden).background(Color.shore)
            .contentMargins(.top, 0, for: .scrollContent)
            .listSectionSpacing(work == .pulls && height == .compact ? 8 : 16)
            .navigationTitle(work.title)
            .toolbarTitleDisplayMode(.inlineLarge)
            .toolbar(removing: .sidebarToggle)
            .toolbar {
                ToolbarItemGroup(placement: .topBarTrailing) {
                    if work != .usage { RowHeightButton() }
                    AccountButton()
                }
            }
            .followsRowHeight(work != .usage)
            .navigationLinkIndicatorVisibility(work != .usage || width == .regular ? .hidden : .automatic)
            .refreshable { await load() }
            .navigationSplitViewColumnWidth(360)
        } detail: {
            if let page {
                NavigationStack {
                    detail(page).frame(maxWidth: 800).frame(maxWidth: .infinity).background(Color.shore)
                }.id(width == .compact ? selection : selection ?? page.firstID)
            } else if work == .pulls && width == .regular {
                if let problem {
                    ContentUnavailableView("Couldn't load pull requests", systemImage: "arrow.triangle.branch", description: Text(problem))
                } else {
                    ProgressView()
                }
            }
        }
        .navigationSplitViewStyle(.balanced)
        .onChange(of: focusedRow) { _, row in
            if row != tappedRow { tappedRow = nil }
        }
        .onKeyPress(keys: [.upArrow, .downArrow, .tab]) { _ in
            tappedRow = nil
            return .ignored
        }
        .onChange(of: tabReturn) { _, _ in
            if width == .compact { selection = nil }
        }
        .onChange(of: width) { _, size in
            if size == .regular, let page { updateSelection(page) }
        }
        .onChange(of: search) { _, term in
            if detailedPulls {
                changeQuery(PullQuery(search: term, filter: pullQuery.filter))
            } else if work != .usage, let page {
                updateSelection(page)
            }
        }
        .task(id: pullQuery) {
            if !pullQuery.search.isEmpty {
                do { try await Task.sleep(for: .milliseconds(280)) } catch { return }
            }
            await load()
        }
        .task(id: phase) {
            while phase == .active && work == .usage && !Task.isCancelled {
                do { try await Task.sleep(for: .seconds(60)) } catch { break }
                await load()
            }
        }
        .onChange(of: phase) { _, value in
            if value == .active { Task { await load() } }
        }
    }

    private func load() async {
        generation += 1
        let current = generation
        do {
            if work == .pulls && !detailedPulls {
                let discovery = Hub(origin: hub.origin, token: "")
                let version = try? await discovery.read("", as: MobileVersion.self)
                try Task.checkCancellation()
                guard current == generation else { return }
                if version?.features?.contains("pullRequestDetails") == true {
                    detailedPulls = true
                    if !search.isEmpty {
                        changeQuery(PullQuery(search: search))
                        return
                    }
                }
            }
            let result = try await WorkPage.read(work, hub: hub, pullParameters: pullQuery.parameters(detailed: detailedPulls))
            try Task.checkCancellation()
            guard current == generation else { return }
            if case .usage(let usage) = result {
                if let day, !usage.dates.contains(day) { self.day = nil }
                if usage.cost == nil { cost = false }
            }
            if case .usage(let usage) = result, (try? HubKeychain.load().first) == hub {
                let plans = usage.plans.compactMap { plan -> WeeklySnapshot.Plan? in
                    guard let week = plan.week, let left = week.remaining, let at = instant(plan.readAt) else {
                        return nil
                    }
                    return WeeklySnapshot.Plan(
                        name: planName(plan, usage), left: left, resetsAt: instant(week.resetsAt), readAt: at)
                }
                WeeklySnapshot.save(Array(plans.sorted { $0.left < $1.left }.prefix(3)))
            }
            if case .pulls(let pulls) = result, pullQuery.page > 0, pulls.rows.isEmpty, !pulls.partial {
                var first = pullQuery
                first.page = 0
                changeQuery(first)
                return
            }
            updateSelection(result)
            loadedQuery = pullQuery
            page = result
            problem = nil
        } catch {
            guard current == generation else { return }
            if Task.isCancelled || error is CancellationError {
                if page == nil { problem = "Loading stopped." }
                return
            }
            if (error as? HubError) == .expired, (try? HubKeychain.load().first) == hub { WeeklySnapshot.save([]) }
            problem = error.localizedDescription
            if (error as? HubError) == .expired {
                page = nil
                recentSessions = PageLoad<Recent>()
                selection = nil
            }
        }
    }

    @ViewBuilder private func row<Label: View>(_ id: String, @ViewBuilder label: () -> Label) -> some View {
        if width == .regular {
            let chosen = (selection ?? page?.firstID) == id
            Button { selection = id } label: {
                label().frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .hoverEffect(.highlight)
            .accessibilityAddTraits(chosen ? .isSelected : [])
            .simultaneousGesture(TapGesture().onEnded { tappedRow = id })
            .focused($focusedRow, equals: id)
            .focusEffectDisabled()
            .listRowBackground(
                SelectionBackground(selected: chosen)
                    .overlay {
                        if focusedRow == id && tappedRow != id {
                            RoundedRectangle(cornerRadius: 14).strokeBorder(Color.linkBlue, lineWidth: 2).padding(3)
                        }
                    }
            )
        } else {
            NavigationLink(value: id) { label() }.listRowBackground(Color.card)
        }
    }

    private var filteringPulls: Bool {
        !search.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || pullQuery.filter != .all
    }

    private func visiblePulls(_ pulls: Pulls) -> [Pulls.Pull] {
        detailedPulls ? pulls.rows : pulls.matching(search)
    }

    private func updateSelection(_ result: WorkPage) {
        let visible: [String]
        switch result {
        case .pulls(let pulls): visible = visiblePulls(pulls).map(\.id)
        case .projects(let projects): visible = projects.sections(matching: search).flatMap { $0.rows.map(\.id) }
        case .usage:
            if let selection, !result.contains(selection) { self.selection = nil }
            if width == .regular && selection == nil { selection = result.firstID }
            return
        }
        if let selection, visible.contains(selection) { return }
        selection = width == .regular ? visible.first : nil
    }

    @ViewBuilder private func rows(_ page: WorkPage) -> some View {
        switch page {
        case .usage(let usage):
            Section("Last 7 days") {
                WeeklyChart(usage: usage, cost: $cost, selected: $day).listRowBackground(Color.card)
                ForEach(usage.ordered(cost)) { agent in
                    row(agent.id) {
                        AgentRow(usage: usage, agent: agent, cost: cost, selected: day)
                    }
                }
                if usage.uncounted > 0 {
                    Text(usage.uncounted == 1 ? "Still counting 1 session" : "Still counting \(usage.uncounted) sessions").foregroundStyle(.secondary)
                }
            }
            if !usage.plans.isEmpty {
                Section("Weekly limits") {
                    ForEach(usage.plans) { plan in
                        row(plan.id) {
                            HStack(spacing: 14) {
                                AgentMark(tool: plan.tool)
                                LimitRow(title: planName(plan, usage), window: plan.week, tool: plan.tool)
                            }
                        }
                    }
                }
            }
        case .projects(let work):
            let sections = work.sections(matching: search)
            if work.projects.isEmpty { Text("No projects") }
            else if sections.isEmpty { ContentUnavailableView.search(text: search) }
            ForEach(sections) { section in
                let color = Color.group(section.group?.color)
                Section {
                    ForEach(section.rows) { project in
                        row(project.id) { ProjectRow(project: project, color: color) }.listRowInsets(height.insets)
                    }
                } header: {
                    HStack {
                        if let icon = section.group?.icon { ProjectGlyph(icon: icon, color: color) }
                        Text(section.group?.name ?? "Other").font(.headline)
                    }.foregroundStyle(color).textCase(nil)
                }
            }
        case .pulls(let pulls):
            let rows = visiblePulls(pulls)
            if let notice = pullNotice(partial: pulls.partial, empty: rows.isEmpty && (pulls.partial || !filteringPulls)) {
                Section { Text(notice).foregroundStyle(.secondary) }.listRowBackground(Color.card)
            } else if rows.isEmpty && width == .compact {
                if !search.isEmpty { ContentUnavailableView.search(text: search) }
                else { Text("No matching pull requests") }
            }
            ForEach(rows) { pull in
                Section {
                    row(pull.id) { PullRow(pull: pull) }.listRowInsets(height.insets)
                }
            }
            if loadedQuery == pullQuery {
                if pullQuery.page > 0 { Button("Previous page") { changePage(-1) } }
                if (pullQuery.page + 1) * 50 < pulls.total { Button("Next page") { changePage(1) } }
            }
        }
    }

    private func changePage(_ step: Int) {
        var next = pullQuery
        next.page += step
        page = nil
        selection = nil
        changeQuery(next)
    }

    private func changeQuery(_ next: PullQuery) {
        guard next != pullQuery else { return }
        generation += 1
        if case .pulls(let pulls) = page, pulls.rows.isEmpty { page = nil }
        problem = nil
        pullQuery = next
    }

    private func accountName(_ plan: Usage.Plan, _ usage: Usage) -> String {
        let suffix = usage.plans.filter { $0.tool == plan.tool }.count > 1 ? " \(plan.account)" : ""
        return agentName(plan.tool) + suffix
    }

    private func planName(_ plan: Usage.Plan, _ usage: Usage) -> String {
        accountName(plan, usage) + (plan.week?.name.map { " · " + $0 } ?? "")
    }

    private func selected<T: Identifiable>(_ items: [T]) -> T? where T.ID == String {
        splitItem(items, selection: selection, wide: width == .regular)
    }

    private func loadSessions(_ tool: String?) async {
        let filter = tool?.addingPercentEncoding(withAllowedCharacters: .alphanumerics)
        let path = "/sessions" + (filter.map { "?tool=" + $0 } ?? "")
        await recentSessions.load { try await hub.read(path, as: Recent.self) }
    }

    @ViewBuilder private func detail(_ page: WorkPage) -> some View {
        switch page {
        case .usage(let usage):
            if let agent = usage.agents.first(where: { $0.id == selection || (selection == nil && width == .regular) }) {
                ListWithoutLines {
                    RefreshProblem(problem: problem, retry: load)
                    Section("Last 7 days") {
                        WeeklyChart(usage: usage, agent: agent, cost: $cost, selected: $day)
                        LabeledContent("Sessions", value: agent.sessions.formatted())
                    }.listRowBackground(Color.card)
                    if problem == nil, let error = recentSessions.problem {
                        Text(error)
                        Button("Try again") { Task { await loadSessions(agent.tool) } }
                    }
                    AgentSessions(hub: hub, recent: Array((recentSessions.value?.sessions ?? []).filter { $0.tool == agent.tool }.prefix(6)))
                }.scrollContentBackground(.hidden).background(Color.shore)
                    .navigationTitle(agentName(agent.tool ?? "Other")).navigationBarTitleDisplayMode(.inline).id(agent.id)
                    .refreshable { await load() }
                    .task(id: "\(agent.id)/\(generation)") { await loadSessions(agent.tool) }
            } else if let plan = selected(usage.plans) {
                ListWithoutLines {
                    RefreshProblem(problem: problem, retry: load)
                    Section {
                        ForEach(plan.windows.indices, id: \.self) { index in
                            LimitRow(title: plan.windows[index].title, window: plan.windows[index], tool: plan.tool)
                        }
                    } header: {
                        Text(plan.plan ?? "Limits")
                    } footer: {
                        if let date = instant(plan.readAt) {
                            let age = Text(.currentDate, format: Date.AnchoredRelativeFormatStyle(anchor: date))
                            Text("Updated \(age)")
                        }
                    }.listRowBackground(Color.card)
                }.scrollContentBackground(.hidden).background(Color.shore)
                    .navigationTitle(accountName(plan, usage)).refreshable { await load() }
            }
        case .projects(let work):
            let visible = work.sections(matching: search).flatMap(\.rows)
            if let item = selected(visible) {
                ProjectScreen(hub: hub, project: item, group: work.groups?.first { $0.id == item.groupId }).id(item.id)
            } else if width == .regular && !search.isEmpty {
                ContentUnavailableView.search(text: search)
            }
        case .pulls(let pulls):
            let rows = visiblePulls(pulls)
            if let pull = selected(rows) ?? (width == .regular ? rows.first : nil) {
                PullDetail(hub: hub, pull: pull, problem: problem, retry: load).id(pull.id)
            } else if width == .regular {
                if !search.isEmpty && !pulls.partial {
                    ContentUnavailableView.search(text: search)
                } else {
                    let notice = pulls.partial ? "No pull requests to show" : filteringPulls ? "No matching pull requests" : "No open pull requests"
                    ContentUnavailableView(notice, systemImage: "arrow.triangle.branch")
                }
            }
        }
    }
}

private struct SearchProgress: View {
    @State private var visible = false

    var body: some View {
        ProgressView()
            .controlSize(.small)
            .accessibilityLabel("Searching pull requests")
            .opacity(visible ? 1 : 0)
            .accessibilityHidden(!visible)
            .allowsHitTesting(false)
            .task {
                do { try await Task.sleep(for: .milliseconds(600)) } catch { return }
                visible = true
            }
    }
}

private struct WorkSearch: ViewModifier {
    @Binding var query: String
    let enabled: Bool

    func body(content: Content) -> some View {
        if enabled { content.searchable(text: $query) } else { content }
    }
}

struct AgentSessions: View {
    let hub: Hub
    let recent: [Recent.Session]

    var body: some View {
        Group {
            if !recent.isEmpty {
                Section {
                    ForEach(recent) { item in
                        NavigationLink {
                            SessionScreen(hub: hub, session: item)
                        } label: {
                            VStack(alignment: .leading, spacing: 5) {
                                Text(item.name).lineLimit(2)
                                let time = instant(item.activeAt)?.formatted(.relative(presentation: .numeric, unitsStyle: .abbreviated))
                                Text([item.machine, time].compactMap { $0 }.joined(separator: " · "))
                                    .font(.caption).foregroundStyle(.secondary)
                            }
                        }
                    }
                } header: {
                    Text("Recent sessions").font(.headline).foregroundStyle(Color.ink).textCase(nil)
                }.listRowBackground(Color.card)
            }
        }
    }
}

struct LimitRow: View {
    let title: String
    let window: Usage.Window?
    let tool: String

    private func resetDescription(_ reset: Date, now: Date) -> String {
        let minutes = Int(reset.timeIntervalSince(now) / 60)
        if minutes < 1 { return "Resets now" }
        if minutes < 1440 {
            return "Resets in " + Duration.seconds(minutes * 60).formatted(.units(allowed: [.hours, .minutes], width: .wide))
        }
        return "Resets " + reset.formatted(minutes < 8640 ? .dateTime.weekday(.wide) : .dateTime.day().month())
    }

    var body: some View {
        TimelineView(.periodic(from: .now, by: 60)) { clock in
        VStack(alignment: .leading, spacing: 7) {
            if let remaining = window?.remaining, instant(window?.resetsAt).map({ $0 > clock.date }) ?? true {
                let amber = Color.warning
                HStack(alignment: .firstTextBaseline) {
                    Text(title).font(.headline)
                    Spacer()
                    Text(remaining > 0 && remaining < 1 ? "<1% left" : "\(Int(remaining.rounded(.down)))% left")
                        .foregroundStyle(remaining <= 10 ? amber : Color.primary)
                        .font(.subheadline.weight(.medium))
                }
                ProgressView(value: remaining, total: 100).tint(AgentMark.color(tool)).scaleEffect(y: 1.8)
                    .accessibilityHidden(true)
                if let reset = instant(window?.resetsAt) {
                    Text(resetDescription(reset, now: clock.date))
                        .font(.subheadline).foregroundStyle(.secondary)
                }
            } else {
                Text(title).font(.headline)
                Text(window == nil ? "See limits" : "Waiting for a new reading").foregroundStyle(.secondary)
            }
        }.padding(.vertical, 4).accessibilityElement(children: .combine)
        }
    }
}
