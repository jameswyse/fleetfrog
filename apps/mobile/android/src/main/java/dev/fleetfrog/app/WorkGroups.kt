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

class ProjectLink(json: JSONObject) {
    val id = json.getString("id")
    val label = json.getString("label")
    val detail = json.text("detail")
}

@Composable
fun LinkRow(link: ProjectLink) {
    var open by rememberSaveable(link.id) { mutableStateOf(false) }
    ListItem(headlineContent = { Text(link.label) },
        colors = ListItemDefaults.colors(containerColor = MaterialTheme.colorScheme.surfaceContainer),
        leadingContent = { Icon(painterResource(R.drawable.mark_file_text), null, Modifier.size(20.dp), tint = sectionColor(null)) },
        trailingContent = if (link.detail.isNullOrEmpty()) null else {
            { Icon(if (open) Icons.Default.KeyboardArrowDown else Icons.AutoMirrored.Filled.KeyboardArrowRight, null) }
        },
        modifier = if (link.detail.isNullOrEmpty()) Modifier else Modifier.semantics {
            stateDescription = if (open) "Expanded" else "Collapsed"
        }.clickable { open = !open })
    if (open) Column(Modifier.padding(horizontal = 16.dp, vertical = 8.dp)) {
        link.detail?.let { Text(it) }
    }
    HorizontalDivider(Modifier.padding(start = 16.dp))
}
