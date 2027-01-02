import AuthenticationServices
import SwiftUI

struct FleetScreen: View {
    let hub: Hub
    @Binding var landing: CGRect
    let movingPond: Bool
    @State private var searching = false
    @FocusState private var typing: Bool
    @FocusState private var browsing: Bool
    let reconnect: () -> Void
    @Binding var showRequests: Bool
    @Environment(\.accessibilityReduceMotion) private var reduce
    @Namespace private var zoom
    @State private var search = ""
    @State private var compact = false
    @State private var collapsed: Set<String> = []
    @State private var loaded: Date?
    @State private var pull: CGFloat = 0
    @State private var refreshing = false
    @State private var armed = false
    @State var fleet: Fleet?
    @AppStorage("showFleetStats") private var stats = true
    @State private var live = LiveReadings()
    @State private var connecting = false
    @State private var features: [String]?
    @State private var sandboxReport: SandboxReport?
    @State private var sandboxProblem: String?
    @State private var sandboxes = false
    @State private var frozen: [String: MachineMeters]?
    @State private var capacities = [String: Double]()
    @State private var chosenSandbox: SandboxKey?

    private var supportsLive: Bool { features?.contains("liveReadings") == true }
    private var streaming: Bool {
        phase == .active && supportsLive && !sandboxes && fleet?.machines.isEmpty == false && problem == nil &&
            ((stats && frozen == nil && (selection == nil || width == .regular)) || viewingMachine)
    }

    private var viewingMachine: Bool {
        if case .machine = selection { return true }
        return width == .regular && selection == nil
    }
    @Environment(\.webAuthenticationSession) private var browser
    @Environment(\.scenePhase) private var phase
    @Environment(\.horizontalSizeClass) private var width
    @Environment(\.tabReturn) private var tabReturn
    @State private var selection: Destination?
    @State private var problem: String?
    @State private var reviewOpen = false
    @State private var generation = 0

    private enum Destination: Hashable {
        case machine(String), alerts, requests
    }

    var body: some View {
        Group {
            if width == .regular {
                NavigationSplitView {
                    ScrollViewReader { scroll in
                        sidebar.onChange(of: selection) { _, next in
                            if case .machine(let id) = next { scroll.scrollTo(id) }
                        }
                    }.navigationSplitViewColumnWidth(360)
                } detail: {
                    NavigationStack { destination(selection) }
                        .id(selection)
                        .id(sandboxes)
                }
                    .navigationSplitViewStyle(.balanced)
            } else {
                NavigationStack {
                    sidebar.navigationDestination(item: $selection) { destination($0) }
                }
            }
        }
        .onChange(of: tabReturn) { _, _ in
            if width == .compact { selection = nil }
        }
        .task(id: streaming) {
            live = LiveReadings()
            connecting = streaming
            guard streaming else { return }
            while !Task.isCancelled {
                do {
                    try await hub.readLive { batch in
                        guard !Task.isCancelled else { return }
                        live.apply(batch, capacities: capacities)
                        connecting = false
                    }
                } catch HubError.expired {
                    if !Task.isCancelled { expire() }
                    return
                } catch {}
                guard !Task.isCancelled else { return }
                live = LiveReadings()
                connecting = false
                try? await Task.sleep(for: .seconds(4))
            }
        }
        .task(id: showRequests) {
            if showRequests { await refresh() }
        }
        .task(id: phase) {
            var discover = true
            while phase == .active && !Task.isCancelled {
                await refresh(discover: discover)
                discover = false
                try? await Task.sleep(for: .seconds(45))
            }
        }
    }

