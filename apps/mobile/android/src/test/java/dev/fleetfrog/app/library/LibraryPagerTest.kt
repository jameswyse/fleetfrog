package dev.fleetfrog.app.library

import dev.fleetfrog.app.HubProblem
import dev.fleetfrog.app.library.organise.LibraryChange
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.yield
import org.junit.Assert.*
import org.junit.Test

class LibraryPagerTest {
    private fun page(vararg numbers: Int, next: String? = null) =
        LibraryPage(numbers.map { LibraryEntry(entryJson("00000000-0000-4000-8000-00000000000$it")) }, next)

    private val LibraryPager.numbers get() = rows?.map { it.id.last().digitToInt() }

    @Test fun pagesFollowTheOpaqueCursorWithoutRepeatingRows() = runBlocking {
        val asked = mutableListOf<String?>()
        val pager = LibraryPager { cursor ->
            asked.add(cursor)
            if (cursor == null) page(1, 2, next = "a+/=") else page(2, 3)
        }
        pager.reload()
        pager.more()
        pager.more()
        assertEquals(listOf(null, "a+/="), asked)
        assertEquals(listOf(1, 2, 3), pager.numbers)
        assertEquals("?after=a%2B%2F%3D", LibraryPage.query("a+/="))
        assertEquals("", LibraryPage.query(null))
    }

    @Test fun returningToAListKeepsItsPagesUntilARefresh() = runBlocking {
        val pager = LibraryPager { cursor -> if (cursor == null) page(1, next = "a") else page(2) }
        pager.refresh(0)
        pager.more()
        pager.refresh(0)
        assertEquals(listOf(1, 2), pager.numbers)
        pager.refresh(1)
        assertEquals(listOf(1), pager.numbers)
    }

    @Test fun aRefusedCursorStartsAgainFromTheFirstPage() = runBlocking {
        var restarted = false
        val pager = LibraryPager { cursor ->
            when {
                cursor != null -> { restarted = true; throw HubProblem("", cursorRefused = true) }
                restarted -> page(4, next = "new")
                else -> page(1, next = "old")
            }
        }
        pager.reload()
        pager.more()
        assertEquals(listOf(4), pager.numbers)
        assertEquals("new", pager.next)
        assertNull(pager.problem)
    }

    @Test fun rowsStayWhenTheNextPageFailsAndGoWhenTheSignInEnds() = runBlocking {
        var failure = HubProblem("Later")
        val pager = LibraryPager { cursor -> if (cursor == null) page(1, next = "a") else throw failure }
        pager.reload()
        pager.more()
        assertEquals(listOf(1), pager.numbers)
        assertEquals("Later", pager.problem)
        failure = HubProblem("Ended", expired = true)
        pager.more()
        assertNull(pager.rows)
    }

    @Test fun anEarlierReplyCannotReplaceANewerOne() = runBlocking {
        val slow = CompletableDeferred<LibraryPage>()
        var first = true
        val pager = LibraryPager { if (first) { first = false; slow.await() } else page(2) }
        val earlier = launch { pager.reload() }
        yield()
        pager.reload()
        slow.complete(page(1))
        earlier.join()
        assertEquals(listOf(2), pager.numbers)
        assertFalse(pager.loading)
    }

    @Test fun readingAgainKeepsEveryPageInPlace() = runBlocking {
        var latest = listOf(1, 2, 3, 4)
        var online = true
        val pager = LibraryPager { cursor ->
            if (!online) throw java.io.IOException()
            val start = cursor?.toInt() ?: 0
            page(*latest.drop(start).take(2).toIntArray(), next = (start + 2).takeIf { it < latest.size }?.toString())
        }
        pager.reload()
        pager.more()
        latest = listOf(3, 1, 4, 5)
        pager.reread()
        assertEquals(listOf(3, 1, 4, 5), pager.numbers)
        online = false
        pager.reread()
        assertEquals(listOf(3, 1, 4, 5), pager.numbers)
        assertNull(pager.problem)
        assertFalse(pager.loading)
    }

    @Test fun anEditShowsAtOnceAndOnlyOnce() = runBlocking {
        var asked = 0
        val pager = LibraryPager { asked++; page(1, 2) }
        pager.reload()
        val shown = requireNotNull(pager.rows)
        val trash = LibraryChange.trash(shown[0])
        var during: List<Int>? = null
        val edits = FollowedEdits()
        edits.follow(listOf(trash), { pager.edit(it::applyTo) }) { during = pager.numbers; pager.reread() }
        assertEquals(listOf(2), during)
        assertEquals(listOf(1, 2), pager.numbers)
        edits.follow(listOf(trash), { fail() }) { fail() }
        assertEquals(2, asked)
    }
}
