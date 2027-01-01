package dev.fleetfrog.app

import android.net.Uri
import androidx.compose.foundation.clickable
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp
import dev.fleetfrog.app.library.LibraryEntry
import dev.fleetfrog.app.library.LibraryPath
import dev.fleetfrog.app.library.libraryRows
import dev.fleetfrog.app.library.projectFileDetails

@Composable
fun projectColor(group: FleetGroup?): Color {
    val dark = isSystemInDarkTheme()
    return when (group?.color) {
        "rose" -> if (dark) Color(0xFFFB7185) else Color(0xFFBE123C)
        "orange" -> if (dark) Color(0xFFFB923C) else Color(0xFFC2410C)
        "amber" -> if (dark) Color(0xFFFBBF24) else Color(0xFF92400E)
        "green" -> if (dark) Color(0xFF4ADE80) else Color(0xFF15803D)
        "teal" -> if (dark) Color(0xFF2DD4BF) else Color(0xFF0F766E)
        "blue" -> if (dark) Color(0xFF60A5FA) else Color(0xFF1D4ED8)
        "violet" -> if (dark) Color(0xFFA78BFA) else Color(0xFF6D28D9)
        "pink" -> if (dark) Color(0xFFF472B6) else Color(0xFFBE185D)
        else -> sectionColor(null)
    }
}

@Composable
fun ProjectBadge(project: Project, group: FleetGroup?) {
    val tint = projectColor(group)
    Surface(shape = RoundedCornerShape(12.dp), color = tint.copy(alpha = 0.12f)) {
        Box(Modifier.size(44.dp), contentAlignment = Alignment.Center) {
            ProjectGlyph(project.icon, tint, if (project.icon?.startsWith("data:") == true) 32.dp else 25.dp)
        }
    }
}

@Composable
fun ProjectGroup(group: FleetGroup?) {
    Row(Modifier.padding(start = 12.dp, top = 18.dp, bottom = 8.dp).semantics { heading() },
        horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
        val tint = projectColor(group)
        if (group != null) ProjectGlyph(group.icon ?: "folder", tint)
        Text(group?.name ?: "Other", style = MaterialTheme.typography.titleMedium, color = tint)
    }
}

private val corners = RoundedCornerShape(18.dp)

@Composable
fun projectPadding() = PaddingValues(top = 12.dp, bottom = 12.dp + WindowInsets.navigationBars.asPaddingValues().calculateBottomPadding())

@Composable
private fun ProjectAction(label: String, detail: String?, external: Boolean, click: (() -> Unit)? = null) {
    Surface(shape = corners, color = MaterialTheme.colorScheme.surfaceContainer) {
        ListItem(headlineContent = { Text(label, color = if (external) MaterialTheme.colorScheme.primary else LocalContentColor.current) },
            supportingContent = detail?.let { { Text(it) } },
            colors = ListItemDefaults.colors(containerColor = Color.Transparent),
            modifier = if (click == null) Modifier else Modifier.clickable(onClick = click),
            trailingContent = if (click == null) null else { {
                if (external) Icon(painterResource(R.drawable.open_in_browser), "Open in browser", Modifier.size(20.dp))
                else Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, null)
            } })
    }
}

@Composable
fun ProjectSummary(hub: Hub, project: Project, group: FleetGroup?, data: ProjectOverview, files: List<LibraryEntry>,
                   library: LibraryPath, scroll: LazyListState, show: (ProjectSection) -> Unit, select: (String) -> Unit, open: (Uri) -> Unit) {
    val tint = projectColor(group)
    val surface = MaterialTheme.colorScheme.surfaceContainer
    LazyColumn(state = scroll, contentPadding = projectPadding()) {
        item {
            Surface(Modifier.fillMaxWidth(), shape = corners, color = surface) {
                Row(Modifier.padding(14.dp), horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically) {
                    ProjectBadge(project, group)
                    Column {
                        if (group != null) Text(group.name, color = tint, style = MaterialTheme.typography.labelLarge)
                        Text(project.title, Modifier.semantics { heading() }, style = MaterialTheme.typography.headlineSmall)
                    }
                }
            }
        }
        if (data.links.isNotEmpty()) item { SectionTitle("Links") }
        items(data.links, key = { it.id }) { link ->
            val uri = link.url?.let(Uri::parse)
            val detail = link.detail?.takeIf(String::isNotBlank) ?: uri?.host
            ProjectAction(link.label, detail, uri != null, uri?.let { { open(it) } })
            Spacer(Modifier.height(6.dp))
        }
        if (files.isNotEmpty()) {
            item { SectionTitle("Recent files") }
            libraryRows(hub, files.take(3), ::projectFileDetails, library::open)
            if (files.size > 3) item {
                Spacer(Modifier.height(6.dp))
                ProjectAction("See all files", null, false, library::showProjectFiles)
            }
        }
        if (data.open > 0) item {
            SectionTitle("Open problems")
            data.problem?.let { issue -> ProblemRow(issue, ProjectSection.Open) { select(issue.id) } }
            if (data.open > 1 || data.problem == null) ProjectAction("See all open problems (" + data.open + ")", null, false) {
                show(ProjectSection.Open)
            }
        }
        itemsIndexed(data.tiles.chunked(2)) { index, pair ->
            Row(Modifier.fillMaxWidth().padding(top = if (index == 0) 22.dp else 10.dp).height(IntrinsicSize.Min), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                pair.forEach { (section, count) ->
                    Surface({ show(section) }, Modifier.weight(1f).fillMaxHeight(), color = surface, shape = corners) {
                        Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                                when (section) {
                                    ProjectSection.Repos -> ProjectGlyph("library", tint)
                                    ProjectSection.Pulls -> Icon(painterResource(R.drawable.pulls), null, Modifier.size(25.dp), tint)
                                    ProjectSection.Workarounds -> ProjectGlyph("wrench", tint)
                                    else -> ProjectGlyph("triangle-alert", tint)
                                }
                                count?.let { Text(it.toString(), style = MaterialTheme.typography.titleLarge) }
                            }
                            Text(section.title, style = MaterialTheme.typography.titleSmall)
                        }
                    }
                }
            }
        }
    }
}