    private var sidebar: some View {
        ListWithoutLines {
            if let problem {
                Section {
                    Text(problem)
                    if fleet != nil, let loaded { Text("Last updated \(loaded, style: .time)").font(.footnote) }
                    if problem == HubError.expired.rawValue {
                        Button("Sign in again", action: reconnect)
                    } else {
                        Button("Try again") { Task { await refresh() } }
                    }
                }
            }
            if let fleet {
                if sandboxReport != nil || sandboxProblem != nil {
                    Picker("Fleet", selection: $sandboxes) {
                        Text("Machines \(fleet.machines.count)").tag(false)
                        Text("Sandboxes" + ((sandboxProblem == nil && problem == nil ? sandboxReport?.count : nil).map { " \($0)" } ?? "")).tag(true)
                    }
                    .pickerStyle(.segmented)
                    .onChange(of: sandboxes) { _, showing in
                        search = ""
                        if showing || selection != .requests { selection = nil }
                    }
                    .listRowInsets(EdgeInsets())
                    .listRowBackground(Color.clear)
                }
                if sandboxes {
                    SandboxList(report: sandboxReport, problem: sandboxProblem, search: search, selection: $chosenSandbox,
                                retry: pullRefresh, split: width == .regular)
                } else {
                    summary(fleet)
                    sections(fleet)
                }
            } else if problem == nil {
                Pond().frame(maxWidth: 300).listRowBackground(Color.clear)
            }
        }
        .focusable(width == .regular)
        .focused($browsing)
        .focusEffectDisabled()
        .onAppear { browsing = width == .regular && !searching }
        .onKeyPress(keys: [.upArrow, .downArrow]) { press in
            guard width == .regular, !typing, let id = nextMachine(down: press.key == .downArrow) else { return .ignored }
            selection = .machine(id)
            return .handled
        }
        .listStyle(.insetGrouped)
        .listSectionSpacing(12)
        .navigationLinkIndicatorVisibility(width == .regular ? .hidden : .automatic)
        .contentMargins(.top, 0, for: .scrollContent)
        .scrollContentBackground(.hidden)
        .background(Color.shore.ignoresSafeArea())
        .onScrollGeometryChange(for: Bool.self) { geo in
            geo.contentOffset.y + geo.contentInsets.top > 85
        } action: { _, value in compact = value }
        .navigationTitle(compact && !sandboxes ? "" : "Fleet")
        .toolbarTitleDisplayMode(.inlineLarge)
        .toolbar(removing: .sidebarToggle)
        .safeAreaInset(edge: .top) {
            if searching {
                TextField(sandboxes ? "Find a sandbox" : "Find a machine", text: $search)
                    .textFieldStyle(.roundedBorder).padding(.horizontal).autocorrectionDisabled()
                    .focused($typing).onAppear { typing = true }
            }
        }
        .onScrollGeometryChange(for: CGFloat.self) { geo in
            min(1, max(0, -(geo.contentOffset.y + geo.contentInsets.top) / 80))
        } action: { _, value in
            pull = value
            armed = value >= 1
        }
        .onScrollPhaseChange { old, next in
            if old == .interacting && next != .interacting && armed && !refreshing { pullRefresh() }
        }
        .overlayPreferenceValue(PondPosition.self) { anchor in
            GeometryReader { proxy in
                if let anchor, let fleet {
                    let box = proxy[anchor]
                    Pond(face: String(fleet.face(unavailable: problem != nil).dropFirst(5)), pull: pull, refreshing: refreshing)
                        .opacity(movingPond ? 0 : refreshing ? 1 : pull)
                        .frame(width: box.width, height: box.height)
                        .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { if movingPond { landing = $0 } }
                        .mask(LinearGradient(stops: [.init(color: .black, location: 0.80), .init(color: width == .regular ? .clear : .black, location: 0.99)], startPoint: .leading, endPoint: .trailing))
                        .position(x: proxy.size.width - box.width / 2, y: refreshing ? max(30, box.midY) : box.midY)
                } else if refreshing {
                    ProgressView().frame(maxWidth: .infinity).padding(.top)
                }
            }.allowsHitTesting(false).clipped()
        }
        .accessibilityAction(named: "Refresh", pullRefresh)
        .toolbar {
            ToolbarItem(placement: .principal) {
                if compact && !sandboxes, let fleet {
                    HStack(spacing: 6) {
                        Art(fleet.face(unavailable: problem != nil)).frame(width: 33, height: 28)
                        Text(fleet.online).font(.subheadline.bold()).minimumScaleFactor(0.7)
                    }
                }
            }
            ToolbarItemGroup(placement: .topBarTrailing) {
                Button(searching ? "Close search" : "Search", systemImage: searching ? "xmark" : "magnifyingglass") {
                    searching.toggle()
                    search = ""
                    if !searching && width == .regular { browsing = true }
                }
                .keyboardShortcut("f", modifiers: .command)
                if !sandboxes, fleet?.machines.isEmpty == false {
                    Button("Stats", systemImage: stats ? "chart.bar.fill" : "chart.bar") {
                        stats.toggle()
                        frozen = nil
                    }
                        .tint(stats ? Color.group("green") : .secondary)
                        .accessibilityValue(stats ? "Shown" : "Hidden")
                }
                AccountButton()
            }
        }
    }

