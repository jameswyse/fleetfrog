import Foundation
import Testing
@testable import MobileNavigation

private let coast = LibraryEntry(id: "f", name: "Coast.pdf", project: nil, path: ["Tidebook", "Maps"], pinned: false,
                                 changedAt: "2026-12-31T00:00:00.000Z", folder: nil, contents: nil, previewUrl: nil, parent: "d")

private func edit(_ action: LibraryEdit.Action, of entry: LibraryEntry = coast) -> LibraryEdit { LibraryEdit(entry: entry, action: action) }

private func refusal(_ json: String, status: Int = 409) -> LibraryReply { LibraryReply(status: status, body: Data(json.utf8)) }

@MainActor private final class Pond {
    let place = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    var access = LibraryEditAccess.allowed
    var online = true
    var replies: [LibraryReply] = []
    var sent: [LibraryRequest] = []
    var savedWhenSent: [[LibraryRequest]] = []
    var changed: [LibraryRequest] = []
    var latest: LibraryEntry?
    var held = false

    func edits(signIn: String = "first") -> LibraryEdits {
        let unanswered = UnansweredEdits(place: place, signIn: signIn)
        return LibraryEdits(access: .hidden, unanswered: unanswered, service: .init(
            access: {
                guard self.online else { throw HubError.connection }
                return self.access
            },
            send: { request in
                self.sent.append(request)
                self.savedWhenSent.append(unanswered.waiting())
                while self.held { await Task.yield() }
                return self.replies.isEmpty ? .changed : self.replies.removeFirst()
            },
            latest: { _, _ in
                guard self.online else { throw HubError.connection }
                return self.latest
            },
            changed: { self.changed.append($0) }))
    }

    func leave(_ request: LibraryRequest, signIn: String = "first") { UnansweredEdits(place: place, signIn: signIn).add(request) }
    func waiting(signIn: String = "first") -> [LibraryRequest] { UnansweredEdits(place: place, signIn: signIn).waiting() }
}

private func sentBody(_ request: LibraryRequest) throws -> NSDictionary {
    try #require(JSONSerialization.jsonObject(with: JSONEncoder().encode(request.body)) as? NSDictionary)
}

private func expected(_ json: String) throws -> NSDictionary {
    try #require(JSONSerialization.jsonObject(with: Data(json.utf8)) as? NSDictionary)
}

