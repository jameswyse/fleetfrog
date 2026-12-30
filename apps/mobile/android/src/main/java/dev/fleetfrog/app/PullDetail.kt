package dev.fleetfrog.app

import android.net.Uri
import android.text.format.DateUtils
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp

@Composable
fun pullColor(entry: Pull) = when (entry.state) {
    "Review requested" -> MaterialTheme.colorScheme.primary
    "Draft", "Awaiting review", "Merge state unknown" -> MaterialTheme.colorScheme.onSurfaceVariant
    "Changes requested", "Merge conflicts", "Blocked", "Behind base" -> sectionColor("amber")
    else -> sectionColor("green")
}

@Composable
fun Checks(entry: Pull) {
    val (icon, label, color) = when (entry.checks) {
        "passed" -> Triple(R.drawable.mark_circle_check, "Actions passed", sectionColor("green"))
        "failed" -> Triple(R.drawable.mark_circle_x, "Actions failed", sectionColor("red"))
        "running" -> Triple(R.drawable.mark_clock, "Actions running", MaterialTheme.colorScheme.onSurfaceVariant)
        "partial" -> Triple(null, "Actions incomplete", MaterialTheme.colorScheme.onSurfaceVariant)
        "skipped" -> Triple(null, "Actions skipped", MaterialTheme.colorScheme.onSurfaceVariant)
        "none" -> Triple(null, "No Actions runs", MaterialTheme.colorScheme.onSurfaceVariant)
        "needs-access", "unavailable" -> Triple(null, "Checks unavailable", MaterialTheme.colorScheme.onSurfaceVariant)
        "SUCCESS" -> Triple(R.drawable.mark_circle_check, "Checks passed", sectionColor("green"))
        "FAILURE", "ERROR" -> Triple(R.drawable.mark_circle_x, "Checks failed", sectionColor("red"))
        "EXPECTED" -> Triple(R.drawable.mark_clock, "Checks pending", MaterialTheme.colorScheme.onSurfaceVariant)
        "PENDING" -> Triple(R.drawable.mark_clock, "Checks running", MaterialTheme.colorScheme.onSurfaceVariant)
        else -> return
    }
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(5.dp)) {
        if (icon != null) Icon(painterResource(icon), null, Modifier.size(16.dp), tint = color)
        Text(label, style = MaterialTheme.typography.labelMedium, color = color)
    }
}

@Composable
fun PullDetail(entry: Pull, open: (Uri) -> Unit, onScroll: (Boolean) -> Unit, read: (Session) -> Unit) {
    val surface = MaterialTheme.colorScheme.surfaceContainer
    val scroll = rememberScrollState()
    var titleHeight by remember { mutableIntStateOf(Int.MAX_VALUE) }
    val hidden by remember { derivedStateOf { scroll.value >= titleHeight } }
    SideEffect { onScroll(hidden) }
    Column(Modifier.widthIn(max = 680.dp).fillMaxWidth().verticalScroll(scroll).padding(vertical = 12.dp).navigationBarsPadding(),
        verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Text(entry.title, Modifier.onSizeChanged { titleHeight = it.height }, style = MaterialTheme.typography.headlineSmall)
        Text(listOfNotNull(entry.id, entry.author?.let { "@" + it }).joinToString(" · "),
            style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        val color = pullColor(entry)
        Text(entry.state, Modifier.background(color.copy(alpha = .12f), RoundedCornerShape(20.dp)).padding(horizontal = 11.dp, vertical = 6.dp),
            style = MaterialTheme.typography.labelLarge, color = color)
        Surface(Modifier.fillMaxWidth(), shape = RoundedCornerShape(20.dp), color = surface) {
            Column(Modifier.padding(18.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                Checks(entry)
                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    Icon(painterResource(R.drawable.mark_git_pull_request), null, Modifier.size(18.dp), tint = sectionColor(null))
                    Text(entry.branch, fontFamily = FontFamily.Monospace, style = MaterialTheme.typography.bodyMedium)
                }
                if (entry.additions != null && entry.deletions != null) Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    Text("+" + entry.additions, color = sectionColor("green"))
                    Text("−" + entry.deletions, color = sectionColor("red"))
                }
                entry.updated?.let { Text("Updated " + DateUtils.getRelativeTimeSpanString(it.toEpochMilli()),
                    style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant) }
                if (entry.stale) Text("Reading out of date", color = sectionColor("amber"))
            }
        }
        if (entry.copies.isNotEmpty()) {
            Text("Local work", style = MaterialTheme.typography.titleMedium)
            Surface(Modifier.fillMaxWidth(), shape = RoundedCornerShape(20.dp), color = surface) {
                Column {
                    entry.copies.forEach { copy ->
                        Column(Modifier.fillMaxWidth().padding(16.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                            Text(listOfNotNull(copy.machine, copy.status).joinToString(" · "))
                            copy.session?.let { session ->
                                Row(Modifier.fillMaxWidth().heightIn(min = 48.dp).clickable { read(session) },
                                    verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                                    Text(session.title, Modifier.weight(1f), color = MaterialTheme.colorScheme.primary)
                                    Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, null, tint = MaterialTheme.colorScheme.onSurfaceVariant)
                                }
                            }
                        }
                    }
                }
            }
        }
        entry.url?.let { url -> Button({ open(url) }, Modifier.align(Alignment.CenterHorizontally).widthIn(max = 340.dp).fillMaxWidth().heightIn(min = 50.dp)) { Text("Open on GitHub") } }
    }
}
