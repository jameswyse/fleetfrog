package dev.fleetfrog.app.library

import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import dev.fleetfrog.app.HubProblem
import dev.fleetfrog.app.failure
import dev.fleetfrog.app.items
import dev.fleetfrog.app.library.organise.LibraryChange
import dev.fleetfrog.app.text
import dev.fleetfrog.app.urlEncoded
import kotlinx.coroutines.CancellationException
import org.json.JSONObject

class LibraryPage(val rows: List<LibraryEntry>, val next: String?) {
    constructor(json: JSONObject) : this(json.items("rows", ::LibraryEntry), json.text("next"))

    companion object {
        fun query(cursor: String?) = cursor?.let { "?after=" + urlEncoded(it) }.orEmpty()
    }
}

class FollowedEdits {
    private var patched = 0
    private var reread = 0

    suspend fun follow(applied: List<LibraryChange>, patch: (LibraryChange) -> Unit, readAgain: suspend () -> Unit) {
        if (reread == applied.size) return
        applied.drop(patched).forEach(patch)
        patched = applied.size
        readAgain()
        reread = patched
    }
}

class LibraryPager(private val read: suspend (String?) -> LibraryPage) {
    var rows by mutableStateOf<List<LibraryEntry>?>(null)
        private set
    var next by mutableStateOf<String?>(null)
        private set
    var problem by mutableStateOf<String?>(null)
        private set
    var missing = false
        private set
    var loading by mutableStateOf(false)
        private set
    val scroll = LazyListState()
    private var generation = 0
    private var refreshed: Int? = null
    private var failed: String? = null
    private val edits = FollowedEdits()

    suspend fun reload() = load(null)

    suspend fun refresh(version: Int) {
        if (refreshed == version && rows != null) return
        reload()
        refreshed = version
    }

    suspend fun more() {
        val cursor = next
        if (!loading && cursor != null) load(cursor)
    }

    suspend fun retry() = load(failed)

    fun edit(change: (LibraryEntry) -> LibraryEntry?) { rows = rows?.mapNotNull(change) }

    suspend fun follow(applied: List<LibraryChange>) = edits.follow(applied, { edit(it::applyTo) }, ::reread)

    suspend fun reread() {
        val wanted = rows?.size ?: return
        val current = ++generation
        loading = true
        try {
            val latest = LinkedHashMap<String, LibraryEntry>()
            var cursor: String? = null
            do {
                val page = read(cursor)
                page.rows.forEach { latest.putIfAbsent(it.id, it) }
                cursor = page.next
            } while (cursor != null && latest.size < wanted)
            if (generation != current) return
            rows = latest.values.toList()
            next = cursor
            problem = null
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            if (generation != current) return
            if ((error as? HubProblem)?.expired == true) {
                rows = null
                next = null
                problem = failure(error)
            }
        } finally {
            if (generation == current) loading = false
        }
    }

    private suspend fun load(cursor: String?) {
        val current = ++generation
        loading = true
        problem = null
        try {
            var earlier = if (cursor == null) emptyList() else rows.orEmpty()
            val page = try {
                read(cursor)
            } catch (refused: HubProblem) {
                if (cursor == null || !refused.cursorRefused) throw refused
                earlier = emptyList()
                read(null)
            }
            if (generation != current) return
            val known = earlier.mapTo(HashSet()) { it.id }
            rows = earlier + page.rows.filter { known.add(it.id) }
            next = page.next
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            if (generation != current) return
            if ((error as? HubProblem)?.expired == true) {
                rows = null
                next = null
            }
            failed = cursor.takeIf { rows != null }
            missing = (error as? HubProblem)?.missing == true
            problem = failure(error)
        } finally {
            if (generation == current) loading = false
        }
    }
}
