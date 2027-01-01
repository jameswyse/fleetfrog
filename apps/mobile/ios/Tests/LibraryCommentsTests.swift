import Foundation
import Testing
@testable import MobileNavigation

private func comment(_ id: String, _ text: String, resolved: Bool = false) -> LibraryComment {
    LibraryComment(id: id, version: 3, text: text, at: "2027-01-01T12:00:00.000Z", editedAt: nil,
                   resolvedAt: resolved ? "2027-01-01T13:00:00.000Z" : nil, by: nil)
}

@MainActor private final class Notes {
    var rows: [LibraryComment] = []
    var sent: [NewComment] = []
    var kept: CommentDraft?
    var keptWhenSent: [CommentDraft?] = []
    var failures: [LibraryReply] = []
    var arrivesAnyway = false
    var heldList: [LibraryComment]?
    var knowsTheAccount = true

    func comments() -> LibraryComments { LibraryComments(service) }

    var service: LibraryComments.Service {
        .init(
            load: {
                self.knowsTheAccount = true
                if let old = self.heldList {
                    while self.heldList != nil { await Task.yield() }
                    return .comments(old)
                }
                return self.failures.isEmpty ? .comments(self.rows) : .failed(self.failures.removeFirst())
            },
            add: { new in
                self.sent.append(new)
                self.keptWhenSent.append(self.kept)
                let fails = !self.failures.isEmpty
                if !fails || self.arrivesAnyway, !self.rows.contains(where: { $0.id == new.comment }) { self.rows.append(comment(new.comment, new.text)) }
                return fails ? .failed(self.failures.removeFirst()) : .comments(self.rows)
            },
            resolve: { id, resolved in
                if !self.failures.isEmpty { return .failed(self.failures.removeFirst()) }
                self.rows = self.rows.map { $0.id == id ? comment(id, $0.text, resolved: resolved) : $0 }
                return .comments(self.rows)
            },
            draft: { self.knowsTheAccount ? self.kept : nil },
            keep: { self.kept = $0 })
    }
}

@Test func commentsAreReadAsTheHubSendsThem() throws {
    let body = #"{"rows":[{"id":"m1","version":null,"text":"Check the scale","at":"2027-01-01T12:00:00.000Z","editedAt":null,"resolvedAt":null,"by":"Claude"}]}"#
    guard case .comments(let rows) = CommentsReply(status: 200, body: Data(body.utf8)) else { Issue.record("not read"); return }
    #expect(rows == [LibraryComment(id: "m1", version: nil, text: "Check the scale", at: "2027-01-01T12:00:00.000Z", editedAt: nil, resolvedAt: nil, by: "Claude")])
}

@MainActor @Test func aHalfWrittenCommentIsThereAfterLeaving() async {
    let notes = Notes(), first = notes.comments()
    first.write("Check the")
    while notes.kept?.text != "Check the" { await Task.yield() }
    let again = notes.comments()
    await again.load()
    #expect(again.draft.text == "Check the")
    await again.send(version: 3)
    while notes.kept?.text != "" { await Task.yield() }
    #expect(again.draft.text.isEmpty && again.open.map(\.text) == ["Check the"])
}

@MainActor @Test func aCommentWithoutAnAnswerIsSentAgainWithTheSameID() async {
    let notes = Notes(), comments = notes.comments()
    comments.write("Check the scale ")
    notes.failures = [.lost]
    await comments.send(version: 3)
    #expect(comments.problem == "Couldn't add the comment. Try again.")
    #expect(comments.draft.text == "Check the scale " && notes.keptWhenSent.first??.unansweredText == "Check the scale")
    await comments.send(version: 3)
    #expect(Set(notes.sent.map(\.comment)).count == 1 && notes.sent.count == 2)
    #expect(comments.open.count == 1 && comments.draft.text.isEmpty && comments.problem == nil)
}

@MainActor @Test func aCommentThatArrivedBeforeTheAppClosedIsNotSentTwice() async {
    let notes = Notes(), comments = notes.comments()
    comments.write("Check the scale")
    notes.failures = [.lost, .lost]
    notes.arrivesAnyway = true
    await comments.send(version: 3)
    let reopened = notes.comments()
    await reopened.load()
    #expect(reopened.draft.text.isEmpty && reopened.open.count == 1)
}

