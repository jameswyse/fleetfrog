import AuthenticationServices
import SwiftUI

@main
struct FleetFrogApp: App {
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
            if link == WeeklySnapshot.link { widgetRefresh += 1 }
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
                .sheet(isPresented: $accountOpen) {
                    account(hub)
                }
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
                        accountOpen = false
                        lastWidgetRequest = value
                        UserDefaults.standard.set(UsageView.limits.rawValue, forKey: UsageView.key)
                        tab = Work.usage.rawValue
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
        .onChange(of: hubs.first) { LibraryCache.clear() }
        .onChange(of: hubs, initial: true) { _, hubs in
            Task { await OfflineStore.shared.keepOnly(hubs.map(\.origin)) }
        }
        .alert(
            "Couldn't sign out",
            isPresented: Binding(get: { unreachable != nil }, set: { if !$0 { unreachable = nil } }),
            presenting: unreachable
        ) { hub in
            Button("Remove from this device", role: .destructive) { save { try store.remove(hub) } }
            Button("Cancel", role: .cancel) {}
        } message: { hub in
            Text("The session on \(hub.origin) will stay active until it expires.")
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
                Button("Sign out", systemImage: "rectangle.portrait.and.arrow.right", role: .destructive) {
                    accountOpen = false
                    Task { await signOut(hub) }
                }
            }
            .disabled(busy)
            .navigationTitle("Account")
            .toolbar { Button("Done") { accountOpen = false } }
        }
        .presentationDetents([.medium, .large])
    }

    private func tabs(_ hub: Hub, reconnect: @escaping () -> Void) -> some View {
        AppTabs(hasLibrary: libraryHubs.contains(hub.origin), selection: $tab) {
            FleetScreen(hub: hub, landing: $landing, movingPond: leaving, reconnect: reconnect, fleet: initial?.hub == hub ? initial?.fleet : nil)
        } work: { work in
            if work == .usage {
                UsageScreen(hub: hub, reconnect: reconnect).id(widgetRefresh)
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
    }

    private func save(_ change: () throws -> Void) {
        let previous = hubs.first
        do {
            try change()
            if previous != hubs.first { WeeklySnapshot.save([]) }
            adding = false
        } catch { problem = HubError.storage.rawValue }
    }

    private func connect() {
        guard !busy else { return }
        busy = true
        Task {
            defer { busy = false }
            do {
                let login = try SignIn(address: address)
                let url = try await login.start()
                let callback = try await browser.authenticate(using: url, callbackURLScheme: "dev.fleetfrog.app")
                let hub = try await login.complete(callback)
                try? await OfflineStore.shared.signInReplaced(hub.origin)
                let previous = hubs.first { $0.id == hub.id }
                let preview = adding || hubs.isEmpty
                do {
                    try await store.connect(hub, revoke: {
                        _ = try? await hub.request("/logout", body: [:])
                    }) {
                        WeeklySnapshot.save([])
                        if preview { adding = true }
                        if let previous { await OfflineStore.shared.retire(previous.signIn) }
                        try? await hub.identify()
                        if let previous { _ = try? await previous.request("/logout", body: [:]) }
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
            } catch ASWebAuthenticationSessionError.canceledLogin {
            } catch { problem = error.localizedDescription }
        }
    }

    private func signOut(_ hub: Hub) async {
        busy = true
        defer { busy = false }
        do {
            _ = try await hub.request("/logout", body: [:])
            save { try store.remove(hub) }
        } catch {
            unreachable = hub
        }
    }
}
