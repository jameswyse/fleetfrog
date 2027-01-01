package dev.fleetfrog.app.library.organise

import androidx.compose.ui.text.input.TextFieldValue
import dev.fleetfrog.app.HubProblem
import dev.fleetfrog.app.library.LibraryEntry
import dev.fleetfrog.app.library.LibraryItem
import dev.fleetfrog.app.library.SavedFiles
import dev.fleetfrog.app.library.entryJson
import dev.fleetfrog.app.library.fileJson
import dev.fleetfrog.app.library.itemJson
import dev.fleetfrog.app.library.sampleId
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.yield
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.IOException
import java.time.Instant

private const val maps = "00000000-0000-4000-8000-0000000000d1"
private const val charts = "00000000-0000-4000-8000-0000000000d2"

class LibraryEditorTest {
    @get:Rule val folder = TemporaryFolder()
    private val sent = mutableListOf<Pair<String, JSONObject?>>()
    private val replies = ArrayDeque<(JSONObject?) -> JSONObject>()
    private val accepts: (JSONObject?) -> JSONObject = { JSONObject().put("change", it?.getString("change")).put("items", JSONArray()) }
    private val loses: (JSONObject?) -> JSONObject = { throw IOException() }
    private val sharing = refuses(409, """{"reason":"ConfirmSharing","items":[{"id":"$sampleId","name":"Coast.pdf"}],"clients":[{"id":"g1","label":"Barn helper"},{"id":"g2","label":null}]}""")

    private fun refuses(status: Int, body: String?): (JSONObject?) -> JSONObject = {
        throw HubProblem("", status = status, refusal = body?.let(::JSONObject))
    }

    private fun entry(name: String = "Coast.pdf", parent: String? = maps, description: String? = null, path: List<String> = listOf("Tidebook", "Maps")) =
        LibraryEntry(entryJson().put("name", name).put("parent", parent ?: JSONObject.NULL).put("description", description ?: JSONObject.NULL).put("path", JSONArray(path)))

    private fun item(entry: LibraryEntry): (JSONObject?) -> JSONObject = { JSONObject().put("entry", entryJson().put("name", entry.name)
        .put("parent", entry.parent).put("description", entry.description ?: JSONObject.NULL).put("path", JSONArray(entry.path))) }

    private fun unanswered(key: String = "key") = UnansweredChange(folder.root.resolve("changes"), key)

    private suspend fun CoroutineScope.editor(saved: SavedFiles? = null, key: String = "key", access: LibraryAccess = LibraryAccess.Allowed) =
        LibraryEditor(unanswered(key), saved, this) { path, body ->
            sent.add(path to body)
            replies.removeFirst()(body)
        }.apply { load(); found(access) }

    private suspend fun LibraryEditor.settle() = withTimeout(5000) { do yield() while (working != null) }

    private fun editing(test: suspend CoroutineScope.() -> LibraryEditor) = runBlocking { test().close() }

    private val changes get() = sent.mapNotNull { it.second }
    private fun step(number: Int = changes.lastIndex) = changes[number].getJSONArray("steps").getJSONObject(0)

    @Test fun aLostReplySendsTheSameBodyAgain() = editing {
        editor().apply {
            replies += listOf(loses, refuses(503, null), accepts)
            trash(entry())
            settle()
            assertEquals(lostReply, notice?.text)
            assertEquals("Try again", notice?.button)
            repeat(2) { act(requireNotNull(notice)); settle() }
            assertEquals("Moved to Trash", notice?.text)
            assertEquals(3, changes.size)
            assertEquals(1, changes.map { it.toString() }.toSet().size)
            assertTrue(changes[0].getString("change").matches(Regex("[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}")))
            assertNull(unanswered().read())
        }
    }

    @Test fun anUnreadableReplyCountsAsLost() = editing {
        editor().apply {
            replies += listOf({ JSONObject() }, { JSONObject().put("change", "another") })
            pin(entry())
            settle()
            assertEquals(lostReply, notice?.text)
            act(requireNotNull(notice))
            settle()
            assertEquals(lostReply, notice?.text)
            assertEquals(changes[0].getString("change"), unanswered().read()?.id)
        }
    }

    @Test fun theNextLaunchResendsAnUnansweredChangeOnce() = runBlocking {
        replies += loses
        editor().apply { archive(entry()); settle(); close() }
        replies += accepts
        editor().apply {
            settle()
            assertEquals("Archived", notice?.text)
            found(LibraryAccess.Allowed)
            settle()
            close()
        }
        assertEquals(2, changes.size)
        assertEquals(changes[0].toString(), changes[1].toString())
        editor().apply { settle(); close() }
        assertEquals(2, changes.size)
    }

