package dev.fleetfrog.app.library.organise

import dev.fleetfrog.app.library.LibraryEntry
import dev.fleetfrog.app.library.entryJson
import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class MoveFormTest {
    private fun id(number: Int) = "00000000-0000-4000-8000-" + number.toString().padStart(12, '0')

    private fun row(number: Int, name: String, folder: Boolean = true, kept: Boolean = false, project: String? = null, parent: String? = null, pinned: Boolean = false) =
        entryJson(id(number), keepTogether = kept.takeIf { folder }).put("name", name).put("project", project ?: JSONObject.NULL)
            .put("parent", parent ?: JSONObject.NULL).put("pinned", pinned).put("path", JSONArray())

    private fun page(next: String?, vararg rows: JSONObject) = JSONObject().put("rows", JSONArray(rows.toList())).put("next", next ?: JSONObject.NULL)

    private val asked = mutableListOf<String>()

    private fun form(shown: JSONObject) = MoveForm(LibraryEntry(shown), false) { path, _ ->
        asked.add(path)
        when (path) {
            "/projects" -> JSONObject().put("projects", JSONArray("""[{"id":"p2","name":"Tidebook"},{"id":"p3","name":"orchard"},{"id":"p1","name":"Barn"}]"""))
            "/library/folders" -> page("a", row(1, "Notes.pdf", folder = false, pinned = true), row(2, "Tidebook", project = "p2"), row(3, "Site", kept = true), row(8, "Oars.pdf", folder = false))
            "/library/folders?after=a" -> page(null, row(4, "Maps"), row(5, "Zoo.pdf", folder = false))
            "/library/search" -> page(null, row(6, "Orchard maps"), row(7, "Orchard.pdf", folder = false))
            else -> page(null)
        }
    }

    private suspend fun MoveForm.titles() = requireNotNull(choices).let { it.load(); assertNull(it.problem); listed(it).map(FolderChoice::title) }

    @Test fun foldersComeWithProjectsThatHaveNoneYet() = runBlocking {
        val form = form(row(9, "Coast.pdf", folder = false, parent = id(4)))
        assertEquals(emptyList<FolderChoice>(), form.listed(requireNotNull(form.choices)))
        assertEquals(listOf("Barn", "Maps", "orchard", "Tidebook"), form.titles())
        assertEquals(listOf("/projects", "/library/folders", "/library/folders?after=a"), asked)
        assertFalse(requireNotNull(form.choices).more)
    }

    @Test fun foldersAfterAFileOnAnEarlierPageAreListed() = runBlocking {
        val form = MoveForm(LibraryEntry(row(9, "Coast.pdf", folder = false)), false) { path, _ ->
            if (path.endsWith("?after=a")) page(null, row(6, "Shore")) else page("a", row(4, "Maps"), row(5, "Notes.pdf", folder = false))
        }
        form.open(FolderChoice(LibraryPlace.Folder(id(2)), "Tidebook", emptyList()))
        assertEquals(listOf("Maps", "Shore"), form.titles())
    }

    @Test fun aFolderNeverOffersItself() = runBlocking {
        assertFalse("Maps" in form(row(4, "Maps")).titles())
    }

    @Test fun onlyFoldersMoveToTheTopLevelAndNothingMovesWhereItIs() = runBlocking {
        val file = form(row(9, "Coast.pdf", folder = false, parent = id(4)))
        file.titles()
        assertFalse(file.allowed)
        file.open(file.listed(requireNotNull(file.choices)).first { it.title == "Maps" })
        assertFalse(file.allowed)
        file.back()
        file.open(file.listed(requireNotNull(file.choices)).first { it.title == "orchard" })
        assertTrue(file.allowed)
        assertEquals(emptyList<String>(), file.titles())
        assertTrue(form(row(4, "Maps", parent = id(2))).allowed)
        assertFalse(form(row(4, "Maps")).allowed)
    }

    @Test fun searchFindsFoldersAndProjects() = runBlocking {
        val form = form(row(9, "Coast.pdf", folder = false, parent = id(4)))
        form.titles()
        form.find("orchard")
        form.look()
        assertEquals(listOf("Orchard maps", "orchard"), form.titles())
    }
}
