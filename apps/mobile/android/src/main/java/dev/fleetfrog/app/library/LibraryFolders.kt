package dev.fleetfrog.app.library

import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.runtime.mutableStateMapOf

private const val pageSize = 50

sealed interface FolderRow {
    val key: String
    val depth: Int

    class Entry(override val key: String, override val depth: Int, val entry: LibraryEntry, val expanded: Boolean) : FolderRow
    class Empty(override val key: String, override val depth: Int) : FolderRow
    class More(override val key: String, override val depth: Int, val pager: LibraryPager) : FolderRow
}

class LibraryFolders(private val read: suspend (folder: String?, cursor: String?) -> LibraryPage) {
    val root = LibraryPager { read(null, it) }
    val scroll = LazyListState()
    private val expanded = mutableStateMapOf<String, LibraryPager>()

    val rows get() = rows(root, "", 0)

    fun toggle(folder: LibraryEntry) {
        if (folder.id in expanded) collapse(folder.id) else expanded[folder.id] = LibraryPager { read(folder.id, it) }
    }

    private fun collapse(id: String) { expanded.remove(id)?.rows.orEmpty().forEach { collapse(it.id) } }

    suspend fun reload() = load { true }

    suspend fun refresh() = load { (it.rows?.size ?: 0) <= pageSize }

    fun edit(change: (LibraryEntry) -> LibraryEntry?) = (expanded.values + root).forEach { it.edit(change) }

    suspend fun reread() {
        val place = scroll.firstVisibleItemIndex
        val offset = scroll.firstVisibleItemScrollOffset
        val first = rows.getOrNull(place)?.key
        root.reread()
        expanded.values.toList().forEach { it.reread() }
        if (first != null && scroll.firstVisibleItemIndex == place && rows.getOrNull(place)?.key != first) scroll.requestScrollToItem(place, offset)
    }

    private suspend fun load(stale: (LibraryPager) -> Boolean) {
        val open = ArrayDeque(listOf(root))
        while (open.isNotEmpty()) {
            val pager = open.removeFirst()
            if (stale(pager)) {
                pager.reload()
                if (pager.problem != null && !pager.missing) return
            }
            pager.rows.orEmpty().filter { it.opensAsFolder }.mapNotNullTo(open) { expanded[it.id] }
        }
    }

    private fun rows(pager: LibraryPager, place: String, depth: Int): List<FolderRow> = buildList {
        val entries = pager.rows
        entries?.forEach { entry ->
            val key = place + "/" + entry.id
            val inside = expanded[entry.id].takeIf { entry.opensAsFolder }
            add(FolderRow.Entry(key, depth, entry, inside != null))
            if (inside != null) addAll(rows(inside, key, depth + 1))
        }
        if (entries == null || pager.next != null || pager.problem != null) add(FolderRow.More("$place/more", depth, pager))
        else if (entries.isEmpty()) add(FolderRow.Empty("$place/empty", depth))
    }
}