    @Test fun closingTheAppBeforeTheReplyKeepsTheChange() = runBlocking {
        val reply = CompletableDeferred<JSONObject>()
        val first = LibraryEditor(unanswered(), null, this) { _, _ -> reply.await() }.apply { load(); found(LibraryAccess.Allowed) }
        first.trash(entry())
        withTimeout(5000) { while (unanswered().read() == null) yield() }
        first.close()
        replies += refuses(409, """{"reason":"NotInThisState","id":"$sampleId","step":0}""")
        editor().apply {
            settle()
            assertEquals("Couldn't move \"Coast.pdf\" to Trash. $changedItem", notice?.text)
            close()
        }
        assertNull(unanswered().read())
    }

    @Test fun anotherSignInNeverResendsAChange() = runBlocking {
        replies += loses
        editor().apply { trash(entry()); settle(); close() }
        editor(key = "another").apply { settle(); close() }
        assertEquals(1, changes.size)
        UnansweredChange.keepOnly(folder.root.resolve("changes"), listOf("another"))
        editor().apply { settle(); close() }
        assertEquals(1, changes.size)
    }

    @Test fun dismissingALostReplyForgetsItAndReadsTheListsAgain() = editing {
        editor().apply {
            replies += loses
            trash(entry())
            settle()
            dismiss(requireNotNull(notice))
            withTimeout(5000) { while (applied.isEmpty()) yield() }
            assertNull(unanswered().read())
            assertFalse(applied.single().leavesLists)
        }
    }

    @Test fun undoSendsANewIdAndSurvivesALostReply() = editing {
        editor().apply {
            replies += listOf(accepts, loses, accepts)
            archive(entry())
            settle()
            assertEquals("Undo", notice?.button)
            act(requireNotNull(notice))
            settle()
            act(requireNotNull(notice))
            settle()
            val (change, undo, again) = changes
            assertEquals(listOf("/library/changes", "/library/changes/undo", "/library/changes/undo"), sent.map { it.first })
            assertEquals(change.getString("change"), undo.getString("undo"))
            assertNotEquals(change.getString("change"), undo.getString("change"))
            assertEquals(undo.toString(), again.toString())
            assertEquals(setOf("change", "undo"), undo.keys().asSequence().toSet())
            assertNull(notice)
        }
    }

    @Test fun pinningShowsNoMessageAndKeepsAnEarlierUndo() = editing {
        editor().apply {
            replies += listOf(accepts, accepts)
            archive(entry())
            settle()
            val undo = notice
            pin(entry("Other.pdf"))
            settle()
            assertSame(undo, notice)
            assertEquals(true, applied.last().applyTo(entry())?.pinned)
        }
    }

    @Test fun sharingAsksFirstAndSendsTheSameIdWithEveryClient() = editing {
        editor().apply {
            move(entry())
            (form as MoveForm).open(FolderChoice(LibraryPlace.Folder(charts), "Charts", listOf("Tidebook")))
            replies += listOf(sharing, accepts)
            submit()
            settle()
            assertEquals("Barn helper, Unnamed client will gain access to Coast.pdf.", question?.text)
            assertEquals("Move and share", question?.button)
            assertFalse(changes[0].has("accepted"))
            assertEquals(maps, step(0).getString("was"))
            agree()
            settle()
            assertEquals(changes[0].getString("change"), changes[1].getString("change"))
            assertEquals("[\"g1\",\"g2\"]", changes[1].getJSONArray("accepted").toString())
            assertEquals("Moved to Charts", notice?.text)
            assertNull(form)
        }
    }

    @Test fun decliningToShareChangesNothingAndKeepsTheFolderChooser() = editing {
        editor().apply {
            move(entry())
            (form as MoveForm).open(FolderChoice(LibraryPlace.Project("p2"), "Orchard", emptyList()))
            replies += sharing
            submit()
            settle()
            decline()
            assertNotNull(form)
            assertEquals(1, changes.size)
            assertEquals("p2", step().getJSONObject("to").getString("project"))
            assertNull(unanswered().read())
        }
    }