@MainActor @Test func changingTheWordsAfterALostReplyShowsTheEarlierComment() async {
    let notes = Notes(), comments = notes.comments()
    comments.write("Check the scale")
    notes.failures = [.lost, .lost]
    notes.arrivesAnyway = true
    await comments.send(version: 3)
    comments.write("Check the scale and the key")
    await comments.send(version: 3)
    #expect(comments.problem == "Your earlier comment was added. Send again to add this one." && notes.sent.count == 1)
    #expect(comments.draft.text == "Check the scale and the key")
    await comments.send(version: 3)
    #expect(comments.open.map(\.text) == ["Check the scale", "Check the scale and the key"])
}

@MainActor @Test func aRefusedCommentKeepsItsWordsAndGetsANewID() async {
    let notes = Notes(), comments = notes.comments()
    comments.write("Check the scale")
    notes.failures = [.readOnly]
    await comments.send(version: 3)
    #expect(comments.isReadOnly && comments.draft.text == "Check the scale" && comments.draft.unansweredText == nil)
    await comments.send(version: 3)
    #expect(Set(notes.sent.map(\.comment)).count == 2)
}

@MainActor @Test func resolvingFoldsACommentAwayAndFailingBringsItBack() async {
    let notes = Notes(), comments = notes.comments()
    notes.rows = [comment("m1", "Check the scale"), comment("m2", "Fix the key")]
    await comments.load()
    await comments.resolve(notes.rows[0], true)
    #expect(comments.open.map(\.id) == ["m2"] && comments.resolved.map(\.id) == ["m1"])
    await comments.resolve(notes.rows[0], false)
    #expect(comments.open.map(\.id) == ["m1", "m2"])
    notes.failures = [.lost]
    await comments.resolve(notes.rows[1], true)
    #expect(comments.open.count == 2 && comments.problem == "Couldn't resolve the comment. Try again.")
}

@MainActor @Test func longCommentsAreNotSent() async {
    let notes = Notes(), comments = notes.comments()
    comments.write(String(repeating: "a", count: 10_001))
    await comments.send(version: nil)
    #expect(notes.sent.isEmpty && comments.isTooLong && !comments.canSend && comments.draft.text.count == 10_001)
}

@Test func draftsStayWithTheAccountAndGoWhenTheDeviceIsDisconnected() async throws {
    let root = URL.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: root) }
    let first = HubSignIn(origin: "https://pond.example", token: "one"), second = HubSignIn(origin: "https://pond.example", token: "two")
    let draft = CommentDraft(text: "Check the")
    let store = OfflineStore(root: root)
    try await store.signedIn(first, account: "kit", until: .distantFuture)
    await store.keep(draft, for: "f", first)
    #expect(await OfflineStore(root: root).draft(for: "f", first) == draft)
    await store.heard(.ended, from: first)
    #expect(await store.draft(for: "f", first) == nil)
    try await store.signedIn(second, account: "kit", until: .distantFuture)
    #expect(await store.draft(for: "f", second) == draft)
    await store.heard(.disconnected, from: second)
    try await store.signedIn(second, account: "kit", until: .distantFuture)
    #expect(await store.draft(for: "f", second) == nil)
}

@MainActor @Test func aListReadBeforeAChangeDoesNotUndoIt() async {
    let notes = Notes(), comments = notes.comments()
    notes.heldList = []
    let loading = Task { await comments.load() }
    await Task.yield()
    comments.write("Check the scale")
    await comments.send(version: 3)
    notes.heldList = nil
    await loading.value
    #expect(comments.open.map(\.text) == ["Check the scale"])
}

@MainActor @Test func aDraftFromAnotherTabIsPickedUp() async {
    let notes = Notes(), library = notes.comments(), project = notes.comments()
    await library.load()
    project.write("Check the")
    while notes.kept?.text != "Check the" { await Task.yield() }
    await library.load()
    #expect(library.draft.text == "Check the")
}

@MainActor @Test func aDraftIsThereOnceTheHubSaysWhoIsSignedIn() async {
    let notes = Notes(), comments = notes.comments()
    notes.kept = CommentDraft(text: "Check the")
    notes.knowsTheAccount = false
    await comments.load()
    #expect(comments.draft.text == "Check the")
}

