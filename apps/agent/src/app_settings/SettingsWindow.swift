import AppKit
import SwiftUI

@available(macOS 14, *)
enum Pane: String, CaseIterable, Identifiable {
    case general = "General"
    case repos = "Repos"
    case sessions = "AI coding agent sessions"
    case containers = "Containers"
    case files = "Files"
    case menuBar = "Menu bar"

    var id: Self { self }
    var symbol: String {
        switch self {
        case .general: "gearshape"
        case .repos: "folder"
        case .sessions: "bubble.left.and.bubble.right"
        case .containers: "shippingbox"
        case .files: "arrow.left.arrow.right"
        case .menuBar: "menubar.rectangle"
        }
    }
    var colour: Color {
        switch self {
        case .general, .menuBar: .gray
        case .repos: .blue
        case .sessions: .purple
        case .containers: .teal
        case .files: .cyan
        }
    }
}

@available(macOS 14, *)
private struct SettingsView: View {
    @Bindable var model: SettingsModel

    private var pane: Pane { model.pane ?? .general }

    var body: some View {
        NavigationSplitView {
            List(Pane.allCases, selection: $model.pane) { pane in
                Label {
                    Text(pane.rawValue)
                } icon: {
                    Image(systemName: pane.symbol)
                        .font(.system(size: 11, weight: .medium))
                        .foregroundStyle(.white)
                        .frame(width: 20, height: 20)
                        .background(pane.colour.gradient, in: RoundedRectangle(cornerRadius: 5))
                }
            }
                .toolbar(removing: .sidebarToggle)
                .navigationSplitViewColumnWidth(224)
        } detail: {
            if let shown = model.shown {
                Form {
                    switch pane {
                    case .general: GeneralSection(model: model, shown: shown)
                    case .repos: ReposSection(model: model, shown: shown)
                    case .sessions: SessionsSection(model: model, shown: shown)
                    case .containers: ContainersSection(model: model, shown: shown)
                    case .files: FilesSection(model: model, shown: shown)
                    case .menuBar: MenuBarSection(model: model, shown: shown)
                    }
                }
                .formStyle(.grouped)
                .navigationTitle(pane.rawValue)
                .disabled(shown.updating == true)
                .onChange(of: shown.updating, initial: true) { _, updating in
                    if updating == true { SettingsWindow.shared.show(.updating) }
                }
            }
        }
        .frame(minWidth: 660, minHeight: 440)
        .disabled(model.quitting)
        .task {
            while !Task.isCancelled {
                await model.refresh()
                try? await Task.sleep(for: .seconds(1))
            }
        }
        .onChange(of: pane == .files) { _, showsFiles in model.choose(.showLinks(showsFiles)) }
        .sheet(isPresented: Binding(get: { model.code != nil }, set: { if !$0 { model.code = nil } })) {
            if let code = model.code {
                LinkingCode(code: code) { model.code = nil }
            }
        }
        .sheet(isPresented: $model.isEnteringCode) { EnterLinkingCode(model: model) }
        .alert("Couldn't make that change", isPresented: $model.hasProblem) {
            Button("OK") {}
        } message: {
            Text(model.problem ?? "")
        }
    }
}

@available(macOS 14, *)
@MainActor
final class SettingsWindow: NSObject, NSWindowDelegate {
    static let shared = SettingsWindow()
    private var window: NSWindow?
    private var openingSetup = false

    func show(_ action: SetupReply.Step) {
        let model = SetupModel()
        model.begin(action)
        openingSetup = true
        window?.close()
        SetupWindow.shared.open(model)
    }

    func open(pane: Pane = .general) {
        if window == nil {
            let model = SettingsModel()
            model.pane = pane
            if pane == .files { model.choose(.showLinks(true)) }
            let made = NSWindow(contentViewController: NSHostingController(rootView: SettingsView(model: model)))
            made.title = "FleetFrog Settings"
            made.styleMask = [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView]
            made.isReleasedWhenClosed = false
            made.delegate = self
            made.setContentSize(NSSize(width: 744, height: 520))
            made.center()
            window = made
        }
        NSApp.activate(ignoringOtherApps: true)
        window?.makeKeyAndOrderFront(nil)
    }

    func close() {
        window?.close()
    }

    func windowWillClose(_: Notification) {
        window?.contentViewController = nil
        window = nil
        if openingSetup {
            openingSetup = false
            return
        }
        SettingsModel.afterSaving { [self] in
            if window == nil { fleetfrog_settings_closed() }
        }
    }
}

@_cdecl("fleetfrog_open_settings")
public func openSettings() {
    guard #available(macOS 14, *) else { return }
    MainActor.assumeIsolated {
        if !SetupWindow.shared.reopen() { SettingsWindow.shared.open() }
    }
}

@_cdecl("fleetfrog_close_settings")
public func closeSettings() {
    guard #available(macOS 14, *) else { return }
    MainActor.assumeIsolated {
        SetupWindow.shared.close()
        SettingsWindow.shared.close()
    }
}
