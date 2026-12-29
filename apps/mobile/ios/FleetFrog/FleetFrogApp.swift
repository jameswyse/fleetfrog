import AuthenticationServices
import SwiftUI

@main
struct FleetFrogApp: App {
    @State private var hubs: [Hub]?

    var body: some Scene {
        WindowGroup {
            if let loaded = Binding($hubs) {
                HubScreen(hubs: loaded)
            } else {
                StorageScreen(hubs: $hubs)
            }
        }
    }
}

private struct StorageScreen: View {
    @Binding var hubs: [Hub]?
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
        do { hubs = try HubKeychain.load() }
        catch { failed = true }
    }
}

struct HubScreen: View {
    @Environment(\.webAuthenticationSession) private var browser
    @Binding var hubs: [Hub]
    @State private var unreachable: Hub?
    @State private var adding = false
    @State private var busy = false
    @State private var problem: String?
    @State private var address = ""

    var body: some View {
        Group {
            if let hub = hubs.first, !adding {
                FleetScreen(hub: hub, reconnect: {
                    address = hub.origin
                    connect()
                }) {
                    Menu("Hubs", systemImage: "person.crop.circle") {
                        ForEach(hubs) { choice in
                            Button(choice.origin, systemImage: choice == hub ? "checkmark" : "network") {
                                save([choice] + hubs.filter { $0 != choice })
                            }
                        }
                        Button("Add hub", systemImage: "plus") {
                            address = ""
                            adding = true
                        }
                        Button("Sign out", systemImage: "rectangle.portrait.and.arrow.right", role: .destructive) {
                            Task { await signOut(hub) }
                        }
                    }
                    .disabled(busy)
                }
                .id(hub)
            } else {
                NavigationStack {
                    Form {
                        Section {
                            TextField("Hub address", text: $address, prompt: Text("https://hub.example"))
                                .textInputAutocapitalization(.never)
                                .autocorrectionDisabled()
                                .keyboardType(.URL)
                                .textContentType(.URL)
                                .onSubmit { connect() }
                        } header: {
                            Text("Hub address")
                        } footer: {
                            Text("Use the address you open in your browser.")
                        }
                        Button { connect() } label: {
                            HStack {
                                Text("Sign in")
                                Spacer()
                                if busy { ProgressView() }
                            }
                        }
                        #if DEBUG && targetEnvironment(simulator)
                        Button("Connect to local demo") {
                            address = "http://127.0.0.1:57420"
                            connect()
                        }
                        #endif
                    }
                    .disabled(busy)
                    .navigationTitle("Connect to a hub")
                    .toolbar {
                        if adding {
                            Button("Cancel") { adding = false }.disabled(busy)
                        }
                    }
                }
            }
        }
        .alert("Couldn't sign out", isPresented: Binding(get: { unreachable != nil }, set: { if !$0 { unreachable = nil } }), presenting: unreachable) { hub in
            Button("Remove from this device", role: .destructive) { save(hubs.filter { $0 != hub }) }
            Button("Cancel", role: .cancel) {}
        } message: { hub in
            Text("The session on \(hub.origin) will stay active until it expires.")
        }
        .alert("FleetFrog", isPresented: Binding(get: { problem != nil }, set: { if !$0 { problem = nil } })) {
            Button("Close", role: .cancel) {}
        } message: { Text(problem ?? "") }
    }

    private func save(_ updated: [Hub]) {
        do {
            try HubKeychain.save(updated)
            hubs = updated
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
                let previous = hubs.first { $0.id == hub.id }
                save([hub] + hubs.filter { $0.id != hub.id })
                if let previous, hubs.first == hub { _ = try? await previous.request("/logout", body: [:]) }
            } catch ASWebAuthenticationSessionError.canceledLogin {
            } catch { problem = error.localizedDescription }
        }
    }

    private func signOut(_ hub: Hub) async {
        busy = true
        defer { busy = false }
        do {
            _ = try await hub.request("/logout", body: [:])
            save(hubs.filter { $0 != hub })
        } catch {
            unreachable = hub
        }
    }
}
