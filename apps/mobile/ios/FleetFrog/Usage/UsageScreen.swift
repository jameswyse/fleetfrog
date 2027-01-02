import SwiftUI

enum UsageView: String, CaseIterable {
    static let key = "usageView"
    case usage = "Usage", limits = "Limits"
}

struct UsageScreen: View {
    let hub: Hub
    let reconnect: () -> Void
    @Environment(\.scenePhase) private var phase
    @State private var hasPeriods: Bool?

    var body: some View {
        Group {
            switch hasPeriods {
            case true?: UsageAndLimits(hub: hub, reconnect: reconnect)
            case false?: WorkScreen(hub: hub, work: .usage, reconnect: reconnect)
            case nil: ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity).background(Color.shore)
            }
        }
        .task(id: phase) {
            guard phase == .active else { return }
            while !Task.isCancelled {
                if let version = try? await Hub(origin: hub.origin, token: "").read("", as: MobileVersion.self) {
                    hasPeriods = Set(version.features ?? []).isSuperset(of: ["usagePeriods", "limits"])
                    return
                }
                if !Task.isCancelled && hasPeriods == nil { hasPeriods = true }
                try? await Task.sleep(for: .seconds(15))
            }
        }
    }
}

private struct UsageAndLimits: View {
    private struct Spending {
        let query: UsageQuery
        let read: Date
        let report: UsageReport
    }

    private struct SpendingTask: Equatable {
        let active: Bool
        let range: UsageRange
        let custom: UsageDays?
        let by: UsageGrouping
    }

    nonisolated private static let paneWidth: CGFloat = 340

    let hub: Hub
    let reconnect: () -> Void
    @Environment(\.scenePhase) private var phase
    @Environment(\.tabReturn) private var tabReturn
    @Environment(\.horizontalSizeClass) private var width
    @Environment(\.dynamicTypeSize) private var textSize
    @AppStorage(UsageView.key) private var view = UsageView.usage
    @AppStorage("usageRange") private var range = UsageRange.week
    @AppStorage("usageGrouping") private var grouping = UsageGrouping.agent
    @AppStorage("usageMeasure") private var measure = UsageMeasure.cost
    @State private var custom: UsageDays?
    @State private var spending = PageLoad<Spending>()
    @State private var limits = PageLoad<PlanLimits>()
    @State private var selected: String?
    @State private var path: [UsageReport.Group] = []
    @State private var refreshing = false
    @State private var choosingDates = false
    @State private var hasRoomForBoth = false

    private var sideBySide: Bool { width == .regular && hasRoomForBoth && !textSize.isAccessibilitySize }

    private var wanted: SpendingTask {
        SpendingTask(active: phase == .active, range: range, custom: custom, by: grouping)
    }

    private var current: Spending? {
        spending.value.flatMap { $0.query.by == grouping && $0.query.days == chosenDays(on: UsageDays.day(.now)) ? $0 : nil }
    }

