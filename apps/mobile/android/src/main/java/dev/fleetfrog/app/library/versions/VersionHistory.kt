package dev.fleetfrog.app.library.versions

import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import dev.fleetfrog.app.HubProblem
import dev.fleetfrog.app.failure
import dev.fleetfrog.app.instant
import dev.fleetfrog.app.items
import dev.fleetfrog.app.library.LibraryPage
import dev.fleetfrog.app.text
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import org.json.JSONObject

class LibraryVersion(json: JSONObject) {
    val number = json.getInt("version")
    val author = json.text("by") ?: "You"
    val saved = instant(json.getString("savedAt"))
    val note = json.text("note")?.ifBlank { null }
    val missing = json.getBoolean("missing")
}

class VersionHistory(item: String) {
    private val path = "/library/items/$item/versions"
    private val turn = Mutex()
    private var readFor: Any? = null
    private var next by mutableStateOf<String?>(null)
    var versions by mutableStateOf<List<LibraryVersion>?>(null)
        private set
    var problem by mutableStateOf<String?>(null)
        private set
    private var failed by mutableStateOf<String?>(null)
    val scroll = LazyListState()

    val hasMore get() = next != null
    val refreshFailed get() = problem != null && failed == null
    val latest get() = versions?.firstOrNull()?.number

    suspend fun refresh(reason: Any, request: suspend (String) -> JSONObject) = turn.withLock {
        if (readFor != reason && read(null, request)) readFor = reason
    }

    suspend fun more(request: suspend (String) -> JSONObject) = turn.withLock { next?.let { read(it, request) } }

    suspend fun retry(request: suspend (String) -> JSONObject) = turn.withLock { read(failed, request) }

    private suspend fun read(cursor: String?, request: suspend (String) -> JSONObject): Boolean {
        problem = null
        try {
            val page = request(path + LibraryPage.query(cursor))
            val earlier = if (cursor == null) emptyList() else versions.orEmpty()
            versions = (earlier + page.items("rows", ::LibraryVersion)).distinctBy { it.number }
            next = page.text("next")
            return true
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            if ((error as? HubProblem)?.missing == true) {
                versions = null
                next = null
            }
            failed = cursor.takeIf { versions != null }
            problem = failure(error)
            return false
        }
    }
}
