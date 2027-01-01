package dev.fleetfrog.app.library

import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import java.time.LocalDate
import java.time.ZoneId

class RecentFilesTest {
    private fun activity(at: String, vararg kinds: String) = JSONObject().put("at", at).put("why", "saved")
        .put("entries", JSONArray(kinds.map { entryJson(kind = it) }))

    @Test fun groupsActivityByLocalDay() {
        val rows = listOf("2026-12-31T14:00:00.000Z", "2026-12-31T13:59:00.000Z", "2026-12-25T02:00:00.000Z",
            "2026-12-10T02:00:00.000Z", "2026-11-01T02:00:00.000Z").map { LibraryActivity(activity(it, "document")) }
        val periods = recentPeriods(rows, LocalDate.of(2027, 1, 1), ZoneId.of("Australia/Brisbane"))
        assertEquals(listOf("Today", "Yesterday", "Previous 7 days", "Previous 30 days", "Earlier"), periods.map { it.title })
    }

    @Test fun namesAndExpandsFilesSavedTogether() = runBlocking {
        val recent = RecentFiles()
        recent.reload {
            JSONObject().put("rows", JSONArray(listOf(activity("2026-12-31T14:00:00.000Z", "image", "image"),
                activity("2026-12-31T12:00:00.000Z", "image", "document"))))
        }
        val rows = recent.rows.orEmpty()
        assertEquals(listOf("2 images", "2 files"), rows.map { it.groupName })
        recent.toggle(rows[0])
        assertEquals(setOf(rows[0].id), recent.expanded)
        recent.toggle(rows[0])
        assertEquals(emptySet<String>(), recent.expanded)
    }

    @Test fun keepsRowsWhenARefreshFails() = runBlocking {
        val recent = RecentFiles()
        assertNull(recent.newest)
        recent.reload { JSONObject().put("rows", JSONArray(listOf(activity("2026-12-31T14:00:00.000Z", "image")))) }
        recent.reload { throw java.io.IOException() }
        assertEquals(1, recent.rows?.size)
        assertEquals("Can't reach the hub. Check your connection.", recent.problem)
    }
}
