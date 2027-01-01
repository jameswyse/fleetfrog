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
import kotlinx.coroutines.CancellationException
import java.io.File

enum class LibraryStepKind { ProjectFiles, Item, Contents, File }

data class LibraryStep(val kind: LibraryStepKind, val target: String, val title: String)

class LibraryPath(saved: List<String> = emptyList()) {
    private val steps = mutableStateListOf<LibraryStep>().apply {
        saved.chunked(3).forEach { (kind, target, title) -> add(LibraryStep(LibraryStepKind.valueOf(kind), target, title)) }
    }
    private val items = HashMap<String, OpenItem>()
    private val pagers = HashMap<String, LibraryPager>()

    val step get() = steps.lastOrNull()
    val depth get() = steps.size
    val item get() = steps.lastOrNull { it.kind == LibraryStepKind.Item }
        ?.takeIf { step?.kind != LibraryStepKind.ProjectFiles }?.let { items.getOrPut(it.target) { OpenItem(it.target) } }
    val title get() = step?.let { if (it.kind == LibraryStepKind.Item) item?.item?.entry?.name ?: it.title else it.title }

    fun open(entry: LibraryEntry) = push(LibraryStepKind.Item, entry.id, entry.name)
    fun show(entry: LibraryEntry) {
        steps.clear()
        items.clear()
        open(entry)
    }

    fun showProjectFiles() = push(LibraryStepKind.ProjectFiles, "", "Files")
    fun showContents() = push(LibraryStepKind.Contents, "", "Files")
    fun open(file: LibraryFile) = push(LibraryStepKind.File, file.path, file.name)

    private fun push(kind: LibraryStepKind, target: String, title: String) { steps.add(LibraryStep(kind, target, title)) }

    fun back() {
        val left = steps.removeLastOrNull()
        if (left?.kind == LibraryStepKind.Item) items.remove(left.target)
    }

    fun pager(key: String, read: suspend (String?) -> LibraryPage) = pagers.getOrPut(key) { LibraryPager(read) }

    fun saved() = ArrayList(steps.flatMap { listOf(it.kind.name, it.target, it.title) })
}

class OpenItem(val id: String) {
    var item by mutableStateOf<LibraryItem?>(null)
        private set
    var files by mutableStateOf<ItemFiles?>(null)
        private set
    var problem by mutableStateOf<String?>(null)
        private set
    val downloaded = mutableStateMapOf<LibraryFile, File>()

    suspend fun refresh(context: Context, hub: Hub, expired: () -> Unit) {
        problem = null
        try {
            val latest = hub.libraryItem(id)
            if (item?.sameFiles(latest) == true) return
            files = LibraryCache.files(context, hub, latest)
            downloaded.clear()
            item = latest
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            val refused = error as? HubProblem
            if (refused?.expired == true || refused?.itemUnavailable == true) {
                item = null
                files = null
                downloaded.clear()
            }
            problem = failure(error)
            if (refused?.expired == true) expired()
        }
    }
}
