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
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp

@Composable
fun pullColor(entry: Pull) = when (entry.state) {
    "Review requested" -> MaterialTheme.colorScheme.primary
    "Draft", "Awaiting review", "Merge state unknown" -> MaterialTheme.colorScheme.onSurfaceVariant
    "Changes requested", "Merge conflicts", "Blocked", "Behind base" -> sectionColor("amber")
    else -> sectionColor("green")
}

@Composable
private fun Checks(result: String?) {
    val (icon, label, color) = when (result) {
        "passed" -> Triple(R.drawable.mark_circle_check, "Actions passed", sectionColor("green"))
        "failed" -> Triple(R.drawable.mark_circle_x, "Actions failed", sectionColor("red"))
        "running" -> Triple(R.drawable.mark_clock, "Actions running", MaterialTheme.colorScheme.onSurfaceVariant)
        "partial" -> Triple(null, "Actions incomplete", MaterialTheme.colorScheme.onSurfaceVariant)
        "skipped" -> Triple(null, "Actions skipped", MaterialTheme.colorScheme.onSurfaceVariant)
        "none" -> Triple(null, "No Actions runs", MaterialTheme.colorScheme.onSurfaceVariant)
        null -> Triple(null, "No checks reported", MaterialTheme.colorScheme.onSurfaceVariant)
        "SUCCESS" -> Triple(R.drawable.mark_circle_check, "Checks passed", sectionColor("green"))
        "FAILURE", "ERROR" -> Triple(R.drawable.mark_circle_x, "Checks failed", sectionColor("red"))
        "EXPECTED" -> Triple(R.drawable.mark_clock, "Checks pending", MaterialTheme.colorScheme.onSurfaceVariant)
        "PENDING" -> Triple(R.drawable.mark_clock, "Checks running", MaterialTheme.colorScheme.onSurfaceVariant)
        else -> Triple(null, "Checks unavailable", MaterialTheme.colorScheme.onSurfaceVariant)
    }
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(5.dp)) {
        if (icon != null) Icon(painterResource(icon), null, Modifier.size(16.dp), tint = color)
        Text(label, style = MaterialTheme.typography.labelMedium, color = color)
    }
}

@Composable
private fun PullState(entry: Pull) {
    FlowRow(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween,
        verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Text(entry.headline, Modifier.alignByBaseline(), color = pullColor(entry), style = MaterialTheme.typography.labelLarge)
        Row(Modifier.alignByBaseline(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            entry.additions?.let { Text("+" + it, style = MaterialTheme.typography.labelLarge, color = sectionColor("green")) }
            entry.deletions?.let { Text("−" + it, style = MaterialTheme.typography.labelLarge, color = sectionColor("red")) }
        }
    }
}

private fun age(time: java.time.Instant) = DateUtils.getRelativeTimeSpanString(time.toEpochMilli())

@Composable
fun PullCard(entry: Pull, selected: Boolean, target: Modifier) {
    val shape = RoundedCornerShape(18.dp)
    Surface(Modifier.fillMaxWidth().padding(bottom = 10.dp).clip(shape).then(target),
        shape = shape, color = if (selected) sectionColor("green").copy(alpha = 0.15f) else MaterialTheme.colorScheme.surfaceContainer) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            FlowRow(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                Text(entry.id, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                entry.opened?.let { Text("Opened " + age(it), style = MaterialTheme.typography.bodySmall) }
            }
            Text(entry.title, style = MaterialTheme.typography.titleMedium)
            Checks(entry.summaryCheck)
            PullState(entry)
            if (entry.stale) Text("Reading out of date", color = sectionColor("amber"), style = MaterialTheme.typography.labelMedium)
        }
    }
}

@Composable
private fun PullSection(title: String, url: String? = null, open: (Uri) -> Unit, content: @Composable ColumnScope.() -> Unit) {
    Text(title, style = MaterialTheme.typography.titleMedium, modifier = Modifier.semantics { heading() })
    val shape = RoundedCornerShape(18.dp)
    val link = if (url == null) Modifier else Modifier.clip(shape).clickable(
        role = Role.Button, onClickLabel = "Open " + title.lowercase() + " on GitHub"
    ) { open(Uri.parse(url)) }
    Surface(Modifier.fillMaxWidth().then(link), shape = shape, color = MaterialTheme.colorScheme.surfaceContainer) {
        Row(Modifier.heightIn(min = 48.dp).padding(horizontal = 16.dp, vertical = 12.dp),
            horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(8.dp), content = content)
            if (url != null) Icon(painterResource(R.drawable.open_in_browser), null, Modifier.size(20.dp), tint = MaterialTheme.colorScheme.primary)
        }
    }
}

@Composable
fun PullDetail(entry: Pull, open: (Uri) -> Unit, onScroll: (Boolean) -> Unit, read: (Session) -> Unit) {
    val surface = MaterialTheme.colorScheme.surfaceContainer
    val scroll = rememberScrollState()
    var titleHeight by remember { mutableIntStateOf(Int.MAX_VALUE) }
    val hidden by remember { derivedStateOf { scroll.value >= titleHeight } }
    SideEffect { onScroll(hidden) }
    Column(Modifier.widthIn(max = 680.dp).fillMaxWidth().navigationBarsPadding().verticalScroll(scroll).padding(vertical = 12.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Text(listOfNotNull(entry.id, entry.author?.let { "@" + it }).joinToString(" · "),
            style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        Text(entry.title, Modifier.semantics { heading() }.onSizeChanged { titleHeight = it.height }, style = MaterialTheme.typography.headlineSmall)
        Text(entry.branch, fontFamily = FontFamily.Monospace, style = MaterialTheme.typography.bodyMedium)
        val dates = listOfNotNull(entry.opened?.let { "Opened " + age(it) }, entry.updated?.let { "Updated " + age(it) })
        if (dates.isNotEmpty()) Text(dates.joinToString(" · "), style = MaterialTheme.typography.bodySmall)
        PullState(entry)
        if (entry.stale) Text(entry.readAt?.let { "Last checked " + age(it) } ?: "Reading out of date", color = sectionColor("amber"))
        entry.mergeStatus?.let { PullSection("Merge status", open = open) { Text(it) } }
        PullSection("Checks", entry.checksUrl, open) {
            entry.checkResults.forEach { Checks(it) }
        }
        val team = entry.reviewers
        if (team != null || entry.comments != null) PullSection("Reviews", entry.url, open) {
            if (team != null) {
                for (person in team.changes) Text(person + " requested changes")
                for (person in team.approved) Text(person + " approved")
                for (person in team.waiting) Text("Waiting for " + person)
                if (team.partial) Text("Some reviews are unavailable", color = sectionColor("amber"))
                else if (team.changes.isEmpty() && team.approved.isEmpty() && team.waiting.isEmpty()) Text("No reviewers")
            }
            entry.comments?.let { Text(it.toString() + if (it == 1) " comment" else " comments") }
        }
        if (entry.copies.isNotEmpty()) {
            Text("Local work", Modifier.semantics { heading() }, style = MaterialTheme.typography.titleMedium)
            Surface(Modifier.fillMaxWidth(), shape = RoundedCornerShape(20.dp), color = surface) {
                Column(Modifier.padding(vertical = 4.dp)) {
                    entry.copies.forEach { copy ->
                        Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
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
        entry.url?.let { url -> Button({ open(Uri.parse(url)) }, Modifier.align(Alignment.CenterHorizontally).padding(top = 6.dp).widthIn(max = 340.dp).fillMaxWidth().heightIn(min = 50.dp)) { Text("Open on GitHub") } }
    }
}
