package dev.fleetfrog.app.library

import dev.fleetfrog.app.Hub
import dev.fleetfrog.app.HubProblem
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.yield
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.io.IOException
import java.net.InetAddress
import java.net.ServerSocket
import java.time.Duration
import java.time.Instant

class SavedFilesTest {
    @get:Rule val folder = TemporaryFolder()
    private val origin = "https://hub.example"
    private val start = Instant.parse("2027-01-01T00:00:00Z")
    private val month = start + Duration.ofDays(30)
    private var clock = start
    private var connected = true
    private var latest = item("note.txt")
    private var checks = 0
    private var pictures = mapOf<String, String>()

    private suspend fun picture(address: String) = pictures[address]?.takeIf { connected }?.toByteArray() ?: throw IOException()

    private fun CoroutineScope.saved(key: String = "key", body: (LibraryFile) -> String = { it.path }) =
        SavedFiles(SavedFiles.home(folder.root, origin), key, this, { clock }, { checks++; if (!connected) throw IOException(); latest }, ::picture) { file, place ->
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

    private fun lost(path: String, text: String) = fileJson(path, text).put("missing", true).put("url", org.json.JSONObject.NULL)

    @Test fun filesTheHubLostStaySavedWhileOthersUpdate() = runBlocking {
        for (path in listOf("b.txt", "renamed.txt")) {
            val saved = saved().apply { load(); confirm("ari", month) }
            saved.keep(item("a.txt", "b.txt"))
            val latest = LibraryItem(itemJson(listOf(fileJson("new.txt"), lost(path, "b.txt"), lost("never saved.txt", "gone")), "new.txt"))
            val (copy, files) = requireNotNull(saved.update(latest))
            assertNull(saved.problems[sampleId])
            assertEquals(listOf("new.txt" to true, path to true, "never saved.txt" to false), copy.files.map { it.path to it.available })
            assertEquals("new.txt", files.open("new.txt").readText())
            assertEquals("b.txt", files.open(path).readText())
            connected = false
            saved.update(latest)
            assertNull(saved.problems[sampleId])
            assertEquals("b.txt", requireNotNull(saved.files(sampleId)).second.open(path).readText())
            connected = true
            saved.remove(sampleId)
        }
    }

    @Test fun aLostFileIsMatchedByItsIdBeforeItsPath() = runBlocking {
        val saved = saved().apply { load(); confirm("ari", month) }
        saved.keep(LibraryItem(itemJson(listOf(fileJson("a.txt").put("id", "1"), fileJson("b.txt").put("id", "2")), "a.txt")))
        val renamed = lost("renamed.txt", "edited").put("id", "2")
        val unrelated = lost("b.txt", "unrelated").put("id", "3")
        val (copy, files) = requireNotNull(saved.update(LibraryItem(itemJson(listOf(fileJson("a.txt").put("id", "1"), renamed, unrelated), "a.txt"))))
        assertEquals(listOf("a.txt" to true, "renamed.txt" to true, "b.txt" to false), copy.files.map { it.path to it.available })
        assertEquals("b.txt", files.open("renamed.txt").readText())
    }

    @Test fun twoFilesWithTheSameContentsKeepTheirOwnIds() = runBlocking {
        val saved = saved { "same" }.apply { load(); confirm("ari", month) }
        fun listing(vararg files: org.json.JSONObject) = LibraryItem(itemJson(files.toList(), "a.txt"))
        val a = fileJson("a.txt", "same").put("id", "1")
        val b = fileJson("b.txt", "same").put("id", "2")
        saved.keep(listing(a, b))
        saved.update(listing(a, lost("b.txt", "same").put("id", "2")))
        val other = fileJson("a.txt", "same").put("id", "1").put("deleted", true)
        val (copy, files) = requireNotNull(saved.update(listing(other, lost("b.txt", "edited").put("id", "2"))))
        assertEquals(listOf("2"), copy.files.map { it.id })
        assertEquals("same", files.open("b.txt").readText())
    }

    @Test fun anUpdateWrittenToDiskIsShownEvenWhenCancelled() = runBlocking {
        val saved = saved().apply { load(); confirm("ari", month) }
        for (turn in 1..20) {
            saved.keep(item("note.txt"))
            val manifest = folder.root.walk().first { it.name == "item.json" }
            val update = requireNotNull(saved.save(item("new.txt"), null))
            while ("new.txt" !in manifest.readText()) yield()
            update.cancelAndJoin()
            assertEquals(listOf("new.txt"), saved.copies.getValue(sampleId).files.map { it.path })
            assertEquals("new.txt", requireNotNull(saved.files(sampleId)).second.open("new.txt").readText())
        }
    }

    @Test fun anUpdateFinishingAfterTheLockStaysLocked() = runBlocking {
        val saved = saved().apply { load(); confirm("ari", month) }
        saved.keep(item("note.txt"))
        val manifest = folder.root.walk().first { it.name == "item.json" }
        val update = requireNotNull(saved.save(item("new.txt"), null))
        while ("new.txt" !in manifest.readText()) yield()
        saved.lock()
        update.join()
        assertTrue(saved.locked)
        assertTrue(saved.copies.isEmpty())
        saved.confirm("ari", month)
        assertEquals("new.txt", requireNotNull(saved.files(sampleId)).second.open("new.txt").readText())
    }

    @Test fun anEmptiedFolderLosesItsSavedFiles() = runBlocking {
        val saved = saved().apply { load(); confirm("ari", month) }
        fun folderOf(vararg files: org.json.JSONObject) = LibraryItem(itemJson(files.toList()).apply {
            getJSONObject("entry").put("folder", org.json.JSONObject().put("keepTogether", true).put("files", files.size))
        })
        saved.keep(folderOf(fileJson("a.txt")))
        saved.update(folderOf(lost("a.txt", "a.txt")))
        assertEquals("a.txt", requireNotNull(saved.files(sampleId)).second.open("a.txt").readText())
        assertEquals(emptyList<LibraryFile>(), requireNotNull(saved.update(folderOf())).first.files)
        assertNull(saved.problems[sampleId])
        assertEquals(setOf("item.json"), stored())
        assertTrue(saved().apply { load() }.has(sampleId))
    }

    @Test fun renamingAFileKeepsOneCopyOfIt() = runBlocking {
        val saved = saved { "tide" }.apply { load(); confirm("ari", month) }
        saved.keep(LibraryItem(itemJson(listOf(fileJson("a.txt", "tide"), fileJson("b.txt", "tide")))))
        saved.update(LibraryItem(itemJson(listOf(fileJson("c.txt", "tide"), fileJson("b.txt", "tide")))))
        assertEquals(setOf("item.json", "b.txt", "c.txt"), stored())
        assertEquals("tide", requireNotNull(saved.files(sampleId)).second.open("c.txt").readText())
    }

    @Test fun leavingTheAppStopsAnAutomaticUpdateButNotASave() = runBlocking {
        val started = List(2) { CompletableDeferred<Unit>() }
        var slow = false
        latest = item("big.txt")
        val saved = SavedFiles(SavedFiles.home(folder.root, origin), "key", this, { clock }, { latest }, ::picture) { file, place ->
            if (slow) { started.first { !it.isCompleted }.complete(Unit); awaitCancellation() }
            place.writeText(file.path)
        }
        saved.load()
        saved.confirm("ari", month)
        saved.keep(item("note.txt"))
        slow = true
        val sweep = launch { saved.updateAll() }
        started[0].await()
        sweep.cancelAndJoin()
        saved.finish()
        assertEquals(listOf("note.txt"), requireNotNull(saved.files(sampleId)).first.files.map { it.path })
        assertTrue("note.txt" in stored())
        saved.save(latest, null)
        val joined = launch { saved.updateAll() }
        started[1].await()
        joined.cancelAndJoin()
        assertTrue(saved.saving(sampleId))
        saved.remove(sampleId)
    }

    @Test fun anEditTheHubLostKeepsTheSavedText() = runBlocking {
        val saved = saved().apply { load(); confirm("ari", month) }
        saved.keep(item("a.txt", "b.txt"))
        val latest = LibraryItem(itemJson(listOf(fileJson("a.txt"), lost("b.txt", "edited")), "a.txt"))
        assertEquals("b.txt", requireNotNull(saved.update(latest)).second.open("b.txt").readText())
        saved.update(item("a.txt"))
        assertEquals(setOf("item.json", "a.txt"), stored())
    }

    @Test fun everySavedItemIsCheckedAtMostEveryQuarterHour() = runBlocking {
        val saved = saved().apply { load(); confirm("ari", month) }
        saved.updateAll()
        assertEquals(0, checks)
        saved.keep(item("note.txt"))
        latest = item("more.txt")
        connected = false
        saved.updateAll()
        assertEquals(listOf("note.txt"), saved.copies.getValue(sampleId).files.map { it.path })
        connected = true
        saved.updateAll()
        assertEquals(listOf("more.txt"), saved.copies.getValue(sampleId).files.map { it.path })
        clock += Duration.ofMinutes(14)
        saved.updateAll()
        assertEquals(2, checks)
        clock += Duration.ofMinutes(1)
        saved.updateAll()
        assertEquals(3, checks)
        saved.updateAll(early = true)
        assertEquals(4, checks)
        clock = month
        saved.updateAll(early = true)
        assertEquals(4, checks)
    }

    @Test fun onlyAnUnavailableItemLosesItsCopyWhenChecked() = runBlocking {
        for (refusal in listOf(HubProblem("Gone", missing = true), HubProblem("Ended", expired = true), HubProblem("Unavailable", itemUnavailable = true))) {
            val saved = SavedFiles(SavedFiles.home(folder.root, origin), "key", this, { clock }, { throw refusal }, ::picture) { file, place -> place.writeText(file.path) }
            saved.load()
            saved.confirm("ari", month)
            saved.keep(item("note.txt"))
            saved.updateAll()
            assertEquals(refusal.message, !refusal.itemUnavailable, saved.has(sampleId))
        }
        assertEquals(emptySet<String>(), stored())
    }

    private suspend fun afterReply(reply: String): Boolean = coroutineScope {
        ServerSocket(0, 5, InetAddress.getLoopbackAddress()).use { server ->
            val answering = launch(Dispatchers.IO) {
                server.accept().use { client ->
                    val request = client.getInputStream().bufferedReader()
                    while (!request.readLine().isNullOrEmpty()) Unit
                    client.getOutputStream().write(reply.toByteArray())
                }
            }
            val hub = Hub("http://127.0.0.1:${server.localPort}", "token")
            val saved = SavedFiles(SavedFiles.home(folder.root, origin), hub.signInKey, this, { clock }, hub::libraryItem, ::picture) { file, place -> place.writeText(file.path) }
            assertTrue(saved.belongsTo(hub))
            assertFalse(saved.belongsTo(Hub(hub.origin, "another")))
            assertFalse(saved.belongsTo(Hub(origin, "token")))
            saved.load()
            saved.confirm("ari", month)
            saved.keep(item("note.txt"))
            saved.updateAll()
            answering.join()
            saved.has(sampleId)
        }
    }

    @Test fun onlyTheHubsExactReplyDeletesACopy() = runBlocking {
        fun reply(status: String, body: String) = "HTTP/1.1 $status\r\nContent-Length: ${body.length}\r\nConnection: close\r\n\r\n$body"
        val unavailable = """{"reason":"LibraryItemUnavailable"}"""
        for (status in listOf("302 Found", "400 Bad Request", "401 Unauthorized", "403 Forbidden", "407 Proxy Authentication Required", "410 Gone",
            "500 Internal Server Error", "502 Bad Gateway", "503 Service Unavailable", "200 OK")) assertTrue(status, afterReply(reply(status, unavailable)))
        for (body in listOf("", "<html>Not found</html>", "{}", """{"reason":"NotFound"}""")) assertTrue(body, afterReply(reply("404 Not Found", body)))
        assertTrue(afterReply(""))
        assertFalse(afterReply(reply("404 Not Found", unavailable)))
    }

    @Test fun whatAnInterruptedUpdateLeftIsDeletedAtLaunch() = runBlocking {
        saved().apply { load(); confirm("ari", month) }.keep(item("note.txt"))
        val place = folder.root.walk().first { it.name == "item.json" }.parentFile
        File(place, "download123.tmp").writeText("half")
        File(place, "0".repeat(64)).apply { mkdirs() }.resolve("new.txt").writeText("new")
        val later = saved().apply { load() }
        assertEquals(setOf("item.json", "note.txt"), stored())
        assertEquals("note.txt", requireNotNull(later.files(sampleId)).second.open("note.txt").readText())
    }

    @Test fun savedFilesAreFoundByNameAndType() {
        val items = listOf("b tide.md" to "document", "Pond" to "website", "A tide" to "gallery").map { (name, kind) ->
            LibraryItem(itemJson(listOf(fileJson("a.txt")), kind = kind).apply { getJSONObject("entry").put("name", name) })
        }
        assertEquals(listOf("A tide", "b tide.md", "Pond"), savedEntries(items, "", null).map { it.name })
        assertEquals(listOf("A tide", "b tide.md"), savedEntries(items, " TIDE ", null).map { it.name })
        assertEquals(listOf("A tide"), savedEntries(items, "tide", LibraryKind.Images).map { it.name })
    }

    @Test fun aDamagedSavedFileIsDownloadedAgain() = runBlocking {
        val saved = saved().apply { load(); confirm("ari", month) }
        saved.keep(item("a.txt"))
        folder.root.walk().first { it.name == "a.txt" }.writeText("A.txt")
        assertEquals("a.txt", requireNotNull(saved.files(sampleId)).second.open("a.txt").readText())
        folder.root.walk().first { it.name == "a.txt" }.writeText("A.txt")
        val copies = requireNotNull(saved.update(item("a.txt", "b.txt")))
        assertNull(saved.problems[sampleId])
        assertEquals("a.txt", copies.second.open("a.txt").readText())
    }

    @Test fun anOpenCopyStopsReadingFilesOnceTheSignInEnds() = runBlocking {
        val saved = saved().apply { load(); confirm("ari", month) }
        saved.keep(item("index.html", "about.html"))
        val files = requireNotNull(saved.files(sampleId)).second
        files.open("index.html")
        clock = month
        for (path in listOf("index.html", "about.html")) {
            assertEquals(lockedMessage, runCatching { files.open(path) }.exceptionOrNull()?.message)
        }
    }

    @Test fun anItemKeepsShowingItsSavedCopyUntilTheUpdateArrives() = runBlocking {
        val saved = saved().apply { load(); confirm("ari", month) }
        assertNull(saved.update(item("a.txt")))
        saved.keep(item("a.txt"))
        connected = false
        assertEquals(listOf("a.txt"), requireNotNull(saved.update(item("b.txt"))).first.files.map { it.path })
        assertNotNull(saved.problems[sampleId])
        connected = true
        assertEquals(listOf("b.txt"), requireNotNull(saved.update(item("b.txt"))).first.files.map { it.path })
        assertNull(saved.problems[sampleId])
    }

    @Test fun movingOrPinningASavedItemUpdatesItsRow() = runBlocking {
        val saved = saved().apply { load(); confirm("ari", month) }
        saved.keep(item("a.txt"))
        val moved = itemJson(listOf(fileJson("a.txt")), "a.txt")
        moved.getJSONObject("entry").put("pinned", true).put("path", org.json.JSONArray(listOf("Elsewhere")))
        connected = false
        saved.update(LibraryItem(moved))
        val row = saved().apply { load() }.copies.getValue(sampleId).entry
        assertTrue(row.pinned)
        assertEquals(listOf("Elsewhere"), row.path)
    }

    @Test fun anEarlierSignInCannotTouchTheNewOnesFiles() = runBlocking {
        val earlier = saved("old key").apply { load(); confirm("ari", month) }
        earlier.keep(item("note.txt"))
        earlier.close()
        saved().apply { load(); confirm("ari", month) }
        earlier.remove(sampleId)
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
            val saved = SavedFiles(SavedFiles.home(folder.root, origin), "key", this, { clock }, { latest }, ::picture) { file, place ->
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

    private fun withIcon(address: String) = LibraryItem(itemJson(listOf(fileJson("a.txt")), "a.txt").apply { getJSONObject("entry").put("iconUrl", address) })

    private fun SavedFiles.icon() = iconPlace(copies.getValue(sampleId).entry)?.takeIf { it.isFile }?.readText()

    @Test fun aChosenIconIsSavedWithItsFileAndReplaced() = runBlocking {
        pictures = mapOf("/first" to "one", "/second" to "two")
        saved().apply { load(); confirm("ari", month) }.keep(withIcon("/first"))
        connected = false
        val later = saved().apply { load() }
        assertEquals("one", later.icon())
        connected = true
        later.update(withIcon("/second"))
        assertEquals("two", later.icon())
        assertEquals(1, stored().count { it.startsWith("icon-") })
        later.update(item("a.txt"))
        assertEquals(setOf("item.json", "a.txt"), stored())
    }

    @Test fun aFileIsSavedWithoutAnIconThatFailsAndGetsItLater() = runBlocking {
        var downloads = 0
        val saved = saved { downloads++; it.path }.apply { load(); confirm("ari", month) }
        saved.keep(withIcon("/first"))
        folder.root.walk().first { it.name == "a.txt" }.writeText("damaged")
        assertTrue(saved.has(sampleId))
        assertNull(saved.problems[sampleId])
        assertNull(saved.icon())
        val copy = saved.copies.getValue(sampleId)
        saved.update(withIcon("/first"))
        assertSame(copy, saved.copies.getValue(sampleId))
        pictures = mapOf("/first" to "one")
        saved.update(withIcon("/first"))
        assertEquals("one", saved.icon())
        assertEquals(1, downloads)
    }
}
