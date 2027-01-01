package dev.fleetfrog.app.library

import android.text.format.DateUtils
import android.net.Uri
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Search
import androidx.compose.material3.*
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.listSaver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.currentStateAsState
import dev.fleetfrog.app.FleetModel
import dev.fleetfrog.app.Hub
import dev.fleetfrog.app.HubMenu
import dev.fleetfrog.app.HubProblem
import dev.fleetfrog.app.LoadingBar
import dev.fleetfrog.app.Note
import dev.fleetfrog.app.R
import dev.fleetfrog.app.Retry
import dev.fleetfrog.app.SectionTitle
import dev.fleetfrog.app.columnWidth
import dev.fleetfrog.app.library.organise.LibraryChange
import dev.fleetfrog.app.library.organise.LocalOrganiser
import dev.fleetfrog.app.relative
import dev.fleetfrog.app.sectionColor
import dev.fleetfrog.app.selectionColor
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.json.JSONObject
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter

enum class LibraryView { Recent, Folders, Offline }

class LibraryTab(private val hub: Hub, expired: () -> Unit, view: LibraryView = LibraryView.Recent, val reader: LibraryPath = LibraryPath()) {
    fun belongsTo(other: Hub) = hub.signInKey == other.signInKey
    var view by mutableStateOf(view)
    var text by mutableStateOf<String?>(null)
    var kind by mutableStateOf<LibraryKind?>(null)
    var results by mutableStateOf<Pair<LibrarySearch, LibraryFolders>?>(null)
        private set
    val search get() = if (view == LibraryView.Offline) null else LibrarySearch.from(text.orEmpty(), kind)
    val recent = RecentFiles()
    val offlineScroll = LazyListState()

    private val request: suspend (String, JSONObject?) -> JSONObject = { path, body ->
        try {
            hub.request(path, body)
        } catch (error: HubProblem) {
            if (error.expired) expired()
            throw error
        }
    }
    val folders = LibraryFolders(::folder)

    private suspend fun folder(id: String?, cursor: String?) =
        LibraryPage(request("/library/folders" + id?.let { "/$it" }.orEmpty() + LibraryPage.query(cursor), null))

    suspend fun find(search: LibrarySearch?) {
        if (search == null) results = null
        if (search == null || results?.first == search) return
        if (search.words.isNotEmpty()) delay(280)
        val found = LibraryFolders { id, cursor ->
            if (id == null) LibraryPage(request("/library/search", search.body(cursor))) else folder(id, cursor)
        }
        found.reload()
        results = search to found
    }

    private val edits = FollowedEdits()

    suspend fun follow(applied: List<LibraryChange>) = edits.follow(applied, { change ->
        recent.edit(change::applyTo)
        folders.edit(change::applyTo)
        results?.second?.edit(change::applyTo)
    }) {
        results?.second?.reread()
        if (recent.rows != null) recent.reload { request("/library/recent", null) }
        folders.reread()
    }

    suspend fun load(everything: Boolean) {
        val shown = if (search == null) folders else results?.takeIf { it.first == search }?.second
        when {
            view == LibraryView.Offline -> return
            search == null && view == LibraryView.Recent -> recent.reload { request("/library/recent", null) }
            everything -> shown?.reload()
            else -> shown?.refresh()
        }
    }
}

