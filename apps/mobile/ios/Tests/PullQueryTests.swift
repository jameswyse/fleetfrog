import Foundation
import Testing
@testable import MobileNavigation

@Test func firstPageOptsIntoDetails() {
    #expect(PullQuery().parameters(detailed: true) == "?page=0&filter=all")
    #expect(PullQuery(page: 1, search: "  ").parameters(detailed: true) == "?page=1&filter=all")
    #expect(PullQuery(filter: .review).parameters(detailed: true) == "?page=0&filter=review")
}

@Test func olderHubsReceiveOnlyThePage() {
    #expect(PullQuery().parameters(detailed: false) == "?page=0")
    #expect(PullQuery(page: 2, search: "maps", filter: .blocked).parameters(detailed: false) == "?page=2")
}

@Test func pullSearchKeepsSpecialCharactersInOneQueryItem() throws {
    let query = PullQuery(page: 2, search: "  C++ | #18 & café  ", filter: .blocked)
    let url = try #require(URLComponents(string: "/pull-requests" + query.parameters(detailed: true)))
    #expect(url.queryItems == [
        URLQueryItem(name: "page", value: "2"),
        URLQueryItem(name: "filter", value: "blocked"),
        URLQueryItem(name: "q", value: "C++ | #18 & café")
    ])
    #expect(query.parameters(detailed: true).contains("C%2B%2B"))
}

private func pull(_ fields: [String: Any]) throws -> Pulls.Pull {
    let base: [String: Any] = [
        "label": "maps", "title": "Use tide map", "section": "opened", "number": 82,
        "branch": "offline", "stale": false, "draft": false
    ]
    let data = try JSONSerialization.data(withJSONObject: base.merging(fields) { _, value in value })
    return try JSONDecoder().decode(Pulls.Pull.self, from: data)
}

@Test func aFailedCheckAndAReviewerCanBothBlockMerging() throws {
    let row = try pull([
        "checks": "FAILURE", "reviewDecision": "CHANGES_REQUESTED", "mergeStateStatus": "BLOCKED",
        "reviewers": ["approved": [], "changesRequested": ["Jo"], "awaitingReview": [], "partial": false]
    ])
    #expect(row.blockers == ["Checks failed", "Jo requested changes"])
    #expect(try pull(["status": "changes-requested"]).blockers == ["Changes requested"])
    #expect(try pull(["status": "blocked", "checks": "SUCCESS", "actions": "failed"]).blockers == ["Actions failed"])
    #expect(try pull(["mergeStateStatus": "BLOCKED"]).blockers == ["Merge blocked on GitHub"])
}

@Test func olderPullsRemainSearchableWithoutDetails() throws {
    let row = try pull([:])
    let pulls = Pulls(rows: [row], total: 1, partial: false)
    #expect(row.comments == nil && row.reviewers == nil && row.additions == nil)
    #expect(pulls.matching("OFFLINE").first?.id == row.id)
    #expect(pulls.matching("maps #82").first?.id == row.id)
    #expect(pulls.matching("offline ").first?.id == row.id)
    #expect(pulls.matching("soil").isEmpty)
}

@Test func failedOptionalChecksDoNotBlockAnApproval() throws {
    let row = try pull(["checks": "FAILURE", "status": "approved", "mergeStateStatus": "UNSTABLE"])
    #expect(row.checkStatus == "FAILURE")
    #expect(row.blockers.isEmpty)
    #expect(row.state == "Approved")
}

@Test func assignedReviewsRemainVisibleWhenTheMergeStateChanges() throws {
    let row = try pull(["section": "review", "status": "conflicts"])
    #expect(row.headline == "Merge conflicts · Review requested")
    #expect(try pull(["section": "review", "stale": true]).headline == "Out of date · Review requested")
    #expect(try pull(["section": "review", "status": "your-review"]).headline == "Review requested")
}

@Test func onlyDifferentCheckOutcomesNeedTwoRows() throws {
    let row = try pull(["checks": "SUCCESS", "actions": "failed", "status": "blocked"])
    #expect(row.checkStatus == "failed")
    #expect(row.checkResults == ["SUCCESS", "failed"])
    #expect(try pull(["checks": "FAILURE", "actions": "failed"]).checkResults == ["FAILURE"])
    #expect(try pull(["checks": "PENDING", "actions": "running"]).checkResults == ["PENDING"])
    #expect(try pull([:]).checkResults == [nil])
}

@Test func blockedChecksDistinguishRunningFromPending() throws {
    for (key, value, label) in [("checks", "EXPECTED", "Checks pending"), ("checks", "PENDING", "Checks running"), ("actions", "running", "Actions running")] {
        let row = try pull(["mergeStateStatus": "BLOCKED", key: value])
        #expect(row.blockers == [label])
    }
}

@Test func checksAndConversationUseTheSuppliedGitHubPullRequest() throws {
    let url = "https://github.com/example/maps/pull/82"
    let row = try pull(["url": url])
    #expect(row.link?.absoluteString == url)
    #expect(row.checksLink?.absoluteString == url + "/checks")
    #expect(try pull(["url": "https://example.com/maps/pull/82"]).checksLink == nil)
    #expect(try pull(["url": "http://github.com/example/maps/pull/82"]).link == nil)
}
