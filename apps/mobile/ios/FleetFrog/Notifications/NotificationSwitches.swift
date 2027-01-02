import SwiftUI

struct NotificationSwitches: View {
    let hub: Hub
    let reconnect: () async throws -> Hub?
    @State private var push = PushNotifications.shared
    @State private var changing: (topic: NotificationTopic, on: Bool)?
    @State private var needsConsent: NotificationTopic?
    @State private var turnedOffInSettings = false
    @State private var problem: String?
    @Environment(\.openURL) private var openURL

    var body: some View {
        Section("Notifications") {
            toggle("Approvals", .approvals)
            toggle("Limit resets", .resets)
        }
        .disabled(changing != nil)
        .alert("Allow notifications in the browser",
               isPresented: Binding(get: { needsConsent != nil }, set: { if !$0 { needsConsent = nil } }),
               presenting: needsConsent) { topic in
            Button("Connect again") {
                Task {
                    do {
                        if let connected = try await reconnect() { await change(topic, on: true, for: connected) }
                    } catch { problem = error.localizedDescription }
                }
            }
            Button("Cancel", role: .cancel) {}
        } message: { _ in
            Text("Connect this device again and select the notifications checkbox.")
        }
        .alert("Notifications are off for FleetFrog", isPresented: $turnedOffInSettings) {
            Button("Open Settings") {
                if let settings = URL(string: UIApplication.openNotificationSettingsURLString) { openURL(settings) }
            }
            Button("Cancel", role: .cancel) {}
        }
        .alert("Couldn't change notifications",
               isPresented: Binding(get: { problem != nil }, set: { if !$0 { problem = nil } })) {
            Button("OK", role: .cancel) {}
        } message: { Text(problem ?? "") }
    }

    private func toggle(_ name: String, _ topic: NotificationTopic) -> some View {
        Toggle(name, isOn: Binding {
            changing?.topic == topic ? changing?.on == true : push.choices[hub.origin]?[topic] == true
        } set: { on in
            Task { await change(topic, on: on, for: hub) }
        })
    }

    private func change(_ topic: NotificationTopic, on: Bool, for hub: Hub) async {
        changing = (topic, on)
        defer { changing = nil }
        switch await push.set(topic, on: on, for: hub) {
        case .saved, .declined: break
        case .needsConsent: needsConsent = topic
        case .turnedOffInSettings: turnedOffInSettings = true
        case .failed(let message): problem = message
        }
    }
}
