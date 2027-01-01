package dev.fleetfrog.app.library.versions

import dev.fleetfrog.app.HubProblem
import dev.fleetfrog.app.library.sampleId
import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.IOException

class VersionHistoryTest {
    private val history = VersionHistory(sampleId)
    private val asked = mutableListOf<String>()
    private val replies = ArrayDeque<() -> JSONObject>()
    private val request: suspend (String) -> JSONObject = { asked.add(it); replies.removeFirst()() }

    private fun row(number: Int, by: String? = "Claude") = JSONObject().put("version", number).put("savedAt", "2027-01-01T12:00:00.000Z")
        .put("note", JSONObject.NULL).put("by", by ?: JSONObject.NULL).put("missing", false)

    private fun page(vararg rows: JSONObject, next: String? = null): () -> JSONObject =
        { JSONObject().put("rows", JSONArray(rows.toList())).put("next", next ?: JSONObject.NULL) }

    private val numbers get() = history.versions?.map { it.number }

    @Test fun laterPagesFollowTheFirstWithoutRepeats() = runBlocking {
        replies += listOf(page(row(4, by = null), row(3), next = "3"), page(row(3), row(2), row(1)))
        history.refresh(1, request)
        assertEquals("You", history.versions?.first()?.author)
        assertTrue(history.hasMore)
        history.more(request)
        assertEquals(listOf(4, 3, 2, 1), numbers)
        assertFalse(history.hasMore)
        assertEquals(listOf("/library/items/$sampleId/versions", "/library/items/$sampleId/versions?after=3"), asked)
    }

    @Test fun comingBackKeepsThePagesUntilARefresh() = runBlocking {
        replies += listOf(page(row(2), next = "2"), page(row(1)), page(row(3), row(2), row(1)))
        history.refresh(1, request)
        history.more(request)
        history.refresh(1, request)
        assertEquals(listOf(2, 1), numbers)
        history.refresh(2, request)
        assertEquals(listOf(3, 2, 1), numbers)
    }

    @Test fun aLostConnectionKeepsTheListAndTriesAgain() = runBlocking {
        replies += listOf(page(row(2), next = "2"), { throw IOException() }, page(row(1)))
        history.refresh(1, request)
        history.more(request)
        assertEquals("Can't reach the hub. Check your connection.", history.problem)
        assertEquals(listOf(2), numbers)
        assertFalse(history.refreshFailed)
        history.retry(request)
        assertNull(history.problem)
        assertEquals(listOf(2, 1), numbers)
    }

    @Test fun tryingAFailedRefreshAgainReadsTheNewestVersions() = runBlocking {
        replies += listOf(page(row(2), next = "2"), { throw IOException() }, page(row(3), row(2), next = "2"))
        history.refresh(1, request)
        history.refresh(2, request)
        assertTrue(history.refreshFailed)
        history.retry(request)
        assertEquals(listOf(3, 2), numbers)
        assertEquals(3, history.latest)
    }

    @Test fun aRemovedItemClearsTheList() = runBlocking {
        replies += listOf(page(row(2)), { throw HubProblem("This item is no longer available.", missing = true, status = 404) })
        history.refresh(1, request)
        history.refresh(2, request)
        assertNull(history.versions)
        assertEquals("This item is no longer available.", history.problem)
    }
}
