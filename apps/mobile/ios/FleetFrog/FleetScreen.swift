import AuthenticationServices
import SwiftUI

struct FleetScreen<HubMenu: View>: View {
    let hub: Hub
    let reconnect: () -> Void
    @Environment(\.colorScheme) private var scheme
    @ViewBuilder var hubMenu: () -> HubMenu
    @Environment(\.webAuthenticationSession) private var browser
    @Environment(\.scenePhase) private var phase
    @Environment(\.horizontalSizeClass) private var width
    @State private var fleet: Fleet?
    @State private var selection: Destination?
    @State private var problem: String?
    @State private var reviewOpen = false
    @State private var generation = 0

    private enum Destination: Hashable {
        case machine(String), alerts, requests
    }

    var body: some View {
        NavigationSplitView {
            List(selection: $selection) {
                if let problem {
                    Section {
                        Text(problem)
                        if problem == HubError.expired.rawValue {
                            Button("Sign in again", action: reconnect)
                        } else {
                            Button("Try again") { Task { await refresh() } }
                        }
                    }
                }
                if let fleet {
                    if !fleet.requests.isEmpty || !fleet.alerts.isEmpty {
                        Section {
                            if !fleet.requests.isEmpty {
                                if fleet.requests.count == 1, let only = fleet.requests.first {
                                    Button { review(only) } label: {
                                        Label("Waiting for you", systemImage: "checklist")
                                            .foregroundStyle(.primary)
                                    }
                                    .badge(1)
                                } else {
                                    NavigationLink(value: Destination.requests) {
                                        LabeledContent {
                                            Text(fleet.requests.count.formatted())
                                        } label: { Label("Waiting for you", systemImage: "checklist") }
                                    }
                                }
                            }
                            if !fleet.alerts.isEmpty {
                                NavigationLink(value: Destination.alerts) {
                                    LabeledContent {
                                        Text(fleet.alerts.count.formatted())
                                    } label: { Label("Alerts", systemImage: "exclamationmark.triangle") }
                                }
                            }
                        }
                    }
                    Section("\(fleet.machines.filter(\.online).count) of \(fleet.machines.count) online") {
                        ForEach(fleet.machines) { machine in
                            NavigationLink(value: Destination.machine(machine.id)) {
                                LabeledContent {
                                    if let status = machine.status {
                                        Text(status).font(.subheadline).foregroundStyle(scheme == .dark ? Color.orange : Color(red: 0.63, green: 0.26, blue: 0))
                                    }
                                } label: {
                                    Label(machine.name, systemImage: machine.icon)
                                }
                            }
                        }
                    }
                } else if problem == nil {
                    ProgressView("Reading fleet")
                }
            }
            .listStyle(.insetGrouped)
            .navigationTitle("Fleet")
            .refreshable { await refresh() }
            .toolbar { hubMenu() }
        } detail: {
            if let fleet {
                switch selection {
                case .machine(let id):
                    if let machine = fleet.machines.first(where: { $0.id == id }) {
                        MachineScreen(machine: machine)
                    } else {
                        ContentUnavailableView("Machine removed", systemImage: "desktopcomputer")
                    }
                case .requests:
                    List(fleet.requests) { item in
                        Button { review(item) } label: {
                            VStack(alignment: .leading, spacing: 4) {
                                Text(item.subject).foregroundStyle(.primary)
                                Text([item.action, item.machine, item.client].compactMap { $0 }.joined(separator: " · "))
                                    .font(.subheadline).foregroundStyle(.secondary)
                            }
                        }
                    }.navigationTitle("Waiting for you")
                case .alerts:
                    List(fleet.alerts) { alert in
                        let summary = VStack(alignment: .leading, spacing: 4) {
                            Text(alert.title).font(.headline)
                            Text(alert.detail).foregroundStyle(.secondary)
                        }
                        if let id = alert.machineId, fleet.machines.contains(where: { $0.id == id }) {
                            Button { selection = .machine(id) } label: { summary }.tint(.primary)
                        } else {
                            summary
                        }
                    }.navigationTitle("Alerts")
                case nil:
                    if let first = splitItem(fleet.machines, selection: nil, wide: width == .regular) {
                        MachineScreen(machine: first)
                    } else {
                        ContentUnavailableView("Select a machine", systemImage: "desktopcomputer")
                    }
                }
            }
        }
        .navigationSplitViewStyle(.balanced)
        .task(id: phase) {
            while phase == .active && !Task.isCancelled {
                await refresh()
                try? await Task.sleep(for: .seconds(45))
            }
        }
    }

