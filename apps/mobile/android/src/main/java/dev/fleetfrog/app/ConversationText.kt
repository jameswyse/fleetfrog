package dev.fleetfrog.app

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.KeyboardArrowDown
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.*
import androidx.compose.ui.text.font.*
import androidx.compose.ui.unit.dp

class Passage(val message: Message? = null) {
    val steps = mutableListOf<Step>()
    val ordinal get() = message?.ordinal ?: steps.first().ordinal
}

fun passages(turns: List<Turn>): List<Passage> {
    val rows = mutableListOf<Passage>()
    for (turn in turns) when (turn) {
        is Message -> rows.add(Passage(turn))
        is Step -> {
            if (rows.isEmpty() || rows.last().message != null) rows.add(Passage())
            rows.last().steps.add(turn)
        }
    }
    return rows
}

private fun activity(steps: List<Step>): String {
    val groups = steps.groupBy { it.name.lowercase() }
    val fallback = "Used " + steps.size + if (steps.size == 1) " tool" else " tools"
    if (steps.any { it.failed } || groups.size > 3) return fallback
    return groups.map { (tool, entries) ->
        val (verb, noun) = when (tool) {
            "bash", "exec_command" -> "ran" to "command"
            "read" -> "read" to "file"
            "edit" -> "edited" to "file"
            "write" -> "wrote" to "file"
            "grep", "glob" -> "ran" to "search"
            "agent" -> "asked" to "agent"
            else -> {
                val name = tool.substringAfterLast("__").replace('_', ' ').replace('-', ' ').trim()
                if (name.isBlank() || name.length > 36) return fallback
                return@map "used " + name + if (entries.size == 1) "" else " × " + entries.size
            }
        }
        val suffix = if (entries.size == 1) "" else if (noun == "search") "es" else "s"
        verb + " " + entries.size + " " + noun + suffix
    }.joinToString(", ").replaceFirstChar { it.uppercase() }
}

@Composable
private fun Code(text: String) {
    val state = rememberScrollState()
    val background = if (isSystemInDarkTheme()) Color(0xff24302b) else Color(0xffe4eae7)
    Box(Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp)).background(background)) {
        SelectionContainer {
            Text(text.trimEnd('\n', '\r'), Modifier.horizontalScroll(state).padding(12.dp),
                softWrap = false, style = MaterialTheme.typography.bodyMedium, fontFamily = FontFamily.Monospace)
        }
        if (state.canScrollForward) Box(Modifier.matchParentSize().background(
            Brush.horizontalGradient(0.88f to Color.Transparent, 1f to background)))
    }
}

