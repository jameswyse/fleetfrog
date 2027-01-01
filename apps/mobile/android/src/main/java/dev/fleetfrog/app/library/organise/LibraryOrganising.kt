package dev.fleetfrog.app.library.organise

import android.content.Context
import android.view.accessibility.AccessibilityManager
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.DialogProperties
import kotlinx.coroutines.delay

private const val noticeTime = 10_000
private const val shortNotice = 40

@Composable
fun LibraryOrganising(organiser: LibraryOrganiser, modifier: Modifier, barBelow: Boolean) {
    val editor = organiser.editor
    editor.notice?.let { Notice(it, organiser, if (barBelow) modifier else modifier.navigationBarsPadding()) }
    when (val form = editor.form) {
        is EditForm -> EditDialog(form, editor)
        is MoveForm -> MoveDialog(form, editor)
        null -> Unit
    }
    editor.question?.let { question ->
        AlertDialog(onDismissRequest = editor::decline, text = { Text(question.text, style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.onSurface) },
            confirmButton = { TextButton(editor::agree) { Text(question.button) } },
            dismissButton = { TextButton(editor::decline) { Text("Cancel") } })
    }
}

@Composable
private fun Notice(notice: LibraryNotice, organiser: LibraryOrganiser, modifier: Modifier) {
    val editor = organiser.editor
    val manager = LocalContext.current.getSystemService(Context.ACCESSIBILITY_SERVICE) as AccessibilityManager
    val waits = notice.waits || manager.isTouchExplorationEnabled
    val keyboard = LocalSoftwareKeyboardController.current
    LaunchedEffect(notice) {
        keyboard?.hide()
        if (waits) return@LaunchedEffect
        val controls = if (notice.button == null) 0 else AccessibilityManager.FLAG_CONTENT_CONTROLS
        val time = if (android.os.Build.VERSION.SDK_INT < 29) noticeTime
            else manager.getRecommendedTimeoutMillis(noticeTime, controls or AccessibilityManager.FLAG_CONTENT_TEXT)
        delay(time.toLong())
        editor.dismiss(notice)
    }
    val stacked = notice.button != null && (notice.text.length > shortNotice || LocalDensity.current.fontScale > 1.5f)
    val buttons: @Composable () -> Unit = {
        notice.button?.let { button ->
            TextButton({ if (notice.connects) { editor.dismiss(notice); organiser.connectAgain() } else editor.act(notice) }) {
                Text(button, color = MaterialTheme.colorScheme.inversePrimary)
            }
        }
        if (waits) IconButton({ editor.dismiss(notice) }) { Icon(Icons.Default.Close, "Dismiss") }
    }
    Surface(modifier.padding(12.dp).widthIn(max = 560.dp).fillMaxWidth(), shape = MaterialTheme.shapes.small,
        color = MaterialTheme.colorScheme.inverseSurface, contentColor = MaterialTheme.colorScheme.inverseOnSurface, shadowElevation = 6.dp) {
        Column {
            Row(Modifier.heightIn(min = 52.dp).padding(start = 16.dp, end = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(notice.text, Modifier.weight(1f).padding(top = 14.dp, end = 12.dp, bottom = if (stacked) 0.dp else 14.dp)
                    .semantics { liveRegion = LiveRegionMode.Polite }, style = MaterialTheme.typography.bodyMedium)
                if (!stacked) buttons()
            }
            if (stacked) Row(Modifier.align(Alignment.End).padding(end = 4.dp), verticalAlignment = Alignment.CenterVertically) { buttons() }
        }
    }
}

@Composable
internal fun FormProblem(problem: String?, modifier: Modifier = Modifier) {
    if (problem != null) Text(problem, modifier.semantics { liveRegion = LiveRegionMode.Polite }, color = MaterialTheme.colorScheme.error,
        style = MaterialTheme.typography.bodyMedium)
}

@Composable
private fun Newer(text: String, button: String, use: () -> Unit) {
    Column(Modifier.semantics { liveRegion = LiveRegionMode.Polite }) {
        Text(text, style = MaterialTheme.typography.bodyMedium)
        TextButton(use) { Text(button) }
    }
}

@Composable
private fun EditDialog(form: EditForm, editor: LibraryEditor) {
    val busy = editor.working != null
    val fixed = form.entry.isProjectFolder
    val focus = remember(form) { FocusRequester() }
    val short = LocalConfiguration.current.screenHeightDp < 480
    val save: @Composable () -> Unit = {
        TextButton(editor::submit, enabled = !busy && form.name.text.isNotBlank()) { Text(if (form.resends) "Try again" else "Save") }
    }
    val cancel: @Composable () -> Unit = { TextButton(editor::cancel, enabled = !busy) { Text("Cancel") } }
    AlertDialog(onDismissRequest = { if (!busy) editor.cancel() }, properties = DialogProperties(dismissOnClickOutside = false),
        title = {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(if (form.entry.folder == null) "Edit file" else "Edit folder", Modifier.weight(1f))
                if (short) {
                    cancel()
                    save()
                }
            }
        },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                if (!fixed) OutlinedTextField(form.name, form::type, Modifier.fillMaxWidth().focusRequester(focus), enabled = !busy,
                    label = { Text("Name") }, singleLine = true)
                form.newerName?.let { Newer("The name is now \"$it\".", "Use this name", form::useNewerName) }
                FormProblem(form.problem, Modifier.padding(top = 4.dp))
                OutlinedTextField(form.description, form::describe,
                    Modifier.fillMaxWidth().padding(top = 12.dp).then(if (fixed) Modifier.focusRequester(focus) else Modifier), enabled = !busy,
                    label = { Text("Description") }, minLines = 3, maxLines = 6)
                form.newerDescription?.let {
                    Newer(if (it.isEmpty()) "The description is now empty." else "The description is now \"$it\".", "Use this description", form::useNewerDescription)
                }
            }
            LaunchedEffect(form) { focus.requestFocus() }
        },
        confirmButton = { if (!short) save() },
        dismissButton = { if (!short) cancel() })
}
