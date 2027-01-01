import SwiftUI

struct UsageGroupScreen: View {
    let hub: Hub
    let group: UsageReport.Group
    let grouping: UsageGrouping
    let report: UsageReport
    let read: Date
    let period: String
    @Binding var measure: UsageMeasure
    @Binding var selected: String?
    let problem: String?
    let refresh: () async -> Void
    @State private var sessions = PageLoad<Recent>()

    private var shown: UsageReport.Group {
        report.groups.first { $0.id == group.id } ?? UsageReport.Group(id: group.id, label: group.label, tokens: 0, cost: nil, unpriced: 0)
    }

    var body: some View {
        let slots = UsageSlots(report, at: read)
        let colors = grouping.colors(largestFirst: report.largestFirst(report.measure(measure)).map(\.id))
        ListWithoutLines {
            RefreshProblem(problem: problem, retry: refresh)
            Section {
                SpendingChart(report: report, slots: slots, total: selected.map { slots.total(at: $0, of: [group.id]) } ?? shown.amount,
                              colors: colors, only: [group.id], comparison: nil, measure: $measure, selected: $selected)
            } header: {
                Text(period).font(.headline).foregroundStyle(Color.ink).textCase(nil)
            }.listRowBackground(Color.card)
            if grouping == .agent {
                RefreshProblem(problem: problem == nil ? sessions.problem : nil, retry: loadSessions)
                AgentSessions(hub: hub, recent: Array((sessions.value?.sessions ?? []).filter { $0.tool == group.id }.prefix(6)))
            }
        }
        .usageList()
        .frame(maxWidth: 800).frame(maxWidth: .infinity).background(Color.shore)
        .navigationTitle(shown.label ?? group.label ?? grouping.unnamed(group.id))
        .navigationBarTitleDisplayMode(.inline)
        .refreshable {
            await refresh()
            await loadSessions()
        }
        .task { await loadSessions() }
    }

    private func loadSessions() async {
        guard grouping == .agent, let tool = group.id?.addingPercentEncoding(withAllowedCharacters: .alphanumerics) else { return }
        await sessions.load { try await hub.read("/sessions?tool=" + tool, as: Recent.self) }
    }
}