@Composable
private fun libraryTab(hub: Hub, model: FleetModel) = key(hub.signInKey) {
    val retained = model.library?.takeIf { it.belongsTo(hub) }
    val tab = rememberSaveable(saver = listSaver<LibraryTab, Any>(
        save = { listOf(it.view.name, it.reader.saved()) },
        restore = { saved ->
            retained ?: LibraryTab(hub, model::reload, LibraryView.valueOf(saved[0] as String),
                LibraryPath((saved[1] as List<*>).map { it as String }))
        },
    )) { retained ?: LibraryTab(hub, model::reload) }
    SideEffect { model.library = tab }
    tab
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun LibraryBrowser(hub: Hub, model: FleetModel, signIn: (Uri) -> Unit, reading: (Boolean) -> Unit) {
    val tab = libraryTab(hub, model)
    val scope = rememberCoroutineScope()
    val lifecycle by LocalLifecycleOwner.current.lifecycle.currentStateAsState()
    var refresh by remember { mutableIntStateOf(0) }
    var loading by remember { mutableStateOf(false) }
    val search = tab.search
    val saved = LocalSavedFiles.current

    LaunchedEffect(tab, search) { tab.find(search) }
    LaunchedEffect(tab, tab.view, search == null, lifecycle) { if (lifecycle == Lifecycle.State.RESUMED) tab.load(everything = false) }

    val applied = LocalOrganiser.current?.editor?.applied.orEmpty()
    LaunchedEffect(tab, applied.size) { tab.follow(applied) }

    LaunchedEffect(lifecycle) { if (lifecycle == Lifecycle.State.RESUMED) refresh++ }

    fun reload() {
        refresh++
        scope.launch {
            loading = true
            try {
                if (tab.view == LibraryView.Offline) saved?.updateAll(early = true) else tab.load(everything = true)
            } finally {
                loading = false
            }
        }
    }

    BoxWithConstraints(Modifier.fillMaxSize()) {
        val wide = maxWidth >= 720.dp
        val sidebar = columnWidth(maxWidth)
        val reader = tab.reader
        val open = reader.step != null
        SideEffect { reading(!wide && open) }
        LaunchedEffect(wide, open, tab.recent.rows) { if (wide && !open) tab.recent.newest?.let(reader::show) }
        val readerBack = open && (!wide || reader.depth > 1)
        BackHandler(tab.text != null) { tab.text = null }
        BackHandler(readerBack) { reader.back() }
        Scaffold(contentWindowInsets = WindowInsets(0, 0, 0, 0), topBar = {
            Row {
                if (wide || !open) TopAppBar(modifier = if (wide) Modifier.width(sidebar) else Modifier.fillMaxWidth(), title = {
                    val text = tab.text
                    if (text == null) Text("Library") else SearchField(text, if (tab.view == LibraryView.Offline) "Search saved files" else "Search files") { tab.text = it }
                }, actions = {
                    IconButton({ tab.text = if (tab.text == null) "" else null }) {
                        if (tab.text == null) Icon(Icons.Default.Search, "Search") else Icon(Icons.Default.Close, "Close search")
                    }
                    KindMenu(tab)
                    HubMenu(model, ::reload)
                })
                if (open) TopAppBar(title = { Text(reader.title.orEmpty(), maxLines = 1, overflow = TextOverflow.Ellipsis) },
                    navigationIcon = {
                        if (readerBack) IconButton(reader::back) { Icon(Icons.AutoMirrored.Filled.ArrowBack, "Back") }
                    }, actions = { LibraryActions(reader) })
            }
        }) { padding ->
            PullToRefreshBox(loading, ::reload, Modifier.padding(padding)) {
                Row(Modifier.fillMaxSize()) {
                    if (wide || !open) Box(if (wide) Modifier.width(sidebar) else Modifier.fillMaxWidth()) {
                        LibraryList(hub, tab, wide, ::reload) { model.connect(hub.origin, signIn) }
                    }
                    if (wide) VerticalDivider()
                    if (open) Box(Modifier.weight(1f)) { ItemReader(hub, reader, refresh, model::reload) }
                    else if (wide) Box(Modifier.weight(1f).fillMaxHeight(), contentAlignment = Alignment.Center) { Note("Choose a file") }
                }
            }
        }
    }
}

@Composable
private fun SearchField(text: String, prompt: String, change: (String) -> Unit) {
    val focus = remember { FocusRequester() }
    TextField(text, change, Modifier.fillMaxWidth().focusRequester(focus), singleLine = true, placeholder = { Text(prompt) },
        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search))
    LaunchedEffect(Unit) { if (text.isEmpty()) focus.requestFocus() }
}

