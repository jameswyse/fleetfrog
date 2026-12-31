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

    @Test fun nonBlockingReviewsStayOutOfMergeStatus() {
        val row = JSONObject(legacy).put("checks", "SUCCESS").put("status", "ready").put("reviewDecision", "APPROVED")
            .put("reviewers", JSONObject("""{"approved":[],"changesRequested":["Kit"],"awaitingReview":[],"partial":false}"""))
        val pull = Pull(row)
        assertEquals(listOf("Kit"), pull.reviewers?.changes)
        assertNull(pull.mergeStatus)
    }

    @Test fun blockedChecksAndLegacyReviewsDescribeWhatIsOutstanding() {
        val row = JSONObject(legacy).put("status", "awaiting-review")
        assertEquals("Checks failed. Review required.", Pull(row).mergeStatus)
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
