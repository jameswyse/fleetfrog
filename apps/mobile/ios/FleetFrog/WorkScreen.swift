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
            .listStyle(.insetGrouped)
            .navigationTitle(work.title)
            .refreshable { await load() }
        } detail: {
            if let page {
                detail(page)
            }
        }
        .navigationSplitViewStyle(.balanced)
        .task(id: number) { await load() }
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
            if !usage.plans.isEmpty {
                Section("Weekly limits") {
                    ForEach(usage.plans) { plan in
                        NavigationLink(value: plan.id) {
                            LimitRow(title: planName(plan, usage), window: plan.week)
                        }
                    }
                }
            }
            Section("Last 7 days · UTC") {
                NavigationLink(value: "totals") {
                    VStack(alignment: .leading, spacing: 5) {
                        Text("\(usage.tokens.formatted(.number.notation(.compactName))) tokens").font(.headline)
                        Text("\(usage.sessions) sessions").font(.subheadline).foregroundStyle(.secondary)
                    }
                }
                if usage.uncounted > 0 {
                    Text("Still counting \(usage.uncounted) sessions").foregroundStyle(.secondary)
                }
            }
        case .sessions(let recent):
            if recent.sessions.isEmpty { Text("No recent sessions") }
            ForEach(recent.sessions) { session in
                NavigationLink(value: session.id) {
                    VStack(alignment: .leading, spacing: 5) {
                        Text(session.name).lineLimit(2)
                        Text(agentName(session.tool) + " · " + session.machine)
                            .font(.subheadline).foregroundStyle(.secondary)
                        if let at = instant(session.activeAt) {
                            Text(at.formatted(.relative(presentation: .numeric, unitsStyle: .wide))).font(.caption)
                                .foregroundStyle(.secondary)
                        }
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
            if pulls.partial { Text("Some repos haven't updated.").font(.subheadline).foregroundStyle(.secondary) }
            if pulls.rows.isEmpty && !pulls.partial { Text("No open pull requests") }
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
            if selection != "totals", let plan = selected(usage.plans) {
                List {
                    Section {
                        ForEach(plan.windows.indices, id: \.self) { index in
                            LimitRow(title: plan.windows[index].title, window: plan.windows[index])
                        }
                    } header: {
                        Text(plan.plan ?? "Limits")
                    } footer: {
                        if let date = instant(plan.readAt) { Text("Updated \(date, style: .relative) ago") }
                    }
                }.navigationTitle(accountName(plan, usage))
            } else {
                List(usage.agents.indices, id: \.self) { index in
                    let agent = usage.agents[index]
                    LabeledContent(agentName(agent.tool ?? "Other"), value: agent.tokens.formatted(.number))
                }.navigationTitle("Tokens by agent")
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
    @Environment(\.colorScheme) private var scheme

    var body: some View {
        VStack(alignment: .leading, spacing: 7) {
            Text(title).font(.headline)
            if let remaining = window?.remaining, instant(window?.resetsAt).map({ $0 > Date() }) ?? true {
                let amber = scheme == .dark ? Color.orange : Color(red: 0.63, green: 0.26, blue: 0)
                Text("\(remaining.formatted(.number.precision(.fractionLength(0...1))))% left")
                    .foregroundStyle(remaining <= 10 ? amber : Color.primary)
                ProgressView(value: remaining, total: 100).tint(remaining <= 10 ? amber : Color.accentColor)
                    .accessibilityHidden(true)
                if let reset = instant(window?.resetsAt) {
                    Text("Resets \(reset.formatted(.dateTime.weekday(.wide).hour().minute()))")
                        .font(.subheadline).foregroundStyle(.secondary)
                }
            } else {
                Text(window == nil ? "See limits" : "Waiting for an update").foregroundStyle(.secondary)
            }
        }.padding(.vertical, 4).accessibilityElement(children: .combine)
    }
}
