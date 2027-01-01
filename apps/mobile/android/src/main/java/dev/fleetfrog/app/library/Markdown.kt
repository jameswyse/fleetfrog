package dev.fleetfrog.app.library

import dev.fleetfrog.app.MessageBlock
import dev.fleetfrog.app.Span
import dev.fleetfrog.app.webHref
import org.commonmark.ext.gfm.strikethrough.Strikethrough
import org.commonmark.ext.gfm.strikethrough.StrikethroughExtension
import org.commonmark.ext.gfm.tables.TableBlock
import org.commonmark.ext.gfm.tables.TableCell
import org.commonmark.ext.gfm.tables.TableRow
import org.commonmark.ext.gfm.tables.TablesExtension
import org.commonmark.ext.task.list.items.TaskListItemMarker
import org.commonmark.ext.task.list.items.TaskListItemsExtension
import org.commonmark.node.*
import org.commonmark.parser.Parser
import java.net.URI

private val parser: Parser = Parser.builder().extensions(listOf(
    TablesExtension.create(), StrikethroughExtension.create(), TaskListItemsExtension.create())).build()
private val tag = Regex("<!--.*?-->|<[^>]*>", RegexOption.DOT_MATCHES_ALL)
private val alert = Regex("""\[!([A-Z]+)]\s*""")

private fun Node.children() = generateSequence(firstChild) { it.next }

private fun Node.descendants(): Sequence<Node> = children().flatMap { sequenceOf(it) + it.descendants() }

private fun Node.plain(): String = when (this) {
    is Text -> literal
    is Code -> literal
    is SoftLineBreak -> " "
    is HardLineBreak -> "\n"
    else -> children().joinToString("") { it.plain() }
}

private fun Node.spans(style: String? = null, href: String? = null): List<Span> = children().flatMap { node ->
    when (node) {
        is Code -> listOf(Span(node.literal, "code", href))
        is StrongEmphasis -> node.spans("strong", href)
        is Emphasis -> node.spans(style ?: "emphasis", href)
        is Strikethrough -> node.spans(style ?: "strikethrough", href)
        is Link -> node.spans(style, webHref(node.destination))
        is Image -> listOf(Span(node.plain(), "image", node.destination))
        is HtmlInline, is TaskListItemMarker -> emptyList()
        else -> node.plain().takeIf { it.isNotEmpty() }?.let { listOf(Span(it, style, href)) }.orEmpty()
    }
}.toList()

private class Blocks {
    val blocks = mutableListOf<MessageBlock>()
    private var marker: String? = null
    private var depth = 0
    private var quoted = false

    private fun add(block: MessageBlock) {
        blocks.add(block.copy(marker = marker, depth = depth.coerceAtMost(5)))
        marker = null
    }

    fun read(parent: Node) {
        for (node in parent.children()) when (node) {
            is Heading -> add(MessageBlock("heading", node.spans(), level = node.level))
            is Paragraph -> add(MessageBlock(if (quoted) "quote" else "paragraph", titled(node.spans())))
            is FencedCodeBlock -> add(MessageBlock("code", listOf(Span(node.literal))))
            is IndentedCodeBlock -> add(MessageBlock("code", listOf(Span(node.literal))))
            is ThematicBreak -> add(MessageBlock("rule"))
            is HtmlBlock -> node.literal.replace(tag, "").trim().takeIf { it.isNotEmpty() }
                ?.let { add(MessageBlock("paragraph", listOf(Span(it)))) }
            is TableBlock -> add(MessageBlock("table", rows = node.descendants().filterIsInstance<TableRow>()
                .map { row -> row.children().filterIsInstance<TableCell>().map { it.plain() }.toList() }.toList()))
            is BlockQuote -> {
                val before = quoted
                quoted = true
                read(node)
                quoted = before
            }
            is ListBlock -> list(node)
            else -> Unit
        }
    }

    private fun titled(spans: List<Span>): List<Span> {
        val title = spans.firstOrNull()?.takeIf { quoted }?.let { alert.matchEntire(it.text) } ?: return spans
        return listOf(Span(title.groupValues[1].lowercase().replaceFirstChar { it.uppercase() }, "strong"), Span("\n")) +
            spans.drop(1).dropWhile { it.text.isBlank() }
    }

    private fun list(list: ListBlock) {
        depth++
        list.children().forEachIndexed { index, item ->
            val task = item.children().filterIsInstance<TaskListItemMarker>().firstOrNull()
                ?: item.firstChild?.children()?.filterIsInstance<TaskListItemMarker>()?.firstOrNull()
            marker = when {
                task != null -> if (task.isChecked) "☑" else "☐"
                list is OrderedList -> "${(list.markerStartNumber ?: 1) + index}."
                else -> "•"
            }
            read(item)
            if (marker != null) add(MessageBlock("paragraph"))
        }
        depth--
    }
}

fun markdownBlocks(text: String): List<MessageBlock> = Blocks().apply { read(parser.parse(text)) }.blocks

fun linkedFile(link: String, document: String, files: List<LibraryFile>): LibraryFile? {
    val address = runCatching { URI(link.replace(" ", "%20")) }.getOrNull()
    val path = address?.path
    if (path.isNullOrEmpty() || address.isAbsolute || address.rawAuthority != null || path.startsWith("/")) return null
    val place = document.split("/").dropLast(1).toMutableList()
    for (name in path.split("/")) when (name) {
        "", "." -> Unit
        ".." -> if (place.removeLastOrNull() == null) return null
        else -> place.add(name)
    }
    val target = place.joinToString("/")
    return files.firstOrNull { it.path == target && it.available }
}