    private func refresh() async {
        generation += 1
        let current = generation
        do {
            let snapshot = try await hub.read("/fleet", as: Fleet.self)
            guard !Task.isCancelled, current == generation else { return }
            fleet = snapshot
            problem = nil
            if selection == .requests && snapshot.requests.isEmpty { selection = nil }
            if selection == .alerts && snapshot.alerts.isEmpty { selection = nil }
        } catch {
            guard !Task.isCancelled, current == generation else { return }
            if (error as? HubError) == .expired {
                if (try? HubKeychain.load().first) == hub { WeeklySnapshot.save([]) }
                fleet = nil
                selection = nil
            }
            problem = error.localizedDescription
        }
    }

    private func review(_ item: Fleet.Review) {
        guard !reviewOpen, UUID(uuidString: item.id) != nil else { return }
        reviewOpen = true
        Task {
            defer { reviewOpen = false }
            do {
                let url = try hub.url("/approve/" + item.id)
                _ = try await browser.authenticate(using: url, callbackURLScheme: "dev.fleetfrog.app")
            } catch ASWebAuthenticationSessionError.canceledLogin {
            } catch {
                problem = error.localizedDescription
                return
            }
            await refresh()
        }
    }
}

struct MachineScreen: View {
    let machine: Fleet.Machine

    var body: some View {
        List {
            if !machine.online || machine.outdated {
                Section {
                    if !machine.online { Label("Offline", systemImage: "wifi.slash") }
                    if machine.outdated { Label("Agent update available", systemImage: "arrow.down.circle") }
                }
            }
            Section {
                if let cpu = machine.cpu { meter("Processor", share: cpu) }
                if let used = machine.usedMemory, let total = machine.memory, total > 0 {
                    meter("Memory", share: used / total, detail: "\(bytes(used)) of \(bytes(total)) used")
                }
                if let gpu = machine.gpu { meter("Graphics", share: gpu) }
                if let temperature = machine.temperature {
                    LabeledContent("Processor temperature", value: "\(temperature.formatted(.number.precision(.fractionLength(0)))) °C")
                }
            } header: { Text("Performance") } footer: {
                if let value = machine.sampledAt, let time = try? Date(value, strategy: Date.ISO8601FormatStyle(includingFractionalSeconds: true)), time.timeIntervalSinceNow < -180 {
                    Text("Updated \(time, style: .relative) ago")
                }
            }
            if !machine.disks.isEmpty {
                Section("Storage") {
                    ForEach(machine.disks.indices, id: \.self) { index in
                        let disk = machine.disks[index]
                        meter(disk.name, share: disk.share, detail: "\(bytes(disk.freeBytes)) free of \(bytes(disk.totalBytes))")
                    }
                }
            }
            DisclosureGroup("More") {
                LabeledContent("Hostname", value: machine.hostname)
                LabeledContent("System", value: machine.os)
                if let processor = machine.processor { LabeledContent("Processor", value: processor) }
                LabeledContent("Agent", value: machine.agent)
            }
        }
        .navigationTitle(machine.name)
    }

    private func bytes(_ value: Double) -> String {
        ByteCountFormatter.string(fromByteCount: Int64(clamping: UInt64(exactly: value) ?? 0), countStyle: .binary)
    }

    private func meter(_ name: String, share: Double, detail: String? = nil) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            LabeledContent(name, value: share.formatted(.percent.precision(.fractionLength(0))))
            ProgressView(value: max(0, min(1, share)))
                .tint(share >= 0.9 ? .orange : .accentColor)
                .accessibilityHidden(true)
            if let detail { Text(detail).font(.footnote).foregroundStyle(.secondary) }
        }
        .padding(.vertical, 4)
        .accessibilityElement(children: .combine)
    }
}
