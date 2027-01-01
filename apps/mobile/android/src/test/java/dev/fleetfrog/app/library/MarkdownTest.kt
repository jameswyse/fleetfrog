package dev.fleetfrog.app.library

import dev.fleetfrog.app.MessageBlock
import dev.fleetfrog.app.Span
import org.junit.Assert.*
import org.junit.Test

class MarkdownTest {
    @Test fun headingsAndInlineStyles() {
        assertEquals(listOf(
            MessageBlock("heading", listOf(Span("Walks")), level = 1),
            MessageBlock("paragraph", listOf(Span("Go "), Span("east", "strong"), Span(" "), Span("past", "emphasis"), Span(" "),
                Span("x < y", "code"), Span(" "), Span("old", "strikethrough"), Span(" "), Span("map", null, "https://example.test/a"))),
        ), markdownBlocks("# Walks\n\nGo **east** *past*\n`x < y` ~~old~~ [map](https://example.test/a)"))
    }

    @Test fun onlyWebLinksAreKept() {
        for (link in listOf("javascript:alert(1)", "file:///etc/hosts", "intent:x", "notes.md")) {
            assertEquals(listOf(Span("go")), markdownBlocks("[go]($link)").single().spans)
        }
    }

    @Test fun listsKeepTheirMarkersAndDepth() {
        val blocks = markdownBlocks("3. One\n4. Two\n   - Inner\n\n   More\n\n- [ ] Pack\n- [x] Walk")
        assertEquals(listOf("3." to 1, "4." to 1, "•" to 2, null to 1, "☐" to 1, "☑" to 1), blocks.map { it.marker to it.depth })
        assertEquals("Pack", blocks[4].spans.joinToString("") { it.text })
    }

    @Test fun tablesCodeQuotesAndHtml() {
        val blocks = markdownBlocks("| A | B |\n|---|---|\n| 1 | **2** |\n\n```kt\nval a = 1\n```\n\n> [!NOTE]\n> Calm\n\n---\n\n<details><summary>More</summary></details>\n\n<!-- hidden -->")
        assertEquals(listOf(listOf("A", "B"), listOf("1", "2")), blocks[0].rows)
        assertEquals("val a = 1\n", blocks[1].spans.single().text)
        assertEquals(listOf("quote", "rule", "paragraph"), blocks.drop(2).map { it.kind })
        assertEquals(Span("Note", "strong"), blocks[2].spans.first())
        assertEquals("More", blocks[4].spans.single().text)
    }

    @Test fun picturesResolveOnlyInsideTheItem() {
        val files = listOf("notes/maps/a b.png", "top.png").map { LibraryFile(fileJson(it, type = "image/png")) }
        fun found(link: String) = linkedFile(link, "notes/walk.md", files)?.path
        assertEquals("notes/maps/a b.png", found("maps/a%20b.png?x=1#y"))
        assertEquals("notes/maps/a b.png", found("./maps/a b.png"))
        assertEquals("top.png", found("../top.png"))
        for (link in listOf("../../top.png", "/top.png", "https://example.test/top.png", "//example.test/top.png", "", "#top", "other.png")) assertNull(link, found(link))
    }
}