@Composable
private fun KindMenu(tab: LibraryTab) {
    val chosen = tab.kind?.label
    var showing by remember { mutableStateOf(false) }
    Box {
        IconButton({ showing = true }, Modifier.semantics { stateDescription = chosen ?: "All types" }) {
            Icon(painterResource(R.drawable.filter), "Type", tint = if (chosen == null) LocalContentColor.current else sectionColor("green"))
        }
        DropdownMenu(showing, { showing = false }) {
            (listOf(null) + LibraryKind.entries).forEach { kind ->
                DropdownMenuItem(text = { Text(kind?.label ?: "All types") }, onClick = { showing = false; tab.kind = kind },
                    leadingIcon = { if (kind?.label == chosen) Icon(Icons.Default.Check, "Selected") })
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun LibraryList(hub: Hub, tab: LibraryTab, wide: Boolean, retry: () -> Unit, signIn: () -> Unit) {
    val scope = rememberCoroutineScope()
    val shown = tab.reader.item?.id?.takeIf { wide }
    val saved = LocalSavedFiles.current
    if (tab.search != null) {
        val searching = tab.results?.first != tab.search
        if (searching) LoadingBar(Modifier.fillMaxWidth())
        val results = tab.results?.second ?: return
        if (searching && results.root.rows.isNullOrEmpty()) return
        val empty = if (tab.text.isNullOrBlank()) "No " + tab.kind?.label.orEmpty().replaceFirstChar(Char::lowercase) else "No matches"
        LibraryColumn(results.scroll, Modifier.alpha(if (searching) 0.4f else 1f)) {
            folderRows(hub, results, scope, shown, empty, results::toggle, tab.reader::show) { entry, depth ->
                listOf(if (depth == 0) entry.place else entry.kindName, entry.age)
            }
        }
        return
    }
    val views: LazyListScope.() -> Unit = {
        item {
            SingleChoiceSegmentedButtonRow(Modifier.fillMaxWidth().padding(bottom = 12.dp)) {
                LibraryView.entries.forEachIndexed { index, view ->
                    SegmentedButton(tab.view == view, { tab.view = view }, icon = {},
                        shape = SegmentedButtonDefaults.itemShape(index, LibraryView.entries.size),
                        colors = SegmentedButtonDefaults.colors(activeContainerColor = selectionColor(),
                            activeContentColor = MaterialTheme.colorScheme.onSurface)) { Text(view.name) }
                }
            }
        }
    }
    when (tab.view) {
        LibraryView.Recent -> LibraryColumn(tab.recent.scroll) {
            views()
            recentRows(hub, tab.recent, shown, tab.reader::show, retry)
            if (tab.recent.rows == null && tab.recent.problem != null && saved?.open == true && saved.listed.isNotEmpty()) {
                item { SectionTitle("Saved offline") }
                savedRows(hub, savedEntries(saved.listed, "", null), shown, tab.reader::show)
            }
        }
        LibraryView.Folders -> LibraryColumn(tab.folders.scroll) {
            views()
            folderRows(hub, tab.folders, scope, shown, "No files", tab.folders::toggle, tab.reader::show) { entry, _ ->
                listOf(entry.kindName, entry.age.takeUnless { entry.opensAsFolder })
            }
        }
        LibraryView.Offline -> LibraryColumn(tab.offlineScroll) {
            views()
            offlineRows(hub, saved, tab, shown, signIn)
        }
    }
}

@Composable
private fun LibraryColumn(scroll: LazyListState, modifier: Modifier = Modifier, rows: LazyListScope.() -> Unit) {
    val bottom = WindowInsets.navigationBars.asPaddingValues().calculateBottomPadding()
    LazyColumn(modifier.fillMaxSize(), scroll, PaddingValues(start = 12.dp, end = 12.dp, top = 8.dp, bottom = 12.dp + bottom), content = rows)
}

@Composable
private fun ListNote(text: String) = Box(Modifier.padding(horizontal = 14.dp)) { Note(text) }

private fun LazyListScope.offlineRows(hub: Hub, saved: SavedFiles?, tab: LibraryTab, shown: String?, signIn: () -> Unit) {
    if (saved?.locked == true) return item {
        ListMessage("Saved files are locked", "Sign in again to open them.") { TextButton(signIn) { Text("Sign in again") } }
    }
    val items = saved?.listed.orEmpty()
    if (items.isEmpty()) return item { ListMessage("No saved files", "Open a file and choose Save offline.") }
    saved?.endsSoon?.let { ends ->
        val day = DateTimeFormatter.ofPattern("d MMMM").format(ends.atZone(ZoneId.systemDefault()))
        item { ListNote("These files lock on $day. Open FleetFrog while connected to keep them available.") }
    }
    val found = savedEntries(items, tab.text.orEmpty(), tab.kind)
    if (found.isEmpty()) item { ListNote("No matches") } else savedRows(hub, found, shown, tab.reader::show)
}

@Composable
private fun ListMessage(title: String, detail: String, action: @Composable () -> Unit = {}) {
    Column(Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 48.dp), Arrangement.spacedBy(8.dp), Alignment.CenterHorizontally) {
        Text(title, style = MaterialTheme.typography.titleMedium)
        Note(detail)
        action()
    }
}

private fun LazyListScope.savedRows(hub: Hub, entries: List<LibraryEntry>, shown: String?, open: (LibraryEntry) -> Unit) =
    itemsIndexed(entries, key = { _, entry -> "saved/" + entry.id }) { index, entry ->
        LibraryCard(index, entries.size) { FileRow(hub, entry, listOf(entry.place, entry.kindName), 0, shown, open) }
    }

private val LibraryEntry.place get() = path.joinToString(" / ")

private fun indent(depth: Int) = Modifier.padding(start = 20.dp * minOf(depth, 5))

private fun LazyListScope.folderRows(hub: Hub, folders: LibraryFolders, scope: CoroutineScope, shown: String?, empty: String, toggle: (LibraryEntry) -> Unit,
                                     open: (LibraryEntry) -> Unit, details: (LibraryEntry, Int) -> List<String?>) {
    val rows = folders.rows
    itemsIndexed(rows, key = { _, row -> row.key }) { index, row ->
        LibraryCard(index, rows.size) {
            when (row) {
                is FolderRow.Entry -> if (row.entry.opensAsFolder) {
                    LibraryRow(hub, row.entry, details(row.entry, row.depth), indent(row.depth), expanded = row.expanded) { toggle(row.entry) }
                } else FileRow(hub, row.entry, details(row.entry, row.depth), row.depth, shown, open)
                is FolderRow.Empty -> Box(indent(row.depth).padding(horizontal = 14.dp, vertical = 10.dp)) {
                    Note(if (row.depth == 0) empty else "This folder is empty")
                }
                is FolderRow.More -> MoreRows(row.pager, scope)
            }
        }
    }
}

@Composable
private fun MoreRows(pager: LibraryPager, scope: CoroutineScope) {
    val problem = pager.problem
    if (problem != null) return Retry(problem) { scope.launch { pager.retry() } }
    LaunchedEffect(pager, pager.rows) { if (pager.rows != null) pager.more() else if (!pager.loading) pager.reload() }
    LoadingBar(Modifier.fillMaxWidth().padding(16.dp))
}

@Composable
private fun FileRow(hub: Hub, entry: LibraryEntry, details: List<String?>, depth: Int, shown: String?, open: (LibraryEntry) -> Unit) {
    LibraryRow(hub, entry, details, indent(depth), selected = shown?.let { it == entry.id },
        open = if (entry.contents == null) null else ({ open(entry) }))
}

private fun activity(row: LibraryActivity): String {
    val time = relative(row.at)
    val recent = row.at > Instant.now().minusMillis(DateUtils.WEEK_IN_MILLIS)
    val inside = if (recent) time.replaceFirstChar(Char::lowercase) else time
    return when (row.why) {
        "opened" -> "Opened $inside"
        "shown" -> "Shown in chat $inside"
        else -> time
    }
}

private fun LazyListScope.recentRows(hub: Hub, recent: RecentFiles, shown: String?, open: (LibraryEntry) -> Unit, retry: () -> Unit) {
    recent.problem?.let { item { Retry(it, retry) } }
    val rows = recent.rows
    if (rows == null) {
        if (recent.problem == null) item { LoadingBar(Modifier.fillMaxWidth()) }
        return
    }
    if (rows.isEmpty()) item { Note("No recent files") }
    val zone = ZoneId.systemDefault()
    recentPeriods(rows, LocalDate.now(zone), zone).forEach { period ->
        item { SectionTitle(period.title) }
        val lines = period.rows.flatMap { row ->
            listOf(row to null) + if (row.entries.size > 1 && row.id in recent.expanded) row.entries.map { row to it } else emptyList()
        }
        itemsIndexed(lines) { index, (row, inside) ->
            LibraryCard(index, lines.size) {
                val first = row.entries.first()
                val details = listOf(first.place, activity(row))
                when {
                    inside != null -> FileRow(hub, inside, listOf(inside.kindName), 1, shown, open)
                    row.entries.size == 1 -> FileRow(hub, first, details, 0, shown, open)
                    else -> LibraryRow(hub, first, details, title = row.groupName, expanded = row.id in recent.expanded) { recent.toggle(row) }
                }
            }
        }
    }
}