@Test(arguments: [
    (LibraryEdit.Action.pin(true), #"{"_tag":"Pin","id":"f","pinned":true}"#),
    (.details(name: "Shore.pdf", description: nil), #"{"_tag":"Rename","id":"f","name":"Shore.pdf","was":"Coast.pdf"}"#),
    (.details(name: "Coast.pdf", description: "2026 survey"), #"{"_tag":"Describe","id":"f","description":"2026 survey","was":null}"#),
    (.move(to: .folder("d2"), name: "Charts"), #"{"_tag":"Move","id":"f","to":{"folder":"d2"},"was":"d"}"#),
    (.move(to: .project("p2"), name: "Reef"), #"{"_tag":"Move","id":"f","to":{"project":"p2"},"was":"d"}"#),
    (.move(to: .top, name: ""), #"{"_tag":"Move","id":"f","to":null,"was":"d"}"#),
    (.archive, #"{"_tag":"Archive","id":"f"}"#),
    (.restore, #"{"_tag":"Unarchive","id":"f"}"#),
    (.trash, #"{"_tag":"Trash","id":"f"}"#),
]) func editsAreSentInTheHubsWords(action: LibraryEdit.Action, step: String) throws {
    let request = LibraryRequest(edit: edit(action))
    #expect(try sentBody(request) == expected(#"{"change":"\#(request.id)","steps":[\#(step)]}"#))
    #expect(request.id == request.id.lowercased())
}

@Test func clearingADescriptionSendsNull() throws {
    var described = coast
    described.description = "2026 survey"
    let request = LibraryRequest(id: "c", edit: edit(.details(name: "Shore.pdf", description: nil), of: described))
    #expect(try sentBody(request) == expected("""
    {"change":"c","steps":[{"_tag":"Rename","id":"f","name":"Shore.pdf","was":"Coast.pdf"},
     {"_tag":"Describe","id":"f","description":null,"was":"2026 survey"}]}
    """))
}

@MainActor @Test func aSuccessfulEditOffersUndoWithTheSameChange() async throws {
    let pond = Pond(), edits = pond.edits()
    await edits.run(edit(.trash))
    let notice = try #require(edits.notice)
    #expect(notice.text == "Moved to Trash" && notice.fades)
    #expect(edits.update?.settled == true && edits.update?.edit?.applied(to: coast) == nil)
    #expect(pond.savedWhenSent == [pond.sent] && pond.waiting().isEmpty)
    pond.replies = [.lost]
    await edits.press(notice)
    let retry = try #require(edits.notice)
    #expect(retry.button?.label == "Try again" && !retry.fades)
    await edits.press(retry)
    #expect(pond.sent.count == 3 && pond.sent[1] == pond.sent[2] && pond.sent[1].id != pond.sent[0].id)
    #expect(try sentBody(pond.sent[2]) == expected(#"{"change":"\#(pond.sent[1].id)","undo":"\#(pond.sent[0].id)"}"#))
    #expect(edits.notice == nil && edits.update?.edit == nil)
}

@MainActor @Test func tryingTheSameEditAgainReusesItsID() async {
    let pond = Pond(), edits = pond.edits()
    pond.replies = [.lost, .lost]
    _ = await edits.perform(edit(.details(name: "Shore.pdf", description: nil)))
    _ = await edits.perform(edit(.details(name: "Shore.pdf", description: nil)))
    _ = await edits.perform(edit(.details(name: "Reef.pdf", description: nil)))
    #expect(pond.sent[0].id == pond.sent[1].id)
    #expect(pond.sent[1].id != pond.sent[2].id)
    #expect(pond.waiting().isEmpty)
}

@MainActor @Test func pinsShowStraightAwayAndGoBackWhenRefused() async {
    let pond = Pond(), edits = pond.edits()
    pond.replies = [.changed, refusal(#"{"reason":"Strange"}"#)]
    await edits.run(edit(.pin(true)))
    #expect(edits.update?.edit?.applied(to: coast)?.pinned == true && edits.notice == nil)
    await edits.run(edit(.pin(true)))
    #expect(edits.update?.edit?.applied(to: coast)?.pinned == false)
    #expect(edits.notice?.text == "Couldn't change the Library.")
}

@MainActor @Test func sharingIsAskedOnceAndSentWithEveryClient() async throws {
    let pond = Pond(), edits = pond.edits()
    pond.replies = [refusal(#"{"reason":"ConfirmSharing","items":[{"id":"f","name":"Coast.pdf"}],"clients":[{"id":"g1","label":"Barn helper"},{"id":"g2","label":null}]}"#)]
    guard case .sharing(let question) = await edits.perform(edit(.move(to: .project("p2"), name: "Reef"))) else {
        Issue.record("Expected a question")
        return
    }
    #expect(question.message == "Barn helper, Unnamed client will gain access to Coast.pdf.")
    #expect(pond.sent[0].accepted == nil && edits.notice == nil)
    #expect(await edits.agree(to: question) == .done)
    #expect(pond.sent[1].id == pond.sent[0].id && pond.sent[1].accepted == ["g1", "g2"])
    #expect(edits.notice?.text == "Moved to Reef")
}

@MainActor @Test func aReadOnlySignInOffersToConnectAgain() async {
    let pond = Pond(), edits = pond.edits()
    await edits.check()
    #expect(edits.ready)
    pond.replies = [refusal(#"{"reason":"SignInAgain"}"#, status: 403)]
    await edits.run(edit(.archive))
    #expect(edits.access == .readOnly && !edits.ready)
    #expect(edits.notice?.button == .connect("Connect again"))
}

@MainActor @Test func losingTheHubTurnsEditsOffUntilItAnswers() async {
    let pond = Pond(), edits = pond.edits()
    await edits.check()
    pond.online = false
    await edits.check()
    #expect(edits.access == .allowed && !edits.ready)
    pond.online = true
    await edits.check()
    #expect(edits.ready)
}

@MainActor @Test func anEditCutOffByClosingTheAppIsSentAgainOnce() async {
    let pond = Pond()
    let cutOff = LibraryRequest(edit: edit(.move(to: .folder("d2"), name: "Charts")))
    pond.leave(cutOff)
    pond.replies = [refusal(#"{"reason":"NameTaken","name":"Coast.pdf"}"#)]
    let reopened = pond.edits()
    await reopened.check()
    await reopened.check()
    #expect(pond.sent == [cutOff] && pond.waiting().isEmpty)
    #expect(reopened.notice?.text == "Couldn't move Coast.pdf to Charts. This folder already contains \"Coast.pdf\". Choose a different name or location.")
}

@MainActor @Test func anEditLostAgainAfterClosingTheAppIsOfferedOnceAndForgotten() async throws {
    let pond = Pond()
    let cutOff = LibraryRequest(edit: edit(.pin(false)))
    pond.leave(cutOff)
    let edits = pond.edits()
    pond.replies = [.lost]
    await edits.check()
    #expect(edits.notice?.text == "Couldn't unpin Coast.pdf. Check your connection and try again.")
    #expect(pond.waiting().isEmpty)
    await edits.press(try #require(edits.notice))
    #expect(pond.sent == [cutOff, cutOff] && edits.notice == nil)
}

@MainActor @Test func aSecondTapWhileAnEditIsBeingSentDoesNothing() async {
    let pond = Pond(), edits = pond.edits()
    pond.held = true
    let first = Task { await edits.run(edit(.trash)) }
    while pond.sent.isEmpty { await Task.yield() }
    await edits.run(edit(.trash))
    pond.held = false
    await first.value
    #expect(pond.sent.count == 1 && edits.notice?.text == "Moved to Trash")
}

@MainActor @Test func aTrashStaysUnfinishedUntilUndoIsNoLongerPossible() async throws {
    let pond = Pond(), edits = pond.edits()
    await edits.run(edit(.trash))
    var folder = coast
    folder.pinned = true
    await edits.run(edit(.pin(false), of: folder))
    #expect(edits.unfinishedTrash == [edit(.trash)])
    pond.replies = [.lost]
    await edits.press(try #require(edits.notice))
    #expect(edits.unfinishedTrash == [edit(.trash)] && edits.notice?.button?.label == "Try again")
    await edits.press(try #require(edits.notice))
    #expect(edits.unfinishedTrash.isEmpty)
    await edits.run(edit(.trash))
    edits.dismiss(try #require(edits.notice))
    #expect(edits.unfinishedTrash.isEmpty)
}

@MainActor @Test func aTrashCutOffByClosingTheAppIsUnfinishedFromTheStart() async {
    let pond = Pond()
    pond.leave(LibraryRequest(edit: edit(.trash)))
    let edits = pond.edits()
    #expect(edits.unfinishedTrash == [edit(.trash)])
    await edits.check()
    #expect(edits.unfinishedTrash == [edit(.trash)] && edits.notice?.text == "Moved to Trash")
    pond.leave(LibraryRequest(edit: edit(.trash)))
    pond.access = .readOnly
    let readOnly = pond.edits()
    await readOnly.check()
    #expect(readOnly.unfinishedTrash.isEmpty)
}

@MainActor @Test func everyFailureAfterClosingTheAppIsSaidTogether() async {
    let pond = Pond()
    pond.leave(LibraryRequest(edit: edit(.move(to: .folder("d2"), name: "Charts"))))
    pond.leave(LibraryRequest(edit: edit(.archive)))
    pond.replies = [.lost, .changed]
    let edits = pond.edits()
    await edits.check()
    #expect(edits.notice?.text == "Couldn't move Coast.pdf to Charts. Check your connection and try again.")
    pond.leave(LibraryRequest(edit: edit(.trash)))
    pond.leave(LibraryRequest(edit: edit(.archive)))
    pond.replies = [refusal(#"{"reason":"Strange"}"#), refusal(#"{"reason":"Strange"}"#)]
    let reopened = pond.edits()
    await reopened.check()
    #expect(reopened.notice?.text == "Couldn't move Coast.pdf to the Trash. Couldn't change the Library. Couldn't archive Coast.pdf. Couldn't change the Library.")
}

@MainActor @Test func quickPinTapsAllCount() async {
    let pond = Pond(), edits = pond.edits()
    var pinned = coast
    pinned.pinned = true
    pond.held = true
    let taps = [edit(.pin(true)), edit(.pin(false), of: pinned), edit(.pin(true))].map { tap in Task { await edits.run(tap) } }
    while pond.sent.isEmpty { await Task.yield() }
    pond.held = false
    for tap in taps { await tap.value }
    #expect(pond.sent.map(\.edit.action) == [.pin(true), .pin(false), .pin(true)])
}

@MainActor @Test func pinningAgainClearsTheEarlierFailure() async {
    let pond = Pond(), edits = pond.edits()
    pond.replies = [.lost]
    await edits.run(edit(.pin(true)))
    #expect(edits.notice?.button?.label == "Try again")
    await edits.run(edit(.pin(true)))
    #expect(edits.notice == nil)
}

@MainActor @Test func anEndedSignInIsNotShownAsOffline() async {
    let edits = LibraryEdits(access: .allowed, unanswered: UnansweredEdits(place: URL.temporaryDirectory.appending(path: UUID().uuidString), signIn: "first"),
                             service: .init(access: { throw HubError.expired }, send: { _ in .ended }, latest: { _, _ in nil }, changed: { _ in }))
    await edits.check()
    #expect(edits.ready)
}

@Test func trashingOrArchivingAFolderTakesItsFilesOffTheScreen() {
    let maps = LibraryEntry(id: "d", name: "Maps", project: nil, path: ["Tidebook"], pinned: false, changedAt: coast.changedAt,
                            folder: .init(keepTogether: false, files: 1), contents: nil, previewUrl: nil)
    let other = LibraryEntry(id: "g", name: "Maps", project: nil, path: ["Tidebook"], pinned: false, changedAt: coast.changedAt,
                             folder: nil, contents: nil, previewUrl: nil)
    let project = LibraryEntry(id: "h", name: "Coast.pdf", project: "p1", path: coast.path, pinned: false, changedAt: coast.changedAt,
                               folder: nil, contents: nil, previewUrl: nil)
    for action in [LibraryEdit.Action.trash, .archive] {
        #expect(edit(action, of: maps).applied(to: project) == project)
        #expect(edit(action, of: maps).applied(to: coast) == nil)
        #expect(edit(action, of: maps).applied(to: other) == other)
    }
    #expect(edit(.pin(true), of: maps).applied(to: coast) == coast)
}

@MainActor @Test func anEditFromAnotherSignInIsNeverSent() async {
    let pond = Pond()
    pond.leave(LibraryRequest(edit: edit(.trash)))
    let edits = pond.edits(signIn: "second")
    await edits.check()
    #expect(pond.sent.isEmpty && edits.notice == nil)
    #expect(pond.waiting().isEmpty)
}

@MainActor @Test func undoingIntoAnotherProjectOffersToMoveBack() async throws {
    let pond = Pond(), edits = pond.edits()
    await edits.run(edit(.move(to: .project("p2"), name: "Reef")))
    pond.replies = [refusal(#"{"reason":"InAnotherProject","entries":[{"id":"f","name":"Coast.pdf","project":"Tidebook","to":{"folder":"d","path":["Tidebook","Maps"]}}]}"#)]
    await edits.press(try #require(edits.notice))
    let notice = try #require(edits.notice)
    #expect(notice.text == "Undo can't move Coast.pdf back to Tidebook. Move it there yourself to check who can open it.")
    var moved = coast
    moved.parent = "reef"
    pond.latest = moved
    pond.online = false
    await edits.press(notice)
    let unreachable = try #require(edits.notice)
    #expect(unreachable.text == "Couldn't change the Library. Check your connection and try again." && unreachable.button == notice.button)
    pond.online = true
    await edits.press(unreachable)
    #expect(pond.sent.last?.edit.steps == [.move("f", .folder("d"), was: "reef")])
    #expect(edits.notice?.text == "Moved to Maps")
}

@Test(arguments: [(200, "", "changed"), (401, "", "ended"), (503, "busy", "lost"), (400, "", "refused"), (404, "", "refused"), (403, #"{"reason":"NotAllowed"}"#, "refused")])
func repliesAreSortedByWhatTheyMean(status: Int, body: String, meaning: String) {
    #expect("\(LibraryReply(status: status, body: Data(body.utf8)))".hasPrefix(meaning))
}

@MainActor @Test func rereadingKeepsEveryPageThatWasOpen() async {
    var names = ["a", "b", "c", "d", "e"]
    let pager = LibraryPager { cursor in
        let start = cursor.flatMap(Int.init) ?? 0
        let end = min(start + 2, names.count)
        return LibraryPage(rows: names[start..<end].map { madeUpEntry($0) }, next: end < names.count ? String(end) : nil)
    }
    await pager.reload()
    await pager.loadMore()
    names.insert("aa", at: 1)
    await pager.reread()
    #expect(pager.rows?.map(\.id) == ["a", "aa", "b", "c"] && pager.next == "4")
    pager.apply(edit(.trash, of: madeUpEntry("b")))
    #expect(pager.rows?.map(\.id) == ["a", "aa", "c"])
}

@Test func onlyAProjectsOwnFolderIsFixed() {
    func entry(path: [String], project: String?) -> LibraryEntry {
        LibraryEntry(id: "d", name: "Tidebook", project: project, path: path, pinned: false, changedAt: "",
                     folder: .init(keepTogether: false, files: 1), contents: nil, previewUrl: nil)
    }
    #expect(entry(path: [], project: "p").isProjectFolder)
    #expect(!entry(path: ["Tidebook"], project: "p").isProjectFolder)
    #expect(!entry(path: [], project: nil).isProjectFolder)
}

@MainActor @Test func foldersThatSwappedPlacesDoNotRepeatForever() async {
    func folder(_ id: String, in parent: String?) -> LibraryEntry {
        LibraryEntry(id: id, name: id, project: nil, path: parent.map { [$0] } ?? [], pinned: false, changedAt: coast.changedAt,
                     folder: .init(keepTogether: false, files: 0), contents: nil, previewUrl: nil, parent: parent)
    }
    var inside: [String?: [LibraryEntry]] = [nil: [folder("A", in: nil)], "A": [folder("B", in: "A")], "B": []]
    var held: String?
    let folders = LibraryFolders { place, _ in
        while let waiting = held, waiting == place { await Task.yield() }
        return LibraryPage(rows: inside[place] ?? [], next: nil)
    }
    await folders.reload()
    folders.appeared(folder("A", in: nil))
    await folders.toggle(folder("A", in: nil))
    await folders.toggle(folder("A", in: nil))
    inside = [nil: [folder("B", in: nil)], "A": [], "B": [folder("A", in: "B")]]
    held = "A"
    await folders.reload()
    await folders.toggle(folder("B", in: nil))
    let opening = Task { await folders.toggle(folder("A", in: "B")) }
    while !folders.expanded.contains("A") { await Task.yield() }
    #expect(folders.rows.map(\.id) == ["/B", "/B/A"])
    held = nil
    await opening.value
    #expect(folders.rows.map(\.id) == ["/B", "/B/A", "/B/A/empty"])
}

@Test func anUnansweredEditOnlyExplainsItsOwnChange() {
    func entry(name: String = "Coast.pdf", description: String? = nil, parent: String?, project: String? = nil, path: [String] = ["Tidebook", "Maps"]) -> LibraryEntry {
        LibraryEntry(id: "f", name: name, project: project, path: path, pinned: false, changedAt: coast.changedAt,
                     folder: nil, contents: nil, previewUrl: nil, parent: parent, description: description)
    }
    let moved = edit(.move(to: .folder("b"), name: "Charts"))
    #expect(moved.explains(coast) && moved.explains(entry(parent: "b")) && !moved.explains(entry(parent: "c")))
    let toProject = edit(.move(to: .project("p2"), name: "Reef"))
    #expect(toProject.explains(entry(parent: "r", project: "p2", path: ["Reef"])))
    #expect(!toProject.explains(entry(parent: "s", project: "p2", path: ["Reef", "Surveys"])))
    let renamed = edit(.details(name: "Shore.pdf", description: nil))
    #expect(renamed.explains(coast) && renamed.explains(entry(name: "Shore.pdf", parent: "d")))
    #expect(!renamed.explains(entry(name: "Reef.pdf", parent: "d")) && !renamed.explains(entry(description: "2026 survey", parent: "d")))
}

@Test func aTrashedFileStaysHiddenUntilTheHubConfirmsIt() {
    let trash = edit(.trash)
    #expect([trash].stillHiding([coast], unfinished: []) == [trash])
    #expect([trash].stillHiding([], unfinished: [trash]) == [trash])
    #expect([trash].stillHiding([], unfinished: []).isEmpty)
}
