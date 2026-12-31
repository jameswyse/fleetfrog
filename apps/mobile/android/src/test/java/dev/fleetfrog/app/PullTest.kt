package dev.fleetfrog.app

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class PullTest {
    private val legacy = """{"label":"example/maps","number":16,"title":"Keep maps offline","branch":"cache",
        "stale":false,"draft":false,"status":"changes-requested","actions":"passed","checks":"FAILURE"}"""

    @Test fun searchAndFilterAreAppliedBeforePagingOnlyOnNewHubs() {
        assertEquals("/pull-requests?page=2&filter=review&q=map%20%2B%20%23%26%2F", pullPath(2, PullFilter.Review, " map + #&/ ", true))
        assertEquals("/pull-requests?page=0&filter=blocked", pullPath(0, PullFilter.Blocked, "", true))
        assertEquals("/pull-requests?page=2", pullPath(2, PullFilter.Review, "atlas", false))
    }

    @Test fun searchKeepsTheSelectedPullUntilTheResultsExcludeIt() {
        val first = JSONObject(legacy).put("number", 15)
        val page = WorkPage(JSONObject("""{"rows":[$first,$legacy]}"""), Screen.Pulls)
        val selected = page.rows.last().id
        assertTrue(keepPullSelection(selected, page, "new query", remote = true))
        assertTrue(keepPullSelection(selected, null, "next letter", remote = true))
        assertTrue(keepPullSelection(selected, page, " maps ", remote = false))
        assertFalse(keepPullSelection(selected, page, "#15", remote = false))
        assertFalse(keepPullSelection(selected, page, "unknown", remote = false))
    }

    @Test fun olderHubsOmitReviewCountsAndStillAllowLocalSearch() {
        val pull = Pull(JSONObject(legacy))
        assertNull(pull.comments)
        assertNull(pull.reviewers)
        assertNull(pull.opened)
        assertTrue(pull.matches("MAPS"))
        assertTrue(pull.matches("cache"))
        assertFalse(pull.matches("unknown"))
        assertEquals("passed", pull.actions)
        assertEquals("FAILURE", pull.summaryCheck)
        val failedAction = JSONObject(legacy).put("actions", "failed").put("checks", "SUCCESS")
        assertEquals("failed", Pull(failedAction).summaryCheck)
    }

    @Test fun blockedPullNamesTheReasonsAndShowsEachOutcomeOnce() {
        val row = JSONObject(legacy).put("actions", "failed").put("mergeStateStatus", "BLOCKED")
            .put("reviewDecision", "CHANGES_REQUESTED")
            .put("reviewers", JSONObject("""{"approved":[],"changesRequested":["Jo"],"awaitingReview":[],"partial":false}"""))
        val pull = Pull(row)
        assertEquals("Checks failed. Jo requested changes.", pull.mergeStatus)
        assertEquals(listOf("FAILURE"), pull.checkResults)
        assertEquals(listOf("ERROR"), Pull(row.put("checks", "ERROR")).checkResults)
        assertEquals(listOf("SUCCESS", "failed"), Pull(row.put("checks", "SUCCESS")).checkResults)
        assertEquals(listOf("SUCCESS"), Pull(row.put("actions", "passed")).checkResults)
        assertEquals(listOf("PENDING"), Pull(row.put("checks", "PENDING").put("actions", "running")).checkResults)
    }

    @Test fun blockedPullFallsBackOnlyWhenThereIsNoKnownReason() {
        val row = JSONObject(legacy).put("checks", "SUCCESS").put("status", "blocked")
        assertEquals("Merge blocked on GitHub.", Pull(row).mergeStatus)
        assertEquals("Merge conflicts.", Pull(row.put("mergeStateStatus", "DIRTY")).mergeStatus)
        assertEquals("Branch behind base.", Pull(row.put("mergeStateStatus", "BEHIND")).mergeStatus)
        assertNull(Pull(row.put("status", "ready").put("mergeStateStatus", "CLEAN")).mergeStatus)
    }

    @Test fun reviewRequestsStayVisibleAlongsideDraftsAndConflicts() {
        val row = JSONObject(legacy).put("section", "review").put("status", "conflicts")
        assertEquals("Merge conflicts · Review requested", Pull(row).headline)
        assertEquals("Draft · Review requested", Pull(row.put("draft", true)).headline)
        assertEquals("Review requested", Pull(row.put("draft", false).put("status", "your-review")).headline)
    }

    @Test fun optionalFailuresStayInChecksAndOutOfMergeReasons() {
        val row = JSONObject(legacy).put("status", "approved").put("mergeStateStatus", "UNSTABLE")
        val pull = Pull(row)
        assertEquals("Approved", pull.headline)
        assertEquals("FAILURE", pull.summaryCheck)
        assertNull(pull.mergeStatus)
        assertNull(Pull(row.put("checks", "SUCCESS").put("actions", "failed")).mergeStatus)
        assertEquals("Actions failed.", Pull(row.put("mergeStateStatus", "BLOCKED")).mergeStatus)
    }

    @Test fun missingChecksKeepOneRowAndDifferFromUnavailableChecks() {
        val row = JSONObject(legacy).put("checks", JSONObject.NULL).put("actions", JSONObject.NULL)
        assertEquals("unavailable", Pull(row).summaryCheck)
        assertEquals(listOf("unavailable"), Pull(row).checkResults)
        row.put("updatedAt", "2026-12-31T00:00:00Z")
        assertNull(Pull(row).summaryCheck)
        assertEquals(listOf(null), Pull(row).checkResults)
        for (result in listOf("unavailable", "needs-access")) {
            assertEquals(listOf(result), Pull(row.put("actions", result)).checkResults)
        }
    }

    @Test fun nonBlockingReviewsStayOutOfMergeStatus() {
        val row = JSONObject(legacy).put("checks", "SUCCESS").put("status", "ready").put("reviewDecision", "APPROVED")
            .put("reviewers", JSONObject("""{"approved":[],"changesRequested":["Kit"],"awaitingReview":[],"partial":false}"""))
        val pull = Pull(row)
        assertEquals(listOf("Kit"), pull.reviewers?.changes)
        assertNull(pull.mergeStatus)
    }

    @Test fun blockedChecksAndLegacyReviewsDescribeWhatIsOutstanding() {
        val row = JSONObject(legacy).put("status", "awaiting-review")
        assertEquals("Review required.", Pull(row).mergeStatus)
        row.put("status", "blocked").put("checks", "PENDING").put("actions", "running")
        assertEquals("Checks running.", Pull(row).mergeStatus)
        assertEquals("Checks pending.", Pull(row.put("checks", "EXPECTED")).mergeStatus)
        assertEquals("Actions running.", Pull(row.put("checks", "SUCCESS")).mergeStatus)
        assertEquals("Actions failed.", Pull(row.put("actions", "failed")).mergeStatus)
    }

    @Test fun reviewsAndChecksUseTheirOwnGitHubDestinations() {
        val row = JSONObject(legacy)
        assertNull(Pull(row).checksUrl)
        assertNull(Pull(row.put("url", "https://github.com.example.net/")).url)
        val url = "https://github.com/example/maps/pull/16"
        val pull = Pull(row.put("url", url))
        assertEquals(url, pull.url)
        assertEquals("$url/checks", pull.checksUrl)
        assertEquals("$url/checks", Pull(row.put("url", "$url/?tab=all#top")).checksUrl)
    }

    @Test fun incompleteReviewsAndZeroCommentsAreIndependent() {
        val row = JSONObject(legacy).put("comments", 0).put("openedAt", "2026-12-01T12:00:00.000Z")
            .put("reviewers", JSONObject("""{"approved":["Ari"],"changesRequested":["Kit"],"awaitingReview":["Jo"],"partial":true}"""))
        val pull = Pull(row)
        assertEquals(0, pull.comments)
        assertNotNull(pull.opened)
        val reviews = requireNotNull(pull.reviewers)
        assertTrue(reviews.partial)
        assertEquals(listOf("Ari"), reviews.approved)
        assertEquals(listOf("Kit"), reviews.changes)
        assertEquals(listOf("Jo"), reviews.waiting)
    }
}