    @ViewBuilder
    private func destination(_ selection: Destination?) -> some View {
        if let fleet {
            if sandboxes {
                SandboxDetails(report: sandboxReport, search: search, selection: chosenSandbox)
            } else {
                machineDestination(fleet, selection)
            }
        }
    }

    @ViewBuilder
    private func machineDestination(_ fleet: Fleet, _ selection: Destination?) -> some View {
        switch selection {
        case .machine(let id):
            if let machine = fleet.machines.first(where: { $0.id == id }) {
                if width == .compact && !reduce {
                    machineScreen(machine).navigationTransition(.zoom(sourceID: id, in: zoom))
                } else {
                    machineScreen(machine)
                }
            } else {
                ContentUnavailableView("Machine removed", systemImage: "desktopcomputer")
            }
        case .requests:
            ListWithoutLines {
                RefreshProblem(problem: problem) { await refresh() }
                ForEach(fleet.requests) { item in
                    Button { review(item) } label: {
                        VStack(alignment: .leading, spacing: 4) {
                            Text(item.name).foregroundStyle(Color.linkBlue)
                            let context = [item.machine, item.client].compactMap { $0 }.joined(separator: " · ")
                            Group {
                                if item.action != item.name {
                                    let action = Text(item.action).foregroundStyle(Color(uiColor: .label))
                                    Text("\(action)\(context.isEmpty ? "" : " · " + context)")
                                } else if !context.isEmpty {
                                    Text(context)
                                }
                            }
                            .font(.subheadline).foregroundStyle(Color(uiColor: .secondaryLabel))
                        }
                    }
                }
            }
            .scrollContentBackground(.hidden).background(Color.shore)
            .navigationTitle("Waiting for you").refreshable { await refresh() }
        case .alerts:
            ListWithoutLines {
                RefreshProblem(problem: problem) { await refresh() }
                ForEach(fleet.alerts) { alert in
                    let summary = VStack(alignment: .leading, spacing: 4) {
                        Text(alert.title).font(.headline)
                        Text(alert.detail).foregroundStyle(.secondary)
                    }
                    if let id = alert.machineId, fleet.machines.contains(where: { $0.id == id }) {
                        Button { self.selection = .machine(id) } label: { summary }.tint(.primary)
                    } else {
                        summary
                    }
                }
            }
            .scrollContentBackground(.hidden).background(Color.shore)
            .navigationTitle("Alerts").refreshable { await refresh() }
        case nil:
            if let first = splitItem(fleet.machines, selection: nil, wide: width == .regular) {
                machineScreen(first)
            } else {
                ContentUnavailableView("Select a machine", systemImage: "desktopcomputer")
            }
        }
    }

    private func machineScreen(_ machine: Fleet.Machine) -> some View {
        MachineScreen(hub: hub, machine: machine, readings: supportsLive ? live.samples[machine.id] ?? [] : nil,
                      connecting: streaming && connecting, offline: problem != nil,
                      showRepos: features?.contains("projectPages") == true, refresh: { await refresh() })
    }

    private func meters(_ machine: Fleet.Machine) -> MachineMeters? {
        if let frozen { return frozen[machine.id] }
        return MachineMeters(machine, reading: live.samples[machine.id]?.last)
    }

