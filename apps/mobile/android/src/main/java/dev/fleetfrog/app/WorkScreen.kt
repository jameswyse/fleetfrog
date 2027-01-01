package dev.fleetfrog.app

import android.net.Uri
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.ui.Alignment
import dev.fleetfrog.app.library.LibraryActions
import kotlinx.coroutines.launch
import android.text.format.DateUtils
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.clickable
import androidx.compose.foundation.background
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.Dp
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.ui.draw.clip
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.ui.res.painterResource
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.currentStateAsState
import kotlinx.coroutines.CancellationException
import java.text.NumberFormat
import java.time.Instant

fun columnWidth(width: Dp) = if (width >= 760.dp) (width / 2 - 40.dp).coerceIn(320.dp, 392.dp) else width / 2

@Composable
internal fun Retry(problem: String, retry: () -> Unit) {
    Column(Modifier.padding(16.dp)) {
        Text(problem)
        TextButton(retry) { Text("Try again") }
    }
}

internal fun failure(error: Exception) = when (error) {
    is HubProblem -> error.message.orEmpty()
    is org.json.JSONException, is IllegalArgumentException -> "Couldn't read the hub's reply."
    else -> "Can't reach the hub. Check your connection."
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun WorkBrowser(screen: Screen, hub: Hub, model: FleetModel, widgetRefresh: Int, open: (Uri) -> Unit, readingSession: (Boolean) -> Unit) {
    var cost by rememberSaveable { mutableStateOf(false) }
    var day by rememberSaveable { mutableStateOf<String?>(null) }
    var scrolled by remember { mutableStateOf(false) }
    var search by rememberSaveable { mutableStateOf("") }
    var finding by rememberSaveable { mutableStateOf(false) }
    var selection by rememberSaveable { mutableStateOf<String?>(null) }
    var page by rememberSaveable { mutableIntStateOf(0) }
    var refresh by rememberSaveable { mutableIntStateOf(0) }
    var timer by remember { mutableIntStateOf(0) }
    var lastTimer by remember { mutableIntStateOf(0) }
    var filter by rememberSaveable { mutableStateOf(PullFilter.All) }
    var lastDiscovery by remember { mutableIntStateOf(-1) }
    var projectFeatures by remember { mutableStateOf(emptyList<String>()) }
    var detailed by remember { mutableStateOf<Boolean?>(null) }
    val query = if (screen == Screen.Pulls && detailed != false) search.trim() else ""
    val scroll = rememberLazyListState()
    var result by remember(page, query, filter) { mutableStateOf<WorkPage?>(null) }
    var previousPulls by remember { mutableStateOf(emptyList<Pull>()) }
    fun changeSearch(text: String, choice: PullFilter, keepRows: Boolean = true) {
        val changed = text.trim() != search.trim() || choice != filter
        search = text
        if (screen != Screen.Pulls || !changed) return
        filter = choice
        if (!keepPullSelection(selection, result, text, detailed == true)) {
            model.pullReading = null
            selection = null
        }
        if (detailed == true) {
            if (!keepRows) previousPulls = emptyList()
            else result?.let { previousPulls = it.rows.filterIsInstance<Pull>() }
            page = 0
        }
        scroll.requestScrollToItem(0)
    }
    var problem by remember { mutableStateOf<String?>(null) }
    var loading by remember { mutableStateOf(true) }

    val lifecycle by LocalLifecycleOwner.current.lifecycle.currentStateAsState()
    var opened by rememberSaveable { mutableIntStateOf(0) }
    var lastRefresh by remember(lifecycle, filter) { mutableStateOf<Int?>(null) }
    var refreshedDetail by rememberSaveable { mutableIntStateOf(0) }
    LaunchedEffect(page, query, filter, refresh, widgetRefresh, lifecycle, timer) {
        if (lifecycle != Lifecycle.State.RESUMED) return@LaunchedEffect
        if (screen == Screen.Usage && widgetRefresh != opened) {
            selection = null
            model.usageReading = null
            opened = widgetRefresh
        }
        val polling = timer != lastTimer
        lastTimer = timer
        val requestedRefresh = refresh != lastRefresh
        loading = result == null || lastRefresh != null && requestedRefresh
        if (loading) problem = null
        try {
            val path = when (screen) {
                Screen.Projects -> {
                    projectFeatures = try {
                        hub.features()
                    } catch (cancel: CancellationException) {
                        throw cancel
                    } catch (_: Exception) {
                        projectFeatures
                    }
                    screen.path
                }
                Screen.Pulls -> {
                    if (query.isNotEmpty()) kotlinx.coroutines.delay(250)
                    if (detailed == null || refresh != lastDiscovery) {
                        detailed = "pullRequestDetails" in hub.features()
                        lastDiscovery = refresh
                    }
                    pullPath(page, filter, query, detailed == true)
                }
                Screen.Usage -> screen.path + "?timeZone=" + Uri.encode(java.time.ZoneId.systemDefault().id)
                else -> screen.path
            }
            val data = WorkPage(hub.request(path), screen)
            if (screen == Screen.Usage) {
                val totals = data.rows.firstOrNull() as? Totals
                if (totals?.days?.none { it.toString() == day } != false) day = null
                if (totals?.current?.dollars == null) cost = false
                model.saveLimits(hub, data)
            }
            if (requestedRefresh || previousPulls.isEmpty() && (!polling || model.usageReading == null)) refreshedDetail++
            if (screen == Screen.Usage && selection != null && data.rows.none { it.id == selection }) model.usageReading = null
            if (screen == Screen.Pulls && data.rows.none { it.id == selection }) model.pullReading = null
            result = data
            previousPulls = emptyList()
            problem = null
            if (data.rows.none { it.id == selection }) selection = null
        } catch (error: CancellationException) {
            throw error
        } catch (error: Exception) {
            if ((error as? HubProblem)?.expired == true) {
                previousPulls = emptyList()
                result = null
                selection = null
                model.pullReading = null
                model.reload()
            }
            problem = failure(error)
        }
        lastRefresh = refresh
        loading = false
    }
    LaunchedEffect(screen, lifecycle) {
        while (screen == Screen.Usage && lifecycle == Lifecycle.State.RESUMED) {
            kotlinx.coroutines.delay(60000)
            if (!loading) timer++
        }
    }
    val data = result
    BoxWithConstraints(Modifier.fillMaxSize()) {
        val wide = maxWidth >= 720.dp
        val sidebar = columnWidth(maxWidth)
        val allRows = (data?.rows ?: previousPulls).sortedByDescending { if (it is Agent) it.amount.value(cost) else if (it is Totals) Double.MAX_VALUE else -1.0 }
        val rows = if (detailed == true) allRows else allRows.filter { it.matches(search.trim()) }
        val candidates = if (screen == Screen.Pulls || screen == Screen.Projects && wide) rows else data?.rows.orEmpty()
        val item = candidates.firstOrNull { it.id == selection }
            ?: if (wide) candidates.firstOrNull { it !is Totals } else null
        val nestedReading = when (screen) {
            Screen.Usage -> model.usageReading
            Screen.Pulls -> model.pullReading
            else -> null
        }
        val nested = nestedReading?.session
        val shown = nested ?: item
        val projectNav = if (shown is Project && "projectPages" in projectFeatures) projectNavigation(shown.id, model) else null
        val inProject = projectNav?.nested == true
        val detail = !wide && shown != null
        val paneTitle: @Composable () -> Unit = {
            if (projectNav != null) Text(projectNav.title ?: if (wide) shown?.title.orEmpty() else "Projects", maxLines = 1, overflow = TextOverflow.Ellipsis)
            else DetailHeading(shown, data?.groups?.firstOrNull { it.id == (shown as? Project)?.group }, wide && shown is Session || scrolled)
        }
        SideEffect { readingSession(detail && (shown is Session || projectNav?.reading != null || projectNav?.library?.item != null)) }
        LaunchedEffect(item?.id, wide, selection) { if (wide && item != null && (selection == null || item is Project)) selection = item.id }
        fun closeDetail() {
            if (inProject) {
                projectNav?.back()
                return
            }
            if (nested != null) {
                if (screen == Screen.Usage) model.usageReading = null else model.pullReading = null
                return
            }
            selection = null
        }
        BackHandler((!wide && selection != null) || nested != null || inProject) { closeDetail() }
        Scaffold(contentWindowInsets = WindowInsets(0, 0, 0, 0), topBar = {
            Row {
            TopAppBar(modifier = if (wide) Modifier.width(sidebar) else Modifier.fillMaxWidth(), title = { if (finding && !detail) TextField(search, { changeSearch(it, filter) }, singleLine = true, placeholder = { Text("Search") })
                    else if (detail) paneTitle() else Text(screen.title, maxLines = 1) },
                navigationIcon = {
                    if (detail) IconButton({ closeDetail() }) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, if (inProject) "Back" else "Back to " + screen.title)
                    }
                }, actions = {
                    if (!detail && screen != Screen.Usage) IconButton({ finding = !finding; if (search.isNotEmpty()) changeSearch("", filter) }) {
                        if (finding) Icon(Icons.Default.Close, "Close search") else Icon(Icons.Default.Search, "Search")
                    }
                    if (detail && projectNav?.library?.item != null) LibraryActions(projectNav.library)
                    else if (detail) IconButton({ refresh++ }, enabled = !loading) {
                        Icon(Icons.Default.Refresh, "Refresh")
                    } else HubMenu(model) { refresh++ }
                })
            if (wide && shown != null) {
                TopAppBar(navigationIcon = { if (nested != null || inProject) IconButton({ closeDetail() }) { Icon(Icons.AutoMirrored.Filled.ArrowBack, "Back") } }, title = paneTitle,
                    actions = { projectNav?.let { LibraryActions(it.library) } })
            }
            }
        }) { padding ->
            val searching = wide && loading && previousPulls.isNotEmpty()
            PullToRefreshBox(loading && !searching, { refresh++ }, Modifier.padding(padding)) {
            Column {
                problem?.let { Retry(it) { refresh++ } }
                if (data == null && detailed != true) return@Column
                Row(Modifier.fillMaxSize()) {
                    if (!detail) LazyColumn(if (wide) Modifier.width(sidebar) else Modifier.fillMaxWidth(),
                        state = if (data == null) rememberLazyListState() else scroll,
                        contentPadding = PaddingValues(start = 12.dp, end = 12.dp, top = 8.dp, bottom = 12.dp + WindowInsets.navigationBars.asPaddingValues().calculateBottomPadding())) {
                        if (screen == Screen.Pulls && detailed == true) item {
                            SingleChoiceSegmentedButtonRow(Modifier.fillMaxWidth().padding(bottom = 12.dp)) {
                                PullFilter.entries.forEachIndexed { index, choice ->
                                    SegmentedButton(filter == choice, { changeSearch(search, choice, keepRows = wide) }, icon = {},
                                        shape = SegmentedButtonDefaults.itemShape(index, PullFilter.entries.size),
                                        colors = SegmentedButtonDefaults.colors(activeContainerColor = selectionColor(),
                                            activeContentColor = MaterialTheme.colorScheme.onSurface)) { Text(choice.label) }
                                }
                            }
                        }
                        if (data == null) {
                            itemsIndexed(previousPulls) { _, pull ->
                                val active = wide && item == pull
                                PullCard(pull, active, if (wide) Modifier.semantics(mergeDescendants = true) { selected = active } else Modifier)
                            }
                            return@LazyColumn
                        }
                        val emptyPage = data.rows.isEmpty()
                        val notice = pullNotice(screen == Screen.Pulls && data.partial, emptyPage)
                        if (notice != null) item { Note(notice) }
                        if (rows.isEmpty() && (notice == null || !emptyPage)) item {
                            Note(when {
                                search.isNotBlank() && detailed == false && data.total > data.rows.size -> "No matches on this page"
                                search.isNotBlank() -> "No matches"
                                detailed == true && filter == PullFilter.Review -> "No review requests"
                                detailed == true && filter == PullFilter.Blocked -> "No blocked pull requests"
                                screen == Screen.Pulls -> "No open pull requests"
                                else -> "No " + screen.title.lowercase()
                            })
                        }
                        itemsIndexed(rows) { index, entry ->
                            val group = if (entry is Project) data.groups.firstOrNull { it.id == entry.group } else null
                            val first = entry is Project && (index == 0 || group?.id != (rows.getOrNull(index - 1) as? Project)?.group)
                            if (first && data.groups.isNotEmpty()) ProjectGroup(group)
                            val start = entry is Plan && rows.getOrNull(index - 1) !is Plan
                            if (start) SectionTitle("Weekly limits")
                            val top = if (index == 0 || start || first) 16.dp else 0.dp
                            val bottom = if (index == rows.lastIndex || entry is Project && group?.id != (rows.getOrNull(index + 1) as? Project)?.group || entry !is Plan && rows.getOrNull(index + 1) is Plan) 16.dp else 0.dp
                            if (entry is Totals) {
                                Text("Last 7 days", Modifier.padding(start = 14.dp, bottom = 6.dp), style = MaterialTheme.typography.titleSmall)
                                Surface(color = MaterialTheme.colorScheme.surfaceContainer, shape = RoundedCornerShape(top, top, bottom, bottom)) {
                                    Column(Modifier.padding(horizontal = 16.dp)) {
                                        WeeklyChart(entry, null, cost, { cost = it }, day) { day = it }
                                        if (entry.pending > 0) Note(if (entry.pending == 1) "Still counting 1 session" else "Still counting " + entry.pending + " sessions")
                                    }
                                }
                                return@itemsIndexed
                            }
                            val selected = wide && item == entry
                            val action = { if (screen == Screen.Usage) model.usageReading = null
                                if (screen == Screen.Pulls) model.pullReading = null
                                selection = entry.id }
                            val target = if (wide) Modifier.selectable(selected, onClick = action)
                                else Modifier.clickable(onClick = action)
                            if (entry is Pull) {
                                PullCard(entry, selected, target)
                                return@itemsIndexed
                            }
                            val shape = RoundedCornerShape(top, top, bottom, bottom)
                            val card = Modifier.clip(shape).background(MaterialTheme.colorScheme.surfaceContainer)
                                .padding(if (wide) 4.dp else 0.dp).clip(if (selected) RoundedCornerShape(14.dp) else shape).then(target)
                            if (entry is Agent) {
                                Surface(modifier = card,
                                    color = if (selected) selectionColor() else MaterialTheme.colorScheme.surfaceContainer) {
                                    Box(Modifier.fillMaxWidth().heightIn(min = 48.dp).padding(horizontal = 16.dp), contentAlignment = Alignment.Center) {
                                        AgentRow(entry, cost, day)
                                    }
                                }
                                return@itemsIndexed
                            }
                            ListItem(headlineContent = { Summary(entry, wide) },
                                leadingContent = when (entry) {
                                    is Plan -> { { AgentMark(entry.tool) } }
                                    is Session -> { { AgentMark(entry.tool) } }
                                    is Project -> { { ProjectBadge(entry, group) } }
                                    else -> null
                                },
                                colors = ListItemDefaults.colors(containerColor = if (selected)
                                    selectionColor() else MaterialTheme.colorScheme.surfaceContainer),
                                modifier = card)
                        }
                        if (page > 0) item { TextButton({ selection = null; model.pullReading = null; page--; scroll.requestScrollToItem(0) }) { Text("Previous page") } }
                        if ((page + 1) * 50 < data.total) item { TextButton({ selection = null; model.pullReading = null; page++; scroll.requestScrollToItem(0) }) { Text("Next page") } }
                    }
                    if (wide) VerticalDivider()
                    if (shown != null) key(shown.id) {
                        Column(Modifier.weight(1f).fillMaxHeight().padding(horizontal = if (projectNav?.library?.item == null) 16.dp else 0.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                            when (val item = shown) {
                                is Session -> ConversationReader(hub, requireNotNull(nestedReading), wide, refreshedDetail) { scrolled = it }
                                is Agent -> Column(Modifier.verticalScroll(rememberScrollState()).navigationBarsPadding()) {
                                    Surface(color = MaterialTheme.colorScheme.surfaceContainer, shape = RoundedCornerShape(18.dp)) {
                                        Column(Modifier.padding(16.dp)) {
                                            WeeklyChart(item.totals, item, cost, { cost = it }, day, !wide) { day = it }
                                            Text(if (item.amount.sessions == 1) "1 session" else item.amount.sessions.toString() + " sessions")
                                        }
                                    }
                                    AgentSessions(hub, item, refreshedDetail) { session -> model.usageReading = Reading(session) }
                                }
                                is Project -> if (projectNav == null) Problems(hub, item)
                                    else ProjectBrowser(hub, "/projects/" + item.id, projectNav, refreshedDetail, wide, open,
                                        model::reload, item, data?.groups?.firstOrNull { it.id == item.group }, "library" in projectFeatures)
                                is Pull -> PullDetail(item, open, { scrolled = it }) { model.pullReading = Reading(it) }
                                else -> Details(item)
                            }
                        }
                    }
                }
            }
            if (searching) LoadingBar(Modifier.width(sidebar))
            }
        }
    }
}