@Composable
fun PassageBody(passage: Passage) {
    val message = passage.message
    val tint = if (isSystemInDarkTheme()) Color(0xff18332b) else Color(0xffe8f4ee)
    if (message != null) {
        val user = message.speaker == "user"
        Column(if (user) Modifier.fillMaxWidth().background(tint, RoundedCornerShape(18.dp)).padding(16.dp) else Modifier.fillMaxWidth(),
            verticalArrangement = Arrangement.spacedBy(8.dp)) {
            if (user) Text(message.sender?.let { "From $it" } ?: "You", style = MaterialTheme.typography.titleSmall, color = sectionColor(null))
            if (message.blocks.isNotEmpty()) message.blocks.forEach { RichBlock(it) }
            else message.text.split("```").forEachIndexed { index, part ->
                if (index % 2 == 1) Code(part.substringAfter('\n'))
                else if (part.isNotBlank()) {
                    val body = part.trim()
                    val formatted = remember(body, tint) {
                        buildAnnotatedString {
                            var start = 0
                            for (match in inline.findAll(body)) {
                                append(body.substring(start, match.range.first))
                                val code = match.groups[1]?.value
                                val style = if (code != null) SpanStyle(fontFamily = FontFamily.Monospace, background = tint)
                                    else SpanStyle(fontWeight = FontWeight.Bold)
                                withStyle(style) { append(code ?: match.groupValues[2]) }
                                start = match.range.last + 1
                            }
                            append(body.substring(start))
                        }
                    }
                    SelectionContainer { Text(formatted, style = MaterialTheme.typography.bodyLarge) }
                }
            }
            if (message.truncated) Text("Message shortened", style = MaterialTheme.typography.bodySmall)
        }
    } else {
        val steps = passage.steps
        var expanded by rememberSaveable { mutableStateOf(false) }
        val color = MaterialTheme.colorScheme.onSurfaceVariant
        Column {
            Row(Modifier.clip(RoundedCornerShape(10.dp)).clickable { expanded = !expanded }.heightIn(min = 48.dp)
                .semantics { stateDescription = if (expanded) "Expanded" else "Collapsed" },
                verticalAlignment = Alignment.CenterVertically) {
                Text("›_", style = MaterialTheme.typography.labelLarge, color = color, fontFamily = FontFamily.Monospace)
                Text(activity(steps), Modifier.weight(1f).padding(horizontal = 10.dp), style = MaterialTheme.typography.bodyMedium, color = color)
                Icon(if (expanded) Icons.Default.KeyboardArrowDown else Icons.AutoMirrored.Filled.KeyboardArrowRight, null, tint = color.copy(alpha = .6f))
            }
            if (expanded) Column(Modifier.padding(start = 25.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                steps.forEach { step ->
                    if (steps.size > 1 || step.failed || step.summary.isEmpty()) Text(step.name + if (step.failed) " failed" else "",
                        style = MaterialTheme.typography.titleSmall)
                    if (step.summary.isNotEmpty()) Code(step.summary)
                }
            }
        }
    }
}

private val inline = Regex("""`([^`\n]+)`|\*\*([^*\n]+)\*\*""")

@Composable
fun RichBlock(block: MessageBlock) {
    val surface = if (isSystemInDarkTheme()) Color(0xff24302b) else Color(0xffe4eae7)
    val link = MaterialTheme.colorScheme.primary
    Row(Modifier.padding(start = 14.dp * (block.depth - 1).coerceAtLeast(0))) {
        if (block.depth > 0) Text(block.marker.orEmpty(), Modifier.widthIn(min = 22.dp).padding(end = 6.dp), color = sectionColor(null))
        when (block.kind) {
            "code" -> Code(block.spans.joinToString("") { it.text })
            "rule" -> HorizontalDivider()
            "table" -> Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(surface)
                .horizontalScroll(rememberScrollState())) {
                val count = block.rows.maxOfOrNull { it.size } ?: 0
                repeat(count) { index ->
                    Column {
                        block.rows.forEachIndexed { row, cells ->
                            Text(cells.getOrNull(index).orEmpty().replace('\n', ' '), Modifier.padding(horizontal = 10.dp, vertical = 8.dp),
                                style = MaterialTheme.typography.bodyMedium, softWrap = false,
                                fontWeight = if (row == 0) FontWeight.Bold else FontWeight.Normal)
                        }
                    }
                }
            }
            else -> {
                val value = remember(block, surface, link) {
                    buildAnnotatedString {
                        block.spans.forEach { span ->
                            val style = when (span.style) {
                                "code" -> SpanStyle(background = surface, fontFamily = FontFamily.Monospace)
                                "strong" -> SpanStyle(fontWeight = FontWeight.Bold)
                                "emphasis" -> SpanStyle(fontStyle = FontStyle.Italic)
                                "strikethrough" -> SpanStyle(textDecoration = androidx.compose.ui.text.style.TextDecoration.LineThrough)
                                else -> SpanStyle()
                            }
                            withStyle(style) {
                                if (span.href == null) append(span.text)
                                else withLink(LinkAnnotation.Url(span.href, TextLinkStyles(SpanStyle(color = link)))) { append(span.text) }
                            }
                        }
                    }
                }
                val quote = block.kind == "quote"
                SelectionContainer {
                    Text(value, if (quote) Modifier.drawBehind { drawRect(link, size = androidx.compose.ui.geometry.Size(3.dp.toPx(), size.height)) }.padding(start = 12.dp, top = 3.dp, bottom = 3.dp)
                        else if (block.kind == "heading") Modifier.semantics { heading() } else Modifier,
                        style = when {
                            block.kind != "heading" -> MaterialTheme.typography.bodyLarge
                            block.level == 1 -> MaterialTheme.typography.headlineMedium
                            block.level == 2 -> MaterialTheme.typography.headlineSmall
                            else -> MaterialTheme.typography.titleMedium
                        },
                        color = if (quote) MaterialTheme.colorScheme.onSurfaceVariant else MaterialTheme.colorScheme.onSurface)
                }
            }
        }
    }
}
