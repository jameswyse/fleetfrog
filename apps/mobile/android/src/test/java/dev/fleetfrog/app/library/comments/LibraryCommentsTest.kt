package dev.fleetfrog.app.library.comments

import dev.fleetfrog.app.HubProblem
import dev.fleetfrog.app.library.sampleId
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.yield
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.IOException

private const val hub = "https://hub.example"

class LibraryCommentsTest {
    @get:Rule val folder = TemporaryFolder()
    private val sent = mutableListOf<Pair<String, JSONObject?>>()
    private val replies = ArrayDeque<(JSONObject?) -> JSONObject>()
    private val loses: (JSONObject?) -> JSONObject = { throw IOException() }
    private var endedEditing = 0

    private fun row(id: String, text: String, by: String? = "Claude", resolved: Boolean = false, version: Int? = 1) = JSONObject().put("id", id).put("text", text)
        .put("by", by ?: JSONObject.NULL).put("at", "2027-01-01T12:00:00.000Z").put("version", version ?: JSONObject.NULL)
        .put("resolvedAt", if (resolved) "2027-01-01T13:00:00.000Z" else JSONObject.NULL)

    private fun list(vararg rows: JSONObject) = JSONObject().put("rows", JSONArray(rows.toList()))
    private val adds: (JSONObject?) -> JSONObject = { list(row("m1", "Check the scale"), row(requireNotNull(it).getString("comment"), it.getString("text"), by = null)) }

    private fun refuses(status: Int, reason: String): (JSONObject?) -> JSONObject = { throw HubProblem("", status = status, refusal = JSONObject().put("reason", reason)) }

    private suspend fun CoroutineScope.comments(origin: String = hub) = CommentDrafts(folder.root.resolve("drafts"), origin, this).also { it.load() }.let { drafts ->
        LibraryComments(drafts, this, { endedEditing++ }) { path, body ->
            sent.add(path to body)
            replies.removeFirst()(body)
        }
    }

    private suspend fun ItemComments.settle() = withTimeout(5000) { do yield() while (sending || changing != null) }

    private fun commenting(test: suspend ItemComments.() -> Unit) = runBlocking { comments().apply { on(sampleId).test() }.close() }

    private fun draft(origin: String = hub) = runBlocking { comments(origin).run { on(sampleId).text.also { close() } } }

    private fun body(number: Int = sent.lastIndex) = requireNotNull(sent[number].second)

    @Test fun commentsSplitIntoOpenAndResolved() = commenting {
        replies += { list(row("m1", "Check the scale"), row("m2", "Done", by = null, resolved = true)) }
        load()
        assertEquals(listOf("Claude"), open.map { it.author })
        assertEquals(listOf("You"), resolved.map { it.author })
    }

    @Test fun aSentCommentClearsTheDraft() = commenting {
        write("  Looks right ")
        replies += adds
        send(4)
        settle()
        assertEquals("/library/items/$sampleId/comments", sent.single().first)
        assertEquals("Looks right", body().getString("text"))
        assertEquals(4, body().getInt("version"))
        assertEquals("", text)
        assertEquals(2, open.size)
    }

    @Test fun aLostReplyKeepsTheTextAndSendsTheSameBodyAgain() = commenting {
        write("Looks right")
        replies += listOf(loses, loses, { throw HubProblem("", status = 503) }, { list() }, adds)
        send(4)
        settle()
        assertEquals("Looks right", text)
        assertEquals("Couldn't add the comment.", problem)
        assertNotNull(unread)
        send(4)
        settle()
        assertEquals("Looks right", text)
        assertEquals("Couldn't add the comment. Try again.", problem)
        assertNull(unread)
        send(4)
        settle()
        assertEquals(1, sent.mapNotNull { it.second?.toString() }.toSet().size)
        assertNull(problem)
        assertEquals("", text)
    }

    @Test fun tryingAgainKeepsTheVersionTheCommentWasWrittenFor() = commenting {
        write("Looks right")
        replies += listOf(loses, { list() }, refuses(404, "LibraryVersionUnavailable"), adds)
        send(4)
        settle()
        send(5)
        settle()
        assertEquals(sent[0].second.toString(), body().toString())
        send(5)
        settle()
        assertEquals(5, body().getInt("version"))
        assertEquals("", text)
    }

    @Test fun aLaterReadThatShowsTheChangeClearsItsFailure() = commenting {
        replies += listOf({ list(row("m1", "Check the scale")) }, loses, loses, { list(row("m1", "Check the scale", resolved = true)) })
        load()
        resolve(open.single(), true)
        settle()
        assertEquals("Couldn't resolve the comment.", problem)
        load()
        assertNull(problem)
        assertEquals(1, resolved.size)
    }

    @Test fun aDraftAndItsIdSurviveClosingTheApp() {
        commenting {
            write("Looks right")
            replies += listOf(loses, loses)
            send(4)
            settle()
        }
        commenting {
            assertEquals("Looks right", text)
            replies += adds
            send(4)
            settle()
        }
        assertEquals(body(0).toString(), body().toString())
        assertEquals("", draft())
    }

