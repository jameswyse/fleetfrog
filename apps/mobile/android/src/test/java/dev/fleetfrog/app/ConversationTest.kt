package dev.fleetfrog.app

import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class ConversationTest {
    private fun step(ordinal: Int) = Step(ordinal, "read", "File", false)

    @Test fun returningToAReadingFetchesNewMessagesFromTheVisibleTurnOnce() = runBlocking {
        val session = Session(JSONObject("""{"id":"00000000-0000-4000-8000-000000000001","tool":"codex","machine":"Fern"}"""))
        val reading = Reading(session)
        val requests = mutableListOf<Int>()
        suspend fun load(from: Int): Conversation {
            requests.add(from)
            return Conversation((from..requests.size).map(::step), null, null, false)
        }
        reading.refresh(1, 0, ::load)
        reading.refresh(1, 1, ::load)
        reading.refresh(2, 1, ::load)
        assertEquals(listOf(0, 1), requests)
        assertEquals(listOf(0, 1, 2), reading.conversation.value.messages.map { it.ordinal })
    }

    @Test fun refreshingTheLatestPageKeepsEarlierTurnsAndAddsNewOnes() = runBlocking {
        val first = step(501)
        val latest = Conversation(listOf(first, step(502)), null, 500, true)
        val replacement = step(502)
        val added = step(503)
        val refreshed = latest.refreshed(502) { Conversation(listOf(replacement, added), null, null, true) }

        assertEquals(listOf(first, replacement, added), refreshed.messages)
        assertEquals(500, refreshed.previous)
        assertNull(refreshed.next)
    }

    @Test fun refreshingInTheMiddleKeepsBothEndsOfTheReading() = runBlocking {
        val reading = Conversation((41..50).map(::step), 51, 40, true)
        val replacement = step(45)
        val refreshed = reading.refreshed(45) { Conversation(listOf(replacement, step(46)), 47, null, true) }

        assertEquals((41..50).toList(), refreshed.messages.map { it.ordinal })
        assertSame(replacement, refreshed.messages[4])
        assertEquals(40, refreshed.previous)
        assertEquals(51, refreshed.next)
    }

    @Test fun refreshingTheFirstPageFindsNewTurnsPastTheCachedEnd() = runBlocking {
        val reading = Conversation((1..400).map(::step), null, null, true)
        val requests = mutableListOf<Int>()
        val refreshed = reading.refreshed(1) { from ->
            requests.add(from)
            val end = minOf(from + 199, 401)
            Conversation((from..end).map(::step), if (end < 401) end + 1 else null, null, true)
        }

        assertEquals(401, refreshed.messages.last().ordinal)
        assertEquals(listOf(1, 400), requests)
        assertEquals((1..401).toList(), refreshed.messages.map { it.ordinal })
        assertNull(refreshed.next)
    }

    @Test fun refreshingAnUnchangedTailKeepsTheEndAndEarlierCursor() = runBlocking {
        val reading = Conversation((101..500).map(::step), null, 100, true)
        val refreshed = reading.refreshed(101) { from ->
            val end = minOf(from + 199, 500)
            Conversation((from..end).map(::step), if (end < 500) end + 1 else null, null, true)
        }

        assertEquals((101..500).toList(), refreshed.messages.map { it.ordinal })
        assertEquals(100, refreshed.previous)
        assertNull(refreshed.next)
    }

    @Test fun aLongUpdateCanBeReadInBothDirectionsAfterJumpingToLatest() = runBlocking {
        val reading = Conversation(listOf(step(301)), null, 300, true)
        val refreshed = reading.refreshed(301) { Conversation((301..500).map(::step), 501, null, true) }

        assertEquals(300, refreshed.previous)
        assertEquals(501, refreshed.next)
        assertEquals(200, refreshed.messages.size)
    }
}