@Composable
private fun DetailHeading(entry: Entry?, group: FleetGroup?, scrolled: Boolean) {
    if (entry == null || !scrolled && (entry is Session || entry is Pull)) return
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
        if (entry is Project) ProjectGlyph(entry.icon, projectColor(group))
        Text(if (entry is Pull) entry.id else entry.title, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}

@Composable
internal fun Note(text: String) {
    Text(text, Modifier.padding(vertical = 4.dp), style = MaterialTheme.typography.bodyMedium,
        color = MaterialTheme.colorScheme.onSurfaceVariant)
}

@Composable
private fun LimitRow(title: String, window: Limit?, tool: String) {
    Column(Modifier.fillMaxWidth().padding(vertical = 6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        val now by produceState(Instant.now()) {
            while (true) {
                kotlinx.coroutines.delay(60000)
                value = Instant.now()
            }
        }
        val amount = window?.remaining
        if (amount != null && window.reset?.isAfter(now) != false) {
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Text(title, Modifier.weight(1f), style = MaterialTheme.typography.titleMedium)
                Text((if (amount > 0 && amount < 1) "<1%" else amount.toInt().toString() + "%") + " left",
                    color = if (amount <= 10) sectionColor("amber") else MaterialTheme.colorScheme.onSurface)
            }
            LinearProgressIndicator(progress = { amount.toFloat() / 100 }, color = agentColor(tool),
                trackColor = MaterialTheme.colorScheme.onSurface.copy(alpha = .12f), drawStopIndicator = {},
                modifier = Modifier.fillMaxWidth().height(7.dp))
            window.whenReset(now)?.let { Note(it) }
        } else {
            Text(title, style = MaterialTheme.typography.titleMedium)
            Note(if (window == null) "See limits" else "Waiting for a new reading")
        }
    }
}

internal fun relative(time: Instant) = DateUtils.getRelativeTimeSpanString(
    time.toEpochMilli(), System.currentTimeMillis(), DateUtils.MINUTE_IN_MILLIS).toString()

@Composable
private fun Summary(entry: Entry, wide: Boolean) {
    Column {
        when (entry) {
            is Plan -> LimitRow(entry.summary, entry.week, entry.tool)
            is Totals, is Agent -> Unit
            is Session -> {
                Text(entry.title, Modifier.padding(top = 5.dp), maxLines = 2, overflow = TextOverflow.Ellipsis)
                if (wide && entry.at != null) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text(entry.agent + " · " + entry.machine, Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis,
                            style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        val minutes = java.time.Duration.between(entry.at, Instant.now()).toMinutes().coerceAtLeast(0)
                        Text(when { minutes < 60 -> minutes.toString() + "m"; minutes < 1440 -> (minutes / 60).toString() + "h"
                            else -> (minutes / 1440).toString() + "d" }, Modifier.padding(start = 6.dp),
                            style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                } else Note(listOfNotNull(entry.agent, entry.machine, entry.at?.let(::relative)).joinToString(" · "))
            }
            is Project -> {
                Text(entry.title)
                val counts = listOfNotNull(
                    entry.repositories.takeIf { it > 0 }?.let { if (it == 1) "1 repo" else "$it repos" },
                    entry.problems.takeIf { it > 0 }?.let { if (it == 1) "1 open problem" else "$it open problems" })
                if (counts.isNotEmpty()) Note(counts.joinToString(" · "))
            }
            is Pull -> Unit
        }
    }
}

@Composable
private fun Details(entry: Entry) {
    Column(Modifier.verticalScroll(rememberScrollState()).navigationBarsPadding(), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        when (entry) {
            is Plan -> {
                entry.plan?.let { Note(it) }
                entry.windows.forEach { LimitRow(it.label, it, entry.tool) }
                entry.at?.let { Note("Updated " + relative(it)) }
            }
            else -> Unit
        }
    }
}

@Composable
internal fun ConversationReader(hub: Hub, reading: Reading, wide: Boolean, refresh: Int, onScroll: (Boolean) -> Unit) {
    val scope = rememberCoroutineScope()
    val errors = remember { SnackbarHostState() }
    var latest by remember { mutableStateOf(false) }
    var scrollAfterLoad by remember { mutableStateOf(false) }
    val session = reading.session
    val list = reading.scroll
    val scrolled by remember(list) { derivedStateOf { list.firstVisibleItemIndex > 0 } }
    SideEffect { onScroll(scrolled) }
    var conversation by reading.conversation
    val (messages, next, previous, canJump) = conversation
    val rows = remember(messages) { passages(messages) }
    var request by remember { mutableIntStateOf(0) }
    var loading by remember { mutableStateOf(true) }
    var problem by remember { mutableStateOf<String?>(null) }
    var refreshed by remember(reading) { mutableIntStateOf(refresh) }
    var earlier by remember { mutableStateOf(false) }
    LaunchedEffect(reading, request, refresh) {
        val refreshing = request == 0 || refreshed != refresh
        refreshed = refresh
        loading = true
        problem = null
        try {
            when {
                refreshing -> {
                    val from = rows.getOrNull((list.firstVisibleItemIndex - 1).coerceAtLeast(0))?.ordinal
                        ?: messages.lastOrNull()?.ordinal ?: 0
                    reading.refresh(refresh, from) { hub.messages(session, it, false) }
                }
                latest -> conversation = hub.messages(session, null, true)
                earlier -> {
                    val batch = hub.messages(session, previous, true)
                    conversation = conversation.copy(messages = batch.messages + messages, previous = batch.previous)
                }
                else -> {
                    val batch = hub.messages(session, next ?: 0, false)
                    conversation = batch.copy(messages = messages + batch.messages, previous = previous)
                }
            }
            if (!refreshing && latest) scrollAfterLoad = true
            else if (!refreshing && earlier) {
                val boundary = passages(conversation.messages).size - rows.size + 1
                list.requestScrollToItem(boundary, -list.layoutInfo.viewportSize.height / 2)
            }
        } catch (error: CancellationException) {
            throw error
        } catch (error: Exception) {
            if (latest || refreshing && messages.isNotEmpty()) scope.launch { errors.showSnackbar(failure(error)) }
            else problem = failure(error)
        } finally { loading = false; latest = false }
    }
    LaunchedEffect(scrollAfterLoad) {
        if (scrollAfterLoad) {
            list.scrollToItem(rows.size + 1)
            scrollAfterLoad = false
        }
    }
    Box(Modifier.fillMaxSize()) {
        LazyColumn(Modifier.align(Alignment.TopCenter).widthIn(max = 680.dp).fillMaxSize(), state = list, verticalArrangement = Arrangement.spacedBy(2.dp),
            contentPadding = PaddingValues(top = 12.dp, bottom = 12.dp + WindowInsets.navigationBars.asPaddingValues().calculateBottomPadding())) {
            item {
                if (!wide) Text(session.title, style = MaterialTheme.typography.titleLarge)
                Row(Modifier.padding(vertical = 8.dp), verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(9.dp)) {
                    AgentMark(session.tool)
                    Note(session.agent + " · " + session.machine)
                }
                if (previous != null) {
                    when {
                        loading -> LoadingBar()
                        problem != null && earlier -> Retry(problem.orEmpty()) { request++ }
                        else -> TextButton({ earlier = true; request++ }) { Text("Read earlier") }
                    }
                }
            }
            itemsIndexed(rows, key = { _, row -> row.ordinal }) { index, row ->
                val gap = when {
                    index == 0 -> 6.dp
                    row.message?.speaker == "user" -> 22.dp
                    row.message == null || rows[index - 1].message == null -> 0.dp
                    else -> 9.dp
                }
                Box(Modifier.padding(top = gap)) { PassageBody(row) }
            }
            item {
                when {
                    loading && previous == null -> LoadingBar()
                    problem != null && !earlier -> Retry(problem.orEmpty()) { request++ }
                    next != null -> TextButton({ earlier = false; request++ }, enabled = !loading) { Text("Read more") }
                    messages.isEmpty() -> Note("No messages")
                    else -> Spacer(Modifier.height(1.dp))
                }
            }
        }
        SnackbarHost(errors, Modifier.align(Alignment.BottomCenter).navigationBarsPadding().padding(bottom = 68.dp))
        if (loading && latest) CircularProgressIndicator(Modifier.align(Alignment.BottomEnd).padding(12.dp))
        val far by remember {
            derivedStateOf {
                val info = list.layoutInfo
                val last = info.visibleItemsInfo.lastOrNull()
                val average = info.visibleItemsInfo.sumOf { it.size } / info.visibleItemsInfo.size.coerceAtLeast(1)
                last != null && (info.totalItemsCount - 1 - last.index) * average + last.offset + last.size -
                    info.viewportEndOffset > info.viewportSize.height / 2
            }
        }
        if (!loading && messages.isNotEmpty() && (if (next == null) far else canJump) && !list.isScrollInProgress) {
            SmallFloatingActionButton(containerColor = MaterialTheme.colorScheme.secondaryContainer, modifier = Modifier.align(Alignment.BottomEnd).navigationBarsPadding().padding(bottom = 10.dp), onClick = {
                if (next == null) scope.launch { list.animateScrollToItem(rows.size + 1) }
                else { latest = true; request++ }
            }) { Icon(Icons.Default.KeyboardArrowDown, "Jump to latest") }
        }
    }
}

@Composable
private fun AgentSessions(hub: Hub, agent: Agent, refresh: Int, select: (Session) -> Unit) {
    var sessions by remember(hub, agent.id) { mutableStateOf(emptyList<Session>()) }
    var problem by remember { mutableStateOf<String?>(null) }
    var retry by remember { mutableIntStateOf(0) }
    LaunchedEffect(hub, agent.id, refresh, retry) {
        problem = null
        try {
            val filter = agent.amount.tool?.let { "?tool=" + Uri.encode(it) }.orEmpty()
            sessions = hub.request("/sessions" + filter).items("sessions", ::Session).filter { it.tool == agent.amount.tool }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            if ((error as? HubProblem)?.expired == true) sessions = emptyList()
            problem = failure(error)
        }
    }
    problem?.let { Retry(it) { retry++ } }
    if (sessions.isNotEmpty()) {
        SectionTitle("Recent sessions")
        Surface(color = MaterialTheme.colorScheme.surfaceContainer, shape = RoundedCornerShape(18.dp)) {
            Column {
                sessions.take(6).forEach { session ->
                    Column(Modifier.fillMaxWidth().clickable { select(session) }.padding(horizontal = 16.dp, vertical = 10.dp)) {
                        Text(session.title, maxLines = 2, overflow = TextOverflow.Ellipsis)
                        Note(listOfNotNull(session.machine, session.at?.let(::relative)).joinToString(" · "))
                    }
                }
            }
        }
    }
}

@Composable
private fun Problems(hub: Hub, project: Project) {
    var links by remember { mutableStateOf(emptyList<ProjectLink>()) }
    var issues by remember { mutableStateOf<List<Problem>?>(null) }
    var more by remember { mutableIntStateOf(0) }
    var problem by remember { mutableStateOf<String?>(null) }
    var request by remember { mutableIntStateOf(0) }
    var loading by remember(project, request) { mutableStateOf(true) }
    LaunchedEffect(project, request) {
        problem = null
        try {
            val page = hub.request("/projects/" + project.id)
            val items = page.items("problems", ::Problem)
            val resources = if (page.has("links")) page.items("links", ::ProjectLink) else emptyList()
            more = page.getInt("more")
            issues = items
            links = resources
        } catch (error: CancellationException) {
            throw error
        } catch (error: Exception) {
            if ((error as? HubProblem)?.expired == true) {
                issues = null
                links = emptyList()
                more = 0
            }
            problem = failure(error)
        } finally {
            loading = false
        }
    }
    LazyColumn(Modifier.widthIn(max = 680.dp).fillMaxWidth(), contentPadding = PaddingValues(bottom = 16.dp + WindowInsets.navigationBars.asPaddingValues().calculateBottomPadding())) {
        item {
            when {
                problem != null -> Retry(problem.orEmpty()) { request++ }
                issues == null && loading -> LoadingBar()
                issues == null -> Retry("Loading stopped.") { request++ }
                issues.isNullOrEmpty() -> Note("No open problems")
                else -> SectionTitle("Open problems")
            }
        }
        itemsIndexed(issues.orEmpty(), key = { _, issue -> issue.id }) { index, issue ->
            var expanded by rememberSaveable { mutableStateOf(false) }
            val top = if (index == 0) 18.dp else 0.dp
            val bottom = if (index == issues.orEmpty().lastIndex) 18.dp else 0.dp
            Surface(Modifier.fillMaxWidth(), color = MaterialTheme.colorScheme.surfaceContainer, shape = RoundedCornerShape(top, top, bottom, bottom)) {
                Column {
                    ListItem(headlineContent = { Text(issue.title) },
                        supportingContent = {
                            val reports = issue.reports.toString() + if (issue.reports == 1) " report" else " reports"
                            Text(listOfNotNull(reports, issue.reported?.let { "Last seen " + relative(it).replaceFirstChar { letter -> letter.lowercase() } }).joinToString(" · "))
                        },
                        colors = ListItemDefaults.colors(containerColor = Color.Transparent),
                        trailingContent = { Icon(if (expanded) Icons.Default.KeyboardArrowUp else Icons.Default.KeyboardArrowDown, null) },
                        modifier = Modifier.semantics { stateDescription = if (expanded) "Expanded" else "Collapsed" }.clickable { expanded = !expanded })
                    if (expanded) Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        if (issue.descriptions.isNotEmpty()) issue.descriptions.forEach { RichBlock(it) }
                        else issue.description?.let { Text(it) }
                        issue.workaround?.let { text ->
                            Text("Workaround", style = MaterialTheme.typography.titleMedium)
                            if (issue.workarounds.isNotEmpty()) issue.workarounds.forEach { RichBlock(it) } else Text(text)
                        }
                    }
                    if (bottom == 0.dp) HorizontalDivider(Modifier.padding(start = 16.dp))
                }
            }
        }
        if (more > 0) item { Note(more.toString() + " more in the dashboard") }
        if (links.isNotEmpty()) item { SectionTitle("Links") }
        itemsIndexed(links) { index, link ->
            val top = if (index == 0) 18.dp else 0.dp
            val bottom = if (index == links.lastIndex) 18.dp else 0.dp
            Surface(color = MaterialTheme.colorScheme.surfaceContainer, shape = RoundedCornerShape(top, top, bottom, bottom)) {
                Column { LinkRow(link) }
            }
        }
    }
}
