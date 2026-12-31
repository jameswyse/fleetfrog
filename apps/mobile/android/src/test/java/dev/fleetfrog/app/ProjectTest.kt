package dev.fleetfrog.app

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class ProjectTest {
    @Test fun partialPullCountsStayUnknownWhileKnownZeroesAreVisible() {
        val json = JSONObject("""{"links":[],"counts":{"repositories":0,"pullRequests":null,"problems":9,"openProblems":2,"workarounds":1},"pullRequestsPartial":true}""")
        val overview = ProjectOverview(json)
        assertEquals(2, overview.open)
        assertEquals(listOf(0, null, 9, 1), overview.tiles.map { it.second })
        json.getJSONObject("counts").put("pullRequests", 0)
        assertNull(ProjectOverview(json).tiles.toMap()[ProjectSection.Pulls])
        assertEquals(0, ProjectOverview(json.put("pullRequestsPartial", false)).tiles.toMap()[ProjectSection.Pulls])
    }

    @Test fun useOnlySuppliedWebDestinations() {
        val json = JSONObject("""{"id":"link","label":"Field notes","detail":"https://example.test/notes"}""")
        assertNull(ProjectLink(json).url)
        listOf("file:///tmp/a", "javascript:void(0)", "https://name@example.test/a", "https:/a", "not a url").forEach {
            assertNull(ProjectLink(json.put("url", it)).url)
        }
        val link = "https://example.test/issues?q=one%20two"
        assertEquals(link, ProjectLink(json.put("url", link)).url)
    }

    @Test fun pageBoundariesAndStatusFilters() {
        assertEquals("/problems?page=7&status=open", ProjectSection.Open.page(7))
        assertEquals("/problems?page=1", ProjectSection.Problems.page(1))
        assertEquals("/workarounds?page=0", ProjectSection.Workarounds.page(0))
        assertEquals("/repos?page=2", ProjectSection.Repos.page(2))
        assertEquals("/pull-requests?page=4", ProjectSection.Pulls.page(4))
        val json = JSONObject("""{"rows":[],"partial":true}""")
        for ((total, last) in listOf(0 to 0, 50 to 0, 51 to 1, 100 to 1, 355 to 7)) {
            val page = ProjectPage(json.put("total", total), ProjectSection.Pulls)
            assertTrue(page.partial)
            assertEquals(last, page.lastPage)
        }
    }

    @Test fun selectingARowKeepsTheVisiblePageWhenAnotherPageIsPending() {
        val visible = ProjectPage(JSONObject("""{"total":120,"rows":[]}"""), ProjectSection.Repos, 1)
        val nav = ProjectNavigation(ProjectSection.Repos, page = 2)
        nav.select("one", visible)
        assertEquals(visible.number, nav.page)
        nav.back()
        assertEquals(visible.number, nav.page)
    }

    @Test fun backReturnsToTheSelectedPageThenTheOverview() {
        val nav = ProjectNavigation()
        nav.show(ProjectSection.Repos, 2)
        nav.selected = "one"
        assertEquals("Repo", nav.title)
        nav.back()
        assertEquals("Repos", nav.title)
        assertEquals(2, nav.page)
        nav.back()
        assertFalse(nav.nested)
        assertEquals(0, nav.page)
        nav.selected = "open-problem"
        nav.back()
        assertFalse(nav.nested)
    }

    @Test fun copiesDistinguishMissingReadingsFromCleanCopies() {
        val copy = JSONObject("""{"machine":"Fern","online":false,"path":"/work/repo","archived":false,"unavailable":false,"observedAt":"2026-01-02T03:04:00Z"}""")
        assertEquals("Status unavailable", RepoCopy(copy).state)
        copy.put("dirty", false).put("ahead", 0)
        assertEquals("No uncommitted changes", RepoCopy(copy).state)
        copy.put("behind", 0)
        assertEquals("Up to date", RepoCopy(copy.put("conflicts", 0)).state)
        copy.put("dirty", true).put("ahead", 2).put("behind", 3).put("conflicts", 1)
        assertEquals("1 conflict · Uncommitted changes · 2 to push · 3 to pull", RepoCopy(copy).state)
        assertEquals("Archived", RepoCopy(copy.put("archived", true)).state)
        assertEquals("Unavailable", RepoCopy(copy.put("unavailable", true)).state)
    }
}
