import Foundation

struct Fleet: Decodable {
    let machines: [Machine]
    let groups: [Group]?
    let stats: Stats?

    struct Group: Decodable, Identifiable {
        let id, name: String
        let color, icon: String?
    }

    struct Stats: Decodable {
        let machines: Int
        let cpuCores, memoryBytes, diskBytes: Capacity
    }

    struct Capacity: Decodable {
        let machines: Int
        let total: Double?
    }

    func face(unavailable: Bool) -> String {
        if unavailable { return "frog_sleep" }
        if !requests.isEmpty { return "frog_ready" }
        if machines.contains(where: { !$0.online }) { return "frog_wait" }
        return alerts.isEmpty ? "frog_wink" : "frog_warn"
    }

    var online: String { "\(machines.filter(\.online).count) of \(machines.count) online" }
    let requests: [Review]
    let alerts: [FleetAlert]

    struct Machine: Decodable, Identifiable {
        let id, name, hostname, os, agent: String
        let online, outdated: Bool
        let picture, groupId, bootedAt: String?
        let runningAgents, repoProblems: Int?
        let repositories: [Repository]?
        struct Repository: Decodable {
            let label, reason: String
        }
        let processor, sampledAt: String?
        let memory, usedMemory, cpu, gpu, temperature: Double?
        let disks: [Disk]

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
