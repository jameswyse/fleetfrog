import AppKit
import SwiftUI

@available(macOS 14, *)
enum AppLocation {
    case installed
    case open(URL)
    case move
    case readOnly

    @MainActor static func current(identifier: String) -> AppLocation {
        let home = ProcessInfo.processInfo.environment["HOME"].map { URL(fileURLWithPath: $0) }
            ?? FileManager.default.homeDirectoryForCurrentUser
        let folders = [
            home.appending(path: "Applications", directoryHint: .isDirectory).resolvingSymlinksInPath(),
            URL(fileURLWithPath: "/Applications", isDirectory: true),
        ]

        func inApplications(_ url: URL) -> Bool {
            let parent = url.resolvingSymlinksInPath().deletingLastPathComponent()
            return folders.contains { $0.path == parent.path }
        }

        func canUpdate(_ url: URL) -> Bool {
            FileManager.default.isWritableFile(atPath: url.deletingLastPathComponent().path)
                && FileManager.default.isDeletableFile(atPath: url.path)
        }

        let app = Bundle.main.bundleURL
        let here = inApplications(app)
        if here && canUpdate(app) { return .installed }
        let running = NSRunningApplication.runningApplications(withBundleIdentifier: identifier)
            .compactMap(\.bundleURL)
        let installed = folders.map { $0.appending(path: "FleetFrog.app") }
        let known = NSWorkspace.shared.urlsForApplications(withBundleIdentifier: identifier)
        if let copy = (running + installed + known).first(where: {
            inApplications($0) && canUpdate($0) && Bundle(url: $0)?.bundleIdentifier == identifier
        }) {
            return .open(copy)
        }
        return here ? .readOnly : .move
    }
}

@available(macOS 14, *)
struct MoveToApplications: View {
    let readOnly: Bool

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 14) {
                Image(nsImage: NSApp.applicationIconImage)
                    .resizable().frame(width: 60, height: 60).accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 5) {
                    Text("Move FleetFrog to Applications").font(.system(size: 21, weight: .bold))
                    Text(readOnly
                        ? "FleetFrog can't update here. Quit, move it to Applications in your home folder, then open it there."
                        : "Quit FleetFrog, drag it to Applications in Finder, then open it from there.")
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(26)
            Divider()
            HStack {
                Spacer()
                Button("Quit FleetFrog") { NSApp.terminate(nil) }
                    .keyboardShortcut(.defaultAction)
                    .buttonStyle(.borderedProminent)
                    .controlSize(.large)
            }.padding(.horizontal, 24).padding(.vertical, 16)
        }.frame(width: 600).frame(minHeight: 185)
    }
}

@available(macOS 14, *)
@MainActor
private final class MoveWindow: NSObject, NSWindowDelegate {
    static let shared = MoveWindow()
    private var window: NSWindow?

    func show(readOnly: Bool) {
        if window == nil {
            let view = MoveToApplications(readOnly: readOnly)
            let made = NSWindow(contentViewController: NSHostingController(rootView: view))
            made.title = "FleetFrog"
            made.styleMask = [.titled, .closable, .miniaturizable]
            made.delegate = self
            made.isReleasedWhenClosed = false
            made.center()
            window = made
        }
        NSApp.activate(ignoringOtherApps: true)
        window?.makeKeyAndOrderFront(nil)
    }

    func windowWillClose(_: Notification) {
        NSApp.terminate(nil)
    }
}

@_cdecl("fleetfrog_check_location")
public func checkLocation(_ identifier: UnsafePointer<CChar>) -> Bool {
    guard #available(macOS 14, *) else { return false }
    return MainActor.assumeIsolated {
        switch AppLocation.current(identifier: String(cString: identifier)) {
        case .installed: return true
        case .open(let url):
            let configuration = NSWorkspace.OpenConfiguration()
            configuration.allowsRunningApplicationSubstitution = false
            configuration.environment = ProcessInfo.processInfo.environment.filter {
                $0.key == "HOME" || $0.key == "FLEETFROG_CONFIG_DIR"
            }
            NSWorkspace.shared.openApplication(at: url, configuration: configuration) { opened, _ in
                DispatchQueue.main.async {
                    if opened?.bundleURL?.resolvingSymlinksInPath().path == url.resolvingSymlinksInPath().path {
                        NSApp.terminate(nil)
                    } else {
                        MoveWindow.shared.show(readOnly: false)
                    }
                }
            }
        case .move: MoveWindow.shared.show(readOnly: false)
        case .readOnly: MoveWindow.shared.show(readOnly: true)
        }
        return false
    }
}
