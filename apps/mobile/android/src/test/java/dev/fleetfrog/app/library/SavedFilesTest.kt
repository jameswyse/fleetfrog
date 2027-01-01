package dev.fleetfrog.app.library

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.yield
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.io.IOException
import java.time.Duration
import java.time.Instant

class SavedFilesTest {
    @get:Rule val folder = TemporaryFolder()
    private val origin = "https://hub.example"
    private val start = Instant.parse("2027-01-01T00:00:00Z")
    private val month = start + Duration.ofDays(30)
    private var clock = start
    private var connected = true

    private fun CoroutineScope.saved(key: String = "key", body: (LibraryFile) -> String = { it.path }) =
        SavedFiles(SavedFiles.home(folder.root, origin), key, this, { clock }) { file, place ->
            if (!connected) throw IOException()
            place.writeText(body(file))
        }

    private fun item(vararg paths: String) = LibraryItem(itemJson(paths.map { fileJson(it) }, paths.first()))

    private suspend fun SavedFiles.finish() { while (saving(sampleId)) yield() }

    private suspend fun SavedFiles.keep(item: LibraryItem) {
        save(item, null)
        finish()
    }

    private fun stored() = folder.root.walk().filter { it.isFile && it.name != "sign-in.json" }.map { it.name }.toSet()

    @Test fun savedItemsOpenWithoutTheHubUntilTheSignInEnds() = runBlocking {
        saved().apply { load(); confirm("ari", month) }.keep(item("index.html", "pages/about.html"))
        connected = false
        val later = saved().apply { load() }
        assertTrue(later.has(sampleId))
        val (copy, files) = requireNotNull(later.files(sampleId))
        assertEquals("index.html", copy.opening?.path)
        assertEquals("pages/about.html", files.open("pages/about.html").readText())
        assertNull(later.endsSoon)
        clock = month - Duration.ofDays(6)
        assertEquals(month, later.endsSoon)
        later.renewed(month + Duration.ofDays(24))
        assertNull(later.endsSoon)
        clock = month + Duration.ofDays(25)
        assertTrue(later.locked)
        assertNull(later.files(sampleId))
        assertTrue("index.html" in stored())
    }

    @Test fun onlyTheSameAccountUnlocksFilesAfterSigningInAgain() = runBlocking {
        saved().apply { load(); confirm("ari", month) }.run { keep(item("note.txt")); lock(); assertTrue(locked) }
        assertTrue(saved().apply { load() }.locked)
        val again = saved("new key").apply { load() }
        assertFalse(again.known)
        assertFalse(again.has(sampleId))
        again.confirm("ari", month)
        assertTrue(again.has(sampleId))
        val other = saved("other key").apply { load(); confirm("sam", month) }
        assertFalse(other.has(sampleId))
        assertEquals(emptySet<String>(), stored())
    }

    @Test fun aFailedSaveLeavesTheEarlierCopy() = runBlocking {
        val saved = saved().apply { load(); confirm("ari", month) }
        saved.keep(item("note.txt"))
        connected = false
        saved.keep(item("note.txt", "more.txt"))
        assertEquals("Can't reach the hub. Check your connection.", saved.problems[sampleId])
        assertEquals(listOf("note.txt"), saved.copies.getValue(sampleId).files.map { it.path })
        connected = true
        saved.keep(item("more.txt"))
        assertEquals(setOf("item.json", "more.txt"), stored())
        assertNull(saved.problems[sampleId])
    }

    @Test fun anEndedSignInStaysLockedWhenALateReplyArrives() = runBlocking {
        val saved = saved().apply { load(); confirm("ari", month) }
        saved.keep(item("note.txt"))
        saved.lock()
        saved.renewed(month)
        assertFalse(saved.has(sampleId))
        assertFalse(saved().apply { load() }.has(sampleId))
        saved.confirm("ari", month)
        assertTrue(saved.has(sampleId))
    }

    @Test fun anUpdateNeverDropsAFileTheHubLost() = runBlocking {
        val saved = saved().apply { load(); confirm("ari", month) }
        saved.keep(item("a.txt", "b.txt"))
        val lost = fileJson("b.txt").put("missing", true).put("url", org.json.JSONObject.NULL)
        saved.update(LibraryItem(itemJson(listOf(fileJson("a.txt"), lost), "a.txt")))
        saved.finish()
        assertTrue("b.txt" in stored())
        assertEquals("b.txt", requireNotNull(saved.files(sampleId)).second.open("b.txt").readText())
        saved.update(item("a.txt"))
        saved.finish()
        assertEquals(setOf("item.json", "a.txt"), stored())
    }

    @Test fun anEarlierSignInCannotTouchTheNewOnesFiles() = runBlocking {
        val earlier = saved("old key").apply { load(); confirm("ari", month) }
        earlier.keep(item("note.txt"))
        earlier.close()
        saved().apply { load(); confirm("ari", month) }
        earlier.lock()
        earlier.clear()
        assertTrue(saved().apply { load() }.has(sampleId))
    }

    @Test fun nothingIsSavedAfterSigningOut() = runBlocking {
        val saved = saved().apply { load(); confirm("ari", month) }
        saved.close()
        saved.keep(item("note.txt"))
        assertEquals(emptySet<String>(), stored())
    }

    @Test fun damagedDownloadsAreNeverSaved() = runBlocking {
        val saved = saved { "wrong" }.apply { load(); confirm("ari", month) }
        saved.keep(item("note.txt"))
        assertFalse(saved.has(sampleId))
        saved().load()
        assertEquals(emptySet<String>(), stored())
    }

    @Test fun removingAndDisconnectingStopASaveAndDeleteItsFiles() = runBlocking {
        for (stop in listOf<suspend (SavedFiles) -> Unit>({ it.remove(sampleId) }, { it.clear() })) {
            val started = CompletableDeferred<Unit>()
            val saved = SavedFiles(SavedFiles.home(folder.root, origin), "key", this, { clock }) { file, place ->
                place.writeText(file.path)
                if (file.path == "b.txt") { started.complete(Unit); awaitCancellation() }
            }
            saved.load()
            saved.confirm("ari", month)
            saved.save(item("a.txt", "b.txt"), null)
            started.await()
            stop(saved)
            assertFalse(saved.saving(sampleId))
            assertEquals(emptySet<String>(), stored())
        }
    }

    @Test fun signingOutDeletesOnlyThatHubsFiles() = runBlocking {
        saved().apply { load(); confirm("ari", month) }.keep(item("note.txt"))
        val other = SavedFiles.home(folder.root, "https://other.example").apply { mkdirs() }
        File(other, "kept.txt").writeText("kept")
        SavedFiles.keepOnly(folder.root, listOf("https://other.example"))
        assertEquals(setOf("kept.txt"), stored())
    }
}
