import AppKit
import ServiceManagement
import SwiftUI

struct SetupChoices: Codable {
    var address = ""
    var code: String?
    var repositories = false
    var git = true
    var cleanup = true
    var sessions = false
    var containers = false
    var control = false
    var containerCleanup = false
    var files = false
    var excluded: [String]?
    var changing: String?
    var additions: [String]?
    var inspect = false
}

struct SetupReply: Decodable {
    let step: Step
    let version: String?
    let updating: Bool?
    let address, problem, link, dashboard, machine: String?
    let git, cleanup, resume, files, reposOff, sessionsOff, connected: Bool?
    let launchAgent: Shown.LaunchAgent?
    let draft: SetupChoices?
    let leftOut: [String]?
    let repair, unknownFeatures, unconfirmed: Bool?

    enum Step: String, Decodable {
        case offerSwitch, switching, switchFailed, updating, change, remove, removing, removeFailed
        case choose, review, checking, http, waiting, pairing, starting, connected, offline, problem, unconfirmed, live, finished
    }
}

private func askSetup(_ input: String?) -> SetupReply? {
    let reply = fleetfrog_setup(input)
    defer { fleetfrog_free_settings(reply) }
    return try? JSONDecoder().decode(SetupReply.self, from: Data(String(cString: reply).utf8))
}

@available(macOS 14, *)
@MainActor
@Observable
final class SetupModel {
    var choices = SetupChoices()
    var leftOut: [String] = []
    var additions: [String] = []
    var version: String?
    var switching: Bool { [.offerSwitch, .switching, .switchFailed].contains(step) }

    func begin(_ action: SetupReply.Step) {
        step = action
        if action == .change, let reply = askSetup("change") {
            choices.changing = reply.machine
            host = reply.address ?? ""
            leftOut = reply.leftOut ?? []
        }
    }

    func perform(_ action: SetupReply.Step) {
        problem = nil
        step = action
        if let reply = askSetup(action == .switching ? "switch" : "remove") { receive(reply) }
    }
    var step = SetupReply.Step.choose
    var host = ""
    var problem: String?
    var gitMissing = false
    var link: URL?
    var dashboard: URL?
    var machine = ""
    var reposOff = false
    var sessionsOff = false
    var blocked = false
    var repair = false
    var unknownFeatures = false
    private var started: ContinuousClock.Instant?
    private var cancelled = false

    var code: Bool { choices.code != nil }
    var review: Bool { choices.repositories || choices.containers }
    var action: String { code ? "Connect" : "Open browser" }

    func load() {
        guard let initial = askSetup("defaults") else { return }
        if initial.step == .offerSwitch || initial.step == .updating {
            step = initial.step
            version = initial.version
            host = initial.address ?? ""
            return
        }
        choices.address = initial.address ?? ""
        choices.git = initial.git == true
        choices.cleanup = initial.cleanup == true
        leftOut = initial.leftOut ?? []
        if let draft = initial.draft { choices = draft }
        if initial.resume == true {
            host = initial.address ?? ""
            submit()
        } else if initial.unconfirmed == true {
            host = choices.address
            step = .unconfirmed
        }
    }

    func submit(inspect: Bool = false) {
        problem = nil
        cancelled = false
        var input = choices
        input.inspect = inspect
        input.excluded = leftOut
        input.additions = additions
        guard let data = try? JSONEncoder().encode(input) else { return }
        if !inspect { step = .checking }
        if let reply = askSetup(String(decoding: data, as: UTF8.self)) {
            if inspect && reply.step == .review {
                host = reply.address ?? ""
                if review {
                    step = .review
                } else {
                    submit()
                }
            } else {
                receive(reply)
            }
        }
    }

    func confirm() {
        step = .checking
        if let reply = askSetup("confirm \(host)") { receive(reply) }
    }

    func cancel() {
        cancelled = true
        link = nil
        step = .checking
        if let reply = askSetup("cancel") { receive(reply) }
    }

