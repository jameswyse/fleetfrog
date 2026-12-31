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
