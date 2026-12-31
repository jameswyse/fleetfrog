import AppKit
import SwiftUI

@available(macOS 14, *)
struct FilesSection: View {
    @Bindable var model: SettingsModel
    let shown: Shown

    var body: some View {
        if shown.files.unreadable != nil {
            Section {
                Unreadable(
                    what: "Couldn't read this Mac's file transfer settings",
                    effect: "Files can't be sent or received until this file is fixed.",
                    path: shown.files.unreadable
                )
            }
        } else if shown.files.linked {
            LinkedMachines(model: model, shown: shown)
            SharedFolders(model: model, shown: shown, title: "Send from", tier: .send, folders: shown.files.send)
            SharedFolders(model: model, shown: shown, title: "Receive into", tier: .receive, folders: shown.files.receive)
        } else if shown.files.hasCode {
            Section {
                LabeledContent {
                    Button("Link this Mac") { model.choose(.linkAgain) }
                    Button("Use another code") { model.startEnteringCode() }
                } label: {
                    Text("Link this Mac again")
                    Text("Its code and folders are still saved.")
                }
            }
        } else {
            Section {
                LabeledContent {
                    Button("Create code") { model.choose(.createCode) }
                    Button("I have a code") { model.startEnteringCode() }
                } label: {
                    Text("Link your machines to send files between them")
                    Text("Start here, then enter the code on your other machine.")
                }
            }
        }
    }
}

@available(macOS 14, *)
private struct LinkedMachines: View {
    @Bindable var model: SettingsModel
    let shown: Shown

    var body: some View {
        Section {
            if shown.live.connection == .connected {
                ForEach(Array((shown.live.linkedMachines ?? []).enumerated()), id: \.offset) { _, name in
                    Label(name, systemImage: "desktopcomputer")
                }
                if shown.live.linkedMachines?.isEmpty == true {
                    Text("No other machines are linked yet.").foregroundStyle(.secondary)
                }
            } else {
                Text("Can't load the list of linked machines. Check your connection to \(shown.live.hub).")
                    .foregroundStyle(.secondary)
            }
            if !shown.files.hasCode {
                Text("This Mac didn't save the code. Show it on another linked machine or create a new code here and link the others again.")
            }
            LabeledContent("Code changed on another machine?") {
                Button("Use another code") { model.startEnteringCode() }
            }
            HStack {
                Spacer()
                if shown.files.hasCode {
                    Button("Show code") { model.choose(.showCode) }
                }
                Button("Create new code…") { model.isReplacingCode = true }
                    .confirmationDialog("Create a new linking code?", isPresented: $model.isReplacingCode) {
                        Button("Create new code") { model.choose(.createCode) }
                        Button("Cancel", role: .cancel) {}
                    } message: {
                        Text("Other machines won't be able to transfer files with this Mac until you link them again with the new code.")
                    }
                Button("Unlink this Mac…") { model.isUnlinking = true }
                    .confirmationDialog("Unlink this Mac?", isPresented: $model.isUnlinking) {
                        Button("Unlink this Mac", role: .destructive) { model.choose(.unlink) }
                        Button("Cancel", role: .cancel) {}
                    } message: {
                        Text("File transfers with this Mac will stop. Other machines stay linked to each other.")
                    }
            }
        } header: {
            Text("Linked machines")
        } footer: {
            VStack(alignment: .leading, spacing: 4) {
                Text("To add another machine, show the code on any linked machine.")
                HStack(alignment: .firstTextBaseline, spacing: 4) {
                    Text("If a machine is lost, remove it in Fleet. Then create a new code and link the remaining machines again.")
                    if let dashboard = shown.live.dashboard.flatMap(URL.init(string:)) {
                        Button("Open Fleet") { NSWorkspace.shared.open(dashboard.appending(path: "fleet")) }
                            .buttonStyle(.link)
                    }
                }
            }
        }
    }
}

@available(macOS 14, *)
private struct SharedFolders: View {
    let model: SettingsModel
    let shown: Shown
    let title: String
    let tier: Tier
    let folders: [String]

    private var isMissingInbox: Bool {
        tier == .receive && !folders.contains { ($0 as NSString).lastPathComponent == "FleetFrog Inbox" }
    }

    var body: some View {
        Section {
            UnreadablePermissions(shown: shown)
            PermissionToggle(model: model, shown: shown, tier: tier).disabled(folders.isEmpty)
            ForEach(folders, id: \.self) { folder in
                FolderRow(folder: folder) { model.choose(.removeFolder(tier, folder)) }
                    .disabled(shown.unreadablePermissions != nil)
            }
            HStack {
                if folders.isEmpty {
                    Text(tier == .send ? "Adding a folder turns on sending." : "Adding a folder turns on receiving.")
                        .foregroundStyle(.secondary)
                }
                Spacer()
                if isMissingInbox {
                    Button("Use FleetFrog Inbox") { model.choose(.addInbox) }
                }
                AddFolder(prompt: "Add") { model.choose(.addFolder(tier, $0)) }
            }
            .disabled(shown.unreadablePermissions != nil)
        } header: {
            Text(title)
        }
    }
}

@available(macOS 14, *)
struct LinkingCode: View {
    let code: String
    let done: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("Link another machine").font(.headline)
            Text("On the other Mac, open FleetFrog Settings › Files. Choose I have a code or Use another code, then paste this code. Keep it private.")
                .fixedSize(horizontal: false, vertical: true)
            Text(wrappingAnywhere)
                .font(.body.monospaced())
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityLabel("Linking code")
                .accessibilityValue(code)
            HStack {
                Spacer()
                Button("Copy code", action: copy).keyboardShortcut("c")
                Button("Done", action: done).keyboardShortcut(.defaultAction)
            }
        }
        .padding(20)
        .frame(width: 480)
    }

    private var wrappingAnywhere: String {
        let zeroWidthSpace = "\u{200B}"

        return code.map(String.init).joined(separator: zeroWidthSpace)
    }

    private func copy() {
        let hidesFromClipboardHistory = NSPasteboard.PasteboardType("org.nspasteboard.ConcealedType")

        NSPasteboard.general.declareTypes([.string, hidesFromClipboardHistory], owner: nil)
        NSPasteboard.general.setString(code, forType: .string)
        NSPasteboard.general.setString("", forType: hidesFromClipboardHistory)
    }
}

@available(macOS 14, *)
struct EnterLinkingCode: View {
    @Bindable var model: SettingsModel

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("Enter a linking code").font(.headline)
            Text("On a linked machine, open Settings › Files and choose Show code.")
                .fixedSize(horizontal: false, vertical: true)
            TextField("Linking code", text: $model.enteredCode).font(.body.monospaced())
            if let problem = model.codeProblem {
                Label(problem, systemImage: "exclamationmark.triangle")
                    .fixedSize(horizontal: false, vertical: true)
            }
            HStack {
                Spacer()
                Button("Cancel", role: .cancel) { model.isEnteringCode = false }.keyboardShortcut(.cancelAction)
                Button("Link this Mac") { model.link() }
                    .keyboardShortcut(.defaultAction)
                    .disabled(model.enteredCode.allSatisfy(\.isWhitespace))
            }
        }
        .padding(20)
        .frame(width: 480)
    }
}