    func poll() {
        if step == .updating {
            if askSetup("updating")?.updating == false {
                step = .choose
                if askSetup("defaults")?.step == .offerSwitch { load() }
                else { SetupWindow.shared.settings(.general) }
            }
            return
        }
        if let reply = askSetup(nil) { receive(reply) }
        guard step == .starting || step == .offline || (step == .connected && dashboard == nil),
              let live = askSetup("live") else { return }
        blocked = live.launchAgent?.blocked == true
        if live.connected == true {
            if let address = live.address, !address.isEmpty { host = address }
            if let address = live.dashboard, let url = URL(string: address),
               ["https", "http"].contains(url.scheme), url.host != nil {
                dashboard = url
            }
            if step != .connected {
                _ = askSetup("complete")
                step = .connected
                NSApp.activate(ignoringOtherApps: true)
            }
        } else if step != .connected && (blocked || started.map({ $0.duration(to: .now) >= .seconds(30) }) == true) {
            step = .offline
        }
    }

    private func receive(_ reply: SetupReply) {
        if cancelled && [.waiting, .http].contains(reply.step) { return }
        switch reply.step {
        case .finished:
            if step == .switching {
                SetupWindow.shared.settings(.general)
            } else if step == .removing {
                do {
                    try FileManager.default.trashItem(at: Bundle.main.bundleURL, resultingItemURL: nil)
                    NSApp.terminate(nil)
                } catch {
                    step = .removeFailed
                    problem = "The agent has stopped. Move FleetFrog to the Trash in Finder."
                }
            }
            if cancelled && step == .checking { step = .choose }
        case .unconfirmed:
            link = nil
            if code { choices.code = "" }
            step = .unconfirmed
        case .problem:
            if let folders = reply.leftOut { leftOut = folders }
            repair = reply.repair == true
            link = nil
            problem = reply.problem
            if step == .switching {
                step = .switchFailed
            } else if step == .removing {
                step = .removeFailed
            } else if reply.resume == true && choices.changing == nil {
                blocked = askSetup("live")?.launchAgent?.blocked == true
                if blocked { problem = nil }
                step = blocked ? .offline : .problem
            } else {
                step = .choose
            }
        case .waiting:
            host = reply.address ?? host
            link = reply.link.flatMap(URL.init(string:))
            step = .waiting
            openBrowser()
        case .http:
            step = .http
            host = reply.address ?? host
        case .pairing:
            host = reply.address ?? host
            step = .pairing
            link = nil
        case .starting:
            choices.changing = nil
            machine = reply.machine ?? ""
            choices.files = reply.files == true
            reposOff = reply.reposOff == true
            sessionsOff = reply.sessionsOff == true
            unknownFeatures = reply.unknownFeatures == true
            started = .now
            step = .starting
        default: break
        }
    }

    func openBrowser() {
        if let link, !NSWorkspace.shared.open(link) {
            problem = "Couldn't open your browser. Cancel and use a pairing code."
        }
    }

    func exclude() {
        let panel = NSOpenPanel()
        panel.canChooseDirectories = true
        panel.canChooseFiles = false
        panel.allowsMultipleSelection = true
        panel.prompt = "Leave out"
        if panel.runModal() == .OK {
            for url in panel.urls {
                if choices.changing != nil {
                    if !leftOut.contains(url.path) && !additions.contains(url.path) {
                        additions.append(url.path)
                    }
                } else {
                    editFolder("leaveOut " + url.path)
                }
                if problem != nil { break }
            }
        }
    }

    func editFolder(_ command: String) {
        guard let reply = askSetup(command) else {
            problem = "Reopen FleetFrog to try again."
            return
        }
        if let folders = reply.leftOut { leftOut = folders }
        problem = reply.problem
    }

    func checkGit() async {
        guard choices.repositories else { return }
        gitMissing = await Task.detached {
            let manager = FileManager.default
            let path = ProcessInfo.processInfo.environment["PATH"] ?? "/usr/bin"
            let git = path.split(separator: ":").map { "\($0)/git" }.first { manager.isExecutableFile(atPath: $0) }
            guard let git else { return true }
            guard git == "/usr/bin/git" else { return false }
            let check = Process()
            check.executableURL = URL(fileURLWithPath: "/usr/bin/xcode-select")
            check.arguments = ["-p"]
            check.standardOutput = FileHandle.nullDevice
            check.standardError = FileHandle.nullDevice
            do { try check.run() } catch { return true }
            check.waitUntilExit()
            return check.terminationStatus != 0
        }.value
    }

