import AppKit
import ServiceManagement
import SwiftUI

@available(macOS 14, *)
struct PermissionToggle: View {
    let model: SettingsModel
    let shown: Shown
    let tier: Tier
    var needs: Tier?

    private var isPaused: Bool {
        guard let needs, shown.permissions[tier.rawValue]?.on == true else { return false }
        return shown.permissions[needs.rawValue]?.on != true
    }

    var body: some View {
        if let permission = shown.permissions[tier.rawValue] {
            Toggle(isOn: Binding(get: { permission.on }, set: { model.choose(.permission(tier, $0)) })) {
                Text(permission.name)
                Text(permission.explanation)
                if isPaused, let needs, let feature = shown.permissions[needs.rawValue] {
                    Text("Paused until you turn on \(feature.name).")
                }
            }
            .disabled(shown.unreadablePermissions != nil || needs.map { shown.permissions[$0.rawValue]?.on != true && !permission.on } == true)
        }
    }
}

@available(macOS 14, *)
struct Unreadable: View {
    let what: String
    let effect: String
    let path: String?

    var body: some View {
        if let path {
            LabeledContent {
                Button("Show in Finder") { NSWorkspace.shared.activateFileViewerSelecting([URL(fileURLWithPath: path)]) }
            } label: {
                Label(what, systemImage: "exclamationmark.triangle")
                Text(effect)
                Text(path).textSelection(.enabled)
            }
        }
    }
}

@available(macOS 14, *)
struct UnreadablePermissions: View {
    let shown: Shown

    var body: some View {
        Unreadable(
            what: "Couldn't read the saved permissions",
            effect: "Every permission is off until this file is fixed.",
            path: shown.unreadablePermissions
        )
    }
}

@available(macOS 14, *)
struct GeneralSection: View {
    @Bindable var model: SettingsModel
    let shown: Shown

    private var management: Shown.Permission? { shown.permissions[Tier.management.rawValue] }

    var body: some View {
        Section {
            LabeledContent {
                if shown.needsRegistration {
                    Button("Register and start") { model.choose(.registerAndStart) }
                } else if shown.live.connection == .notRunning {
                    Button("Start") { model.choose(.start) }
                } else if let address = shown.live.dashboard, let dashboard = URL(string: address) {
                    Button("Open dashboard") { NSWorkspace.shared.open(dashboard) }
                }
            } label: {
                HStack(spacing: 12) {
                    Image(nsImage: NSApp.applicationIconImage)
                        .resizable()
                        .frame(width: 48, height: 48)
                        .accessibilityHidden(true)
                    VStack(alignment: .leading, spacing: 2) {
                        HStack(spacing: 6) {
                            Circle()
                                .fill(shown.live.connection == .connected ? .green : .orange)
                                .frame(width: 9, height: 9)
                                .accessibilityHidden(true)
                            Text(shown.live.status).font(.headline)
                        }
                        if shown.needsRegistration && shown.live.connection == .notRunning {
                            Text(shown.launchAgent == nil
                                ? "Register this copy to start FleetFrog again."
                                : "Register this copy to replace the one registered now.")
                                .foregroundStyle(.secondary)
                        } else {
                            Text(shown.live.hub).foregroundStyle(.secondary)
                        }
                    }
                }
            }
            LabeledContent("Mac name", value: Host.current().localizedName ?? "")
            LabeledContent {
                Button("Quit FleetFrog") { model.quit() }
                    .disabled(model.saving)
                    .alert("Quit FleetFrog?", isPresented: $model.isAskingToQuit) {
                        Button("Cancel", role: .cancel) {}
                        Button("Quit FleetFrog", role: .destructive) { model.quit(cancelTransfer: true) }
                    } message: {
                        Text("Quitting will cancel the file transfer.")
                    }
            } label: {
                Text(shown.launchAgent.map { $0.startAtLogin && !$0.blocked } == true
                    ? "Quitting takes this Mac offline until you open FleetFrog again or next log in."
                    : "Quitting takes this Mac offline until you open FleetFrog again.")
                    .font(.callout)
                    .foregroundStyle(.secondary)
            }
        }
        if shown.unreadablePermissions != nil {
            Section { UnreadablePermissions(shown: shown) }
        }
        Section("Software") {
            Text("FleetFrog \(shown.version)")
            if let agent = shown.launchAgent {
                Toggle(isOn: Binding(get: { agent.startAtLogin }, set: { model.choose(.startAtLogin($0)) })) {
                    Text("Start at login")
                    if !agent.startAtLogin {
                        Text("After you next log in or restart, this Mac will appear offline until you open FleetFrog.")
                    }
                }
                if agent.blocked {
                    LabeledContent("FleetFrog is off in Login Items.") {
                        Button("Open Login Items") { SMAppService.openSystemSettingsLoginItems() }
                    }
                }
            }
            PermissionToggle(model: model, shown: shown, tier: .update)
        }
        Section {
            if let management {
                Toggle(isOn: Binding(get: { management.on }, set: { $0 ? model.isAskingAboutManagement = true : model.choose(.permission(.management, false)) })) {
                    Text(management.name)
                    Text(management.explanation)
                }
                .disabled(shown.unreadablePermissions != nil)
                .alert("Let hub admins change permissions?", isPresented: $model.isAskingAboutManagement) {
                    Button("Cancel", role: .cancel) {}
                    Button("Allow") { model.choose(.permission(.management, true)) }
                } message: {
                    Text(management.explanation)
                }
            }
        }
        Section {
            LabeledContent("Agent log") {
                Button("Show in Finder") { NSWorkspace.shared.activateFileViewerSelecting([URL(fileURLWithPath: shown.log)]) }
            }
        }
        Section {
            HStack {
                Button("Change hub…") { SettingsWindow.shared.show(.change) }
                    .disabled(shown.needsRegistration || shown.launchAgent == nil)
                Spacer()
                Button("Remove from this Mac…", role: .destructive) { SettingsWindow.shared.show(.remove) }
            }.disabled(model.saving)
        }
    }
}