    @Test fun undoAsksToShareInItsOwnWords() = editing {
        editor().apply {
            replies += listOf(accepts, sharing, accepts)
            trash(entry())
            settle()
            act(requireNotNull(notice))
            settle()
            assertEquals("Undo and share", question?.button)
            agree()
            settle()
            assertEquals(changes[1].getString("change"), changes[2].getString("change"))
        }
    }

    @Test fun aNameChangedElsewhereIsShownBeforeSavingAgain() = editing {
        editor().apply {
            edit(entry())
            val open = form as EditForm
            open.type(TextFieldValue("Shore.pdf"))
            val changed = refuses(409, """{"reason":"ChangedSince","entries":[{"id":"$sampleId","name":"Bilge.pdf"}]}""")
            replies += listOf(changed, item(entry("Bilge.pdf", description = "2026 survey")), accepts)
            submit()
            settle()
            assertEquals("Bilge.pdf", open.newerName)
            assertEquals("Shore.pdf", open.name.text)
            assertNull(open.newerDescription)
            assertEquals("2026 survey", open.description)
            submit()
            settle()
            assertEquals("Bilge.pdf", step().getString("was"))
            assertNotEquals(changes[0].getString("change"), changes[1].getString("change"))
            assertEquals("Saved", notice?.text)
        }
    }

    @Test fun aFolderRenamedElsewhereIsFoundByItsNewName() = editing {
        val named = { name: String -> entryJson(keepTogether = false).put("name", name).put("parent", maps).put("path", JSONArray()) }
        editor().apply {
            edit(LibraryEntry(named("Maps")))
            val open = form as EditForm
            open.type(TextFieldValue("Shore"))
            replies += listOf(refuses(409, """{"reason":"ChangedSince","entries":[{"id":"$sampleId","name":"Bilge"}]}"""),
                { throw HubProblem("", missing = true) }, { JSONObject().put("rows", JSONArray(listOf(named("Bilge")))).put("next", JSONObject.NULL) })
            submit()
            settle()
            assertEquals("Bilge", changes.last().getString("q"))
            assertEquals("Bilge", open.newerName)
        }
    }

    @Test fun usingTheNewerNameSavesNothing() = editing {
        editor().apply {
            edit(entry())
            val open = form as EditForm
            open.type(TextFieldValue("Shore.pdf"))
            replies += listOf(refuses(409, """{"reason":"ChangedSince","entries":[]}"""), item(entry("Bilge.pdf")))
            submit()
            settle()
            open.useNewerName()
            submit()
            assertNull(form)
            assertEquals(1, changes.size)
            assertEquals(1, applied.size)
        }
    }

    @Test fun aFileMovedElsewhereAsksBeforeMovingIt() = editing {
        editor().apply {
            move(entry())
            (form as MoveForm).open(FolderChoice(LibraryPlace.Folder(charts), "Charts", listOf("Tidebook")))
            val drafts = "00000000-0000-4000-8000-0000000000d3"
            replies += listOf(refuses(409, """{"reason":"ChangedSince","entries":[{"id":"$sampleId","name":"Coast.pdf"}]}"""),
                item(entry(parent = drafts, path = listOf("Tidebook", "Drafts"))), accepts)
            submit()
            settle()
            assertEquals("Coast.pdf is now in Tidebook / Drafts.", question?.text)
            agree()
            settle()
            assertEquals(drafts, step().getString("was"))
            assertEquals("Moved to Charts", notice?.text)
        }
    }

    @Test fun anotherDestinationAfterALostReplyStillAsksBeforeUndoingSomeoneElsesMove() = editing {
        editor().apply {
            move(entry())
            val open = form as MoveForm
            val drafts = "00000000-0000-4000-8000-0000000000d3"
            val logs = "00000000-0000-4000-8000-0000000000d4"
            open.open(FolderChoice(LibraryPlace.Folder(charts), "Charts", listOf("Tidebook")))
            replies += listOf(loses, refuses(409, """{"reason":"ChangedSince","entries":[{"id":"$sampleId","name":"Coast.pdf"}]}"""),
                item(entry(parent = drafts, path = listOf("Tidebook", "Drafts"))))
            submit()
            settle()
            open.open(FolderChoice(LibraryPlace.Folder(logs), "Logs", listOf("Tidebook")))
            submit()
            settle()
            assertEquals(maps, step().getString("was"))
            assertNotEquals(changes[0].getString("change"), changes[1].getString("change"))
            assertEquals("Coast.pdf is now in Tidebook / Drafts.", question?.text)
            assertEquals(2, changes.size)
        }
    }