@Composable
fun RepoRow(repo: Repo, select: () -> Unit) {
    val first = repo.copies.firstOrNull()
    val detail = listOfNotNull(first?.let { it.machine + " · " + it.state },
        if (repo.copies.size > 1) repo.copies.size.toString() + " copies" else null).joinToString("\n")
    ProjectAction(repo.name, detail.ifEmpty { null }, false, select)
    Spacer(Modifier.height(6.dp))
}

@Composable
fun RepoDetail(repo: Repo, open: (Uri) -> Unit) {
    LazyColumn(contentPadding = projectPadding()) {
        item {
            Text(repo.name, Modifier.semantics { heading() }, style = MaterialTheme.typography.headlineSmall)
            repo.defaultBranch?.let { Note("Default branch · $it") }
        }
        items(repo.copies) { copy ->
            SectionTitle(copy.machine + if (copy.online) "" else " · Offline")
            Surface(Modifier.fillMaxWidth(), shape = corners, color = MaterialTheme.colorScheme.surfaceContainer) {
                SelectionContainer {
                    Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        copy.branch?.let { Text(it, fontFamily = FontFamily.Monospace) }
                        Text(copy.state)
                        Note(copy.path)
                        copy.observed?.let { Note("Last seen " + relative(it).replaceFirstChar { c -> c.lowercase() }) }
                    }
                }
            }
        }
        repo.url?.let { url -> item {
            Spacer(Modifier.height(16.dp))
            ProjectAction("Open repo", null, true) { open(Uri.parse(url)) }
        } }
    }
}

private fun Problem.summary(showStatus: Boolean = true) = listOfNotNull(
    status?.takeIf { showStatus }?.replaceFirstChar { it.uppercase() },
    if (reports == 1) "1 report" else "$reports reports", reported?.let(::relative)).joinToString(" · ")

@Composable
fun ProblemRow(issue: Problem, section: ProjectSection, select: () -> Unit) {
    Surface(select, Modifier.fillMaxWidth(), shape = corners, color = MaterialTheme.colorScheme.surfaceContainer) {
        Row(Modifier.padding(14.dp), horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.CenterVertically) {
            if (issue.status == "open") ProjectGlyph("triangle-alert", sectionColor("amber"))
            Column(Modifier.weight(1f)) {
                Text(issue.title, style = MaterialTheme.typography.titleMedium)
                Note(issue.summary(section != ProjectSection.Open))
                if (section == ProjectSection.Workarounds) issue.workaround?.let { Text(it.take(200), maxLines = 2, overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis) }
            }
            Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, null)
        }
    }
    Spacer(Modifier.height(6.dp))
}

@Composable
fun ProblemDetail(issue: Problem) {
    LazyColumn(contentPadding = projectPadding(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        item {
            Text(issue.title, Modifier.semantics { heading() }, style = MaterialTheme.typography.headlineSmall)
            Note(issue.summary())
        }
        if (issue.descriptions.isNotEmpty()) items(issue.descriptions) { RichBlock(it) }
        else issue.description?.let { item { SelectionContainer { Text(it) } } }
        issue.workaround?.let { text ->
            item { SectionTitle("Workaround", 0.dp) }
            if (issue.workarounds.isNotEmpty()) items(issue.workarounds) { RichBlock(it) }
            else item { SelectionContainer { Text(text) } }
        }
    }
}
