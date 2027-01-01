package dev.fleetfrog.app.library.organise

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Search
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import dev.fleetfrog.app.LoadingBar
import dev.fleetfrog.app.Note
import dev.fleetfrog.app.ProjectGlyph
import dev.fleetfrog.app.Retry
import dev.fleetfrog.app.library.LibraryCard
import dev.fleetfrog.app.library.LibraryIconSize
import dev.fleetfrog.app.sectionColor
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

private const val typingPause = 280L

@Composable
internal fun MoveDialog(form: MoveForm, editor: LibraryEditor) {
    val busy = editor.working != null
    val screen = LocalConfiguration.current
    val roomy = screen.screenWidthDp >= 600 && screen.screenHeightDp >= 600
    fun back() {
        when {
            busy -> Unit
            form.nested -> form.back()
            form.text.isNotEmpty() -> form.find("")
            else -> editor.cancel()
        }
    }
    val short = screen.screenHeightDp < 480
    val buttons: @Composable () -> Unit = {
        TextButton(editor::cancel, enabled = !busy) { Text("Cancel") }
        Button(editor::submit, enabled = !busy && form.search == null && form.allowed) {
            Text(if (form.resends) "Try again" else if (form.restoring) "Restore" else "Move")
        }
    }
    val scope = rememberCoroutineScope()
    val keyboard = LocalSoftwareKeyboardController.current
    LaunchedEffect(form) { form.top.inside.load() }
    LaunchedEffect(form, form.search) {
        delay(typingPause)
        form.look()
    }
    Dialog(::back, DialogProperties(dismissOnClickOutside = false, usePlatformDefaultWidth = false, decorFitsSystemWindows = false)) {
        Surface(if (roomy) Modifier.safeDrawingPadding().padding(24.dp).widthIn(max = 560.dp).heightIn(max = 720.dp).fillMaxSize() else Modifier.fillMaxSize(),
            shape = if (roomy) AlertDialogDefaults.shape else MaterialTheme.shapes.extraSmall, color = MaterialTheme.colorScheme.surface) {
            Column(if (roomy) Modifier else Modifier.safeDrawingPadding()) {
                Row(Modifier.padding(start = 24.dp, top = if (short) 4.dp else 20.dp, end = 16.dp, bottom = if (short) 4.dp else 12.dp),
                    Arrangement.spacedBy(8.dp), Alignment.CenterVertically) {
                    Text("Move to folder", Modifier.weight(1f).semantics { heading() }, style = MaterialTheme.typography.headlineSmall)
                    if (short) buttons()
                }
                if (!form.nested) OutlinedTextField(form.text, form::find,
                    Modifier.fillMaxWidth().padding(horizontal = 16.dp).semantics { contentDescription = "Search folders" }, enabled = !busy,
                    singleLine = true, placeholder = { Text("Search folders") }, leadingIcon = { Icon(Icons.Default.Search, null) },
                    trailingIcon = if (form.text.isEmpty()) null else ({ IconButton({ form.find("") }) { Icon(Icons.Default.Close, "Clear search") } }),
                    keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search), keyboardActions = KeyboardActions(onSearch = { keyboard?.hide() }))
                if (form.search == null) Row(Modifier.heightIn(min = 52.dp).padding(start = if (form.nested) 4.dp else 24.dp, end = 16.dp),
                    verticalAlignment = Alignment.CenterVertically) {
                    if (form.nested) IconButton(form::back, enabled = !busy) { Icon(Icons.AutoMirrored.Filled.ArrowBack, "Back") }
                    Text((form.stop.path + form.stop.title).joinToString(" / "), maxLines = 2, overflow = TextOverflow.StartEllipsis,
                        style = MaterialTheme.typography.titleMedium)
                } else Spacer(Modifier.height(12.dp))
                Box(Modifier.weight(1f).fillMaxWidth()) { Folders(form, busy) { choices -> scope.launch { choices.load() } } }
                FormProblem(form.problem, Modifier.padding(horizontal = 24.dp, vertical = 8.dp))
                if (!short) Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp), Arrangement.spacedBy(8.dp, Alignment.End)) { buttons() }
            }
        }
    }
}

@Composable
private fun Folders(form: MoveForm, busy: Boolean, load: (FolderChoices) -> Unit) {
    val choices = form.choices ?: return LoadingBar(Modifier.fillMaxWidth())
    val searching = form.search != null
    val rows = form.listed(choices)
    LazyColumn(Modifier.fillMaxSize(), choices.scroll, PaddingValues(horizontal = 12.dp, vertical = 4.dp)) {
        itemsIndexed(rows, key = { _, row -> row.place.toString() }) { index, row ->
            LibraryCard(index, rows.size) {
                Row(Modifier.fillMaxWidth().clickable(enabled = !busy) { form.open(row) }.heightIn(min = 56.dp).padding(horizontal = 14.dp, vertical = 9.dp),
                    Arrangement.spacedBy(12.dp), Alignment.CenterVertically) {
                    Box(Modifier.width(LibraryIconSize.phone.width), contentAlignment = Alignment.Center) {
                        ProjectGlyph("folder", sectionColor("blue"), LibraryIconSize.phone.height * .56f)
                    }
                    Column(Modifier.weight(1f)) {
                        Text(row.title, maxLines = 2, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.titleMedium)
                        if (searching && row.path.isNotEmpty()) Text(row.path.joinToString(" / "), maxLines = 2, overflow = TextOverflow.Ellipsis,
                            style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                }
            }
        }
        val top = form.top.inside
        val loading = listOf(choices, top).filter { it === choices || searching }
        val failed = loading.firstOrNull { it.problem != null }
        when {
            failed != null -> item { Retry(requireNotNull(failed.problem)) { load(failed) } }
            loading.any { it.more } -> item {
                if (choices !== top) LaunchedEffect(choices) { while (choices.more && choices.problem == null) choices.load() }
                LoadingBar(Modifier.fillMaxWidth().padding(16.dp))
            }
            rows.isEmpty() -> item { Box(Modifier.padding(horizontal = 14.dp)) { Note(if (searching) "No matches" else "No folders") } }
        }
    }
}
