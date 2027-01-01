package dev.fleetfrog.app.library.comments

import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.automirrored.filled.Send
import androidx.compose.material.icons.filled.KeyboardArrowDown
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.dp
import dev.fleetfrog.app.LoadingBar
import dev.fleetfrog.app.Note
import dev.fleetfrog.app.ProjectGlyph
import dev.fleetfrog.app.Retry
import dev.fleetfrog.app.library.LibraryCard
import dev.fleetfrog.app.library.organise.FormProblem
import dev.fleetfrog.app.library.organise.LibraryAccess
import dev.fleetfrog.app.library.organise.LibraryOrganiser
import dev.fleetfrog.app.relative
import dev.fleetfrog.app.unreachable
import kotlinx.coroutines.launch
import java.time.Duration
import java.time.Instant

@Composable
fun CommentsLine(comments: ItemComments, refresh: Int, open: () -> Unit) {
    LaunchedEffect(comments, refresh) { comments.load() }
    val count = comments.open.size
    Row(Modifier.clickable(role = Role.Button, onClick = open).heightIn(min = 48.dp).padding(horizontal = 20.dp),
        Arrangement.spacedBy(8.dp), Alignment.CenterVertically) {
        ProjectGlyph("message-square", MaterialTheme.colorScheme.onSurfaceVariant, 18.dp)
        Text(when (count) { 0 -> "Comments"; 1 -> "1 comment"; else -> "$count comments" },
            style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

@Composable
private fun isShortScreen() = LocalConfiguration.current.screenHeightDp < 480

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun typingOnShortScreen() = isShortScreen() && WindowInsets.isImeVisible

@Composable
fun CommentsPage(comments: ItemComments, organiser: LibraryOrganiser, version: Int?, refresh: Int) {
    val scope = rememberCoroutineScope()
    val edits = organiser.editor.access == LibraryAccess.Allowed
    val earlier = remember(comments) { comments.added }
    val short = isShortScreen()
    val problem = comments.problem ?: if (comments.tooLong) "Comments can have up to 10,000 characters." else null
    LaunchedEffect(comments, refresh) { comments.load() }
    LaunchedEffect(comments, organiser.online) { if (organiser.online && comments.unread != null) comments.load() }
    LaunchedEffect(comments.added) { if (comments.added > earlier) comments.scroll.animateScrollToItem(comments.open.lastIndex.coerceAtLeast(0)) }
    Column(Modifier.fillMaxSize().navigationBarsPadding().imePadding(), horizontalAlignment = Alignment.CenterHorizontally) {
        LazyColumn(Modifier.weight(1f).widthIn(max = 720.dp).fillMaxWidth(), comments.scroll, PaddingValues(12.dp)) {
            when {
                !comments.loaded -> if (comments.unread == null) item { LoadingBar(Modifier.fillMaxWidth()) }
                comments.open.isEmpty() && comments.resolved.isEmpty() -> item { Box(Modifier.padding(horizontal = 14.dp)) { Note("No comments") } }
            }
            commentRows(comments, comments.open, version, edits, organiser.online)
            val resolved = comments.resolved
            if (resolved.isNotEmpty()) item(key = "resolved") {
                val shows = comments.showsResolved
                Row(Modifier.fillMaxWidth().padding(top = if (comments.open.isEmpty()) 0.dp else 12.dp).clickable(role = Role.Button) { comments.showsResolved = !shows }
                    .semantics { stateDescription = if (shows) "Expanded" else "Collapsed" }.heightIn(min = 48.dp).padding(horizontal = 14.dp),
                    Arrangement.spacedBy(8.dp), Alignment.CenterVertically) {
                    Text("${resolved.size} resolved", Modifier.weight(1f), style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    Icon(if (shows) Icons.Default.KeyboardArrowDown else Icons.AutoMirrored.Filled.KeyboardArrowRight, null, tint = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
            if (comments.showsResolved) commentRows(comments, resolved, version, edits, organiser.online)
        }
        Column(Modifier.widthIn(max = 720.dp).fillMaxWidth().padding(horizontal = 12.dp)) {
            val unread = comments.unread ?: unreachable.takeIf { !organiser.online }
            when {
                typingOnShortScreen() -> Unit
                unread != null -> Retry(unread) { scope.launch { comments.load() } }
                else -> FormProblem(problem, Modifier.padding(horizontal = 14.dp, vertical = 8.dp))
            }
            if (edits) Composer(comments, short, problem != null, locked = comments.sending || !organiser.online) {
                if (comments.sending) CircularProgressIndicator(Modifier.size(22.dp), strokeWidth = 2.dp)
                else IconButton({ comments.send(version) }, enabled = comments.sendable && organiser.online) { Icon(Icons.AutoMirrored.Filled.Send, "Send") }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun Composer(comments: ItemComments, short: Boolean, wrong: Boolean, locked: Boolean, send: @Composable () -> Unit) {
    val prompt = "Add a comment"
    if (!short) return OutlinedTextField(comments.text, comments::write, Modifier.fillMaxWidth().padding(bottom = 12.dp), readOnly = locked,
        isError = wrong, label = { Text(prompt) }, maxLines = 6, shape = MaterialTheme.shapes.large, trailingIcon = send)
    val touches = remember { MutableInteractionSource() }
    BasicTextField(comments.text, comments::write, Modifier.fillMaxWidth().padding(bottom = 2.dp).semantics { contentDescription = prompt },
        readOnly = locked, textStyle = MaterialTheme.typography.bodyLarge.copy(color = MaterialTheme.colorScheme.onSurface), maxLines = 3,
        cursorBrush = SolidColor(MaterialTheme.colorScheme.primary), interactionSource = touches) { field ->
        OutlinedTextFieldDefaults.DecorationBox(comments.text, field, enabled = true, singleLine = false, visualTransformation = VisualTransformation.None,
            interactionSource = touches, isError = wrong, placeholder = { Text(prompt) }, trailingIcon = send,
            contentPadding = PaddingValues(horizontal = 16.dp, vertical = 6.dp),
            container = { OutlinedTextFieldDefaults.Container(enabled = true, isError = wrong, interactionSource = touches, shape = MaterialTheme.shapes.large) })
    }
}

private fun age(at: Instant) = if (Duration.between(at, Instant.now()) < Duration.ofMinutes(1)) "Just now" else relative(at)

private fun LazyListScope.commentRows(comments: ItemComments, rows: List<LibraryComment>, version: Int?, edits: Boolean, online: Boolean) {
    itemsIndexed(rows, key = { _, comment -> comment.id }) { index, comment ->
        LibraryCard(index, rows.size) {
            Row(Modifier.alpha(if (comments.changing == comment.id) .5f else 1f).padding(start = 14.dp, top = 12.dp, bottom = 12.dp, end = if (edits) 2.dp else 14.dp)) {
                Column(Modifier.weight(1f), Arrangement.spacedBy(4.dp)) {
                    Text(listOfNotNull(comment.author, comment.at?.let(::age), comment.version?.takeIf { it != version }?.let { "Version $it" })
                        .joinToString("\u00A0· "), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    SelectionContainer { Text(comment.text, style = MaterialTheme.typography.bodyLarge) }
                }
                if (edits) IconButton({ comments.resolve(comment, !comment.resolved) }, enabled = online && comments.changing == null) {
                    Row(Modifier.semantics { contentDescription = if (comment.resolved) "Reopen" else "Resolve" }) {
                        ProjectGlyph(if (comment.resolved) "rotate-ccw" else "circle-check", LocalContentColor.current, 21.dp)
                    }
                }
            }
        }
    }
}
