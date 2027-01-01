package dev.fleetfrog.app.library.versions

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Check
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import dev.fleetfrog.app.LoadingBar
import dev.fleetfrog.app.Note
import dev.fleetfrog.app.ProjectGlyph
import dev.fleetfrog.app.Retry
import dev.fleetfrog.app.library.LibraryCard
import dev.fleetfrog.app.relative
import dev.fleetfrog.app.sectionColor
import dev.fleetfrog.app.selectionColor
import kotlinx.coroutines.launch
import org.json.JSONObject

@Composable
fun VersionLine(version: Int, showVersions: () -> Unit) {
    Row(Modifier.clickable(role = Role.Button, onClickLabel = "Show versions", onClick = showVersions).heightIn(min = 48.dp).padding(horizontal = 20.dp),
        Arrangement.spacedBy(8.dp), Alignment.CenterVertically) {
        ProjectGlyph("history", MaterialTheme.colorScheme.onSurfaceVariant, 18.dp)
        Text("Version $version", style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

@Composable
fun OlderVersionBar(version: Int, viewLatest: () -> Unit) {
    Row(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 4.dp), verticalAlignment = Alignment.CenterVertically) {
        LibraryCard(0, 1, selectionColor()) {
            Row(Modifier.padding(start = 14.dp, end = 4.dp), Arrangement.spacedBy(8.dp), Alignment.CenterVertically) {
                ProjectGlyph("history", MaterialTheme.colorScheme.onSurface, 18.dp)
                Text("Version $version", Modifier.weight(1f), style = MaterialTheme.typography.labelLarge)
                TextButton(viewLatest) { Text("View latest") }
            }
        }
    }
}

@Composable
fun VersionsPage(history: VersionHistory, viewing: Int?, reason: Any, request: suspend (String) -> JSONObject, open: (LibraryVersion) -> Unit) {
    val scope = rememberCoroutineScope()
    val versions = history.versions
    val problem = history.problem
    LaunchedEffect(history, reason) { history.refresh(reason, request) }
    if (versions == null) {
        if (problem != null) Retry(problem) { scope.launch { history.refresh(reason, request) } } else LoadingBar(Modifier.fillMaxWidth())
        return
    }
    val bottom = WindowInsets.navigationBars.asPaddingValues().calculateBottomPadding()
    Box(Modifier.fillMaxSize(), Alignment.TopCenter) {
        LazyColumn(Modifier.widthIn(max = 720.dp).fillMaxSize(), history.scroll, PaddingValues(start = 12.dp, end = 12.dp, top = 12.dp, bottom = 12.dp + bottom)) {
            if (versions.isEmpty()) item { Box(Modifier.padding(horizontal = 14.dp)) { Note("No versions") } }
            itemsIndexed(versions, key = { _, version -> version.number }) { index, version ->
                LibraryCard(index, versions.size) { VersionRow(version, latest = index == 0, viewing = version.number == viewing) { open(version) } }
            }
            when {
                problem != null -> item { Retry(problem) { scope.launch { if (history.hasMore) history.more(request) else history.refresh(reason, request) } } }
                history.hasMore -> item {
                    LaunchedEffect(versions.size) { history.more(request) }
                    LoadingBar(Modifier.fillMaxWidth().padding(16.dp))
                }
            }
        }
    }
}

@Composable
private fun VersionRow(version: LibraryVersion, latest: Boolean, viewing: Boolean, open: () -> Unit) {
    val quiet = MaterialTheme.colorScheme.onSurfaceVariant
    Row(Modifier.fillMaxWidth().clickable(enabled = !version.missing, role = Role.Button, onClick = open).semantics { selected = viewing }
        .alpha(if (version.missing) .5f else 1f).heightIn(min = 56.dp).padding(horizontal = 14.dp, vertical = 9.dp),
        Arrangement.spacedBy(12.dp), Alignment.CenterVertically) {
        Column(Modifier.weight(1f)) {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                Text("Version ${version.number}", style = MaterialTheme.typography.titleMedium)
                if (latest) Text("Latest", style = MaterialTheme.typography.bodyMedium, color = quiet)
            }
            Text(listOfNotNull(version.saved?.let(::relative), version.author, "Missing".takeIf { version.missing }).joinToString("\u00A0· "),
                style = MaterialTheme.typography.bodyMedium, color = quiet)
            version.note?.let { Text(it, Modifier.padding(top = 2.dp), style = MaterialTheme.typography.bodyMedium) }
        }
        if (viewing) Icon(Icons.Default.Check, null, tint = sectionColor("green"))
    }
}
