import Foundation

struct ProjectOverview: Decodable {
    let links: [Issues.Link]
    let counts: Counts
    let pullRequestsPartial: Bool
    let openProblem: Issues.Problem?

    struct Counts: Decodable {
        let repositories, problems, openProblems, workarounds: Int
        let pullRequests: Int?
    }
}

struct ProjectPage<Row: Decodable>: Decodable {
    let rows: [Row]
    let total: Int
    let partial: Bool?

    var lastPage: Int { total > 0 ? (total - 1) / 50 : 0 }
}

struct ProjectRepo: Decodable, Identifiable {
    let repository, label: String
    let url, defaultBranch: String?
    let copies: [Copy]
    var id: String { repository }

    struct Copy: Decodable, Identifiable {
        let id, machineId, machine, path: String
        let branch, observedAt: String?
        let online, archived, unavailable: Bool
        let dirty: Bool?
        let ahead, behind, conflicts: Int?

        var state: [String] {
            if unavailable { return ["Unavailable"] }
            if archived { return ["Archived"] }
            var parts = [String]()
            if let conflicts, conflicts > 0 {
                parts.append(conflicts == 1 ? "1 conflict" : "\(conflicts) conflicts")
            }
            if dirty == true { parts.append("Uncommitted changes") }
            if let ahead, ahead > 0 { parts.append("\(ahead) to push") }
            if let behind, behind > 0 { parts.append("\(behind) to pull") }
            if !parts.isEmpty { return parts }
            guard dirty == false else { return ["Status unavailable"] }
            return [ahead == 0 && behind == 0 && conflicts == 0 ? "Up to date" : "No uncommitted changes"]
        }
    }
}

func projectLink(_ value: String?) -> URL? {
    guard let value, let url = URL(string: value), url.scheme?.lowercased() == "https",
          let host = url.host, !host.isEmpty, url.user == nil, url.password == nil else { return nil }
    return url
}