    @Test fun aTakenNameStaysInTheFormAndAnotherNameGetsANewId() = editing {
        editor().apply {
            edit(entry())
            val open = form as EditForm
            open.type(TextFieldValue("Shore.pdf"))
            replies += listOf(refuses(409, """{"reason":"NameTaken","id":"g","name":"Shore.pdf","folder":false,"version":2,"description":null,"step":0}"""), loses, accepts)
            submit()
            settle()
            assertEquals("This folder already contains \"Shore.pdf\". Choose a different name or location.", open.problem)
            open.type(TextFieldValue("  Shore two.pdf "))
            assertNull(open.problem)
            submit()
            settle()
            assertTrue(open.resends)
            submit()
            settle()
            assertEquals("Shore two.pdf", step().getString("name"))
            assertNotEquals(changes[0].getString("change"), changes[1].getString("change"))
            assertEquals(changes[1].toString(), changes[2].toString())
        }
    }

    @Test fun editingAfterALostReplySettlesTheFirstEditBeforeSavingTheNext() = editing {
        editor().apply {
            edit(entry(description = "Old"))
            val open = form as EditForm
            open.type(TextFieldValue("Bay.pdf"))
            replies += listOf(loses, accepts, accepts)
            submit()
            settle()
            open.type(TextFieldValue("Coast.pdf"))
            open.describe("New")
            assertFalse(open.resends)
            submit()
            settle()
            assertEquals(3, changes.size)
            assertEquals(changes[0].toString(), changes[1].toString())
            assertNotEquals(changes[0].getString("change"), changes[2].getString("change"))
            assertEquals("Coast.pdf", step().getString("name"))
            assertEquals("Bay.pdf", step().getString("was"))
            assertEquals(2, changes[2].getJSONArray("steps").length())
            assertEquals("Saved", notice?.text)
            assertNull(notice?.button)
            assertNull(form)
        }
    }

    @Test fun aRefusedFirstEditMakesWayForTheNextOne() = editing {
        editor().apply {
            edit(entry())
            val open = form as EditForm
            open.type(TextFieldValue("Bay.pdf"))
            replies += listOf(loses, refuses(409, """{"reason":"NameTaken","name":"Bay.pdf","folder":null}"""), accepts)
            submit()
            settle()
            open.type(TextFieldValue("Cove.pdf"))
            submit()
            settle()
            assertEquals("Cove.pdf", step().getString("name"))
            assertEquals("Coast.pdf", step().getString("was"))
            assertEquals("Saved", notice?.text)
            assertEquals("Undo", notice?.button)
        }
    }

    @Test fun puttingTheNameBackAfterALostReplyPutsItBackOnTheHub() = editing {
        editor().apply {
            edit(entry())
            val open = form as EditForm
            open.type(TextFieldValue("Bay.pdf"))
            replies += listOf(loses, accepts, accepts)
            submit()
            settle()
            open.type(TextFieldValue("Coast.pdf"))
            submit()
            settle()
            assertEquals("Coast.pdf", step().getString("name"))
            assertEquals("Bay.pdf", step().getString("was"))
            assertNull(unanswered().read())
        }
    }

    @Test fun badNamesNeverReachTheHub() = editing {
        editor().apply {
            edit(entry())
            val open = form as EditForm
            for (name in listOf("", "  ", "a/b", "a\\b", "..", "a\nb", "a".repeat(256))) {
                open.type(TextFieldValue(name))
                submit()
                assertEquals("Enter a name without slashes or line breaks.", open.problem)
            }
            assertTrue(sent.isEmpty())
        }
    }

    @Test fun aReadOnlySignInOffersToConnectAgain() = editing {
        editor().apply {
            replies += refuses(403, """{"reason":"SignInAgain"}""")
            pin(entry())
            settle()
            assertEquals(LibraryAccess.ReadOnly, access)
            assertEquals(true, notice?.connects)
            assertFalse(ready)
        }
    }

    @Test fun anEndedSignInForgetsTheChange() = editing {
        editor().apply {
            edit(entry())
            (form as EditForm).describe("New")
            replies += { throw HubProblem("Your sign-in has ended.", expired = true) }
            submit()
            settle()
            assertNull(form)
            assertNull(notice)
            assertNull(unanswered().read())
        }
    }

