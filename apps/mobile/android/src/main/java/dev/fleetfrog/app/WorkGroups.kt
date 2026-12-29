package dev.fleetfrog.app

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.clickable
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.filled.KeyboardArrowDown
import androidx.compose.material3.*
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.unit.dp
import org.json.JSONObject

fun mark(icon: String?) = when (icon) {
    "store" -> R.drawable.mark_store
    "server" -> R.drawable.mark_server
    "rocket" -> R.drawable.mark_rocket
    "hard-drive" -> R.drawable.mark_hard_drive
    "book-open" -> R.drawable.mark_book_open
    "pen-line" -> R.drawable.mark_pen_line
    "briefcase" -> R.drawable.mark_briefcase
    "house" -> R.drawable.mark_house
    "code" -> R.drawable.mark_code
    "globe" -> R.drawable.mark_globe
    "file-text" -> R.drawable.mark_file_text
    "database" -> R.drawable.mark_database
    "flask-conical" -> R.drawable.mark_flask_conical
    "wrench" -> R.drawable.mark_wrench
    "layers" -> R.drawable.mark_layers
    "package" -> R.drawable.mark_package
    "monitor" -> R.drawable.mark_monitor
    "terminal" -> R.drawable.mark_terminal
    "cloud" -> R.drawable.mark_cloud
    "cpu" -> R.drawable.mark_cpu
    "smartphone" -> R.drawable.mark_smartphone
    "git-pull-request" -> R.drawable.mark_git_pull_request
    "git-pull-request-arrow" -> R.drawable.mark_git_pull_request_arrow
    "check" -> R.drawable.mark_check
    "circle-check" -> R.drawable.mark_circle_check
    "circle-x" -> R.drawable.mark_circle_x
    "clock" -> R.drawable.mark_clock
    else -> R.drawable.mark_folder
}

fun Entry.groupName(groups: List<FleetGroup>): String? = when (this) {
    is Project -> groups.firstOrNull { it.id == group }?.name ?: "Other"
    is Pull -> when (section) {
        "review" -> "Your review"
        "opened" -> "Opened by you"
        else -> "Other pull requests"
    }
    else -> null
}

fun Entry.matches(query: String): Boolean = query.isBlank() || title.contains(query, true) || when (this) {
    is Session -> agent.contains(query, true) || machine.contains(query, true)
    is Pull -> id.contains(query, true) || branch.contains(query, true) || author?.contains(query, true) == true
    else -> false
}

class ProjectItem(json: JSONObject) {
    val id = json.getString("id")
    val title = json.text("title") ?: json.getString("label")
    val text = json.text("explanation") ?: json.text("detail")
    val kind = json.text("kind")
    val date = instant(json.text("recordedAt"))
    val blocks = if (json.has("blocks")) json.items("blocks", ::MessageBlock) else emptyList()
}

@Composable
fun RecordRow(record: ProjectItem) {
    var open by rememberSaveable(record.id) { mutableStateOf(false) }
    ListItem(headlineContent = { Text(record.title) },
        colors = ListItemDefaults.colors(containerColor = MaterialTheme.colorScheme.surfaceContainer),
        leadingContent = { Icon(painterResource(if (record.kind == "result") R.drawable.mark_circle_check else if (record.kind == "decision") R.drawable.mark_pen_line else R.drawable.mark_file_text), record.kind, Modifier.size(20.dp), tint = sectionColor(if (record.kind == "result") "green" else null)) },
        supportingContent = { record.date?.let { Text(it.atZone(java.time.ZoneId.systemDefault()).format(java.time.format.DateTimeFormatter.ofPattern("d MMM yyyy"))) } },
        trailingContent = if (record.text.isNullOrEmpty()) null else {
            { Icon(if (open) Icons.Default.KeyboardArrowDown else Icons.AutoMirrored.Filled.KeyboardArrowRight, null) }
        },
        modifier = if (record.text.isNullOrEmpty()) Modifier else Modifier.semantics {
            stateDescription = if (open) "Expanded" else "Collapsed"
        }.clickable { open = !open })
    if (open) Column(Modifier.padding(horizontal = 16.dp, vertical = 8.dp)) {
        if (record.blocks.isNotEmpty()) record.blocks.forEach { RichBlock(it) }
        else record.text?.let { Text(it) }
    }
    HorizontalDivider(Modifier.padding(start = 16.dp))
}
