import AppKit
import SwiftUI

@available(macOS 14, *)
enum AppLocation {
    case installed(startManualService: Bool)
    case open(URL)
    case move
    case readOnly

    private static func registeredApp(service: String) -> URL? {
        guard let data = FileManager.default.contents(atPath: service),
              let job = try? PropertyListSerialization.propertyList(from: data, format: nil) as? [String: Any],
              let program = job["Program"] as? String ?? (job["ProgramArguments"] as? [String])?.first,
              program.hasPrefix("/"), program.hasSuffix(".app/Contents/MacOS/FleetFrog")
        else { return nil }
        return URL(fileURLWithPath: String(program.dropLast("/Contents/MacOS/FleetFrog".count)), isDirectory: true)
    }

    static func canStart(service: String) -> Bool {
        guard let copy = registeredApp(service: service) else { return true }
        guard let identifier = Bundle.main.bundleIdentifier,
              copy.resolvingSymlinksInPath().path == Bundle.main.bundleURL.resolvingSymlinksInPath().path
        else { return false }
        if case .installed(startManualService: true) = current(identifier: identifier, service: service, failed: []) {
            return true
        }
        return false
    }

    static func current(identifier: String, service: String?, failed: Set<String>) -> AppLocation {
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

        func matches(_ url: URL) -> Bool {
            guard !failed.contains(url.resolvingSymlinksInPath().path),
                  inApplications(url), canUpdate(url), let bundle = Bundle(url: url),
                  bundle.bundleIdentifier == identifier, let program = bundle.executablePath
            else { return false }
            return FileManager.default.isExecutableFile(atPath: program)
        }

        let app = Bundle.main.bundleURL
        let registered = service.flatMap(registeredApp)
        if let copy = registered, matches(copy) {
            return copy.resolvingSymlinksInPath().path == app.resolvingSymlinksInPath().path
                ? .installed(startManualService: true) : .open(copy)
        }
        let here = inApplications(app)
        if here && canUpdate(app) { return .installed(startManualService: registered == nil) }
        let running = NSRunningApplication.runningApplications(withBundleIdentifier: identifier)
            .compactMap(\.bundleURL)
        let installed = folders.map { $0.appending(path: "FleetFrog.app") }
        let known = NSWorkspace.shared.urlsForApplications(withBundleIdentifier: identifier)
        if let copy = (running + installed + known).first(where: matches) {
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
public func checkLocation(
    _ identifier: UnsafePointer<CChar>, _ service: UnsafePointer<CChar>?,
    _ openHere: @escaping @convention(c) (Bool) -> Void
) {
    guard #available(macOS 14, *) else { return }
    let id = String(cString: identifier)
    let registration = service.map { String(cString: $0) }

    @MainActor func open(failed: Set<String>) {
        switch AppLocation.current(identifier: id, service: registration, failed: failed) {
        case .installed(let startManualService): openHere(startManualService)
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
                        open(failed: failed.union([url.resolvingSymlinksInPath().path]))
                    }
                }
            }
        case .move: MoveWindow.shared.show(readOnly: false)
        case .readOnly: MoveWindow.shared.show(readOnly: true)
        }
    }
    MainActor.assumeIsolated { open(failed: []) }
}

@_cdecl("fleetfrog_can_start")
public func canStart(_ service: UnsafePointer<CChar>) -> Bool {
    guard #available(macOS 14, *) else { return false }
    return AppLocation.canStart(service: String(cString: service))
}