@MainActor @Test func typingKeepsAFailedLoadOnScreen() async {
    let notes = Notes(), comments = notes.comments()
    notes.failures = [.lost]
    await comments.load()
    comments.write("C")
    #expect(comments.rows == nil && comments.loadProblem == "Can't reach the hub. Check your connection.")
}

@MainActor @Test(arguments: [("LibraryItemUnavailable", "Couldn't add the comment. This item is no longer available."), ("IdUsed", "Couldn't add the comment. Try again.")])
func refusedCommentsSayWhatIsKnown(reason: String, problem: String) async {
    let notes = Notes(), comments = notes.comments()
    comments.write("Check the scale")
    notes.failures = [.refused(LibraryRefusal(reason: reason))]
    await comments.send(version: 3)
    #expect(comments.problem == problem)
}

@MainActor @Test func aCommentThatArrivedWithoutAReplyIsNotAnError() async {
    let notes = Notes(), comments = notes.comments()
    notes.arrivesAnyway = true
    notes.failures = [.lost]
    comments.write("Check the scale")
    await comments.send(version: 3)
    #expect(comments.problem == nil && comments.open.map(\.text) == ["Check the scale"] && comments.draft.text.isEmpty)
    #expect(comments.added == notes.sent[0].comment)
}

@MainActor @Test func losingTheConnectionSaysOnlyThat() async {
    let notes = Notes(), comments = notes.comments()
    notes.failures = [.lost, .lost]
    comments.write("Check the scale")
    await comments.send(version: 3)
    #expect(comments.problem == nil && comments.loadProblem == LibraryComments.unreachable && comments.draft.text == "Check the scale")
    await comments.send(version: 3)
    #expect(comments.loadProblem == nil && Set(notes.sent.map(\.comment)).count == 1 && comments.open.count == 1)
}

@MainActor @Test func aListFromTheHubClearsAnEarlierFailedLoad() async {
    let notes = Notes(), comments = notes.comments()
    notes.failures = [.lost]
    await comments.load()
    #expect(comments.loadProblem != nil)
    comments.write("Check the scale")
    await comments.send(version: 3)
    #expect(comments.loadProblem == nil && comments.problem == nil)
}

@MainActor @Test func everyScreenSharesAnItemsDraft() {
    let notes = Notes(), items = CommentsByItem { _ in notes.service }
    items["a"].write("Check the scale")
    #expect(items["a"].draft.text == "Check the scale" && items["b"].draft.text.isEmpty)
}

@MainActor @Test(arguments: [true, false]) func aResolveThatWorkedWithoutAReplyIsNotAnError(_ resolved: Bool) async {
    let notes = Notes(), comments = notes.comments()
    let shown = comment("m1", "Check the scale", resolved: !resolved)
    notes.rows = [shown]
    await comments.load()
    notes.failures = [.lost]
    notes.rows = [comment("m1", "Check the scale", resolved: resolved)]
    await comments.resolve(shown, resolved)
    #expect(comments.problem == nil && comments.resolved.count == (resolved ? 1 : 0))
}

@MainActor @Test func aFailedResolveIsForgottenOnceAListShowsItWorked() async {
    let notes = Notes(), comments = notes.comments()
    notes.rows = [comment("m1", "Check the scale")]
    await comments.load()
    notes.failures = [.lost]
    await comments.resolve(notes.rows[0], true)
    #expect(comments.problem == "Couldn't resolve the comment. Try again.")
    await comments.load()
    #expect(comments.problem != nil)
    notes.rows = [comment("m1", "Check the scale", resolved: true)]
    await comments.load()
    #expect(comments.problem == nil)
}

@MainActor @Test func aRetryKeepsTheVersionItWasFirstSentFor() async {
    let notes = Notes(), comments = notes.comments()
    comments.write("Check the scale")
    notes.failures = [.lost]
    await comments.send(version: 3)
    let reopened = notes.comments()
    await reopened.load()
    await reopened.send(version: 4)
    #expect(notes.sent.map(\.version) == [3, 3])
    reopened.write("And the units")
    await reopened.send(version: 4)
    #expect(notes.sent.last?.version == 4)
}