    func installGit() {
        let install = Process()
        install.executableURL = URL(fileURLWithPath: "/usr/bin/xcode-select")
        install.arguments = ["--install"]
        do { try install.run() } catch { problem = "Install the Command Line Tools in Terminal with xcode-select --install." }
    }
}

@available(macOS 14, *)
struct SetupView: View {
    @Bindable var model: SetupModel

    private func header(_ title: String, _ detail: String? = nil, symbol: String? = nil, colour: Color = .accentColor) -> some View {
        HStack(spacing: 20) {
            Group {
                if let symbol {
                    Image(systemName: symbol).font(.system(size: 35, weight: .medium)).foregroundStyle(colour)
                } else {
                    Image(nsImage: NSApp.applicationIconImage).resizable()
                }
            }.frame(width: 48, height: 48).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 5) {
                Text(title).font(.system(size: 21, weight: .bold)).accessibilityAddTraits(.isHeader)
                if let detail { Text(detail).foregroundStyle(.secondary) }
            }.fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
        }.padding(.horizontal, 10)
    }

    private func option(_ name: String, _ detail: String, _ value: Binding<Bool>) -> some View {
        HStack(alignment: .top, spacing: 10) {
            Toggle(name, isOn: value).labelsHidden().toggleStyle(.checkbox)
            VStack(alignment: .leading, spacing: 4) {
                Text(name).fontWeight(.medium)
                Text(detail).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            }.frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(Rectangle()).onTapGesture { value.wrappedValue.toggle() }
                .accessibilityHidden(true)
        }.accessibilityElement(children: .combine).accessibilityHint(detail)
    }

    @ViewBuilder private var choose: some View {
        header("Connect this Mac to your hub", model.code
               ? "In FleetFrog, open Fleet, choose Add machine and create a pairing code."
               : "Enter the address you use to open FleetFrog. You'll approve this Mac in your browser.")
        HStack {
            Text(model.code ? "Pairing code" : "Hub address").fontWeight(.medium)
            if model.code {
                SecureField("Paste your code", text: Binding(get: { model.choices.code ?? "" }, set: { model.choices.code = $0 }))
            } else {
                TextField("Hub address", text: $model.choices.address, prompt: Text(verbatim: "https://pond.example"))
                    .disableAutocorrection(true)
            }
        }.textFieldStyle(.roundedBorder).padding(.horizontal, 8)
        VStack(alignment: .leading, spacing: 5) {
            Text("What would you like to use on this Mac?").fontWeight(.semibold)
            Text("FleetFrog always shows CPU, memory and disk usage.").foregroundStyle(.secondary)
        }.padding(.horizontal, 8)
        VStack(alignment: .leading, spacing: 11) {
            option("Repos", "See Git repos and their status, and large files and folders, in FleetFrog.", $model.choices.repositories)
            Divider()
            option("AI coding agent sessions", "Send past and future chats with coding agents, tool calls, costs and plan limits to the hub.", $model.choices.sessions)
            if model.choices.sessions {
                VStack(alignment: .leading, spacing: 5) {
                    if !model.leftOut.isEmpty || !model.additions.isEmpty {
                        Text("Left out").font(.callout).fontWeight(.medium).accessibilityAddTraits(.isHeader)
                    }
                    ForEach(model.leftOut + model.additions, id: \.self) { folder in
                        HStack {
                            Text(verbatim: folder).lineLimit(1).truncationMode(.middle).help(Text(verbatim: folder))
                            Spacer(minLength: 8)
                            if model.choices.changing == nil || model.additions.contains(folder) {
                                Button {
                                    if model.choices.changing == nil { model.editFolder("include " + folder) }
                                    else { model.additions.removeAll { $0 == folder } }
                                } label: {
                                    Image(systemName: "xmark.circle.fill")
                                }.accessibilityLabel("Include \(folder)")
                            }
                        }
                    }
                    Button("Leave out folders…") { model.exclude() }.buttonStyle(.link)
                }.padding(.leading, 26)
            }
            Divider()
            option("Containers", "Show container names, images, ports and status in FleetFrog.", $model.choices.containers)
            Divider()
            option("Sending files between machines", "Link machines and choose shared folders in Files after setup.", $model.choices.files)
        }.card()
    }

    private func permission(_ name: String, _ detail: String, _ value: Binding<Bool>) -> some View {
        Toggle(isOn: value) {
            VStack(alignment: .leading, spacing: 3) {
                Text(name)
                Text(detail).font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            }.frame(maxWidth: .infinity, alignment: .leading)
        }.toggleStyle(.switch)
    }

    @ViewBuilder private var review: some View {
        header("What can \(model.host) do on this Mac?", symbol: "checkmark.shield")
        if model.choices.repositories {
            if model.gitMissing {
                HStack {
                    Text("FleetFrog needs Git to show repos.")
                    Spacer()
                    Button("Install Git") { model.installGit() }
                }.card()
            }
            VStack(alignment: .leading, spacing: 10) {
                Text("Repos").fontWeight(.semibold).padding(.leading, 10)
                VStack(spacing: 10) {
                    permission("Perform Git actions", "Fetch, pull, clone, switch branches and stash changes. These actions can change working files.", $model.choices.git)
                    Divider()
                    permission("Clean up repos and package caches", "Archive repos, delete repos, branches, stashes and worktrees, discard changes and clear build files and caches when you or an agent asks. Repos go to the Trash unless you choose otherwise. Worktrees, build files and caches don't.", $model.choices.cleanup)
                }.card()
            }
        }
        if model.choices.containers {
            VStack(alignment: .leading, spacing: 10) {
                Text("Containers").fontWeight(.semibold).padding(.leading, 10)
                VStack(spacing: 10) {
                    permission("Control containers", "Read logs, start, stop or restart containers and replace services. Replacing a container can permanently delete files stored inside it.", $model.choices.control)
                    Divider()
                    permission("Clean up containers", "Delete stopped containers and unused images, networks and volumes when you or an agent asks. They don't go to the Trash, so a deleted volume's data is gone for good.", $model.choices.containerCleanup)
                }.card()
            }
        }
    }

    @ViewBuilder private var status: some View {
        switch model.step {
        case .offerSwitch:
            header("This Mac already runs FleetFrog", "You'll keep your hub connection, permissions and folders. macOS may ask for access again.")
            VStack(spacing: 10) {
                if !model.host.isEmpty {
                    HStack { Text("Hub"); Spacer(); Text(model.host).foregroundStyle(.secondary) }
                    if model.version != nil { Divider() }
                }
                if let version = model.version {
                    HStack { Text("Installed version"); Spacer(); Text(version).foregroundStyle(.secondary) }
                }
            }.card()
        case .change:
            header("Change hub?", "Choose what to share with the new hub. This Mac stays connected to \(model.host) until you switch.")
            Text("The folders you leave out and share stay the same. The old hub keeps its history. Link this Mac again in Files to transfer files.")
                .frame(maxWidth: .infinity, alignment: .leading).padding(.leading, 78)
        case .remove:
            header("Remove FleetFrog from this Mac?", "This stops the agent, removes the command line link and moves FleetFrog to the Trash.")
            Text("This Mac stays paired and remembers your permissions and which folders you leave out or share. The hub keeps its history. To revoke access, remove this Mac in Fleet.")
                .frame(maxWidth: .infinity, alignment: .leading).padding(.leading, 78)
        case .updating:
            header("Finishing an update", "You can change settings again when the update finishes.")
            ProgressView().progressViewStyle(.linear).padding(.horizontal, 10)
        case .switching, .removing:
            header(model.switching ? "Switching to this app" : "Removing FleetFrog")
            ProgressView().progressViewStyle(.linear).padding(.horizontal, 10)
        case .switchFailed, .removeFailed:
            header(model.switching ? "Couldn't switch to this app" : "Couldn't remove FleetFrog", model.problem, symbol: "exclamationmark.triangle", colour: .orange)
        case .http:
            header("Connect to \(model.host)?", "This hub's connection isn't encrypted. Connect only over an encrypted network, such as Tailscale.", symbol: "lock.open", colour: .orange)
        case .waiting:
            header("Waiting for approval", "In your browser, choose Add this Mac on \(model.host). FleetFrog will continue here automatically.")
        case .offline:
            if model.blocked {
                header("Allow FleetFrog to run in the background", "Open Login Items and turn on FleetFrog.", symbol: "gearshape")
            } else {
                header("This Mac isn't connected yet", "Check your network. FleetFrog will keep trying to reach \(model.host). For a hub on your network, allow FleetFrog in System Settings › Privacy & Security › Local Network.")
            }
        case .connected:
            header("This Mac is connected to \(model.host)", symbol: "checkmark.circle.fill", colour: .green)
            if model.reposOff || model.sessionsOff || model.unknownFeatures {
                let what = model.reposOff && model.sessionsOff ? "Repos and AI coding agent sessions" : model.reposOff ? "Repos" : "AI coding agent sessions"
                HStack {
                    Text(model.unknownFeatures ? "Check which features are on in FleetFrog." : "\(what) are off in FleetFrog.")
                    Spacer()
                    if let dashboard = model.dashboard {
                        Button("Machine settings") {
                            NSWorkspace.shared.open(dashboard.appending(path: "fleet/\(model.machine)").appending(queryItems: [URLQueryItem(name: "tab", value: "settings")]))
                        }
                    }
                }.card()
            }
            if model.choices.files {
                HStack {
                    Text("Link your machines to send files")
                    Spacer()
                    Button("Open Files") { SetupWindow.shared.settings(.files) }
                }.card()
            }
        case .unconfirmed:
            header("The hub didn't confirm the connection", model.code
                   ? "Create a new pairing code. If this Mac already appears in Fleet, choose Reconnect for that machine."
                   : "If this Mac already appears in Fleet, choose Reconnect when you try again.", symbol: "exclamationmark.triangle", colour: .orange)
        case .problem:
            header("Couldn't finish setup", model.problem, symbol: "exclamationmark.triangle", colour: .orange)
        default:
            header(model.host.isEmpty ? "Connecting to FleetFrog" : "Connecting to \(model.host)")
            ProgressView().progressViewStyle(.linear).padding(.horizontal, 8)
        }
    }

    @ViewBuilder private var buttons: some View {
        switch model.step {
        case .offerSwitch:
            Button("Not now") { SetupWindow.shared.close() }.keyboardShortcut(.cancelAction)
            Button("Switch to this app") { model.perform(.switching) }.keyboardShortcut(.defaultAction)
        case .change:
            Button("Cancel") { SetupWindow.shared.settings(.general) }.keyboardShortcut(.cancelAction)
            Button("Choose hub") { model.step = .choose }.keyboardShortcut(.defaultAction)
                .disabled(model.choices.changing == nil)
        case .remove:
            Button("Cancel") { SetupWindow.shared.settings(.general) }.keyboardShortcut(.cancelAction)
            Button("Remove FleetFrog", role: .destructive) { model.perform(.removing) }
                .buttonStyle(.borderedProminent).tint(.red)
        case .updating, .switchFailed, .removeFailed:
            Button("Close") { SetupWindow.shared.close() }.keyboardShortcut(.defaultAction)
        case .choose:
            Button(model.code ? "Use hub address" : "Use a pairing code") {
                model.choices.code = model.code ? nil : ""
                model.problem = nil
            }.buttonStyle(.link).controlSize(.regular)
            Spacer()
            Button(model.review ? "Continue" : model.action) { model.submit(inspect: true) }.keyboardShortcut(.defaultAction)
        case .review:
            Button("Back") { model.step = .choose }.keyboardShortcut(.cancelAction)
            Button(model.action) { model.submit() }.keyboardShortcut(.defaultAction)
        case .http, .waiting, .checking:
            Button("Cancel") { model.cancel() }.keyboardShortcut(.cancelAction)
            if model.step == .http {
                Button("Connect anyway") { model.confirm() }.keyboardShortcut(.defaultAction)
            } else if model.step == .waiting {
                Button("Open browser") { model.openBrowser() }.keyboardShortcut(.defaultAction)
            }
        case .connected:
            if let dashboard = model.dashboard { Button("Open dashboard") { NSWorkspace.shared.open(dashboard) } }
            Button("Done") { SetupWindow.shared.close() }.keyboardShortcut(.defaultAction)
        case .unconfirmed:
            if !model.code { Button("Back") { model.step = .choose }.keyboardShortcut(.cancelAction) }
            Button("Try again") {
                if model.code { model.step = .choose } else { model.submit() }
            }.keyboardShortcut(.defaultAction)
        case .offline, .problem:
            Button("Close") { SetupWindow.shared.close() }.keyboardShortcut(.cancelAction)
            if model.blocked {
                Button("Open Login Items") { SMAppService.openSystemSettingsLoginItems() }.keyboardShortcut(.defaultAction)
            } else if model.step == .problem && !model.repair {
                Button("Try again") { model.submit() }.keyboardShortcut(.defaultAction)
            } else {
                Button("Open FleetFrog Settings") { SetupWindow.shared.settings(.general) }.keyboardShortcut(.defaultAction)
            }
        default: EmptyView()
        }
    }

    private var content: some View {
        VStack(alignment: .leading, spacing: 20) {
            if model.step == .choose { choose }
            else if model.step == .review { review }
            else { status }
            if ![.problem, .switchFailed, .removeFailed].contains(model.step), let problem = model.problem {
                Text(problem).foregroundStyle(.red).fixedSize(horizontal: false, vertical: true).padding(.horizontal, 8)
            }
        }.padding(20).padding(.vertical, model.step == .choose || model.step == .review ? 0 : 12)
    }

    var body: some View {
        let limit = min(620, (NSScreen.main?.visibleFrame.height ?? 800) - 120)
        VStack(spacing: 0) {
            ViewThatFits(in: .vertical) {
                content.fixedSize(horizontal: false, vertical: true)
                ScrollView { content }.frame(height: limit)
            }.frame(maxHeight: limit)
            if ![.starting, .pairing, .switching, .removing].contains(model.step) {
                Divider()
                HStack(spacing: 12) {
                    Spacer(minLength: 0).frame(maxWidth: model.step == .choose ? 0 : .infinity)
                    buttons
                }.controlSize(.large).padding(.horizontal, 24).padding(.vertical, 16)
            }
        }.frame(width: 600).fixedSize(horizontal: false, vertical: true)
        .task(id: model.step) { if model.step == .review { await model.checkGit() } }
    }
}

