package dev.fleetfrog.app.library.organise

import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import dev.fleetfrog.app.HubProblem
import dev.fleetfrog.app.failure
import dev.fleetfrog.app.items
import dev.fleetfrog.app.library.LibraryEntry
import dev.fleetfrog.app.library.LibraryPage
import dev.fleetfrog.app.library.LibrarySearch
import kotlinx.coroutines.CancellationException
import org.json.JSONObject

private const val topLevel = "Top level"
private const val searchedPages = 10
private const val enoughFound = 20

class FolderChoice(val place: LibraryPlace, val title: String, val path: List<String>)

class FolderChoices(private val pages: Int, private val enough: Int, private val extra: suspend () -> List<FolderChoice> = { emptyList() },
                    private val wanted: (LibraryEntry) -> Boolean, private val read: suspend (String?) -> LibraryPage) {
    var folders by mutableStateOf(emptyList<LibraryEntry>())
        private set
    var others by mutableStateOf(emptyList<FolderChoice>())
        private set
    var more by mutableStateOf(true)
        private set
    var problem by mutableStateOf<String?>(null)
        private set
    private var cursor: String? = null
    private var readOthers = false
    val scroll = LazyListState()

    val choices get() = folders.map { FolderChoice(LibraryPlace.Folder(it.id), it.name, it.path) } + others

    suspend fun load() {
        problem = null
        val before = folders.size
        try {
            if (!readOthers) {
                others = extra()
                readOthers = true
            }
            repeat(pages) {
                if (!more || folders.size - before >= enough) return
                val page = read(cursor)
                val known = folders.mapTo(HashSet()) { it.id }
                folders = folders + page.rows.filter { wanted(it) && known.add(it.id) }
                cursor = page.next
                more = cursor != null
            }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            if ((error as? HubProblem)?.cursorRefused == true) {
                cursor = null
                folders = emptyList()
            }
            problem = failure(error)
        }
    }
}

class FolderStop(val place: LibraryPlace, val title: String, val path: List<String>, val inside: FolderChoices)

class MoveForm(shown: LibraryEntry, val restoring: Boolean, private val request: suspend (String, JSONObject?) -> JSONObject) : LibraryForm(shown) {
    private val projects: suspend () -> List<FolderChoice> = {
        request("/projects", null).items("projects") { FolderChoice(LibraryPlace.Project(it.getString("id")), it.getString("name"), emptyList()) }
            .sortedWith(compareBy(String.CASE_INSENSITIVE_ORDER) { it.title })
    }
    private val top = FolderStop(LibraryPlace.Top, topLevel, emptyList(), inside(null))
    private val stops = mutableStateListOf(top)
    var text by mutableStateOf("")
        private set
    var found by mutableStateOf<Pair<LibrarySearch, FolderChoices>?>(null)
        private set

    val stop get() = stops.last()
    val nested get() = stops.size > 1
    val search get() = if (nested) null else LibrarySearch.from(text, null)
    val choices get() = search?.let { words -> found?.takeIf { it.first == words }?.second } ?: stop.inside.takeIf { search == null }

    fun listed(choices: FolderChoices): List<FolderChoice> {
        val existing = top.inside.folders.filter { it.isProjectFolder }.mapTo(HashSet()) { it.project }
        val missing = top.inside.others.filter { (it.place as LibraryPlace.Project).id !in existing }
        val words = search?.words
        return choices.choices.filter { it.place !is LibraryPlace.Project } + when {
            top.inside.more -> emptyList()
            words != null -> missing.filter { it.title.contains(words, ignoreCase = true) }
            choices === top.inside -> missing
            else -> emptyList()
        }
    }

    val allowed get() = when (val place = stop.place) {
        LibraryPlace.Top -> entry.folder != null && (restoring || entry.parent != null)
        is LibraryPlace.Folder -> restoring || place.id != entry.parent
        is LibraryPlace.Project -> true
    }

    private fun wanted(candidate: LibraryEntry) = candidate.opensAsFolder && !candidate.archived && candidate.id != entry.id

    private fun inside(folder: String?) = FolderChoices(Int.MAX_VALUE, Int.MAX_VALUE, if (folder == null) projects else ({ emptyList() }), ::wanted) { cursor ->
        val page = LibraryPage(request("/library/folders" + folder?.let { "/$it" }.orEmpty() + LibraryPage.query(cursor), null))
        val last = page.rows.lastOrNull()
        if (last != null && last.folder == null && !last.pinned) LibraryPage(page.rows, null) else page
    }

    fun find(words: String) { text = words }

    suspend fun look() {
        val words = search ?: return
        if (found?.first == words) return
        found = words to FolderChoices(searchedPages, enoughFound, wanted = ::wanted) { LibraryPage(request("/library/search", words.body(it))) }
    }

    fun open(choice: FolderChoice) {
        problem = null
        val inside = when (val place = choice.place) {
            is LibraryPlace.Folder -> inside(place.id)
            else -> FolderChoices(1, 1, wanted = ::wanted) { LibraryPage(emptyList(), null) }
        }
        stops.add(FolderStop(choice.place, choice.title, choice.path, inside))
    }

    fun back() {
        problem = null
        if (nested) stops.removeAt(stops.lastIndex)
    }

    override fun change(): LibraryChange {
        val stop = stop
        val place = if (stop.place == LibraryPlace.Top) "the top level" else stop.title
        return resend(if (restoring) LibraryChange.restore(entry, stop.place, place) else LibraryChange.move(entry, stop.place, place))
    }

    fun follow(latest: LibraryEntry) {
        entry = latest
        unanswered = null
    }
}
