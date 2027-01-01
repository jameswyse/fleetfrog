import AppKit

@main
struct CheckMessages {
    static func main() throws {
        let shown = try JSONDecoder().decode(Shown.self, from: FileHandle.standardInput.readDataToEndOfFile())
        let choices: [Choice] = [
            .permission(.management, shown.permissions["management"]!.on),
            .permission(.repositories, shown.permissions["repositories"]!.on),
            .permission(.containerControl, shown.permissions["container-control"]!.on),
            .permission(.containerCleanup, shown.permissions["container-cleanup"]!.on),
            .leaveOut("/Users/kermit/Pond \"2\""),
            .shareAgain("/Users/kermit/Lily pads"),
            .startAtLogin(false),
            .visible(shown.menuBar.visible),
            .icon(shown.menuBar.icon),
            .notifications(.alerts, false),
            .notifications(.resets, true),
            .limit("codex", true),
            .showLinks(!shown.files.linked),
            .showCode,
            .createCode,
            .link("a code"),
            .linkAgain,
            .unlink,
            .addFolder(.send, "/Users/kermit/Builds"),
            .addInbox,
            .removeFolder(.receive, "/Users/kermit/FleetFrog Inbox"),
            .start,
            .registerAndStart,
            .quit(cancelTransfer: false),
            .quit(cancelTransfer: true),
        ]

        for choice in choices {
            print(String(decoding: try JSONEncoder().encode(choice), as: UTF8.self))
        }
    }
}

@_cdecl("fleetfrog_settings")
public func settings(_: UnsafePointer<CChar>?) -> UnsafeMutablePointer<CChar> { strdup("") }

@_cdecl("fleetfrog_free_settings")
public func freeSettings(_ settings: UnsafeMutablePointer<CChar>) { free(settings) }

@_cdecl("fleetfrog_settings_closed")
public func settingsClosed() {}

@_cdecl("fleetfrog_frog")
public func frog(_: Bool) -> UnsafeMutableRawPointer { Unmanaged.passRetained(NSImage()).toOpaque() }

@_cdecl("fleetfrog_tool_mark")
public func toolMark(_: UnsafePointer<CChar>) -> UnsafeMutableRawPointer? { nil }

@_cdecl("fleetfrog_setup")
public func setup(_: UnsafePointer<CChar>?) -> UnsafeMutablePointer<CChar> { strdup("null") }