    private func machineRows(_ machines: [Fleet.Machine]) -> some View {
        ForEach(machines) { machine in
            let selected = width == .regular && (selection == .machine(machine.id) || (selection == nil && fleet?.machines.first?.id == machine.id))
            Button { selection = .machine(machine.id) } label: {
                FleetRow(hub: hub, machine: machine, stats: stats, meters: meters(machine), zoom: zoom, hidden: width == .compact && !reduce && selection == .machine(machine.id)).foregroundStyle(Color.ink)
            }
            .contentShape(Rectangle())
            .hoverEffect(.highlight)
            .id(machine.id)
            .accessibilityAddTraits(selected ? .isSelected : [])
            .listRowBackground(SelectionBackground(selected: selected).clipShape(.rect(cornerRadius: 20)).padding(.vertical, 5))
            .listRowSeparator(.hidden)
            .listRowInsets(EdgeInsets(top: 14, leading: 16, bottom: 14, trailing: 16))
            .contextMenu {
                Button("Copy hostname", systemImage: "doc.on.doc") { UIPasteboard.general.string = machine.hostname }
            }
        }
    }

    @ViewBuilder
    private func summary(_ fleet: Fleet) -> some View {
        if search.isEmpty {
            if !fleet.machines.isEmpty {
                FleetOverview(fleet: fleet, stats: stats, canPause: supportsLive && problem == nil, paused: frozen != nil) {
                    if frozen == nil {
                        frozen = fleet.machines.reduce(into: [:]) { $0[$1.id] = meters($1) }
                    } else {
                        frozen = nil
                    }
                }
                .listRowInsets(EdgeInsets())
                .listRowBackground(Color.clear)
                .listRowSeparator(.hidden)
            }
            if !fleet.requests.isEmpty {
                Section {
                    Button {
                        if fleet.requests.count == 1, let only = fleet.requests.first { review(only) }
                        else { selection = .requests }
                    } label: {
                        HStack {
                            Label("\(fleet.requests.count) waiting for you", systemImage: "checklist")
                                .font(.headline)
                            Spacer()
                            if width == .compact { Image(systemName: "chevron.right").font(.footnote) }
                        }
                        .padding(.vertical, 5).foregroundStyle(Color.linkBlue)
                    }.listRowBackground(Color.pond(0xd9eaff, 0x193553))
                }
            }
            if !fleet.alerts.isEmpty {
                Section {
                    Button { selection = .alerts } label: {
                        HStack {
                            Image(systemName: "exclamationmark.triangle.fill").accessibilityHidden(true)
                            Text(fleet.alerts.count == 1 ? fleet.alerts[0].title : "\(fleet.alerts.count) alerts")
                                .multilineTextAlignment(.leading)
                            Spacer()
                            if width == .compact { Image(systemName: "chevron.right").font(.footnote) }
                        }
                        .foregroundStyle(Color.warning)
                    }.listRowBackground(Color.pond(0xfdf1dc, 0x33280f))
                }
            }
        }
    }

    private func nextMachine(down: Bool) -> String? {
        guard !sandboxes, let fleet else { return nil }
        let groups = fleet.groups ?? []
        let matches = matching(fleet)
        let visible = groups.filter { !collapsed.contains($0.id) || !search.isEmpty }
            .flatMap { group in matches.filter { $0.groupId == group.id } } +
            matches.filter { row in !groups.contains { $0.id == row.groupId } }
        let current = selection ?? fleet.machines.first.map { .machine($0.id) }
        guard let index = visible.firstIndex(where: { .machine($0.id) == current }) else { return visible.first?.id }
        let next = index + (down ? 1 : -1)
        return visible.indices.contains(next) ? visible[next].id : nil
    }

    private func matching(_ fleet: Fleet) -> [Fleet.Machine] {
        fleet.machines.filter {
            search.isEmpty || $0.name.localizedCaseInsensitiveContains(search) || $0.hostname.localizedCaseInsensitiveContains(search)
        }
    }

