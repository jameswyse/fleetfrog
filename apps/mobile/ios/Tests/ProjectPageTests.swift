import Foundation
import Testing
@testable import MobileNavigation

@Test func projectLinksLeaveNonWebReferencesAsText() {
    #expect(projectLink("https://example.test/board?id=1")?.query == "id=1")
    #expect(projectLink(nil) == nil)
    #expect(projectLink("A note") == nil)
    #expect(projectLink("file:///document") == nil)
    #expect(projectLink("https://name@example.test/") == nil)
}

@Test func aProjectWithoutReposHasACompletePullCount() throws {
    let data = Data("""
    {"counts":{"repositories":0,"problems":0,"openProblems":0,"workarounds":0,"pullRequests":0},
     "links":[],"pullRequestsPartial":false,"openProblem":null}
    """.utf8)
    let project = try JSONDecoder().decode(ProjectOverview.self, from: data)
    #expect(project.counts.pullRequests == 0)
    #expect(!project.pullRequestsPartial)
}

@Test func partialPullRequestsRemainBrowsableWithoutAnOverviewCount() throws {
    let overview = Data("""
    {"counts":{"repositories":1,"problems":0,"openProblems":0,"workarounds":0,"pullRequests":null},
     "links":[],"pullRequestsPartial":true,"openProblem":null}
    """.utf8)
    let project = try JSONDecoder().decode(ProjectOverview.self, from: overview)
    #expect(project.counts.pullRequests == nil)
    #expect(project.pullRequestsPartial)
    struct Pull: Decodable { let number: Int }
    let page = Data(#"{"total":51,"partial":true,"rows":[{"number":82}]}"#.utf8)
    let result = try JSONDecoder().decode(ProjectPage<Pull>.self, from: page)
    #expect(result.partial == true)
    #expect(result.total == 51)
    #expect(result.lastPage == 1)
    #expect(result.rows.first?.number == 82)
}

@Test func missingRepoStateStaysUnknown() throws {
    let data = Data("""
    {"id":"c","machineId":"m","machine":"Fern","path":"/work/pond","online":false,
     "archived":false,"unavailable":false,"dirty":null,"ahead":0,"behind":0,"conflicts":0}
    """.utf8)
    #expect(try JSONDecoder().decode(ProjectRepo.Copy.self, from: data).state == ["Status unavailable"])
}

@Test func cleanCopyNeedsAnUpstreamBeforeClaimingItIsUpToDate() throws {
    func copy(_ behind: String) throws -> ProjectRepo.Copy {
        let data = Data("""
        {"id":"c","machineId":"m","machine":"Fern","path":"/work/pond","online":true,
         "archived":false,"unavailable":false,"dirty":false,"ahead":0,"behind":\(behind),"conflicts":0}
        """.utf8)
        return try JSONDecoder().decode(ProjectRepo.Copy.self, from: data)
    }
    #expect(try copy("null").state == ["No uncommitted changes"])
    #expect(try copy("0").state == ["Up to date"])
    #expect(try copy("2").state == ["2 to pull"])
}

@Test func lastPageUsesTheCountBeforePaging() {
    for (total, last) in [(0, 0), (1, 0), (50, 0), (51, 1), (355, 7)] {
        #expect(ProjectPage<ProjectRepo>(rows: [], total: total, partial: nil).lastPage == last)
    }
}

@Test func projectProblemsAcceptPlainTextAndFormattedBlocks() throws {
    let plain = #"{"id":"p1","title":"Map","reports":1,"description":"Missing tiles","workaround":"Download again"}"#
    let formatted = """
    {"id":"p2","title":"Map","reports":1,"description":"Missing tiles","workaround":"Download again",
     "descriptionBlocks":[{"kind":"paragraph","spans":[{"text":"Missing tiles"}]}],
     "workaroundBlocks":[{"kind":"paragraph","spans":[{"text":"Download again","style":"strong"}]}]}
    """
    let absent = #"{"id":"p3","title":"Map","reports":1,"descriptionBlocks":[],"workaroundBlocks":[]}"#
    let page = Data(#"{"rows":[\#(plain),\#(formatted),\#(absent)],"total":3}"#.utf8)
    let problems = try JSONDecoder().decode(ProjectPage<Issues.Problem>.self, from: page).rows
    #expect(problems.first?.description == "Missing tiles")
    #expect(problems.first?.workaround == "Download again")
    #expect(problems.first?.descriptionBlocks == nil)
    #expect(problems.last?.workaroundBlocks?.isEmpty == true)
    let overview = Data("""
    {"counts":{"repositories":1,"problems":3,"openProblems":3,"workarounds":2,"pullRequests":0},
     "links":[],"pullRequestsPartial":false,"openProblem":\(formatted)}
    """.utf8)
    let project = try JSONDecoder().decode(ProjectOverview.self, from: overview)
    #expect(project.openProblem?.descriptionBlocks?.first?.spans.first?.text == "Missing tiles")
    #expect(project.openProblem?.workaroundBlocks?.first?.spans.first?.style == "strong")
    #expect(problems[1].workaroundBlocks?.first?.spans.first?.text == "Download again")
}