    @Test fun switchingAccountInTheMiddleOfAnEditStopsIt() = runBlocking {
        val reply = CompletableDeferred<JSONObject>()
        val editor = LibraryEditor(unanswered(), null, this) { _, _ -> reply.await() }.apply { load(); found(LibraryAccess.Allowed) }
        editor.edit(entry())
        (editor.form as EditForm).describe("New")
        editor.submit()
        withTimeout(5000) { while (unanswered().read() == null) yield() }
        editor.close()
        reply.complete(JSONObject())
        yield()
        assertNull(editor.form)
        assertTrue(editor.applied.isEmpty())
    }

    @Test fun undoIntoAnotherProjectMovesBackFromWhereItIsNow() = editing {
        editor().apply {
            replies += listOf(accepts,
                refuses(409, """{"reason":"InAnotherProject","entries":[{"id":"$sampleId","name":"Coast.pdf","project":"Tidebook","to":{"folder":"$maps","path":["Tidebook","Maps"]}}]}"""),
                item(entry(parent = charts)), accepts)
            move(entry())
            (form as MoveForm).open(FolderChoice(LibraryPlace.Folder(charts), "Charts", emptyList()))
            submit()
            settle()
            act(requireNotNull(notice))
            settle()
            assertEquals("Undo can't move Coast.pdf back to Tidebook. Move it there yourself to check who can open it.", notice?.text)
            act(requireNotNull(notice))
            withTimeout(5000) { while (notice?.text != "Moved to Maps") yield() }
            assertEquals(charts, step().getString("was"))
            assertEquals(maps, step().getJSONObject("to").getString("folder"))
        }
    }

    @Test fun refusalsUseTheDashboardsWords() {
        val move = LibraryChange.move(entry(), LibraryPlace.Folder(charts), "Charts")
        fun told(body: String, change: LibraryChange = move) = LibraryRefusal.from(JSONObject(body), change).message
        assertEquals("Choose an available folder.", told("""{"reason":"FolderGone","id":"d2"}"""))
        assertEquals("Choose a location outside this folder.", told("""{"reason":"InsideItself","id":"d"}"""))
        assertEquals("Manage this folder from Projects.", told("""{"reason":"ProjectFolder","id":"d"}"""))
        assertEquals("Couldn't change the Library.", told("""{"reason":"SomethingNew"}"""))
        assertEquals("Couldn't change the Library.", told("""{"reason":"NameTaken"}"""))
        assertEquals("Couldn't change the Library.", LibraryRefusal.from(null, move).message)
        assertEquals("\"Bilge.pdf\" has changed since, so this can't be undone. Move or rename it yourself instead.",
            told("""{"reason":"ChangedSince","entries":[{"id":"f","name":"Bilge.pdf"}]}""", move.undo()))
        assertEquals("\"Coast.pdf\" is no longer in the Trash, so this can't be undone.",
            told("""{"reason":"DeletedSince","entries":[{"id":null,"name":"Coast.pdf"}]}""", LibraryChange.trash(entry()).undo()))
        assertEquals("Couldn't undo. Restore \"Coast.pdf\" from the Trash in the dashboard.",
            told("""{"reason":"NotFound","id":"c1"}""", LibraryChange.trash(entry()).undo()))
    }

    private fun CoroutineScope.saved(details: suspend (String) -> LibraryItem) = SavedFiles(folder.root.resolve("saved"), "key", this,
        { Instant.parse("2027-01-01T00:00:00Z") }, details, { throw IOException() }) { file, place -> place.writeText(file.path) }

    private suspend fun SavedFiles.keep(item: LibraryItem) {
        load()
        confirm("ari", Instant.parse("2027-01-30T00:00:00Z"))
        save(item, null)?.join()
    }

    @Test fun trashingKeepsTheOfflineCopyUntilItsDetailsSayItIsGone() = editing {
        var trashed = false
        val item = LibraryItem(itemJson(listOf(fileJson("note.txt")), "note.txt"))
        val saved = saved { if (trashed) throw HubProblem("", missing = true, itemUnavailable = true) else item }
        saved.keep(item)
        editor(saved).apply {
            replies += listOf({ trashed = true; accepts(it) }, { trashed = false; accepts(it) }, { trashed = true; accepts(it) })
            trash(item.entry)
            settle()
            saved.updateAll(early = true)
            assertTrue(saved.has(sampleId))
            assertTrue(saved.listed.isEmpty())
            act(requireNotNull(notice))
            settle()
            assertTrue(saved.has(sampleId))
            assertEquals(1, saved.listed.size)
            trash(item.entry)
            settle()
            dismiss(requireNotNull(notice))
            withTimeout(5000) { while (saved.has(sampleId)) yield() }
        }
    }