    @ViewBuilder
    private func sections(_ fleet: Fleet) -> some View {
        let matches = matching(fleet)
        let groups = fleet.groups ?? []
        ForEach(groups) { group in
            let rows = matches.filter { $0.groupId == group.id }
            if !rows.isEmpty {
                Section {
                    if !collapsed.contains(group.id) || !search.isEmpty { machineRows(rows) }
                } header: {
                    Button {
                        withAnimation(reduce ? nil : .snappy(duration: 0.25)) {
                            if !collapsed.insert(group.id).inserted { collapsed.remove(group.id) }
                        }
                    } label: {
                        HStack {
                            if let icon = group.icon { ProjectGlyph(icon: icon, color: .group(group.color)) }
                            Text(group.name)
                            Spacer()
                            Image(systemName: search.isEmpty && collapsed.contains(group.id) ? "chevron.right" : "chevron.down").font(.caption)
                        }
                        .contentShape(Rectangle())
                    }
                    .foregroundStyle(Color.group(group.color)).font(.headline).textCase(nil)
                    .disabled(!search.isEmpty)
                    .accessibilityValue(search.isEmpty && collapsed.contains(group.id) ? "Collapsed" : "Expanded")
                }
            }
        }
        let other = matches.filter { row in !groups.contains { $0.id == row.groupId } }
        if !other.isEmpty {
            Section { machineRows(other) } header: {
                if !groups.isEmpty { Text("Other").textCase(nil) }
            }
        }
        if matches.isEmpty {
            if !search.isEmpty { ContentUnavailableView.search(text: search) }
            else { ContentUnavailableView("No machines", systemImage: "desktopcomputer") }
        }
    }

    private func pullRefresh() {
        guard !refreshing else { return }
        refreshing = true
        AccessibilityNotification.Announcement("Refreshing fleet").post()
        Task {
            await refresh()
            refreshing = false
            let failure = problem ?? (sandboxes ? sandboxProblem : nil)
            AccessibilityNotification.Announcement(failure ?? "Fleet updated").post()
        }
    }

    private func refresh(discover: Bool = true) async {
        generation += 1
        let current = generation
        do {
            let snapshot = try await hub.read("/fleet", as: Fleet.self)
            try Task.checkCancellation()
            guard current == generation else { return }
            capacities = snapshot.machines.reduce(into: [:]) { $0[$1.id] = $1.memory }
            loaded = .now
            fleet = snapshot
            problem = nil
            if showRequests {
                showRequests = false
                if !snapshot.requests.isEmpty {
                    sandboxes = false
                    selection = .requests
                }
            }
            if selection == .requests && snapshot.requests.isEmpty { selection = nil }
            if selection == .alerts && snapshot.alerts.isEmpty { selection = nil }
            if discover || features == nil {
                let discovery = Hub(origin: hub.origin, token: "")
                if let version = try? await discovery.read("", as: MobileVersion.self), !Task.isCancelled, current == generation {
                    features = version.features ?? []
                    if !supportsLive { frozen = nil }
                    if features?.contains("sandboxes") != true {
                        sandboxReport = nil
                        sandboxProblem = nil
                        sandboxes = false
                        chosenSandbox = nil
                    }
                }
            }
            guard features?.contains("sandboxes") == true, current == generation, !Task.isCancelled else { return }
            do {
                let report = try await hub.read("/sandboxes", as: SandboxReport.self)
                guard current == generation, !Task.isCancelled else { return }
                sandboxReport = report
                sandboxProblem = nil
            } catch {
                guard current == generation, !Task.isCancelled else { return }
                if error as? HubError == .expired { throw error }
                if error as? HubError == .version {
                    sandboxReport = nil
                    sandboxProblem = nil
                    sandboxes = false
                } else {
                    sandboxProblem = error.localizedDescription
                }
            }
        } catch {
            guard current == generation else { return }
            if Task.isCancelled || error is CancellationError {
                if fleet == nil { problem = "Loading stopped." }
                return
            }
            if (error as? HubError) == .expired {
                expire()
            }
            showRequests = false
            problem = error.localizedDescription
        }
    }

