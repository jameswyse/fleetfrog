import Foundation

enum Dashboard {
    static let agents = read("agent-names")
    static let icons = read("project-icons")

    private static func read(_ name: String) -> [String: String] {
        guard let url = Bundle.main.url(forResource: name, withExtension: "json"),
              let data = try? Data(contentsOf: url),
              let values = try? JSONDecoder().decode([String: String].self, from: data) else { return [:] }
        return values
    }

    static func drawing(_ device: String) -> String? {
        device.wholeMatch(of: /[a-z0-9-]{1,64}/) == nil ? nil : "device_" + device.replacing("-", with: "_")
    }

    static func picture(_ icon: String) -> Data? {
        let prefix = "data:image/png;base64,"
        guard icon.hasPrefix(prefix + "iVBORw0KGgoAAAANSUhEUgAAAEAAAABA"), icon.utf8.count <= 32768,
              let data = Data(base64Encoded: String(icon.dropFirst(prefix.count))) else { return nil }
        return data
    }
}