    @Test fun undoWorksWhileOfflineCopiesAreStillBeingChecked() = editing {
        val item = LibraryItem(itemJson(listOf(fileJson("note.txt")), "note.txt"))
        val checked = CompletableDeferred<LibraryItem>()
        val saved = saved { checked.await() }
        saved.keep(item)
        editor(saved).apply {
            replies += listOf(accepts, accepts)
            archive(item.entry)
            settle()
            act(requireNotNull(notice))
            settle()
            assertEquals(2, changes.size)
            checked.complete(item)
        }
    }

    @Test fun trashingAFolderKeepsTheCopiesInsideItUntilUndoEnds() = editing {
        val item = LibraryItem(itemJson(listOf(fileJson("note.txt")), "note.txt"))
        val saved = saved { throw HubProblem("", missing = true, itemUnavailable = true) }
        saved.keep(item)
        editor(saved).apply {
            replies += accepts
            trash(LibraryEntry(entryJson(maps, keepTogether = false).put("name", "Maps")))
            settle()
            saved.gone(sampleId)
            saved.updateAll(early = true)
            assertTrue(saved.has(sampleId))
            dismiss(requireNotNull(notice))
            withTimeout(5000) { while (saved.has(sampleId)) yield() }
        }
    }

    @Test fun trashingTwoFilesRemovesBothFromOffline() = editing {
        val first = LibraryItem(itemJson(listOf(fileJson("note.txt")), "note.txt"))
        val second = LibraryItem(JSONObject(first.source.toString()).apply { getJSONObject("entry").put("id", charts) })
        val saved = saved { throw HubProblem("", missing = true, itemUnavailable = true) }
        saved.keep(first)
        saved.save(second, null)?.join()
        editor(saved).apply {
            replies += listOf(accepts, accepts)
            trash(first.entry)
            settle()
            trash(second.entry)
            settle()
            withTimeout(5000) { while (saved.has(sampleId)) yield() }
            assertTrue(saved.has(charts))
            assertTrue(saved.listed.isEmpty())
            dismiss(requireNotNull(notice))
            withTimeout(5000) { while (saved.has(charts)) { assertTrue(saved.listed.isEmpty()); yield() } }
        }
    }

    @Test fun aTrashedFileStaysOutOfOfflineWhileATrashedFolderCanBeUndone() = editing {
        val item = LibraryItem(itemJson(listOf(fileJson("note.txt")), "note.txt"))
        val checked = mutableListOf<String>()
        val saved = saved { checked.add(it); throw HubProblem("", missing = true, itemUnavailable = true) }
        saved.keep(item)
        editor(saved).apply {
            replies += listOf(accepts, accepts)
            trash(item.entry)
            settle()
            trash(LibraryEntry(entryJson(maps, keepTogether = false).put("name", "Maps")))
            settle()
            withTimeout(5000) { while (checked.isEmpty()) yield() }
            repeat(5) { yield() }
            assertTrue(saved.has(sampleId))
            assertTrue(saved.listed.isEmpty())
            dismiss(requireNotNull(notice))
            withTimeout(5000) { while (saved.has(sampleId)) yield() }
        }
    }

    @Test fun aRenameReachesTheOfflineCopyWithoutDownloadingAgain() = editing {
        val item = LibraryItem(itemJson(listOf(fileJson("note.txt")), "note.txt"))
        val renamed = LibraryItem(JSONObject(item.source.toString()).apply { getJSONObject("entry").put("name", "Shore") })
        val saved = saved { renamed }
        saved.keep(item)
        editor(saved).apply {
            edit(item.entry)
            (form as EditForm).type(TextFieldValue("Shore"))
            replies += accepts
            submit()
            withTimeout(5000) { while (saved.copies[sampleId]?.entry?.name != "Shore") yield() }
        }
    }

    @Test fun unansweredChangesKeepTheirWholeBody() {
        val change = LibraryChange.move(entry(parent = null), LibraryPlace.Top, "the top level").copy(accepted = listOf("g1"))
        unanswered().keep(change)
        val read = requireNotNull(unanswered().read())
        assertEquals(change.body().toString(), read.body().toString())
        assertTrue(read.body().getJSONArray("steps").getJSONObject(0).isNull("to"))
        assertTrue(read.body().getJSONArray("steps").getJSONObject(0).has("was"))
    }
}
