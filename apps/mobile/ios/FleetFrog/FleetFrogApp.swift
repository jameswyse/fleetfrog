import AuthenticationServices
import SwiftUI

@main
struct FleetFrogApp: App {
    @UIApplicationDelegateAdaptor private var notifications: NotificationDelegate
    @State private var hubs: SavedHubs<Hub>?

    init() { LibraryCache.emptyTemporaryFolder() }

    var body: some Scene {
        WindowGroup {
            HubWindow(hubs: $hubs).tint(Color.linkBlue)
        }
    }
}

private struct HubWindow: View {
    @Binding var hubs: SavedHubs<Hub>?
    @State private var widgetRefresh = 0

    var body: some View {
        Group {
            if let hubs {
                HubScreen(store: hubs, widgetRefresh: widgetRefresh)
            } else {
                StorageScreen(hubs: $hubs)
            }
        }
        .onOpenURL { link in
            if link == SavedLimits.link { widgetRefresh += 1 }
        }
    }
}

private struct StorageScreen: View {
    @Binding var hubs: SavedHubs<Hub>?
    @State private var failed = false

    var body: some View {
        Group {
            if failed {
                ContentUnavailableView {
                    Label("Can't open saved hubs", systemImage: "lock")
                } description: {
                    Text(HubError.storage.rawValue)
                } actions: {
                    Button("Try again", action: load)
                }
            } else {
                ProgressView().onAppear(perform: load)
            }
        }
    }

    private func load() {
        do { hubs = SavedHubs(try HubKeychain.load(), persist: HubKeychain.save) } catch { failed = true }
    }
}

struct HubScreen: View {
    @Environment(\.webAuthenticationSession) private var browser
    let store: SavedHubs<Hub>
    private var hubs: [Hub] { store.items }
    let widgetRefresh: Int
    @State private var unreachable: Hub?
    @State private var adding = false
    @State private var landing = CGRect.zero
    @Environment(\.accessibilityReduceMotion) private var reduce
    @State private var initial: (hub: Hub, fleet: Fleet)?
    @State private var busy = false
    @State private var problem: String?
    @State private var address = ""
    @State private var leaving = false
    @State private var revealing = false
    @State private var tab = UserDefaults.standard.string(forKey: "lastTab") ?? "Fleet"
    @State private var accountOpen = false
    @State private var libraryHubs = UserDefaults.standard.stringArray(forKey: "libraryHubs") ?? []
    @Environment(\.scenePhase) private var phase
    @State private var lastWidgetRequest = 0
    @State private var push = PushNotifications.shared
    @State private var notifyingHubs: Set<String> = []
    @State private var showRequests = false
    @State private var limitsOpened = 0

    var body: some View {
        ZStack {
            PondBackdrop()
            if let hub = hubs.first, !adding {
                let reconnect = {
                    address = hub.origin
                    connect()
                }
                OfflineScope(hub: hub, reconnect: reconnect) { tabs(hub, reconnect: reconnect) }
                .task(id: phase) { if phase == .active { await findLibrary(hub) } }
                .environment(\.accountOpen, $accountOpen)
                .onChange(of: tab) { _, value in
                    UserDefaults.standard.set(value, forKey: "lastTab")
                }
                .background(Color.shore.ignoresSafeArea())
                .id(hub)
                .opacity(revealing ? 0 : 1)
                .transition(.identity)
                .onAppear { initial = nil }
                .onChange(of: widgetRefresh, initial: true) { _, value in
                    if value != lastWidgetRequest {
                        lastWidgetRequest = value
                        showLimits()
                    }
                }
            } else {
                NavigationStack {
                    ConnectScreen(address: $address, leaving: leaving, busy: busy, landing: $landing, connect: connect)
                    .disabled(busy)
                    .toolbar {
                        if adding {
                            Button("Cancel") { adding = false }.disabled(busy)
                        }
                    }
                }.transition(.identity)
            }
            if leaving {
                GeometryReader { frame in
                    let origin = frame.frame(in: .global).origin
                    Pond()
                        .frame(width: landing.width, height: landing.height)
                        .position(x: landing.midX - origin.x, y: landing.midY - origin.y)
                        .animation(.easeInOut(duration: 0.32), value: landing)
                }.allowsHitTesting(false).transition(.identity)
            }
        }
        .sheet(isPresented: Binding(get: { accountOpen && hubs.first != nil && !adding }, set: { accountOpen = $0 })) {
            if let hub = hubs.first { account(hub) }
        }
        .task(id: phase) {
            guard phase == .active else { return }
            await push.refresh(hubs)
            await UnfinishedSignOuts.finish()
        }
        .onChange(of: push.opened, initial: true) { openNotification() }
        .onChange(of: phase) { openNotification() }
        .onChange(of: hubs.first) { LibraryCache.clear() }
        .onChange(of: hubs, initial: true) { _, hubs in
            Task { await OfflineStore.shared.keepOnly(hubs.map(\.origin)) }
        }
        .alert(
            "Couldn't sign out",
            isPresented: Binding(get: { unreachable != nil }, set: { if !$0 { unreachable = nil } }),
            presenting: unreachable
        ) { hub in
            Button("Remove from this device", role: .destructive) {
                save {
                    try UnfinishedSignOuts.remember(hub)
                    try store.remove(hub)
                    push.forget(hub.origin)
                }
            }
            Button("Cancel", role: .cancel) {}
        } message: { hub in
            Text("If you remove \(hub.origin) from this device, the app finishes signing out when it can next reach the hub.")
        }
        .alert("FleetFrog", isPresented: Binding(get: { problem != nil }, set: { if !$0 { problem = nil } })) {
            Button("Close", role: .cancel) {}
        } message: {
            Text(problem ?? "")
        }
    }

