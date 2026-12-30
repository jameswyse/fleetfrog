import Testing
@testable import MobileNavigation

private struct Account: Identifiable, Equatable {
    let id: String
    let revision: Int
}

private let first = Account(id: "a", revision: 1)
private let second = Account(id: "b", revision: 1)

@MainActor @Test func signInSurvivesInterruptionDuringFirstRead() async throws {
    var disk = [first]
    let store = SavedHubs(disk) { disk = $0 }
    try await store.connect(second, revoke: { Issue.record("Unexpected revocation") }) {
        #expect(disk == [second, first])
    }
}

@MainActor @Test func failedSignInRevokesOnlyTheUnsavedSession() async {
    struct Unavailable: Error {}
    let store = SavedHubs([first]) { _ in throw Unavailable() }
    var revoked = false
    do {
        try await store.connect(second, revoke: { revoked = true }) { Issue.record("Unexpected read") }
        Issue.record("Expected storage failure")
    } catch {
        #expect(error is Unavailable)
    }
    #expect(revoked)
    #expect(store.items == [first])
}

@Test func openSessionOutlivesRecentList() {
    for wide in [true, false] {
        #expect(splitItem([second], selection: first.id, wide: wide, retained: first) == first)
        #expect(splitItem([second], selection: second.id, wide: wide, retained: first) == second)
        #expect(splitItem([second], selection: nil, wide: wide, retained: first) == (wide ? second : nil))
    }
}

@Test func incompletePullRequestsRemainVisible() {
    #expect(pullNotice(partial: true, empty: false) == "Some pull requests may be missing.")
    #expect(pullNotice(partial: false, empty: false) == nil)
    #expect(pullNotice(partial: false, empty: true) == "No open pull requests")
}

@Test func compactListAndRegularDetail() {
    let rows = [first, second]
    #expect(splitItem(rows, selection: nil, wide: false) == nil)
    #expect(splitItem(rows, selection: nil, wide: true) == first)
    #expect(splitItem(rows, selection: second.id, wide: true) == second)
    #expect(splitItem(rows, selection: second.id, wide: false) == second)
    #expect(splitItem(rows, selection: "gone", wide: true) == nil)
    #expect(splitItem([Account](), selection: nil, wide: true) == nil)
}

@Test func windowsShareSelectionsAndIgnoreRemovalOfAnOldSignIn() throws {
    var disk = [first]
    let primary = SavedHubs(disk) { disk = $0 }
    let secondary = primary
    try primary.select(second)
    #expect(secondary.items == [second, first])
    let renewed = Account(id: first.id, revision: 2)
    try secondary.select(renewed)
    try primary.remove(first)
    #expect(disk == [renewed, second])
    try secondary.remove(renewed)
    #expect(primary.items == [second])
}

@Test func failedSaveLeavesTheCurrentHubAlone() {
    struct Unavailable: Error {}
    let store = SavedHubs([first]) { _ in throw Unavailable() }
    #expect(throws: Unavailable.self) { try store.select(second) }
    #expect(store.items == [first])
}
