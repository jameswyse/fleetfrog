package dev.fleetfrog.app.library

import dev.fleetfrog.app.HubProblem
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class ItemFilesTest {
    @get:Rule val folder = TemporaryFolder()

    @Test fun filesDownloadOnceAndAreCheckedAgainLater() = runBlocking {
        var downloads = 0
        fun files() = ItemFiles(listOf(LibraryFile(fileJson("a/note.txt", "tide"))), folder.root) { _, place -> downloads++; place.writeText("tide") }
        val open = files()
        val places = List(4) { async { open.open("a/note.txt") } }.awaitAll()
        assertEquals(1, places.toSet().size)
        assertEquals("note.txt", places[0].name)
        files().open("a/note.txt")
        assertEquals(1, downloads)
        places[0].writeText("tidy")
        assertEquals("tide", files().open("a/note.txt").readText())
        assertEquals(2, downloads)
    }

    @Test fun damagedDownloadsAreRefusedAndRemoved() = runBlocking {
        for (body in listOf("tid", "tidy", "tides")) {
            val files = ItemFiles(listOf(LibraryFile(fileJson("note.txt", "tide"))), folder.root) { _, place -> place.writeText(body) }
            val error = runCatching { files.open("note.txt") }.exceptionOrNull()
            assertEquals("The file didn't arrive intact. Try again.", (error as HubProblem).message)
        }
        assertEquals(emptyList<String>(), folder.root.walk().filter { it.isFile }.map { it.name }.toList())
    }

    @Test fun missingFilesAreNotTreatedAsEmpty() = runBlocking {
        val files = ItemFiles(listOf(
            LibraryFile(fileJson("empty.txt", "")),
            LibraryFile(fileJson("missing.txt").put("missing", true)),
            LibraryFile(fileJson("nowhere.txt").put("url", org.json.JSONObject.NULL)),
            LibraryFile(fileJson("odd.txt").put("sha256", "../../escape")),
        ), folder.root) { _, _ -> }
        assertEquals(0, files.open("empty.txt").length())
        for (path in listOf("missing.txt", "nowhere.txt", "odd.txt", "unlisted.txt")) {
            assertEquals("This file is missing from the Library.", runCatching { files.open(path) }.exceptionOrNull()?.message)
        }
    }
}
