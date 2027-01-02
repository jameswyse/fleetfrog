package dev.fleetfrog.app.library.versions

import androidx.compose.foundation.background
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
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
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

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun VersionLine(version: Int?, showVersions: () -> Unit, viewLatest: (() -> Unit)? = null, latest: Boolean = false, comments: @Composable () -> Unit = {}) {
    val older = viewLatest != null
    val color = if (older) MaterialTheme.colorScheme.onSurface else MaterialTheme.colorScheme.onSurfaceVariant
    FlowRow(Modifier.fillMaxWidth().background(if (older) selectionColor() else Color.Transparent), Arrangement.SpaceBetween) {
        if (version != null) Row(verticalAlignment = Alignment.CenterVertically) {
            Row(Modifier.clickable(role = Role.Button, onClickLabel = "Show versions", onClick = showVersions).heightIn(min = 48.dp)
                .padding(start = 20.dp, end = if (older) 8.dp else 20.dp), Arrangement.spacedBy(8.dp), Alignment.CenterVertically) {
                ProjectGlyph("history", color, 18.dp)
                Text(if (latest) "Version $version\u00A0· Latest" else "Version $version", Modifier.semantics { if (latest) contentDescription = "Version $version, Latest" },
                    style = MaterialTheme.typography.labelLarge, fontWeight = if (older) FontWeight.Bold else null, color = color)
            }
            if (viewLatest != null) TextButton(viewLatest, contentPadding = PaddingValues(horizontal = 8.dp)) { Text("View latest") }
        }
        comments()
    }
}

@Composable
fun VersionsPage(history: VersionHistory, viewing: Int?, reason: Any, request: suspend (String) -> JSONObject, changed: () -> Unit, open: (LibraryVersion) -> Unit) {
    val scope = rememberCoroutineScope()
    val versions = history.versions
    val problem = history.problem
    val retry: () -> Unit = { scope.launch { history.retry(request) } }
    LaunchedEffect(history, reason) { history.refresh(reason, request) }
    LaunchedEffect(history.latest) { if (history.latest != null && history.latest != viewing) changed() }
    if (versions == null) {
        if (problem != null) Retry(problem, retry) else LoadingBar(Modifier.fillMaxWidth())
        return
    }
    val bottom = WindowInsets.navigationBars.asPaddingValues().calculateBottomPadding()
    Box(Modifier.fillMaxSize(), Alignment.TopCenter) {
        LazyColumn(Modifier.widthIn(max = 720.dp).fillMaxSize(), history.scroll, PaddingValues(start = 12.dp, end = 12.dp, top = 12.dp, bottom = 12.dp + bottom)) {
            if (problem != null && history.refreshFailed) item { Retry(problem, retry) }
            if (versions.isEmpty()) item { Box(Modifier.padding(horizontal = 14.dp)) { Note("No versions") } }
            itemsIndexed(versions, key = { _, version -> version.number }) { index, version ->
                LibraryCard(index, versions.size) { VersionRow(version, latest = index == 0, viewing = version.number == viewing) { open(version) } }
            }
            when {
                problem != null -> if (!history.refreshFailed) item { Retry(problem, retry) }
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
