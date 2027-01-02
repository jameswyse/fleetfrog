package dev.fleetfrog.app.library

import android.content.Context
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import dev.fleetfrog.app.Hub
import dev.fleetfrog.app.HubProblem
import dev.fleetfrog.app.failure
import dev.fleetfrog.app.library.versions.VersionHistory
import kotlinx.coroutines.CancellationException
import java.io.File

enum class LibraryStepKind { ProjectFiles, Item, Contents, File, Comments, Versions, Version }

data class LibraryStep(val kind: LibraryStepKind, val target: String, val title: String)

class LibraryPath(saved: List<String> = emptyList()) {
    private val steps = mutableStateListOf<LibraryStep>().apply {
        saved.chunked(3).forEach { (kind, target, title) -> add(LibraryStep(LibraryStepKind.valueOf(kind), target, title)) }
    }
    private val items = HashMap<String, OpenItem>()
    private val pagers = HashMap<String, LibraryPager>()

    val step get() = steps.lastOrNull()
    val depth get() = steps.size
    private val LibraryStep.opensItem get() = kind == LibraryStepKind.Item || kind == LibraryStepKind.Version
    private val itemStep get() = steps.lastOrNull { it.kind == LibraryStepKind.Item }
    val showsItem get() = step?.opensItem == true
    val item get() = itemStep?.takeIf { step?.kind != LibraryStepKind.ProjectFiles }?.let { latest ->
        val version = steps.last { it.opensItem }.takeIf { it.kind == LibraryStepKind.Version }?.target
        items.getOrPut(latest.target + version?.let { "/$it" }.orEmpty()) { OpenItem(latest.target, version?.toInt()) }
    }
    val title get() = step?.let { if (it.opensItem) item?.entry?.name ?: it.title else it.title }

    fun open(entry: LibraryEntry) = push(LibraryStepKind.Item, entry.id, entry.name)
    fun show(entry: LibraryEntry) {
        steps.clear()
        items.clear()
        open(entry)
    }

    fun showProjectFiles() = push(LibraryStepKind.ProjectFiles, "", "Files")
    fun showComments() = push(LibraryStepKind.Comments, "", "Comments")
    fun showVersions() {
        if (steps.none { it.kind == LibraryStepKind.Versions }) push(LibraryStepKind.Versions, "", "Versions")
        else while (step?.kind != LibraryStepKind.Versions) back()
    }

    fun open(version: Int) = push(LibraryStepKind.Version, version.toString(), itemStep?.title.orEmpty())
    fun viewLatest() { while (step != null && step?.kind != LibraryStepKind.Item) back() }
    fun showContents() = push(LibraryStepKind.Contents, "", "Files")
    fun open(file: LibraryFile) = push(LibraryStepKind.File, file.path, file.name)

    private fun push(kind: LibraryStepKind, target: String, title: String) { steps.add(LibraryStep(kind, target, title)) }

    fun back() {
        val left = steps.removeLastOrNull()
        when (left?.kind) {
            LibraryStepKind.Item -> items.remove(left.target)
            LibraryStepKind.Version -> items.remove(itemStep?.target + "/" + left.target)
            else -> Unit
        }
    }

    fun leave(item: String) {
        while (steps.any { it.kind == LibraryStepKind.Item && it.target == item }) back()
    }

    fun pager(key: String, read: suspend (String?) -> LibraryPage) = pagers.getOrPut(key) { LibraryPager(read) }

    fun saved() = ArrayList(steps.flatMap { listOf(it.kind.name, it.target, it.title) })
}

class OpenItem(val id: String, val older: Int? = null) {
    val history = VersionHistory(id)
    var item by mutableStateOf<LibraryItem?>(null)
        private set
    var entry by mutableStateOf<LibraryEntry?>(null)
        private set
    var files by mutableStateOf<ItemFiles?>(null)
        private set
    var problem by mutableStateOf<String?>(null)
        private set
    var newest by mutableStateOf<Int?>(null)
        private set
    val downloaded = mutableStateMapOf<LibraryFile, File>()
    private var offline = false

    private fun show(shown: LibraryItem?, from: ItemFiles?, offline: Boolean = false) {
        files = from
        downloaded.clear()
        item = shown
        entry = shown?.entry
        this.offline = offline
    }

    suspend fun refresh(context: Context, hub: Hub, current: SavedFiles?, expired: () -> Unit) {
        val saved = current?.takeIf { it.belongsTo(hub) }
        problem = null
        if (older != null) return readOlder(older, context, hub, saved, expired)
        if (offline && saved?.has(id) != true) show(null, null)
        saved?.files(id)?.let { (copy, files) ->
            if (item == null || (offline && item?.sameFiles(copy) != true)) show(copy, files, offline = true)
        }
        try {
            val latest = hub.libraryItem(id)
            newest = latest.version
            if (item != null) entry = latest.entry
            val copy = saved?.update(latest)
            if (item?.sameFiles(copy?.first ?: latest) != true) {
                if (copy != null) show(copy.first, copy.second, offline = true)
                else show(latest, LibraryCache.files(context, hub, saved, latest))
            }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            newest = null
            val refused = error as? HubProblem
            if (refused?.expired == true || refused?.itemUnavailable == true) {
                show(null, null)
            }
            if (refused?.itemUnavailable == true) saved?.gone(id)
            if (item == null || saved?.has(id) != true) problem = failure(error)
            if (refused?.expired == true) expired()
        }
    }

    private suspend fun readOlder(version: Int, context: Context, hub: Hub, saved: SavedFiles?, expired: () -> Unit) {
        try {
            val read = LibraryItem(hub.request("/library/items/$id/versions/$version"))
            if (item?.sameFiles(read) == true) entry = read.entry else show(read, LibraryCache.files(context, hub, saved, read))
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            val refused = error as? HubProblem
            if (refused?.expired == true || refused?.missing == true) show(null, null)
            problem = failure(error)
            if (refused?.expired == true) expired()
        }
    }
}