@available(macOS 14, *)
struct ReposSection: View {
    let model: SettingsModel
    let shown: Shown

    var body: some View {
        Section {
            UnreadablePermissions(shown: shown)
            PermissionToggle(model: model, shown: shown, tier: .repositories)
        }
        Section {
            PermissionToggle(model: model, shown: shown, tier: .git, needs: .repositories)
            PermissionToggle(model: model, shown: shown, tier: .cleanup, needs: .repositories)
        }
        Section {
            PermissionToggle(model: model, shown: shown, tier: .t3Projects)
        }
        Section {
            PermissionToggle(model: model, shown: shown, tier: .skills)
        }
    }
}

@available(macOS 14, *)
struct FolderRow: View {
    let folder: String
    let remove: () -> Void

    var body: some View {
        LabeledContent {
            Button("Remove", action: remove).accessibilityLabel("Remove \(folder)")
        } label: {
            Label {
                VStack(alignment: .leading, spacing: 2) {
                    Text((folder as NSString).lastPathComponent)
                    Text((folder as NSString).abbreviatingWithTildeInPath)
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                        .textSelection(.enabled)
                }
            } icon: {
                Image(systemName: "folder.fill").foregroundStyle(.blue)
            }
        }
    }
}

@available(macOS 14, *)
struct AddFolder: View {
    let prompt: String
    let add: (String) -> Void

    var body: some View {
        Button("Add folder…", systemImage: "plus") {
            guard let window = NSApp.keyWindow else { return }
            let panel = NSOpenPanel()
            panel.canChooseFiles = false
            panel.canChooseDirectories = true
            panel.allowsMultipleSelection = true
            panel.prompt = prompt
            panel.beginSheetModal(for: window) { response in
                guard response == .OK else { return }
                for folder in panel.urls { add(folder.path(percentEncoded: false).withoutTrailingSlash) }
            }
        }
    }
}

@available(macOS 14, *)
struct SessionsSection: View {
    @Bindable var model: SettingsModel
    let shown: Shown

    var body: some View {
        Section {
            UnreadablePermissions(shown: shown)
            PermissionToggle(model: model, shown: shown, tier: .sessions)
                .disabled(model.saving || (shown.unreadableLeftOut != nil && shown.permissions["sessions"]?.on != true))
        }
        Section {
            Unreadable(
                what: "Couldn't read the folders to leave out",
                effect: "Coding agent sessions won't be sent until this file is fixed.",
                path: shown.unreadableLeftOut
            )
            ForEach(shown.leftOut, id: \.self) { folder in
                FolderRow(folder: folder) { model.askToShare(folder) }
            }
            HStack {
                Spacer()
                AddFolder(prompt: "Leave out") { model.choose(.leaveOut($0)) }
                    .disabled(shown.unreadableLeftOut != nil)
            }
            .alert("Share sessions from “\((model.folderToShare as NSString).lastPathComponent)”?", isPresented: $model.isAskingAboutFolder) {
                Button("Cancel", role: .cancel) {}
                Button("Share sessions") { model.choose(.shareAgain(model.folderToShare)) }
            } message: {
                Text("\((model.folderToShare as NSString).abbreviatingWithTildeInPath)\n\nPast and future sessions from this folder can be sent to the hub.")
            }
        } header: {
            Text("Folders to leave out")
        } footer: {
            Text("Sessions from these folders aren't sent to the hub, but any already collected stay there.")
        }
    }
}

