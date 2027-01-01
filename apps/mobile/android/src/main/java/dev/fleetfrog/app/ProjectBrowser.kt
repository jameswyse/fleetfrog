package dev.fleetfrog.app

import android.net.Uri
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowLeft
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.listSaver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import dev.fleetfrog.app.library.FollowedEdits
import dev.fleetfrog.app.library.ItemReader
import dev.fleetfrog.app.library.LibraryEntry
import dev.fleetfrog.app.library.LibraryPage
import dev.fleetfrog.app.library.LibraryPath
import dev.fleetfrog.app.library.LibraryStepKind
import dev.fleetfrog.app.library.ProjectFiles
import dev.fleetfrog.app.library.organise.LocalOrganiser
import kotlinx.coroutines.CancellationException

class ProjectNavigation(section: ProjectSection? = null, page: Int = 0, selected: String? = null, val library: LibraryPath = LibraryPath()) {
    var section by mutableStateOf(section)
        private set
    var page by mutableIntStateOf(page)
        private set
    var selected by mutableStateOf(selected)
    var reading by mutableStateOf<Reading?>(null)
    val nested get() = library.step != null || section != null || selected != null
    val title get() = when {
        library.step != null -> library.title
        reading != null -> reading?.session?.title
        selected == null -> section?.title
        section == ProjectSection.Repos -> "Repo"
        section == ProjectSection.Pulls -> selected
        else -> "Problem"
    }

    fun show(target: ProjectSection?, number: Int = 0) {
        section = target
        page = number
        selected = null
        reading = null
    }

    fun select(row: String, from: ProjectPage) {
        page = from.number
        selected = row
    }

    fun back() {
        when {
            library.step != null -> library.back()
            reading != null -> reading = null
            selected != null -> selected = null
            else -> show(null)
        }
    }
}

@Composable
fun projectNavigation(owner: String, model: FleetModel? = null) = key(owner) {
    val retained = model?.projectView?.takeIf { it.first == owner }?.second
    val navigation = rememberSaveable(saver = listSaver<ProjectNavigation, Any>(
        save = { listOf(it.section?.name.orEmpty(), it.page, it.selected.orEmpty(), it.library.saved()) },
        restore = { retained ?: ProjectNavigation((it[0] as String).takeIf(String::isNotEmpty)?.let(ProjectSection::valueOf),
            it[1] as Int, (it[2] as String).ifEmpty { null }, LibraryPath((it[3] as List<*>).map { value -> value as String })) }
    )) { retained ?: ProjectNavigation() }
    if (model != null && retained == null) SideEffect { model.projectView = owner to navigation }
    navigation
}

