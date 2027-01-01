package dev.fleetfrog.app.library.organise

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.MenuDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.DpOffset
import androidx.compose.ui.unit.dp
import dev.fleetfrog.app.Hub
import dev.fleetfrog.app.ProjectGlyph
import dev.fleetfrog.app.library.LibraryEntry
import dev.fleetfrog.app.library.comments.LibraryComments
import kotlinx.coroutines.CancellationException

val LocalOrganiser = staticCompositionLocalOf<LibraryOrganiser?> { null }

class LibraryOrganiser(val editor: LibraryEditor, val comments: LibraryComments, private val hub: Hub, val connectAgain: () -> Unit) {
    val shown get() = editor.access != LibraryAccess.Hidden
    val online get() = hub.online

    suspend fun checkConnection() {
        try {
            hub.request("/sign-in")
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
        }
    }
}

@Composable
fun LibraryOverflow(entry: LibraryEntry) {
    val organiser = LocalOrganiser.current?.takeIf { it.shown } ?: return
    var open by remember(entry.id) { mutableStateOf(false) }
    Box {
        IconButton({ open = true }) { Icon(Icons.Default.MoreVert, "More") }
        key(entry.id) { LibraryMenu(organiser, entry, open) { open = false } }
    }
}

@Composable
fun LibraryMenu(organiser: LibraryOrganiser, entry: LibraryEntry, open: Boolean, offset: DpOffset = DpOffset.Zero, close: () -> Unit) {
    val editor = organiser.editor
    val online = organiser.online
    LaunchedEffect(open) { if (open) organiser.checkConnection() }
    DropdownMenu(open, close, offset = offset, containerColor = MaterialTheme.colorScheme.surfaceContainerHigh) {
        if (!online) Text("Offline", Modifier.padding(horizontal = 16.dp, vertical = 8.dp).semantics { heading() },
            style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.onSurfaceVariant)
        if (editor.access == LibraryAccess.ReadOnly) {
            DropdownMenuItem(text = {
                Column {
                    Text("Connect again")
                    Text("To organise the Library", style = MaterialTheme.typography.bodySmall)
                }
            }, onClick = { close(); organiser.connectAgain() }, enabled = online)
            return@DropdownMenu
        }

        @Composable
        fun action(label: String, icon: String, color: Color? = null, act: (LibraryEntry) -> Unit) = DropdownMenuItem(
            text = { Text(label) }, onClick = { close(); act(entry) }, enabled = online && editor.ready,
            leadingIcon = { ProjectGlyph(icon, LocalContentColor.current, 22.dp) },
            colors = if (color == null) MenuDefaults.itemColors() else MenuDefaults.itemColors(textColor = color, leadingIconColor = color))

        if (entry.archived) action("Restore", "archive-restore", act = editor::restore)
        else {
            if (entry.pinned) action("Unpin", "pin-off", act = editor::pin) else action("Pin", "pin", act = editor::pin)
            action("Edit", "pen-line", act = editor::edit)
        }
        if (!entry.isProjectFolder) {
            if (!entry.archived) {
                action("Move to folder", "folder-input", act = editor::move)
                action("Archive", "archive", act = editor::archive)
            }
            action("Move to Trash", "trash-2", MaterialTheme.colorScheme.error, editor::trash)
        }
    }
}
