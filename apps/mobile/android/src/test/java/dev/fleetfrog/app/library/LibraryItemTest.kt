package dev.fleetfrog.app.library

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class LibraryItemTest {
    @Test fun aChosenSymbolReplacesTheTypeIconWhenTheAppHasIt() {
        fun symbol(icon: String?, folder: Boolean? = null) = LibraryEntry(entryJson(keepTogether = folder).put("icon", icon)).symbol
        assertEquals("leaf", symbol("leaf"))
        assertEquals("leaf", symbol("leaf", folder = false))
        assertEquals("file-text", symbol(null))
        assertEquals("folder", symbol(null, folder = false))
        assertEquals("file-text", symbol("not-in-this-version"))
    }

    @Test fun keptFoldersOpenTheirLeadFile() {
        val files = listOf(fileJson("a.css"), fileJson("old.html").put("deleted", true), fileJson("index.html", type = "text/html"))
        assertEquals("index.html", LibraryItem(itemJson(files, "index.html")).opening?.path)
        assertEquals("a.css", LibraryItem(itemJson(files, "old.html")).opening?.path)
        assertEquals("a.css", LibraryItem(itemJson(files)).opening?.path)
        assertNull(LibraryItem(itemJson(emptyList())).opening)
    }

    @Test fun onlyGalleriesWithSeveralPicturesListThem() {
        val pictures = listOf(fileJson("dawn.png", type = "image/png"), fileJson("dusk.svg", type = "image/svg+xml"), fileJson("notes.md", type = "text/markdown"))
        assertEquals(listOf("dawn.png", "dusk.svg"), LibraryItem(itemJson(pictures, kind = "gallery")).pictures.map { it.path })
        assertEquals(0, LibraryItem(itemJson(pictures.take(1), kind = "gallery")).pictures.size)
        assertEquals(0, LibraryItem(itemJson(pictures)).pictures.size)
    }

    @Test fun normalFoldersAndKeptFoldersOpenDifferently() {
        assertTrue(LibraryEntry(entryJson(keepTogether = false)).opensAsFolder)
        assertEquals("2 files", LibraryEntry(entryJson(keepTogether = false)).kindName)
        assertFalse(LibraryEntry(entryJson(keepTogether = true)).opensAsFolder)
        assertEquals("Website", LibraryEntry(entryJson(kind = "website", keepTogether = true)).kindName)
        assertEquals("File", LibraryEntry(entryJson(kind = "added later")).kindName)
    }

    @Test fun smallPicturesStandInForMissingPreviews() {
        assertEquals("/mobile/v1/library/items/$sampleId/3/contents/Coast%20maps/one%20%231.png", LibraryEntry(entryJson()).picture)
        assertEquals("/preview", LibraryEntry(entryJson().put("previewUrl", "/preview")).picture)
        val large = entryJson()
        large.getJSONObject("contents").getJSONObject("lead").put("size", 3_000_000)
        assertNull(LibraryEntry(large).picture)
    }

    @Test fun viewersFollowTypeAndSize() {
        fun viewer(type: String, size: Long = 10) = LibraryFile(fileJson("a", type = type).put("size", size)).viewer
        assertEquals(Viewer.Markdown, viewer("text/markdown"))
        assertEquals(Viewer.Text, viewer("application/json"))
        assertEquals(Viewer.Unsupported, viewer("text/csv", 2_000_001))
        assertEquals(Viewer.Drawing, viewer("image/svg+xml"))
        assertEquals(Viewer.Unsupported, viewer("image/png", 50_000_001))
        assertEquals(Viewer.Unknown, viewer("application/octet-stream"))
        assertEquals(Viewer.Unsupported, viewer("model/stl"))
    }

    @Test fun binaryFilesAreNotShownAsText() {
        assertEquals("tide", readableText("\uFEFFtide".toByteArray()))
        assertNull(readableText(byteArrayOf(65, 0, 66)))
        assertNull(readableText(byteArrayOf(0xC3.toByte(), 0x28)))
    }

    @Test fun onlyTheStatedReasonMeansAnItemIsGone() {
        assertTrue(libraryItemUnavailable("""{"reason":"LibraryItemUnavailable"}"""))
        for (body in listOf(null, "", "Not found", "{}", """{"reason":null}""", """{"reason":"Other"}""")) assertFalse(libraryItemUnavailable(body))
    }

    @Test fun anUnchangedManifestKeepsTheOpenFiles() {
        fun item(text: String) = LibraryItem(itemJson(listOf(fileJson("a.txt", text)), "a.txt"))
        assertTrue(item("one").sameFiles(item("one")))
        assertFalse(item("one").sameFiles(item("two")))
        assertFalse(item("one").sameFiles(LibraryItem(JSONObject(itemJson(listOf(fileJson("a.txt", "one")), "a.txt").toString()).put("version", 4))))
    }
}
