package dev.fleetfrog.app.library.comments

import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import dev.fleetfrog.app.HubProblem
import dev.fleetfrog.app.failure
import dev.fleetfrog.app.instant
import dev.fleetfrog.app.items
import dev.fleetfrog.app.number
import dev.fleetfrog.app.text
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.job
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import org.json.JSONObject

internal const val longestComment = 10_000
private const val addedEarlier = "Your earlier comment was added. Send again to add this one."

class LibraryComment(json: JSONObject) {
    val id: String = json.getString("id")
    val version = json.number("version")?.toInt()
    val text: String = json.getString("text")
    val author = json.text("by") ?: "You"
    val at = instant(json.getString("at"))
    val resolved = !json.isNull("resolvedAt")
}

class LibraryComments(private val drafts: CommentDrafts, parent: CoroutineScope, private val readOnly: () -> Unit,
                      private val request: suspend (String, JSONObject?) -> JSONObject) {
    private val scope = CoroutineScope(parent.coroutineContext + SupervisorJob(parent.coroutineContext.job))
    private val items = HashMap<String, ItemComments>()

    fun on(item: String) = items.getOrPut(item) { ItemComments(item, drafts, scope, readOnly, request) }

    fun close() = scope.cancel()
}

class ItemComments(private val item: String, private val drafts: CommentDrafts, private val scope: CoroutineScope, private val readOnly: () -> Unit,
                   private val request: suspend (String, JSONObject?) -> JSONObject) {
    private val path = "/library/items/$item/comments"
    private val turn = Mutex()
    private var unansweredSend: JSONObject? = null
    private var unconfirmed: ((LibraryComment) -> Boolean)? = null
    private var rows by mutableStateOf<List<LibraryComment>?>(null)
    var unread by mutableStateOf<String?>(null)
        private set
    var problem by mutableStateOf<String?>(null)
        private set
    var sending by mutableStateOf(false)
        private set
    var added by mutableStateOf(0)
        private set
    var changing by mutableStateOf<String?>(null)
        private set
    var showsResolved by mutableStateOf(false)
    val scroll = LazyListState()

    val loaded get() = rows != null
    val open get() = rows.orEmpty().filter { !it.resolved }
    val resolved get() = rows.orEmpty().filter { it.resolved }
    val text get() = drafts[item].text
    val tooLong get() = text.trim().length > longestComment
    val sendable get() = !sending && text.isNotBlank() && !tooLong

    fun write(text: String) {
        problem = null
        drafts.write(item, text)
    }

    suspend fun load() = turn.withLock { read() }

    private suspend fun read() {
        unread = null
        try {
            show(request(path, null))
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            unread = failure(error)
        }
    }

    private fun show(reply: JSONObject) {
        val latest = reply.items("rows", ::LibraryComment)
        rows = latest
        unread = null
        if (unconfirmed?.let(latest::any) == true) {
            unconfirmed = null
            problem = null
        }
        val draft = drafts[item]
        val added = latest.firstOrNull { it.id == draft.id } ?: return
        val another = draft.text.takeIf { it.isNotBlank() && it.trim() != added.text }
        drafts.keep(item, another?.let(::CommentDraft))
        problem = another?.let { addedEarlier }
    }

    fun send(version: Int?) {
        if (!sendable) return
        val draft = drafts[item]
        sending = true
        problem = null
        unconfirmed = null
        scope.launch {
            try {
                val written = draft.text.trim()
                val body = unansweredSend?.takeIf { it.getString("comment") == draft.id && it.getString("text") == written }
                    ?: JSONObject().put("comment", draft.id).put("text", written).apply { if (version != null) put("version", version) }
                unansweredSend = body
                if (turn.withLock { change(path, body, "Couldn't add the comment.") { it.id == draft.id } } && text.isEmpty()) added++
            } finally {
                sending = false
            }
        }
    }

    fun resolve(comment: LibraryComment, resolved: Boolean) {
        if (changing != null) return
        changing = comment.id
        problem = null
        unconfirmed = null
        scope.launch {
            try {
                turn.withLock { change("$path/${comment.id}", JSONObject().put("resolved", resolved), if (resolved) "Couldn't resolve the comment." else "Couldn't reopen the comment.") {
                    it.id == comment.id && it.resolved == resolved
                } }
            } finally {
                changing = null
            }
        }
    }

    private suspend fun recover(failed: String, done: (LibraryComment) -> Boolean): Boolean {
        read()
        if (rows.orEmpty().any(done)) return true
        unconfirmed = done
        problem = if (unread == null) "$failed Try again." else failed
        return false
    }

    private suspend fun change(path: String, body: JSONObject, failed: String, done: (LibraryComment) -> Boolean): Boolean {
        try {
            show(request(path, body))
            return true
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            val refused = (error as? HubProblem)?.takeIf { it.status in 400..499 }
            if (refused != null) unansweredSend = null
            when (refused?.refusal?.optString("reason")) {
                "SignInAgain" -> readOnly()
                "IdUsed" -> {
                    drafts.keep(item, CommentDraft(drafts[item].text))
                    read()
                    problem = addedEarlier
                }
                "LibraryItemUnavailable" -> {
                    read()
                    problem = failed
                }
                "LibraryVersionUnavailable" -> problem = "$failed This version is no longer available."
                "NotAllowed" -> problem = "Access denied. Check which account you're using."
                else -> when {
                    refused != null -> if (!refused.expired) problem = failed
                    else -> return recover(failed, done)
                }
            }
            return false
        }
    }
}