private extension String {
    var withoutTrailingSlash: String { count > 1 && hasSuffix("/") ? String(dropLast()) : self }
}

@available(macOS 14, *)
struct ContainersSection: View {
    let model: SettingsModel
    let shown: Shown

    var body: some View {
        Section {
            UnreadablePermissions(shown: shown)
            PermissionToggle(model: model, shown: shown, tier: .containers)
        }
        Section {
            PermissionToggle(model: model, shown: shown, tier: .containerControl, needs: .containers)
            PermissionToggle(model: model, shown: shown, tier: .containerCleanup, needs: .containers)
        }
    }
}

@available(macOS 14, *)
struct IconChoice: NSViewRepresentable {
    let chosen: Shown.Icon
    let choose: (Shown.Icon) -> Void

    private static let icons: [(icon: Shown.Icon, name: String)] = [(.colour, "Colour"), (.mono, "Mono")]

    final class Coordinator: NSObject {
        var choose: (Shown.Icon) -> Void = { _ in }

        @objc func pick(_ control: NSSegmentedControl) { choose(IconChoice.icons[control.selectedSegment].icon) }
    }

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeNSView(context: Context) -> NSSegmentedControl {
        let control = NSSegmentedControl(
            labels: Self.icons.map(\.name), trackingMode: .selectOne, target: context.coordinator, action: #selector(Coordinator.pick))

        for (index, choice) in Self.icons.enumerated() {
            control.setImage(fleetfrog_frog(choice.icon == .colour), forSegment: index)
        }
        control.setAccessibilityLabel("Icon")
        return control
    }

    func updateNSView(_ control: NSSegmentedControl, context: Context) {
        context.coordinator.choose = choose
        control.selectedSegment = Self.icons.firstIndex { $0.icon == chosen } ?? 0
    }
}

@available(macOS 14, *)
struct MenuBarSection: View {
    let model: SettingsModel
    let shown: Shown

    var body: some View {
        Section {
            Toggle("Show in menu bar", isOn: Binding(get: { shown.menuBar.visible }, set: { model.choose(.visible($0)) }))
            LabeledContent("Icon") {
                IconChoice(chosen: shown.menuBar.icon) { model.choose(.icon($0)) }.fixedSize()
            }
        }
        Section("Notifications") {
            Toggle("Alert notifications", isOn: Binding(get: { shown.menuBar.alerts }, set: { model.choose(.notifications(.alerts, $0)) }))
            Toggle("Limit reset notifications", isOn: Binding(get: { shown.menuBar.resets }, set: { model.choose(.notifications(.resets, $0)) }))
            if shown.live.notificationsBlocked, shown.menuBar.alerts || shown.menuBar.resets {
                LabeledContent("Notifications are off in System Settings.") {
                    Button("Allow in System Settings…", action: openNotificationSettings)
                }
            }
        }
        if !shown.menuBar.limits.isEmpty {
            Section("Limits in menu bar") {
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 120), alignment: .leading)], alignment: .leading) {
                    ForEach(shown.menuBar.limits) { limit in
                        Toggle(isOn: Binding(get: { limit.shown }, set: { model.choose(.limit(limit.tool, $0)) })) {
                            Label {
                                Text(limit.name)
                            } icon: {
                                if let mark = fleetfrog_tool_mark(limit.tool) { Image(nsImage: mark) }
                            }
                        }
                        .toggleStyle(.checkbox)
                    }
                }
            }
        }
    }

    private func openNotificationSettings() {
        let id = Bundle.main.bundleIdentifier ?? ""
        if let settings = URL(string: "x-apple.systempreferences:com.apple.Notifications-Settings.extension?id=\(id)") {
            NSWorkspace.shared.open(settings)
        }
    }
}
