import Foundation

struct Pulls: Decodable {
    let rows: [Pull]
    let total: Int
    let partial: Bool

    func matching(_ query: String) -> [Pull] {
        let query = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !query.isEmpty else { return rows }
        return rows.filter { pull in
            [pull.title, pull.reference, pull.branch, pull.author ?? ""].contains { $0.localizedCaseInsensitiveContains(query) }
        }
    }

    struct Pull: Decodable, Identifiable {
        let label, title, branch, section: String
        let number: Int
        let checks, actions, author, url, status, updatedAt: String?
        let additions, deletions, comments: Int?
        let repository, openedAt, readAt, reviewDecision, mergeStateStatus: String?
        let reviewers: Reviewers?

        struct Reviewers: Decodable {
            let approved, changesRequested, awaitingReview: [String]
            let partial: Bool

            var hasDetails: Bool {
                partial || !approved.isEmpty || !changesRequested.isEmpty || !awaitingReview.isEmpty
            }
        }
        let copies: [Copy]?
        struct Copy: Decodable {
            let machine: String
            let state: String?
            let session: Recent.Session?
        }
        let draft, stale: Bool
        var id: String { "\(repository ?? label) #\(number)" }
        var reference: String { "\(label) #\(number)" }

        var checkStatus: String? {
            if checks == "FAILURE" || checks == "ERROR" { return checks }
            if actions == "failed" { return actions }
            if checks == "PENDING" || checks == "EXPECTED" { return checks }
            if actions == "running" { return actions }
            if checks == "SUCCESS" { return checks }
            return actions ?? checks
        }

        var checkResults: [String?] {
            guard let checks, let actions else { return [checkStatus] }
            switch (checks, actions) {
            case ("SUCCESS", "passed"), ("FAILURE", "failed"), ("ERROR", "failed"),
                 ("PENDING", "running"), ("EXPECTED", "running"):
                return [checks]
            default: return [checks, actions]
            }
        }

        var blockers: [String] {
            var reasons = [String]()
            if draft || mergeStateStatus == "DRAFT" { reasons.append("Still a draft") }
            let blocked = mergeStateStatus == "BLOCKED" || status == "blocked"
            if blocked {
                switch checkStatus {
                case "FAILURE", "ERROR": reasons.append("Checks failed")
                case "failed": reasons.append("Actions failed")
                case "EXPECTED": reasons.append("Checks pending")
                case "PENDING": reasons.append("Checks running")
                case "running": reasons.append("Actions running")
                default: break
                }
            }
            if mergeStateStatus == "DIRTY" || status == "conflicts" { reasons.append("Merge conflicts") }
            if mergeStateStatus == "BEHIND" || status == "behind" { reasons.append("Branch behind base") }
            if mergeStateStatus == "HAS_HOOKS" { reasons.append("Merge hooks required") }
            if reviewDecision == "CHANGES_REQUESTED" || status == "changes-requested" {
                if let names = reviewers?.changesRequested, !names.isEmpty {
                    reasons.append("\(names.formatted(.list(type: .and))) requested changes")
                } else {
                    reasons.append("Changes requested")
                }
            } else if reviewDecision == "REVIEW_REQUIRED" || status == "awaiting-review" {
                reasons.append("Review required")
            }
            if reasons.isEmpty && blocked { reasons.append("Merge blocked on GitHub") }
            return reasons
        }

        var state: String {
            if draft { return "Draft" }
            if status == "changes-requested" { return "Changes requested" }
            if status == "conflicts" { return "Merge conflicts" }
            if status == "blocked" { return "Blocked" }
            if status == "behind" { return "Behind base" }
            if status == "unknown" { return "Merge state unknown" }
            if status == "approved" { return "Approved" }
            if status == "ready" { return "Ready to merge" }
            if status == "awaiting-review" { return "Awaiting review" }
            if section == "review" || status == "your-review" { return "Review requested" }
            return "Open"
        }

        var headline: String {
            let label = stale ? "Out of date" : state
            if section == "review" && label != "Review requested" { return label + " · Review requested" }
            return label
        }

        var checksLink: URL? { link?.appending(path: "checks") }

        var link: URL? {
            guard let url, let link = URL(string: url), link.scheme == "https", link.host == "github.com",
                link.user == nil, link.password == nil, link.port == nil
            else { return nil }
            return link
        }
    }
}
