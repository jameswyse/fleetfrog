import SwiftUI

struct WorkScreen: View {
    let hub: Hub
    let work: Work
    let reconnect: () -> Void
    @Environment(\.horizontalSizeClass) private var width
    @Environment(\.scenePhase) private var phase
    @State private var page: WorkPage?
    @State private var selection: String?
    @State private var problem: String?
    @State private var number = 0
    @State private var generation = 0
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
                    rows(page).listRowBackground(Color.pond(0xffffff, 0x1d211e))
                } else if problem == nil {
                    ProgressView()
                }
            }
            .listStyle(.insetGrouped)
            .scrollContentBackground(.hidden).background(Color.shore)
            .contentMargins(.top, 0, for: .scrollContent)
            .listSectionSpacing(16)
            .navigationTitle(work.title)
            .toolbarTitleDisplayMode(.inlineLarge)
            .refreshable { await load() }
        } detail: {
            if let page {
                detail(page)
            }
        }
        .navigationSplitViewStyle(.balanced)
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
            guard !Task.isCancelled, current == generation else { return }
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
                WeeklySnapshot.save(Array(plans.prefix(3)))
            }
            if let selection, !result.contains(selection) { self.selection = nil }
            page = result
            problem = nil
        } catch {
            guard !Task.isCancelled, current == generation else { return }
            if (error as? HubError) == .expired, (try? HubKeychain.load().first) == hub { WeeklySnapshot.save([]) }
            problem = error.localizedDescription
            if (error as? HubError) == .expired {
                page = nil
                selection = nil
            }
        }
    }

    @ViewBuilder private func rows(_ page: WorkPage) -> some View {
        switch page {
        case .usage(let usage):
            Section("Last 7 days") {
                WeeklyChart(usage: usage, cost: $cost, selected: $day)
                ForEach(usage.ordered(cost)) { agent in
                    NavigationLink(value: agent.id) {
                        AgentRow(usage: usage, agent: agent, cost: cost, selected: day)
                    }
                }
                if usage.uncounted > 0 {
                    Text("Still counting \(usage.uncounted) sessions").foregroundStyle(.secondary)
                }
            }
            if !usage.plans.isEmpty {
                Section("Weekly limits") {
                    ForEach(usage.plans) { plan in
                        NavigationLink(value: plan.id) {
                            HStack(spacing: 14) {
                                AgentMark(tool: plan.tool)
                                LimitRow(title: planName(plan, usage), window: plan.week, tool: plan.tool)
                            }
                        }
                    }
                }
            }
        case .sessions(let recent):
            if recent.sessions.isEmpty { Text("No recent sessions") }
            ForEach(recent.sessions) { session in
                NavigationLink(value: session.id) {
                    AgentMark(tool: session.tool)
                    VStack(alignment: .leading, spacing: 5) {
                        Text(session.name).lineLimit(2)
                        let time = instant(session.activeAt)?.formatted(.relative(presentation: .numeric, unitsStyle: .abbreviated))
                        Text([agentName(session.tool), session.machine, time].compactMap { $0 }.joined(separator: " · "))
                            .font(.caption).foregroundStyle(Color.pond(0x515d56, 0xb0bdb5))
                    }
                }
            }
        case .projects(let work):
            if work.projects.isEmpty { Text("No projects") }
            ForEach(work.projects) { project in
                NavigationLink(value: project.id) {
                    LabeledContent {
                        if project.problems > 0 {
                            Text(project.problems.formatted()).accessibilityLabel(
                                project.problems == 1 ? "1 open problem" : "\(project.problems) open problems")
                        }
                    } label: {
                        Label(project.name, systemImage: "folder")
                    }
                }
            }
        case .pulls(let pulls):
            if pulls.rows.isEmpty { Text(pulls.partial ? "No pull requests to show" : "No open pull requests") }
            ForEach(pulls.rows) { pull in
                NavigationLink(value: pull.id) {
                    VStack(alignment: .leading, spacing: 5) {
                        Text(pull.title).lineLimit(2)
                        Text(pull.id).font(.subheadline).foregroundStyle(.secondary)
                        if pull.state != "Open" {
                            Text(pull.state).font(.caption).foregroundStyle(.primary)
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

    @ViewBuilder private func detail(_ page: WorkPage) -> some View {
        switch page {
        case .usage(let usage):
            if let agent = usage.agents.first(where: { $0.id == selection || (selection == nil && width == .regular) }) {
                List {
                    Section("Last 7 days") {
                        WeeklyChart(usage: usage, agent: agent, cost: $cost, selected: $day)
                        LabeledContent("Sessions", value: agent.sessions.formatted())
                        LabeledContent("Tokens", value: agent.tokens.formatted())
                    }
                }.navigationTitle(agentName(agent.tool ?? "Other")).id(agent.id)
            } else if let plan = selected(usage.plans) {
                List {
                    Section {
                        ForEach(plan.windows.indices, id: \.self) { index in
                            LimitRow(title: plan.windows[index].title, window: plan.windows[index], tool: plan.tool)
                        }
                    } header: {
                        Text(plan.plan ?? "Limits")
                    } footer: {
                        if let date = instant(plan.readAt) { Text("Updated \(date, style: .relative) ago") }
                    }
                }.navigationTitle(accountName(plan, usage))
            }
        case .sessions(let recent):
            if let item = selected(recent.sessions) {
                SessionScreen(hub: hub, session: item).id(item.id)
            }
        case .projects(let work):
            if let item = selected(work.projects) {
                ProjectScreen(hub: hub, project: item).id(item.id)
            }
        case .pulls(let pulls):
            if let pull = selected(pulls.rows) {
                List {
                    Text(pull.title).font(.headline)
                    LabeledContent("Status", value: pull.state)
                    if let author = pull.author { LabeledContent("Author", value: author) }
                    LabeledContent("Branch", value: pull.branch)
                    if let checks = pull.checks {
                        LabeledContent("Checks", value: checks.lowercased().capitalized)
                    }
                    if pull.stale { Text("Reading out of date").foregroundStyle(.secondary) }
                    if let link = pull.link { Link("Open on GitHub", destination: link) }
                }.navigationTitle(pull.id).navigationBarTitleDisplayMode(.inline)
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