@available(macOS 14, *)
private extension View {
    func card() -> some View {
        self.padding(.horizontal, 10).padding(.vertical, 12)
            .background(Color.primary.opacity(0.035), in: RoundedRectangle(cornerRadius: 12))
    }
}

@available(macOS 14, *)
@MainActor
final class SetupWindow: NSObject, NSWindowDelegate {
    static let shared = SetupWindow()
    private var window: NSWindow?
    private var polling: Task<Void, Never>?
    private var openingSettings = false
    private var model: SetupModel?

    func open(_ model: SetupModel) {
        if reopen() { return }
        self.model = model
        let controller = NSHostingController(rootView: SetupView(model: model))
        controller.sizingOptions = [.preferredContentSize, .minSize, .maxSize]
        let made = NSWindow(contentViewController: controller)
        made.title = "FleetFrog"
        made.styleMask = [.titled, .closable, .miniaturizable]
        made.isReleasedWhenClosed = false
        made.delegate = self
        made.center()
        window = made
        _ = reopen()
        polling = Task {
            while !Task.isCancelled {
                model.poll()
                try? await Task.sleep(for: .milliseconds(250))
            }
        }
    }

    func reopen() -> Bool {
        guard let window else { return false }
        NSApp.activate(ignoringOtherApps: true)
        window.makeKeyAndOrderFront(nil)
        return true
    }

    func settings(_ pane: Pane) {
        openingSettings = true
        SettingsWindow.shared.open(pane: pane)
        window?.close()
    }

    func close() { window?.close() }

    func windowShouldClose(_: NSWindow) -> Bool {
        model?.step != .removing && model?.step != .pairing
    }

    func windowWillClose(_: Notification) {
        let last = model
        model = nil
        polling?.cancel()
        polling = nil
        window = nil
        if openingSettings {
            openingSettings = false
            return
        }
        if last?.switching == true || last?.step == .removeFailed { NSApp.terminate(nil); return }
        if let last, [.checking, .http, .waiting].contains(last.step) { _ = askSetup("dismiss") }
        fleetfrog_settings_closed()
        if askSetup("live")?.launchAgent == nil { NSApp.terminate(nil) }
    }
}

@_cdecl("fleetfrog_open_setup")
public func openSetup() {
    guard #available(macOS 14, *) else { return }
    MainActor.assumeIsolated {
        if SetupWindow.shared.reopen() { return }
        let model = SetupModel()
        model.load()
        SetupWindow.shared.open(model)
    }
}
