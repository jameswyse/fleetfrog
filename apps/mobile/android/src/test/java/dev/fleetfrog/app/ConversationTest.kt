package dev.fleetfrog.app

import org.junit.Assert.*
import org.junit.Test

class ConversationTest {
    private fun step(ordinal: Int) = Step(ordinal, "read", "File", false)

    @Test fun refreshingTheLatestPageKeepsEarlierTurnsAndAddsNewOnes() {
        val first = step(501)
        val latest = Conversation(listOf(first, step(502)), null, 500, true)
        val replacement = step(502)
        val added = step(503)
        val refreshed = latest.refreshed(502, Conversation(listOf(replacement, added), null, null, true))

        assertEquals(listOf(first, replacement, added), refreshed.messages)
        assertEquals(500, refreshed.previous)
        assertNull(refreshed.next)
    }

    @Test fun refreshingInTheMiddleKeepsBothEndsOfTheReading() {
        val reading = Conversation((41..50).map(::step), 51, 40, true)
        val replacement = step(45)
        val refreshed = reading.refreshed(45, Conversation(listOf(replacement, step(46)), 47, null, true))

        assertEquals((41..50).toList(), refreshed.messages.map { it.ordinal })
        assertSame(replacement, refreshed.messages[4])
        assertEquals(40, refreshed.previous)
        assertEquals(51, refreshed.next)
    }

    @Test fun aLongUpdateCanBeReadInBothDirectionsAfterJumpingToLatest() {
        val reading = Conversation(listOf(step(301)), null, 300, true)
        val refreshed = reading.refreshed(301, Conversation((301..500).map(::step), 501, null, true))

        assertEquals(300, refreshed.previous)
        assertEquals(501, refreshed.next)
        assertEquals(200, refreshed.messages.size)
    }
}
