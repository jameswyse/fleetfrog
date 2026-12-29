import Foundation

struct Fleet: Decodable {
    let machines: [Machine]
    let requests: [Review]
    let alerts: [FleetAlert]

    struct Machine: Decodable, Identifiable {
        let id, name, hostname, os, agent: String
        let online, outdated: Bool
        let processor, sampledAt: String?
        let memory, usedMemory, cpu, gpu, temperature: Double?
        let disks: [Disk]

        var status: String? {
            if !online { return "Offline" }
            if outdated { return "Update available" }
            if let used = disks.first?.share, used >= 0.9 {
                return "Disk " + used.formatted(.percent.precision(.fractionLength(0)))
            }
            return nil
        }

        var icon: String {
            if os.hasPrefix("macOS") {
                return name.localizedCaseInsensitiveContains("book") ? "laptopcomputer" : "macstudio"
            }
            return "server.rack"
        }
    }

    struct Disk: Decodable {
        let name: String
        let totalBytes, freeBytes: Double
        var share: Double { totalBytes > 0 ? 1 - freeBytes / totalBytes : 0 }
    }

    struct Review: Decodable, Identifiable {
        let id, action, name: String
        let title, machine, client: String?
        var subject: String { title ?? name }
    }

    struct FleetAlert: Decodable, Identifiable {
        let id, title, detail: String
        let machineId: String?
    }
}