    var body: some View {
        NavigationStack(path: $path) {
            HStack(spacing: 0) {
                if sideBySide || view == .usage { usage }
                if sideBySide || view == .limits { limitsPane }
            }
            .background(Color.shore)
            .onGeometryChange(for: Bool.self) { $0.size.width >= Self.paneWidth * 2 } action: { hasRoomForBoth = $0 }
            .navigationTitle(UsageView.usage.rawValue)
            .toolbarTitleDisplayMode(.inlineLarge)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) { refreshButton }
                ToolbarItem(placement: .topBarTrailing) { AccountButton() }
            }
            .navigationDestination(for: UsageReport.Group.self) { group in
                if let shown = spending.value {
                    UsageGroupScreen(hub: hub, group: group, grouping: shown.query.by, report: shown.report, read: shown.read,
                                     period: current != nil && custom == nil ? range.title : UsageDates().span(shown.query.days),
                                     measure: $measure, selected: $selected, problem: spending.problem, refresh: loadSpending)
                }
            }
        }
        .sheet(isPresented: $choosingDates) {
            CustomDates(days: custom ?? range.days(endingOn: UsageDays.day(.now))) { custom = $0 }
        }
        .task(id: wanted) { await whileActive(loadSpending) }
        .task(id: phase) { await whileActive(loadLimits) }
        .onChange(of: wanted) { before, after in
            if before.range != after.range || before.custom != after.custom { selected = nil }
        }
        .onChange(of: tabReturn) { path = [] }
    }

    private var refreshButton: some View {
        Button {
            Task {
                refreshing = true
                defer { refreshing = false }
                await refresh()
            }
        } label: {
            Image(systemName: "arrow.clockwise").opacity(refreshing ? 0 : 1)
                .overlay { if refreshing { ProgressView().controlSize(.small) } }
        }
        .disabled(refreshing)
        .keyboardShortcut("r")
        .accessibilityLabel("Refresh")
    }

    @ViewBuilder private var switcher: some View {
        if !sideBySide {
            Picker("Show", selection: $view) {
                ForEach(UsageView.allCases, id: \.self) { Text($0.rawValue).tag($0) }
            }
            .pickerStyle(.segmented)
            .listRowBackground(Color.clear).listRowInsets(EdgeInsets())
        }
    }

    private var usage: some View {
        ListWithoutLines {
            switcher
            LoadProblem(problem: spending.problem, reconnect: reconnect, retry: sideBySide ? refresh : loadSpending)
            Section {
                PeriodRow(range: $range, custom: $custom, days: chosenDays(on: UsageDays.day(.now)),
                          loading: spending.value != nil && current == nil && spending.problem == nil) { choosingDates = true }
                    .listRowBackground(Color.clear).listRowInsets(EdgeInsets(top: 0, leading: 4, bottom: 0, trailing: 4))
            }
            if let shown = current ?? (spending.problem == nil ? spending.value : nil) {
                SpendingSections(report: shown.report, by: shown.query.by, read: shown.read, grouping: $grouping,
                                 measure: $measure, selected: $selected)
                    .opacity(current == nil ? 0.5 : 1)
                    .allowsHitTesting(current != nil)
            } else if spending.problem == nil {
                ProgressView().frame(maxWidth: .infinity).listRowBackground(Color.clear)
            } else if spending.value != nil {
                GroupingPicker(grouping: $grouping)
            }
        }
        .usageList()
        .refreshable { await loadSpending() }
    }

    private var limitsPane: some View {
        ListWithoutLines {
            switcher
            LoadProblem(problem: sideBySide && limits.problem == spending.problem ? nil : limits.problem, reconnect: reconnect, retry: loadLimits)
            if let plans = limits.value {
                LimitsSections(limits: plans, titled: sideBySide)
            } else if limits.problem == nil {
                ProgressView().frame(maxWidth: .infinity).listRowBackground(Color.clear)
            }
        }
        .usageList()
        .refreshable { await loadLimits() }
    }

    private func chosenDays(on today: String) -> UsageDays { custom ?? range.days(endingOn: today) }

    private func whileActive(_ load: () async -> Void) async {
        while phase == .active && !Task.isCancelled {
            await load()
            try? await Task.sleep(for: .seconds(60))
        }
    }

    private func refresh() async {
        async let spending: Void = loadSpending()
        async let limits: Void = loadLimits()
        _ = await (spending, limits)
    }

    private func loadSpending() async {
        let asked = Date.now
        let query = UsageQuery(days: chosenDays(on: UsageDays.day(asked)), by: grouping)
        await spending.load {
            Spending(query: query, read: asked, report: try await hub.read(query.path(), as: UsageReport.self))
        }
        if let shown = current, let selected, !UsageSlots(shown.report, at: shown.read).selectable.contains(selected) {
            self.selected = nil
        }
    }

    private func loadLimits() async {
        await limits.load { try await hub.read("/limits", as: PlanLimits.self) }
        guard isFirstHub else { return }
        if let shown = limits.value, limits.problem == nil {
            WeeklySnapshot.save(WeeklySnapshot.lowest(shown))
        } else if limits.problem == HubError.expired.rawValue {
            WeeklySnapshot.save([])
        }
    }

    private var isFirstHub: Bool { (try? HubKeychain.load().first) == hub }
}

private struct LoadProblem: View {
    let problem: String?
    let reconnect: () -> Void
    let retry: () async -> Void

    var body: some View {
        if let problem {
            Section {
                Text(problem)
                if problem == HubError.expired.rawValue {
                    Button("Sign in again", action: reconnect)
                } else {
                    Button("Try again") { Task { await retry() } }
                }
            }.listRowBackground(Color.card)
        }
    }
}

extension View {
    func usageList() -> some View {
        listStyle(.insetGrouped)
            .scrollContentBackground(.hidden).background(Color.shore)
            .contentMargins(.top, 0, for: .scrollContent)
            .listSectionSpacing(12)
            .navigationLinkIndicatorVisibility(.hidden)
    }
}

private extension WeeklySnapshot {
    static func lowest(_ limits: PlanLimits) -> [Plan] {
        let plans = limits.plans.compactMap { plan -> Plan? in
            guard let week = plan.week, let left = week.remaining, let read = instant(plan.readAt) else { return nil }
            let name = [limits.name(plan), week.name].compactMap { $0 }.joined(separator: " · ")
            return Plan(name: name, left: left, resetsAt: instant(week.resetsAt), readAt: read)
        }
        return Array(plans.sorted { $0.left < $1.left }.prefix(3))
    }
}
