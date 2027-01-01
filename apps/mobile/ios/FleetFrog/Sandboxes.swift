import SwiftUI

struct SandboxKey: Hashable {
    let provider, id: String
}

private extension SandboxReport.Provider {
    func matches(_ search: String) -> [SandboxReport.Sandbox] {
        sandboxes.filter { search.isEmpty || $0.name.localizedCaseInsensitiveContains(search) || name.localizedCaseInsensitiveContains(search) }
    }
}

struct SandboxList: View {
    let report: SandboxReport?
    let problem: String?
    let search: String
    @Binding var selection: SandboxKey?
    let retry: () -> Void
    let split: Bool

    var body: some View {
        if let problem {
            Text(problem)
            Button("Try again", action: retry)
        }
        if let report {
            ForEach(report.providers) { provider in
                let rows = provider.matches(search)
                if !rows.isEmpty || provider.failure != nil || search.isEmpty {
                    Section {
                        if let failure = provider.failure { Text(failure).foregroundStyle(Color.warning) }
                        if rows.isEmpty && provider.failure == nil {
                            Text(provider.readAt == nil ? "Waiting for readings" : "No sandboxes").foregroundStyle(.secondary)
                        }
                        ForEach(rows) { box in
                            let key = SandboxKey(provider: provider.id, id: box.id)
                            if split {
                                Button { selection = key } label: { label(box).foregroundStyle(Color.ink) }
                                    .listRowBackground(SelectionBackground(selected: key == selection))
                                    .accessibilityAddTraits(key == selection ? .isSelected : [])
                            } else if !box.hasDetails {
                                label(box)
                            } else {
                                DisclosureGroup { SandboxStats(box: box, provider: provider.provider) } label: { label(box) }
                            }
                        }
                    } header: {
                        HStack {
                            Text(provider.name).font(.headline).foregroundStyle(Color.ink)
                            Spacer()
                            if let date = instant(provider.readAt) {
                                Text(.currentDate, format: Date.AnchoredRelativeFormatStyle(anchor: date)).font(.footnote)
                            }
                        }.textCase(nil)
                    }
                }
            }
            if report.providers.isEmpty {
                ContentUnavailableView("No sandboxes", systemImage: "cube")
            } else if !search.isEmpty && report.providers.allSatisfy({ $0.matches(search).isEmpty }) {
                ContentUnavailableView.search(text: search)
            }
        } else if problem == nil {
            ProgressView().frame(maxWidth: .infinity)
        }
    }

    private func label(_ box: SandboxReport.Sandbox) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            summary(box)
            if split, box.cpu != nil || box.memory != nil || box.disk != nil {
                ResourceMeters(cpu: box.cpu, ram: box.memory, disk: box.disk)
            }
        }
        .padding(.vertical, 7)
        .accessibilityElement(children: .combine)
    }

    private func summary(_ box: SandboxReport.Sandbox) -> some View {
        HStack(spacing: 12) {
            Art("device_sandbox").frame(width: 36, height: 36)
            Text(box.name).font(.headline).foregroundStyle(Color.ink)
            Spacer()
            Text(box.state.capitalized).font(.subheadline).foregroundStyle(box.awake ? Color.group("green") : .secondary)
        }
    }
}

struct SandboxDetails: View {
    let report: SandboxReport?
    let search: String
    let selection: SandboxKey?

    var body: some View {
        if let provider = report?.providers.first(where: { $0.id == selection?.provider }),
           let box = provider.matches(search).first(where: { $0.id == selection?.id }) {
            ListWithoutLines {
                if let failure = provider.failure { Text(failure).foregroundStyle(Color.warning) }
                Section(provider.name) { SandboxStats(box: box, provider: provider.provider) }
                    .listRowBackground(Color.card)
            }
            .scrollContentBackground(.hidden).background(Color.shore)
            .navigationTitle(box.name)
        } else {
            ContentUnavailableView("Select a sandbox", systemImage: "cube")
        }
    }
}

private extension SandboxReport.Sandbox {
    var hasDetails: Bool {
        (awake && awakeSince != nil) || vcpus != nil || memoryBytes != nil || diskBytes != nil ||
            cpu != nil || memory != nil || disk != nil ||
            (currency != nil && (dollarsPerHour != nil || dollarsThisMonth != nil))
    }
}

private struct SandboxStats: View {
    let box: SandboxReport.Sandbox
    let provider: String

    var body: some View {
        if box.cpu != nil || box.memory != nil || box.disk != nil {
            ResourceMeters(cpu: box.cpu, ram: box.memory, disk: box.disk).padding(.vertical, 6)
        }
        if box.awake, let since = instant(box.awakeSince) {
            let elapsed = Duration.seconds(max(0, -since.timeIntervalSinceNow))
            LabeledContent("Running for", value: elapsed.formatted(.units(allowed: [.days, .hours, .minutes], width: .narrow, maximumUnitCount: 2)))
        }
        if let cores = box.vcpus { LabeledContent("CPUs", value: cores.formatted()) }
        if let bytes = box.memoryBytes.flatMap({ Int64(exactly: $0) }) { LabeledContent("Memory", value: bytes.formatted(.byteCount(style: .memory))) }
        if let bytes = box.diskBytes.flatMap({ Int64(exactly: $0) }) { LabeledContent("Disk", value: bytes.formatted(.byteCount(style: .file))) }
        if let currency = box.currency {
            if let rate = box.dollarsPerHour { LabeledContent("Per hour", value: rate.formatted(.currency(code: currency).precision(.fractionLength(2...4)))) }
            if let cost = box.dollarsThisMonth { LabeledContent(provider == "fly" ? "Estimated this month" : "This month", value: cost.formatted(.currency(code: currency))) }
        }
    }
}
