package dev.fleetfrog.app.library

import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import java.io.IOException

class LibraryFoldersTest {
    private fun id(number: Int) = "00000000-0000-4000-8000-00000000000$number"
    private fun folder(number: Int) = LibraryEntry(entryJson(id(number), keepTogether = false))
    private fun file(number: Int) = LibraryEntry(entryJson(id(number)))
    private val maps = folder(1)
    private val coast = folder(2)
    private val plans = folder(3)

    private fun shown(folders: LibraryFolders) = folders.rows.map { row ->
        "-".repeat(row.depth) + when (row) {
            is FolderRow.Entry -> row.entry.id.last()
            is FolderRow.Empty -> "empty"
            is FolderRow.More -> if (row.pager.problem == null) "more" else "problem"
        }
    }

    @Test fun expandsFoldersInPlaceAndPagesEachOne() = runBlocking {
        val folders = LibraryFolders { folder, cursor ->
            when (folder to cursor) {
                null to null -> LibraryPage(listOf(maps, plans), null)
                maps.id to null -> LibraryPage(listOf(coast, file(4)), "2")
                maps.id to "2" -> LibraryPage(listOf(file(5)), null)
                coast.id to null -> LibraryPage(emptyList(), null)
                else -> throw IOException()
            }
        }
        assertEquals(listOf("more"), shown(folders))
        folders.reload()
        assertEquals(listOf("1", "3"), shown(folders))
        folders.toggle(maps)
        folders.toggle(coast)
        assertEquals(listOf("1", "-2", "--empty", "-4", "-more", "3"), shown(folders))
        (folders.rows[4] as FolderRow.More).pager.more()
        assertEquals(listOf("1", "-2", "--empty", "-4", "-5", "3"), shown(folders))
        folders.toggle(plans)
        assertEquals(listOf("3", "-problem"), shown(folders).takeLast(2))
        folders.toggle(maps)
        assertEquals(listOf("1", "3", "-problem"), shown(folders))
    }

    @Test fun pullingReloadsOpenFolders() = runBlocking {
        val reads = mutableListOf<String?>()
        val folders = LibraryFolders { folder, _ ->
            reads += folder
            LibraryPage(if (folder == null) listOf(maps) else emptyList(), null)
        }
        folders.reload()
        folders.toggle(maps)
        reads.clear()
        folders.reload()
        assertEquals(listOf(null, maps.id), reads)
    }

    @Test fun searchesForWordsTypesOrBoth() {
        assertNull(LibrarySearch.from("  ", null))
        assertEquals("""{"q":"coast"}""", LibrarySearch.from(" coast ", null)?.body(null).toString())
        val images = LibrarySearch.from("", LibraryKind.Images)?.body("2")
        assertEquals("[\"image\",\"gallery\"]", images?.getJSONArray("kinds").toString())
        assertEquals("2", images?.getString("after"))
        assertEquals(false, images?.has("q"))
    }
}