    private func expire() {
        generation += 1
        if (try? HubKeychain.load().first) == hub { SavedLimits.clear() }
        fleet = nil
        sandboxReport = nil
        sandboxProblem = nil
        frozen = nil
        selection = nil
        problem = HubError.expired.rawValue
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
    let hub: Hub
    let machine: Fleet.Machine
    let readings: [MachineSample]?
    let connecting, offline, showRepos: Bool
    let refresh: () async -> Void
    @State private var historyRefresh = 0
    @Environment(\.horizontalSizeClass) private var width
    @State private var compact = false

    var body: some View {
        ListWithoutLines {
            HStack(spacing: 14) {
                MachinePicture(hub: hub, machine: machine).frame(width: 60, height: 54)
                VStack(alignment: .leading, spacing: 4) {
                    if width == .compact { Text(machine.name).font(.title2.bold()).onScrollVisibilityChange { compact = !$0 } }
                    Text([machine.processor, machine.memory.flatMap { Int64(exactly: $0)?.formatted(.byteCount(style: .memory)) }].compactMap { $0 }.joined(separator: " · "))
                        .foregroundStyle(.secondary).font(.subheadline)
                    Group {
                        if offline { Text("Hub unavailable").foregroundStyle(Color.warning) }
                        else if machine.online {
                            if let since = instant(machine.bootedAt) {
                                Text("Online · Up " + uptime(since)).foregroundStyle(Color.group("green"))
                            } else { Text("Online").foregroundStyle(Color.group("green")) }
                        }
                    }.font(.footnote)
                }
            }.frame(maxWidth: .infinity, alignment: .leading).listRowBackground(Color.clear).listRowSeparator(.hidden)

            Performance(hub: hub, machine: machine, live: readings, connecting: connecting, refresh: historyRefresh).id(machine.id + (readings == nil ? "/history" : "/live"))
                .listRowBackground(Color.pond(0xffffff, 0x1d211e))
            if !machine.disks.isEmpty {
                Section("Storage") {
                    ForEach(machine.disks.indices, id: \.self) { index in
                        let disk = machine.disks[index]
                        meter(disk.name, share: disk.share, detail: "\(bytes(disk.freeBytes)) free of \(bytes(disk.totalBytes))")
                    }
                }
            }
            if showRepos, UUID(uuidString: machine.id) != nil {
                NavigationLink {
                    RepoList(hub: hub, path: "/machines/\(machine.id)/repos")
                } label: {
                    HStack {
                        Text("Repos")
                        Spacer()
                        Image(systemName: "chevron.right").font(.caption.bold())
                            .foregroundStyle(Color.secondary.opacity(0.6)).accessibilityHidden(true)
                    }.frame(minHeight: 44)
                }.navigationLinkIndicatorVisibility(.hidden)
            }
            DisclosureGroup("More") {
                LabeledContent("Hostname", value: machine.hostname)
                LabeledContent("System", value: machine.os)
                if let processor = machine.processor { LabeledContent("Processor", value: processor) }
                LabeledContent("Agent", value: machine.agent)
            }.disclosureGroupStyle(DetailDisclosure(indent: 0))
        }
        .navigationBarTitleDisplayMode(.inline)
        .contentMargins(.top, 0, for: .scrollContent)
        .scrollContentBackground(.hidden).background(Color.shore)
        .listSectionSpacing(14)
        .frame(maxWidth: 800).frame(maxWidth: .infinity).background(Color.shore)
        .navigationTitle(width == .regular || compact ? machine.name : "")
        .refreshable {
            historyRefresh += 1
            await refresh()
        }
    }

    private func uptime(_ booted: Date) -> String {
        let minutes = max(0, Int(-booted.timeIntervalSinceNow / 60))
        let (count, unit) = minutes >= 1440 ? (minutes / 1440, "day") : minutes >= 60 ? (minutes / 60, "hour") : (minutes, "minute")
        return "\(count) " + unit + (count == 1 ? "" : "s")
    }

    private func bytes(_ value: Double) -> String {
        ByteCountFormatter.string(fromByteCount: Int64(clamping: UInt64(exactly: value) ?? 0), countStyle: .decimal)
    }

    private func meter(_ name: String, share: Double, detail: String? = nil) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            LabeledContent(name, value: share.formatted(.percent.precision(.fractionLength(0))))
            ProgressView(value: max(0, min(1, share)))
                .tint(share >= 0.9 ? .orange : Color.group("green"))
                .accessibilityHidden(true)
            if let detail { Text(detail).font(.footnote).foregroundStyle(.secondary) }
        }
        .padding(.vertical, 4)
        .accessibilityElement(children: .combine)
    }
}
