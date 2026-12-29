import AuthenticationServices
import SwiftUI

struct FleetScreen<HubMenu: View>: View {
    let hub: Hub
    @Binding var landing: CGRect
    let movingPond: Bool
    @State private var searching = false
    @FocusState private var typing: Bool
    @FocusState private var browsing: Bool
    let reconnect: () -> Void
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
    @ViewBuilder var hubMenu: () -> HubMenu
    @Environment(\.webAuthenticationSession) private var browser
    @Environment(\.scenePhase) private var phase
    @Environment(\.horizontalSizeClass) private var width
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
                } detail: { destination(selection) }
                    .navigationSplitViewStyle(.balanced)
                    .focusable()
                    .focused($browsing)
                    .focusEffectDisabled()
                    .onAppear { browsing = true }
                    .onKeyPress(keys: [.upArrow, .downArrow]) { press in
                        guard !typing, let id = nextMachine(down: press.key == .downArrow) else { return .ignored }
                        selection = .machine(id)
                        return .handled
                    }
            } else {
                NavigationStack {
                    sidebar.navigationDestination(item: $selection) { destination($0) }
                }
            }
        }
        .task(id: phase) {
            while phase == .active && !Task.isCancelled {
                await refresh()
                try? await Task.sleep(for: .seconds(45))
            }
        }
    }

    private var sidebar: some View {
        List {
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
                summary(fleet)
                sections(fleet)
            } else if problem == nil {
                Pond().frame(maxWidth: 300).listRowBackground(Color.clear)
            }
        }
        .listStyle(.insetGrouped)
        .listSectionSpacing(12)
        .navigationLinkIndicatorVisibility(width == .regular ? .hidden : .automatic)
        .contentMargins(.top, 0, for: .scrollContent)
        .scrollContentBackground(.hidden)
        .background(LinearGradient(stops: [.init(color: .water, location: 0), .init(color: .shore, location: 0.42)],
                                   startPoint: .top, endPoint: .bottom).ignoresSafeArea())
        .onScrollGeometryChange(for: Bool.self) { geo in
            geo.contentOffset.y + geo.contentInsets.top > 85
        } action: { _, value in compact = value }
        .navigationTitle(compact ? "" : "Fleet")
        .toolbarTitleDisplayMode(width == .regular ? .inline : .inlineLarge)
        .toolbar(removing: .sidebarToggle)
        .safeAreaInset(edge: .top) {
            if searching {
                TextField("Find a machine", text: $search)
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
                        .opacity(movingPond ? 0 : 1)
                        .frame(width: box.width, height: box.height)
                        .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { if movingPond { landing = $0 } }
                        .mask(LinearGradient(stops: [.init(color: .black, location: 0.80), .init(color: width == .regular ? .clear : .black, location: 0.99)], startPoint: .leading, endPoint: .trailing))
                        .position(x: proxy.size.width - box.width / 2, y: box.midY)
                }
            }.allowsHitTesting(false).clipped()
        }
        .accessibilityAction(named: "Refresh", pullRefresh)
        .toolbar {
            ToolbarItem(placement: .principal) {
                if compact, let fleet {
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
                hubMenu()
            }
        }
    }

    @ViewBuilder
    private func destination(_ selection: Destination?) -> some View {
        if let fleet {
            switch selection {
            case .machine(let id):
                if let machine = fleet.machines.first(where: { $0.id == id }) {
                    if width == .compact && !reduce {
                        MachineScreen(hub: hub, machine: machine, offline: problem != nil).navigationTransition(.zoom(sourceID: id, in: zoom))
                    } else {
                        MachineScreen(hub: hub, machine: machine, offline: problem != nil)
                    }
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
                        Button { self.selection = .machine(id) } label: { summary }.tint(.primary)
                    } else {
                        summary
                    }
                }.navigationTitle("Alerts")
            case nil:
                if let first = splitItem(fleet.machines, selection: nil, wide: width == .regular) {
                    MachineScreen(hub: hub, machine: first, offline: problem != nil)
                } else {
                    ContentUnavailableView("Select a machine", systemImage: "desktopcomputer")
                }
            }
        }
    }

    private func machineRows(_ machines: [Fleet.Machine]) -> some View {
        ForEach(machines) { machine in
            let selected = width == .regular && (selection == .machine(machine.id) || (selection == nil && fleet?.machines.first?.id == machine.id))
            Button { selection = .machine(machine.id) } label: {
                FleetRow(machine: machine, zoom: zoom, hidden: width == .compact && !reduce && selection == .machine(machine.id), wide: width == .regular).foregroundStyle(Color.ink)
            }
            .contentShape(Rectangle())
            .hoverEffect(.highlight)
            .id(machine.id)
            .accessibilityAddTraits(selected ? .isSelected : [])
            .listRowBackground(SelectionBackground(selected: selected))
            .contextMenu {
                ShareLink(item: machine.hostname) { Label("Share hostname", systemImage: "square.and.arrow.up") }
                Button("Copy hostname", systemImage: "doc.on.doc") { UIPasteboard.general.string = machine.hostname }
            }
        }
    }

    @ViewBuilder
    private func summary(_ fleet: Fleet) -> some View {
        if search.isEmpty {
            FleetOverview(fleet: fleet, unavailable: problem != nil)
                .listRowInsets(EdgeInsets())
                .listRowBackground(Color.clear)
                .listRowSeparator(.hidden)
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
        guard let fleet else { return nil }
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
            AccessibilityNotification.Announcement(problem ?? "Fleet updated").post()
        }
    }

    private func refresh() async {
        generation += 1
        let current = generation
        do {
            let snapshot = try await hub.read("/fleet", as: Fleet.self)
            guard !Task.isCancelled, current == generation else { return }
            loaded = .now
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
    let hub: Hub
    let machine: Fleet.Machine
    let offline: Bool
    @State private var showingRepos = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.horizontalSizeClass) private var width
    @State private var compact = false

    var body: some View {
        List {
            VStack(spacing: 5) {
                MachinePicture(machine: machine).frame(width: width == .regular ? 108 : 154, height: width == .regular ? 86 : 123)
                if width == .compact { Text(machine.name).font(.title.bold()).onScrollVisibilityChange { compact = !$0 } }
                Text([machine.processor, machine.os].compactMap { $0 }.joined(separator: " · "))
                    .foregroundStyle(.secondary).font(.subheadline)
                HStack(spacing: 8) {
                    if offline { Text("Hub unavailable").foregroundStyle(Color.warning) }
                    else if machine.online {
                        if let since = instant(machine.bootedAt) {
                            Text("Online · Up " + uptime(since)).foregroundStyle(Color.group("green"))
                        } else { Text("Online").foregroundStyle(Color.group("green")) }
                        if let n = machine.runningAgents, n > 0 {
                            Text(n == 1 ? "1 agent running" : "\(n) agents running")
                        }
                    }
                }.font(.footnote)
            }.frame(maxWidth: .infinity).listRowBackground(Color.clear).listRowSeparator(.hidden)

            if let problems = machine.repositories?.count ?? machine.repoProblems, problems > 0 {
                Section {
                    let title = problems == 1 ? "1 repo needs attention" : "\(problems) repos need attention"
                    if let repositories = machine.repositories, !repositories.isEmpty {
                        Button {
                            withAnimation(reduceMotion ? nil : .snappy(duration: 0.2)) { showingRepos.toggle() }
                        } label: {
                            HStack {
                                Label(title, systemImage: "exclamationmark.triangle.fill")
                                Spacer()
                                Image(systemName: showingRepos ? "chevron.down" : "chevron.forward").font(.footnote.bold())
                            }.foregroundStyle(Color.warning)
                        }
                        .accessibilityValue(showingRepos ? "Expanded" : "Collapsed")
                        .listRowBackground(Color.pond(0xfdf1dc, 0x33280f))
                        if showingRepos {
                            ForEach(repositories.indices, id: \.self) { index in
                                VStack(alignment: .leading, spacing: 4) {
                                    Text(repositories[index].label).font(.headline)
                                    Text(repositories[index].reason).font(.subheadline)
                                }.textSelection(.enabled)
                            }
                        }
                    } else {
                        Label(title, systemImage: "exclamationmark.triangle.fill").foregroundStyle(Color.warning)
                    }
                }
            }
            if !machine.online || machine.outdated {
                Section {
                    if !machine.online { Label("Offline", systemImage: "wifi.slash") }
                    if machine.outdated { Label("Agent update available", systemImage: "arrow.down.circle") }
                }
            }
            Performance(hub: hub, machine: machine).id(machine.id)
                .listRowBackground(Color.pond(0xffffff, 0x1d211e))
            if let time = instant(machine.sampledAt), time.timeIntervalSinceNow < -180 {
                Text("Updated \(time, style: .relative) ago").font(.footnote).foregroundStyle(.secondary)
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
        .navigationBarTitleDisplayMode(.inline)
        .contentMargins(.top, 0, for: .scrollContent)
        .scrollContentBackground(.hidden).background(Color.shore)
        .listSectionSpacing(14)
        .frame(maxWidth: 800).frame(maxWidth: .infinity).background(Color.shore)
        .navigationTitle(width == .regular || compact ? machine.name : "")
        .toolbar { ShareLink(item: machine.hostname) }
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
                .tint(share >= 0.9 ? .orange : .accentColor)
                .accessibilityHidden(true)
            if let detail { Text(detail).font(.footnote).foregroundStyle(.secondary) }
        }
        .padding(.vertical, 4)
        .accessibilityElement(children: .combine)
    }
}
