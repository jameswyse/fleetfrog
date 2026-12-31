import SwiftUI

struct RefreshProblem: View {
    let problem: String?
    @Environment(\.refresh) private var refresh

    var body: some View {
        if let problem {
            Text(problem)
            Button("Try again") { Task { await refresh?() } }
        }
    }
}

struct WorkScreen: View {
    let hub: Hub
    let work: Work
    let reconnect: () -> Void
    @Environment(\.horizontalSizeClass) private var width
    @Environment(\.scenePhase) private var phase
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var page: WorkPage?
    @State private var selection: String?
    @State private var problem: String?
    @State private var number = 0
    @State private var search = ""
    @State private var generation = 0
    @State private var recentSessions = PageLoad<Recent>()
    @State private var openSession: Recent.Session?

    private func matches(_ value: String) -> Bool { search.isEmpty || value.localizedCaseInsensitiveContains(search) }
    @State private var cost = false
    @State private var day: String?

    var body: some View {
        NavigationSplitView {
            List(selection: $selection) {
                if let problem {
                    Text(problem)
                    if problem == HubError.expired.rawValue {
                        Button("Sign in again", action: reconnect)
                    } else {
                        Button("Try again") { Task { await load() } }
                    }
                }
                if let page {
                    rows(page)
                } else if problem == nil {
                    ProgressView()
                }
            }
            .modifier(WorkSearch(query: $search, enabled: work != .usage))
            .listStyle(.insetGrouped)
            .scrollContentBackground(.hidden).background(Color.shore)
            .contentMargins(.top, 0, for: .scrollContent)
            .listSectionSpacing(16)
            .navigationTitle(work.title)
            .toolbarTitleDisplayMode(width == .regular ? .inline : .inlineLarge)
            .toolbar(removing: .sidebarToggle)
            .navigationLinkIndicatorVisibility(width == .regular ? .hidden : .automatic)
            .refreshable { await load() }
            .navigationSplitViewColumnWidth(360)
        } detail: {
            if let page {
                NavigationStack {
                    detail(page).frame(maxWidth: 800).frame(maxWidth: .infinity).background(Color.shore)
                }.id(selection ?? page.firstID)
            }
        }
        .navigationSplitViewStyle(.balanced)
        .onChange(of: width) { _, size in
            if size == .regular && selection == nil { selection = page?.firstID }
        }
        .task(id: number) { await load() }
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
            let result = try await WorkPage.read(work, hub: hub, page: number)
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
            if case .sessions(let recent) = page {
                openSession = splitItem(recent.sessions, selection: selection, wide: false, retained: openSession)
            }
            if let selection, !result.contains(selection), openSession?.id != selection { self.selection = nil }
            if width == .regular && selection == nil { selection = result.firstID }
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
                openSession = nil
                selection = nil
            }
        }
    }

    private func row<Label: View>(_ id: String, @ViewBuilder label: () -> Label) -> some View {
        NavigationLink(value: id) { label() }
            .hoverEffect(.highlight)
            .listRowBackground(SelectionBackground(selected: width == .regular && (selection ?? page?.firstID) == id))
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
        case .sessions(let recent):
            let retained = openSession.flatMap { item in
                selection == item.id && !page.contains(item.id) ? item : nil
            }
            let sessions = recent.sessions + [retained].compactMap { $0 }
            if sessions.isEmpty { Text("No recent sessions") }
            ForEach(sessions.filter { matches($0.name + " " + $0.machine + " " + agentName($0.tool)) }) { session in
                row(session.id) {
                    HStack(spacing: 12) {
                        AgentMark(tool: session.tool)
                        VStack(alignment: .leading, spacing: 5) {
                            Text(session.name).lineLimit(typeSize.isAccessibilitySize ? 3 : 2)
                            HStack(alignment: .firstTextBaseline) {
                                if typeSize.isAccessibilitySize {
                                    VStack(alignment: .leading) {
                                        Text(agentName(session.tool))
                                        Text(session.machine)
                                    }
                                } else {
                                    Text(agentName(session.tool) + " · " + session.machine)
                                }
                                Spacer(minLength: 4)
                                if let time = instant(session.activeAt) {
                                    Text(time.formatted(.relative(presentation: .numeric, unitsStyle: .narrow))).fixedSize()
                                }
                            }.font(.caption).foregroundStyle(Color.pond(0x515d56, 0xb0bdb5))
                        }
                    }
                }
            }
        case .projects(let work):
            if work.projects.isEmpty { Text("No projects") }
            let ids = (work.groups ?? []).map { Optional($0.id) } + [nil]
            ForEach(ids, id: \.self) { id in
                let group = work.groups?.first { $0.id == id }
                let rows = work.projects.filter {
                    ($0.groupId == id || (id == nil && !ids.contains($0.groupId))) && matches($0.name)
                }
                if !rows.isEmpty {
                    Section {
                        ForEach(rows) { project in
                            row(project.id) {
                                HStack(spacing: 12) {
                                    ProjectGlyph(icon: project.icon, color: .group(group?.color))
                                    VStack(alignment: .leading, spacing: 4) {
                                        Text(project.name)
                                        if project.problems > 0 {
                                            Text(project.problems == 1 ? "1 open problem" : "\(project.problems) open problems")
                                                .font(.caption).foregroundStyle(.secondary)
                                        }
                                    }
                                }
                            }
                        }
                    } header: {
                        Text(group?.name ?? "Other").foregroundStyle(Color.group(group?.color))
                    }
                }
            }
        case .pulls(let pulls):
            if let notice = pullNotice(partial: pulls.partial, empty: pulls.rows.isEmpty) {
                Text(notice).foregroundStyle(.secondary)
            }
            ForEach(["review", "opened", "other"], id: \.self) { group in
                let rows = pulls.rows.filter {
                    ($0.section == group || (group == "other" && !["review", "opened"].contains($0.section))) &&
                        matches([$0.title, $0.id, $0.branch, $0.author ?? ""].joined(separator: " "))
                }
                if !rows.isEmpty {
                    Section(group == "review" ? "Your review" : group == "opened" ? "Opened by you" : "Other pull requests") {
                        ForEach(rows) { pull in
                            row(pull.id) {
                                HStack(spacing: 12) {
                                    ProjectGlyph(icon: "git-pull-request", color: pull.color)
                                    VStack(alignment: .leading, spacing: 5) {
                                        Text(pull.title).lineLimit(2)
                                        Text(pull.id).font(.caption).foregroundStyle(.secondary)
                                        ViewThatFits(in: .horizontal) {
                                            HStack(spacing: 10) { pull.summary }.fixedSize()
                                            VStack(alignment: .leading, spacing: 4) { pull.summary }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
            if number > 0 { Button("Previous page") { changePage(-1) } }
            if (number + 1) * 50 < pulls.total { Button("Next page") { changePage(1) } }
        }
    }

    private func changePage(_ step: Int) {
        selection = nil
        page = nil
        number += step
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
                List {
                    RefreshProblem(problem: problem)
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
                List {
                    RefreshProblem(problem: problem)
                    Section {
                        ForEach(plan.windows.indices, id: \.self) { index in
                            LimitRow(title: plan.windows[index].title, window: plan.windows[index], tool: plan.tool)
                        }
                    } header: {
                        Text(plan.plan ?? "Limits")
                    } footer: {
                        if let date = instant(plan.readAt) { Text("Updated \(date, style: .relative) ago") }
                    }
                }.navigationTitle(accountName(plan, usage)).refreshable { await load() }
            }
        case .sessions(let recent):
            if let item = splitItem(recent.sessions, selection: selection, wide: width == .regular, retained: openSession) {
                SessionScreen(hub: hub, session: item).id(item.id)
            }
        case .projects(let work):
            if let item = selected(work.projects) {
                ProjectScreen(hub: hub, project: item).id(item.id)
            }
        case .pulls(let pulls):
            if let pull = selected(pulls.rows) {
                PullDetail(hub: hub, pull: pull, problem: problem).id(pull.id).refreshable { await load() }
            }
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

private struct AgentSessions: View {
    let hub: Hub
    let recent: [Recent.Session]

    var body: some View {
        Group {
            if !recent.isEmpty {
                Section("Recent sessions") {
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
