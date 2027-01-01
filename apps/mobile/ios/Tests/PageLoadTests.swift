import Foundation
import Testing
@testable import MobileNavigation

@MainActor @Test func failedReadsEndLoadingAndCanRetry() async throws {
    let page = PageLoad<Issues>()
    for error in [URLError(.timedOut), URLError(.cancelled), URLError(.notConnectedToInternet)] {
        await page.load { throw error }
        #expect(page.problem != nil)
    }
    await page.load { try JSONDecoder().decode(Issues.self, from: Data("{}".utf8)) }
    #expect(page.problem != nil)
    let markdown = String(repeating: "**Long Markdown** ", count: 350)
    let problems: [[String: Any]] = (1...100).map { index in
        ["id": String(index), "title": "Issue \(index)", "description": markdown, "reports": 1,
         "descriptionBlocks": [["kind": "paragraph", "spans": [["text": markdown]]]]]
    }
    let links = (1...6).map { ["id": String($0), "label": "Docs", "detail": "Guide"] }
    let reply = try JSONSerialization.data(withJSONObject: ["problems": problems, "more": 255, "links": links])
    await page.load { try JSONDecoder().decode(Issues.self, from: reply) }
    #expect(page.value?.problems.count == 100)
    #expect(page.value?.more == 255)
    #expect(page.value?.problems.last?.descriptionBlocks?.first?.spans.first?.text == markdown)
    #expect(page.value?.links?.count == 6)
    #expect(page.problem == nil)
}

@MainActor @Test func cancelledFirstReadEndsLoading() async {
    let page = PageLoad<Int>()
    let request = Task { await page.load { try Task.checkCancellation(); return 1 } }
    request.cancel()
    await request.value
    #expect(page.problem != nil)
    await page.load { 2 }
    #expect(page.value == 2)
}

@MainActor @Test func olderReadCannotOverwriteRefresh() async {
    let page = PageLoad<Int>()
    await page.load {
        await page.load { 2 }
        return 1
    }
    #expect(page.value == 2)
}

@MainActor @Test func refreshKeepsContentUntilReplacedAndClearsItOnSignOut() async {
    let page = PageLoad<Int>()
    await page.load { 1 }
    await page.load {
        #expect(page.value == 1)
        return 2
    }
    #expect(page.value == 2)
    await page.load { throw URLError(.notConnectedToInternet) }
    #expect(page.value == 2)
    #expect(page.problem != nil)
    await page.load {
        #expect(page.problem == nil)
        throw HubError.expired
    }
    #expect(page.value == nil)
    #expect(page.problem != nil)
}

@MainActor @Test func cancelledEarlierRequestCannotHideReopenedProject() async {
    let page = PageLoad<Int>()
    await page.load {
        await page.load { 1 }
        throw CancellationError()
    }
    #expect(page.value == 1)
    #expect(page.problem == nil)
}

@MainActor @Test func aRemovedItemStaysHiddenAfterAFailedRetry() async {
    let page = PageLoad<Int>()
    await page.load { 1 }
    await page.load { throw HubError.removed }
    #expect(page.value == nil && page.problem == HubError.removed.rawValue)
    await page.load { throw HubError.connection }
    #expect(page.value == nil && page.problem == HubError.connection.rawValue)
}

@MainActor @Test func aCancelledRetryKeepsTheEarlierProblem() async {
    let page = PageLoad<Int>()
    await page.load { throw CancellationError() }
    #expect(page.problem == "Loading stopped.")
    await page.load { throw HubError.removed }
    await page.load { throw CancellationError() }
    #expect(page.value == nil && page.problem == HubError.removed.rawValue)
}