@Composable
fun ProjectBrowser(hub: Hub, root: String, navigation: ProjectNavigation, refresh: Int, wide: Boolean,
                   open: (Uri) -> Unit, expired: () -> Unit, project: Project? = null, group: FleetGroup? = null, showFiles: Boolean = false) {
    var overview by remember(root) { mutableStateOf<ProjectOverview?>(null) }
    var files by remember(root) { mutableStateOf(emptyList<LibraryEntry>()) }
    val overviewScroll = rememberLazyListState()
    val library = navigation.library
    when (library.step?.kind) {
        null -> Unit
        LibraryStepKind.ProjectFiles -> return Box(Modifier.widthIn(max = 680.dp)) { ProjectFiles(hub, root, library, refresh, expired) }
        else -> return ItemReader(hub, library, refresh, expired)
    }
    val section = navigation.section
    val page = navigation.page
    val path = root + (section?.page(page) ?: "/overview")
    var results by remember(root, section) { mutableStateOf<ProjectPage?>(null) }
    var error by remember(path) { mutableStateOf<String?>(null) }
    var retry by remember { mutableIntStateOf(0) }
    var loading by remember(path) { mutableStateOf(true) }
    val pageScroll = rememberLazyListState()
    suspend fun readFiles() {
        if (!showFiles || section != null) return
        try {
            files = LibraryPage(hub.request("$root/library/recent")).rows
        } catch (cancel: CancellationException) {
            throw cancel
        } catch (issue: Exception) {
            if (issue is HubProblem && (issue.expired || issue.missing)) files = emptyList()
        }
    }
    val applied = LocalOrganiser.current?.editor?.applied.orEmpty()
    val edits = remember(root) { FollowedEdits() }
    LaunchedEffect(path, refresh, showFiles) { readFiles() }
    LaunchedEffect(root, applied.size) { edits.follow(applied, { files = files.mapNotNull(it::applyTo) }, ::readFiles) }
    LaunchedEffect(path, refresh, retry) {
        loading = true
        error = null
        try {
            val json = hub.request(path)
            val response = if (section == null) ProjectOverview(json) else ProjectPage(json, section, page)
            if (navigation.section != section || navigation.page != page) return@LaunchedEffect
            if (response is ProjectPage && page > response.lastPage) {
                navigation.show(section, response.lastPage)
                pageScroll.requestScrollToItem(0)
                return@LaunchedEffect
            }
            if (navigation.selected != null && response.find(navigation.selected) == null) {
                navigation.reading = null
                navigation.selected = null
            }
            when (response) {
                is ProjectOverview -> overview = response
                is ProjectPage -> {
                    if (results != null && results?.number != page) pageScroll.requestScrollToItem(0)
                    results = response
                }
            }
        } catch (cancel: CancellationException) {
            throw cancel
        } catch (issue: Exception) {
            if (issue is HubProblem && (issue.expired || issue.missing)) {
                overview = null
                results = null
                navigation.reading = null
                if (issue.expired) expired()
            }
            error = failure(issue)
        } finally {
            loading = false
        }
    }
    val content = if (section == null) overview else results
    val selected = content?.find(navigation.selected)
    val reading = navigation.reading
    Column(Modifier.widthIn(max = 680.dp).fillMaxSize()) {
        if (loading && (content == null || content is ProjectPage && content.number != page)) LoadingBar(Modifier.fillMaxWidth())
        error?.let { Retry(it) { retry++ } }
        if (reading != null && selected is Pull) {
            ConversationReader(hub, reading, wide, refresh) {}
        } else when (selected) {
            is Pull -> PullDetail(selected, open, {}) { navigation.reading = Reading(it) }
            is Problem -> ProblemDetail(selected)
            is Repo -> RepoDetail(selected, open)
            null -> when (content) {
                is ProjectOverview -> ProjectSummary(hub, requireNotNull(project), group, content, files, library, overviewScroll,
                    { pageScroll.requestScrollToItem(0); navigation.show(it) }, { navigation.selected = it }, open)
                is ProjectPage -> PageRows(content, requireNotNull(section), content.number, pageScroll,
                    { if (it == page) retry++ else navigation.show(section, it) }, { navigation.select(it, content) })
                null -> Unit
            }
        }
    }
}

private fun ProjectContent.find(id: String?): ProjectRow? = when (this) {
    is ProjectOverview -> problem?.takeIf { it.id == id }
    is ProjectPage -> rows.firstOrNull { it.id == id }
}

@Composable
private fun PageRows(data: ProjectPage, section: ProjectSection, page: Int, scroll: LazyListState,
                     go: (Int) -> Unit, select: (String) -> Unit) {
    LazyColumn(state = scroll, contentPadding = projectPadding()) {
        if (data.lastPage > 0) item { PageButtons(page, data.lastPage, go) }
        val notice = pullNotice(data.partial, data.rows.isEmpty())
        if (notice != null) item { Note(notice) }
        else if (data.rows.isEmpty()) item { Note("No " + section.title.lowercase()) }
        items(data.rows, key = { it.id }) { row ->
            when (row) {
                is Pull -> PullCard(row, false, Modifier.clickable { select(row.id) })
                is Problem -> ProblemRow(row, section) { select(row.id) }
                is Repo -> RepoRow(row) { select(row.id) }
            }
        }
        if (data.rows.size > 8 && data.lastPage > 0) item { PageButtons(page, data.lastPage, go) }
    }
}

@Composable
private fun PageButtons(page: Int, last: Int, go: (Int) -> Unit) {
    var choosing by remember { mutableStateOf(false) }
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.SpaceBetween) {
        IconButton({ go(page - 1) }, enabled = page > 0) {
            Icon(Icons.AutoMirrored.Filled.KeyboardArrowLeft, "Previous page")
        }
        Box {
            TextButton({ choosing = true }) { Text("Page " + (page + 1) + " of " + (last + 1)) }
            DropdownMenu(choosing, { choosing = false }) {
                for (number in 0..last) DropdownMenuItem(text = { Text("Page " + (number + 1)) },
                    onClick = { choosing = false; go(number) })
            }
        }
        IconButton({ go(page + 1) }, enabled = page < last) {
            Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, "Next page")
        }
    }
}