    @Test fun aCommentAddedWithoutAReplyIsFoundStraightAway() = commenting {
        write("Looks right")
        replies += listOf(loses, { list(row(body(0).getString("comment"), "Looks right", by = null)) })
        send(4)
        settle()
        assertEquals("", text)
        assertNull(problem)
        assertEquals(1, open.size)
        assertEquals(1, added)
    }

    @Test fun aCommentFoundLaterClearsItsProblem() = commenting {
        write("Looks right")
        replies += listOf(loses, loses, { list(row(body(0).getString("comment"), "Looks right", by = null)) })
        send(4)
        settle()
        load()
        assertEquals("", text)
        assertNull(problem)
        assertNull(unread)
    }

    @Test fun clearingAndRetypingAfterALostReplyKeepsTheId() = commenting {
        write("Looks right")
        replies += listOf(loses, loses, adds)
        send(4)
        settle()
        write("")
        write("Looks right")
        send(4)
        settle()
        assertEquals(body(0).toString(), body().toString())
    }

    @Test fun aLongCommentIsKeptButCantBeSent() = commenting {
        write("a".repeat(longestComment + 1))
        assertFalse(sendable)
        assertEquals(longestComment + 1, text.length)
        write("a".repeat(longestComment) + " ")
        assertTrue(sendable)
    }

    @Test fun textWrittenAfterALostReplyIsKeptAsANewComment() = commenting {
        write("Looks right")
        replies += listOf(loses, loses, refuses(409, "IdUsed"), { list(row(body(0).getString("comment"), "Looks right", by = null)) }, adds)
        send(4)
        settle()
        write("Looks right to me")
        send(4)
        settle()
        assertEquals("Looks right to me", text)
        assertEquals("Your earlier comment was added. Send again to add this one.", problem)
        send(4)
        settle()
        assertNotEquals(body(0).getString("comment"), body().getString("comment"))
        assertEquals("", text)
    }

    @Test fun resolvingAndReopeningUseTheHubsList() = commenting {
        replies += listOf({ list(row("m1", "Check the scale")) }, { list(row("m1", "Check the scale", resolved = true)) }, loses, { list(row("m1", "Check the scale", resolved = true)) }, { list(row("m1", "Check the scale")) })
        load()
        resolve(open.single(), true)
        settle()
        assertEquals("/library/items/$sampleId/comments/m1" to """{"resolved":true}""", sent.last().let { it.first to it.second.toString() })
        resolve(resolved.single(), false)
        settle()
        assertEquals("Couldn't reopen the comment. Try again.", problem)
        assertEquals(1, resolved.size)
        resolve(resolved.single(), false)
        settle()
        assertEquals(1, open.size)
        assertNull(problem)
    }

    @Test fun aCommentResolvedWithoutAReplyShowsNoProblem() = commenting {
        replies += listOf({ list(row("m1", "Check the scale")) }, loses, { list(row("m1", "Check the scale", resolved = true)) })
        load()
        resolve(open.single(), true)
        settle()
        assertNull(problem)
        assertEquals(1, resolved.size)
    }

    @Test fun aReadOnlySignInKeepsTheDraft() = commenting {
        write("Looks right")
        replies += refuses(403, "SignInAgain")
        send(4)
        settle()
        assertEquals(1, endedEditing)
        assertEquals("Looks right", text)
        assertNull(problem)
    }

    @Test fun anEndedSignInKeepsTheDraft() = commenting {
        write("Looks right")
        replies += { throw HubProblem("", expired = true, status = 401) }
        send(4)
        settle()
        assertEquals("Looks right", text)
        assertNull(problem)
    }

    @Test fun anUnknownRefusalGivesAGeneralMessage() = commenting {
        write("Looks right")
        replies += refuses(409, "Surprise")
        send(4)
        settle()
        assertEquals("Couldn't add the comment.", problem)
    }

    @Test fun closingStopsSendingButKeepsTheDraft() = runBlocking {
        val reply = CompletableDeferred<JSONObject>()
        val drafts = CommentDrafts(folder.root.resolve("drafts"), hub, this)
        val comments = LibraryComments(drafts, this, {}) { _, _ -> reply.await() }
        comments.on(sampleId).write("Looks right")
        comments.on(sampleId).send(4)
        yield()
        comments.close()
        reply.complete(list())
        yield()
        assertEquals("Looks right", drafts[sampleId].text)
    }

    @Test fun anotherHubNeverSeesADraft() {
        commenting { write("Looks right") }
        assertEquals("Looks right", draft())
        assertEquals("", draft("https://other.example"))
        runBlocking { CommentDrafts.keepOnly(folder.root.resolve("drafts"), listOf("https://other.example")) }
        assertEquals("", draft())
    }

    @Test fun aFailedReadKeepsTheListAndOffersARetry() = commenting {
        replies += listOf({ list(row("m1", "Check the scale")) }, loses)
        load()
        load()
        assertEquals(1, open.size)
        assertNotNull(unread)
    }
}