    private func account(_ hub: Hub) -> some View {
        NavigationStack {
            ListWithoutLines {
                Section("Hubs") {
                    ForEach(hubs) { choice in
                        Button {
                            accountOpen = false
                            save { try store.select(choice) }
                        } label: {
                            HStack {
                                Text(choice.origin).foregroundStyle(Color.ink)
                                Spacer()
                                if choice == hub { Image(systemName: "checkmark") }
                            }
                        }
                        .accessibilityAddTraits(choice == hub ? .isSelected : [])
                    }
                    Button("Add hub", systemImage: "plus") {
                        accountOpen = false
                        address = ""
                        adding = true
                    }
                }
                if notifyingHubs.contains(hub.origin) {
                    NotificationSwitches(hub: hub) {
                        address = hub.origin
                        return try await signIn()
                    }
                }
                Button("Sign out", systemImage: "rectangle.portrait.and.arrow.right", role: .destructive) {
                    accountOpen = false
                    Task { await signOut(hub) }
                }
            }
            .disabled(busy)
            .navigationTitle("Account")
            .toolbar { Button("Done") { accountOpen = false } }
        }
        .presentationDetents(notifyingHubs.contains(hub.origin) ? [.large] : [.medium, .large])
    }

    private func tabs(_ hub: Hub, reconnect: @escaping () -> Void) -> some View {
        AppTabs(hasLibrary: libraryHubs.contains(hub.origin), selection: $tab) {
            FleetScreen(hub: hub, landing: $landing, movingPond: leaving, reconnect: reconnect, showRequests: $showRequests, fleet: initial?.hub == hub ? initial?.fleet : nil)
        } work: { work in
            if work == .usage {
                UsageScreen(hub: hub, reconnect: reconnect).id(widgetRefresh + limitsOpened)
            } else {
                WorkScreen(hub: hub, work: work, reconnect: reconnect)
            }
        } library: {
            LibraryScreen(hub: hub, reconnect: reconnect)
        }
    }

    private func findLibrary(_ hub: Hub) async {
        let discovery = Hub(origin: hub.origin, token: "")
        guard let version = try? await discovery.read("", as: MobileVersion.self) else { return }
        let others = libraryHubs.filter { origin in origin != hub.origin && hubs.contains { $0.origin == origin } }
        libraryHubs = others + (version.features?.contains("library") == true ? [hub.origin] : [])
        UserDefaults.standard.set(libraryHubs, forKey: "libraryHubs")
        if version.features?.contains("notifications") == true { notifyingHubs.insert(hub.origin) }
        else { notifyingHubs.remove(hub.origin) }
    }

    private func showLimits() {
        accountOpen = false
        UserDefaults.standard.set(UsageView.limits.rawValue, forKey: UsageView.key)
        tab = Work.usage.rawValue
    }

    private func openNotification() {
        guard phase == .active, let opened = push.opened else { return }
        push.opened = nil
        guard !busy, let hub = hubs.first(where: { $0.origin == push.origin(for: opened) }) else { return }
        if hubs.first != hub { save { try store.select(hub) } }
        guard hubs.first == hub else { return }
        adding = false
        switch opened.topic {
        case .approvals:
            accountOpen = false
            tab = "Fleet"
            showRequests = true
        case .resets:
            limitsOpened += 1
            showLimits()
        }
    }

    private func save(_ change: () throws -> Void) {
        let previous = hubs.first
        do {
            try change()
            if previous != hubs.first { SavedLimits.clear() }
            adding = false
        } catch { problem = HubError.storage.rawValue }
    }

    private func connect() {
        Task {
            do { try await signIn() } catch { problem = error.localizedDescription }
        }
    }

    @discardableResult
    private func signIn() async throws -> Hub? {
        guard !busy else { return nil }
        busy = true
        defer { busy = false }
        let hub: Hub
        do {
            let login = try SignIn(address: address)
            let url = try await login.start()
            let callback = try await browser.authenticate(using: url, callbackURLScheme: "dev.fleetfrog.app")
            hub = try await login.complete(callback)
        } catch ASWebAuthenticationSessionError.canceledLogin {
            return nil
        }
        try? await OfflineStore.shared.signInReplaced(hub.origin)
        let previous = hubs.first { $0.id == hub.id }
        let preview = adding || hubs.isEmpty
        do {
            try await store.connect(hub, revoke: {
                _ = try? await hub.request("/logout", body: [:])
            }) {
                SavedLimits.clear()
                if preview { adding = true }
                if let previous { await OfflineStore.shared.retire(previous.signIn) }
                try? await hub.identify()
                if let previous {
                    if await push.moved(to: hub) { await UnfinishedSignOuts.end(previous) }
                    else { try? UnfinishedSignOuts.remember(previous) }
                }
                if preview, let first = try? await hub.read("/fleet", as: Fleet.self) {
                    initial = (hub, first)
                }
            }
        } catch {
            throw HubError.storage
        }
        if tab == "Fleet" && !reduce && !landing.isEmpty && initial?.hub == hub && hubs.first == hub {
            withAnimation(.easeOut(duration: 0.12)) { leaving = true }
            try? await Task.sleep(for: .milliseconds(125))
        }
        revealing = leaving
        adding = false
        if leaving {
            try? await Task.sleep(for: .milliseconds(225))
            withAnimation(.easeOut(duration: 0.22)) { revealing = false }
            try? await Task.sleep(for: .milliseconds(240))
        }
        leaving = false
        if hubs.first != hub { initial = nil }
        return hub
    }

    private func signOut(_ hub: Hub) async {
        busy = true
        defer { busy = false }
        if await UnfinishedSignOuts.ended(hub) {
            save {
                try store.remove(hub)
                push.forget(hub.origin)
            }
        } else {
            unreachable = hub
        }
    }
}
