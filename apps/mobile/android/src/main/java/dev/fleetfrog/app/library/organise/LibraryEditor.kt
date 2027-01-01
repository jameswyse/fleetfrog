package dev.fleetfrog.app.library.organise

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import dev.fleetfrog.app.HubProblem
import dev.fleetfrog.app.library.LibraryEntry
import dev.fleetfrog.app.library.LibraryPage
import dev.fleetfrog.app.library.LibrarySearch
import dev.fleetfrog.app.library.SavedFiles
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.job
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import org.json.JSONException
import org.json.JSONObject
import java.io.IOException

enum class LibraryAccess { Hidden, ReadOnly, Allowed }

private const val searchedForItem = 5

class LibraryNotice(val text: String, val button: String? = null, val connects: Boolean = false, val waits: Boolean = false,
                    internal val resends: Boolean = false, internal val ended: suspend () -> Unit = {}, val act: () -> Unit = {})

class LibraryQuestion(val text: String, val button: String, internal val declined: () -> Unit = {}, internal val agree: () -> Unit)

private sealed interface Answer {
    data object Applied : Answer
    data object Lost : Answer
    data object SignedOut : Answer
    class Refused(val refusal: LibraryRefusal) : Answer
}

class LibraryEditor(
    private val unanswered: UnansweredChange,
    private val saved: SavedFiles?,
    parent: CoroutineScope,
    access: LibraryAccess = LibraryAccess.Hidden,
    private val accessChanged: (LibraryAccess) -> Unit = {},
    private val request: suspend (String, JSONObject?) -> JSONObject,
) {
    private val scope = CoroutineScope(parent.coroutineContext + SupervisorJob(parent.coroutineContext.job))
    private val copying = Mutex()
    private var left: LibraryChange? = null
    private var restoring: LibraryEntry? = null
    var confirmed = false
        private set
    var access by mutableStateOf(access)
        private set
    var applied by mutableStateOf(emptyList<LibraryChange>())
        private set
    var form by mutableStateOf<LibraryForm?>(null)
        private set
    var notice by mutableStateOf<LibraryNotice?>(null)
        private set
    var question by mutableStateOf<LibraryQuestion?>(null)
        private set
    var working by mutableStateOf<String?>(null)
        private set
    private var waiting by mutableStateOf(false)
    val ready get() = access == LibraryAccess.Allowed && working == null && !waiting

    suspend fun load() {
        left = withContext(Dispatchers.IO) { unanswered.read() }
        waiting = left != null
    }

    fun found(access: LibraryAccess) {
        if (access != this.access) accessChanged(access)
        this.access = access
        val first = !confirmed
        confirmed = access != LibraryAccess.Hidden
        if (access != LibraryAccess.Allowed) {
            form = null
            question = null
            waiting = false
            return
        }
        if (!first) return
        waiting = false
        left?.let { start(it, null, again = true) }
        left = null
    }

    fun becameReadOnly() {
        found(LibraryAccess.ReadOnly)
        show(LibraryNotice(LibraryRefusal.ReadOnly.message, "Connect again", connects = true, waits = true))
    }

    fun close() {
        scope.cancel()
        form = null
        question = null
        notice = null
    }

    fun pin(entry: LibraryEntry) = start(LibraryChange.pin(entry), null)
    fun archive(entry: LibraryEntry) = start(LibraryChange.archive(entry), null)
    fun trash(entry: LibraryEntry) = start(LibraryChange.trash(entry), null)
    fun restore(entry: LibraryEntry) { restoring = entry; start(LibraryChange.restore(entry), null) }
    fun edit(entry: LibraryEntry) { if (ready) form = EditForm(entry) }
    fun move(entry: LibraryEntry) { if (ready) form = MoveForm(entry, restoring = false, request) }

    fun submit() {
        when (val open = form) {
            is EditForm -> when {
                !open.validName -> open.problem = "Enter a name without slashes or line breaks."
                else -> (open.unanswered ?: open.change()).let { if (it == null) cancel() else start(it, open) }
            }
            is MoveForm -> start(open.change(), open)
            null -> Unit
        }
    }

    fun cancel() {
        val lost = form?.unanswered
        form = null
        question = null
        if (lost != null) scope.launch { giveUp(lost) }
    }

    fun decline() {
        val asked = question ?: return
        question = null
        asked.declined()
    }

    fun agree() {
        val asked = question ?: return
        question = null
        asked.agree()
    }

    fun dismiss(shown: LibraryNotice) {
        if (notice !== shown) return
        notice = null
        scope.launch { shown.ended() }
    }

    fun act(shown: LibraryNotice) {
        if (notice !== shown || working != null) return
        notice = null
        shown.act()
    }

    fun tell(message: String) = show(LibraryNotice(message))

    private fun show(next: LibraryNotice) {
        val last = notice
        notice = next
        if (last != null) scope.launch { last.ended() }
    }

    private suspend fun giveUp(change: LibraryChange) {
        withContext(Dispatchers.IO) { unanswered.forget(change.id) }
        reread(change)
    }

    private fun reread(change: LibraryChange) {
        applied = applied + change.undo()
        saved?.release(change.item)
        refreshCopies(change)
    }

    private fun refreshCopies(change: LibraryChange) {
        if (saved != null) scope.launch { copying.withLock { saved.edited(change.item, change.holdsItems) } }
    }

    private fun start(change: LibraryChange, from: LibraryForm?, again: Boolean = false): Job? {
        if (!ready) return null
        working = change.item
        from?.problem = null
        return scope.launch {
            try {
                notice?.takeIf { it.resends }?.let {
                    notice = null
                    it.ended()
                }
                answer(change, send(change), from, again)
            } finally {
                working = null
            }
        }
    }

    private suspend fun send(change: LibraryChange): Answer {
        try {
            withContext(Dispatchers.IO) { unanswered.keep(change) }
        } catch (_: IOException) {
            return Answer.Refused(LibraryRefusal.Told("Couldn't change the Library. Check this device's available storage."))
        }
        val answer = try {
            if (request(change.path, change.body()).getString("change") == change.id) Answer.Applied else Answer.Lost
        } catch (error: HubProblem) {
            when {
                error.expired -> Answer.SignedOut
                error.status in 400..499 -> Answer.Refused(LibraryRefusal.from(error.refusal, change))
                else -> Answer.Lost
            }
        } catch (_: IOException) {
            Answer.Lost
        } catch (_: JSONException) {
            Answer.Lost
        }
        if (answer != Answer.Lost) withContext(Dispatchers.IO) { unanswered.forget(change.id) }
        return answer
    }

    private suspend fun answer(change: LibraryChange, answer: Answer, from: LibraryForm?, again: Boolean) {
        from?.unanswered = null
        when (answer) {
            Answer.Applied -> {
                if (from is EditForm && form === from) {
                    from.settle(change)
                    from.change()?.let { next ->
                        applied = applied + change
                        refreshCopies(change)
                        return answer(next, send(next), from, again)
                    }
                }
                if (from != null && form === from) form = null
                finished(change, undoable = (from as? EditForm)?.savedInParts != true)
            }
            Answer.Lost -> if (from != null) {
                from.unanswered = change
                from.problem = lostReply
            } else show(LibraryNotice(lostReply, "Try again", waits = true, resends = true, ended = { giveUp(change) }) { start(change, null, again) })
            Answer.SignedOut -> {
                form = null
                question = null
            }
            is Answer.Refused -> refused(change, answer.refusal, from, again)
        }
    }

    private fun finished(change: LibraryChange, undoable: Boolean) {
        val undone = change.undoes != null
        val trashed = change.action == LibraryAction.Trash && !undone
        if (trashed) saved?.hold(change.item, change.holdsItems) else saved?.release(change.item)
        applied = applied + change
        val text = if (undone) null else when (change.action) {
            LibraryAction.Pin, LibraryAction.Unpin -> null
            LibraryAction.Edit -> "Saved"
            LibraryAction.Move -> "Moved to " + change.place
            LibraryAction.Archive -> "Archived"
            LibraryAction.Restore -> "Restored"
            LibraryAction.Trash -> "Moved to Trash"
        }
        if (text != null) show(LibraryNotice(text, "Undo".takeIf { undoable }, ended = {
            if (trashed) {
                saved?.trashed(change.item)
                reread(change)
            }
        }) { start(change.undo(), null) })
        if (!trashed) refreshCopies(change)
    }

    private suspend fun refused(change: LibraryChange, refusal: LibraryRefusal, from: LibraryForm?, again: Boolean) {
        val undoing = change.undoes != null
        val told = refusal !is LibraryRefusal.Share && from == null
        when {
            refusal is LibraryRefusal.ReadOnly -> {
                becameReadOnly()
            }
            refusal is LibraryRefusal.Share -> {
                val button = when {
                    undoing -> "Undo and share"
                    change.action == LibraryAction.Restore -> "Restore and share"
                    else -> "Move and share"
                }
                question = LibraryQuestion(refusal.message, button, declined = { if (undoing) reread(change) }) { start(change.copy(accepted = refusal.clients), from, again) }
            }
            refusal is LibraryRefusal.AnotherProject && refusal.back != null ->
                show(LibraryNotice(refusal.message, "Move back", waits = true) { scope.launch { moveBack(change, refusal.back) } })
            refusal is LibraryRefusal.Changed && from != null -> follow(change, refusal.name, from)
            refusal is LibraryRefusal.NoFolder && change.action == LibraryAction.Restore && !undoing && from == null && restoring?.id == change.item ->
                form = MoveForm(requireNotNull(restoring), restoring = true, request).also { it.problem = refusal.message }
            from is EditForm && form === from && from.differs(change) -> from.change().let { if (it == null) cancel() else answer(it, send(it), from, again) }
            from != null -> from.problem = refusal.message
            else -> show(LibraryNotice(if (again) change.failed(refusal.message) else refusal.message))
        }
        if (told) reread(change)
    }

    private suspend fun follow(change: LibraryChange, name: String?, from: LibraryForm) {
        val latest = latest(change.item, name ?: change.name)
        reread(change)
        if (form !== from) return
        if (latest == null) {
            from.problem = changedItem
            return
        }
        when (from) {
            is EditForm -> {
                from.follow(latest)
                if (from.newerName != null || from.newerDescription != null) return
                val next = from.change()
                if (next == null) cancel() else answer(next, send(next), from, again = false)
            }
            is MoveForm -> {
                from.follow(latest)
                val place = latest.path.joinToString(" / ").ifEmpty { "the top level" }
                if (from.allowed) question = LibraryQuestion("${latest.name} is now in $place.", "Move", agree = ::submit)
                else from.problem = "${latest.name} is now in $place."
            }
        }
    }

    private suspend fun moveBack(undo: LibraryChange, back: MoveBack) {
        val entry = latest(undo.item, undo.name)
        if (entry == null) show(LibraryNotice(changedItem))
        else start(LibraryChange.move(entry, LibraryPlace.Folder(back.folder), back.place), null)
    }

    private suspend fun latest(id: String, name: String): LibraryEntry? = try {
        try {
            LibraryEntry(request("/library/items/$id", null).getJSONObject("entry"))
        } catch (error: HubProblem) {
            if (error.missing && !error.itemUnavailable) search(id, name) else null
        }
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (_: Exception) {
        null
    }

    private suspend fun search(id: String, name: String): LibraryEntry? {
        val words = LibrarySearch.from(name, null)
        var cursor: String? = null
        var found: LibraryEntry? = null
        for (number in 1..searchedForItem) {
            val page = LibraryPage(request("/library/search", words?.body(cursor) ?: break))
            found = page.rows.firstOrNull { it.id == id }
            cursor = page.next
            if (found != null || cursor == null) break
        }
        return found
    }
}
