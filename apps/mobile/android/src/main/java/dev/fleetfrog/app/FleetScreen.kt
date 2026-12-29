package dev.fleetfrog.app

import android.net.Uri
import androidx.compose.animation.*
import androidx.compose.animation.core.tween
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.draw.clip
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.material3.pulltorefresh.rememberPullToRefreshState
import android.text.format.DateUtils
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.clickable
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import java.text.NumberFormat
import java.time.Instant
import kotlin.math.roundToInt

val LocalLanding = staticCompositionLocalOf<Modifier> { Modifier }

@Composable
fun FleetApp(model: FleetModel, open: (Uri) -> Unit) {
    Surface(Modifier.fillMaxSize()) {
        val hub = model.hubs.firstOrNull()
        if (model.interrupted) {
            AlertDialog(onDismissRequest = model::dismissInterruption,
                title = { Text("Sign-in interrupted") },
                text = { Text("Start sign-in again from this device.") },
                confirmButton = { TextButton(model::dismissInterruption) { Text("Close") } })
        }
        if (model.removeLocally && hub != null) {
            AlertDialog(onDismissRequest = { model.resolveRemoval(false) },
                title = { Text("Couldn't sign out") },
                text = { Text("The session on " + hub.origin + " will stay active until it expires.") },
                confirmButton = { TextButton({ model.resolveRemoval(true) }) { Text("Remove from this device") } },
                dismissButton = { TextButton({ model.resolveRemoval(false) }) { Text("Cancel") } })
        }
        if (!model.ready) {
            Column(Modifier.safeDrawingPadding().padding(24.dp)) {
                if (model.busy) CircularProgressIndicator() else {
                    var confirm by remember { mutableStateOf(false) }
                    Text("Can't open saved hubs.")
                    TextButton(model::load) { Text("Try again") }
                    TextButton({ confirm = true }) { Text("Forget saved hubs") }
                    if (confirm) AlertDialog(onDismissRequest = { confirm = false },
                        title = { Text("Forget saved hubs?") },
                        text = { Text("You'll need to sign in again. Sessions on your hubs will stay active until they expire.") },
                        confirmButton = { TextButton(model::resetStorage) { Text("Forget hubs") } },
                        dismissButton = { TextButton({ confirm = false }) { Text("Cancel") } })

                }
            }
        } else {
            SharedTransitionLayout {
                if (hub == null || model.adding || isTransitionActive) WaterBackdrop()
                AnimatedContent(hub != null && !model.adding, transitionSpec = {
                    if (targetState) (fadeIn(tween(200, delayMillis = 225)) + slideInVertically(tween(240, delayMillis = 180)) { it / 48 })
                        .togetherWith(fadeOut(tween(105)))
                    else EnterTransition.None.togetherWith(ExitTransition.None)
                }, label = "Show fleet") { connected ->
                    val landing = Modifier.sharedElement(rememberSharedContentState("pond"), this@AnimatedContent,
                        boundsTransform = { _, _ -> tween(380, delayMillis = 55) })
                    CompositionLocalProvider(LocalLanding provides landing) {
                        if (!connected) Connect(model, open)
                        else if (hub != null) key(hub) { Workspace(model, hub, open) }
                    }
                }
            }
        }
    }
}

@Composable
private fun Connect(model: FleetModel, open: (Uri) -> Unit) {
    var address by rememberSaveable { mutableStateOf("") }
    val connecting = model.busy || model.hubs.isNotEmpty() && !model.adding
    BackHandler(model.adding) { if (!connecting) model.addHub(false) }
    WaterBackdrop()
    Column(Modifier.fillMaxSize().safeDrawingPadding().imePadding().verticalScroll(rememberScrollState()),
        horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center) {
        Pond(Modifier.widthIn(max = 520.dp).fillMaxWidth().padding(horizontal = 4.dp))
        Image(painterResource(if (isSystemInDarkTheme()) R.drawable.wordmark_night else R.drawable.wordmark_day),
            "FleetFrog", Modifier.width(208.dp).padding(top = 8.dp, bottom = 38.dp))
        Column(Modifier.widthIn(max = 460.dp).fillMaxWidth().padding(horizontal = 22.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp), horizontalAlignment = Alignment.CenterHorizontally) {
        OutlinedTextField(
            value = address, onValueChange = { address = it },
            label = { Text("Hub address") }, placeholder = { Text("hub.example.com") },
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri),
            singleLine = true, modifier = Modifier.fillMaxWidth(),
            shape = RoundedCornerShape(16.dp),
            colors = OutlinedTextFieldDefaults.colors(unfocusedContainerColor = MaterialTheme.colorScheme.surface.copy(alpha = 0.74f))
        )
        model.problem?.let { Text(it, color = MaterialTheme.colorScheme.error) }
        Button({ model.connect(address, open) }, Modifier.fillMaxWidth().heightIn(min = 54.dp),
            enabled = !connecting && address.isNotBlank(), colors = ButtonDefaults.buttonColors(
                disabledContentColor = MaterialTheme.colorScheme.onSurfaceVariant)) {
            if (connecting) CircularProgressIndicator(Modifier.size(22.dp), strokeWidth = 2.dp)
            else Text("Connect", style = MaterialTheme.typography.titleMedium)
        }
        if (BuildConfig.DEBUG) {
            TextButton({ address = "http://10.0.2.2:57420"; model.connect(address, open) }, enabled = !connecting) {
                Text("Connect to local demo")
            }
        }
        }
        if (model.adding) TextButton({ model.addHub(false) }, enabled = !model.busy) { Text("Cancel") }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun FleetBrowser(model: FleetModel, open: (Uri) -> Unit) {
    var selection by rememberSaveable { mutableStateOf<String?>(null) }
    var menu by remember { mutableStateOf(false) }
    val scroll = rememberLazyListState()
    val collapsed = rememberSaveable { mutableStateListOf<String>() }
    val compact by remember { derivedStateOf { scroll.firstVisibleItemIndex > 0 } }
    var query by rememberSaveable { mutableStateOf("") }
    var searching by rememberSaveable { mutableStateOf(false) }
    val fleet = model.fleet
    LaunchedEffect(fleet) {
        if (fleet != null && when (selection) {
                null -> false
                "alerts" -> fleet.alerts.isEmpty()
                "requests" -> fleet.requests.isEmpty()
                else -> fleet.machines.none { it.id == selection }
            }) selection = null
    }
    BoxWithConstraints(Modifier.fillMaxSize()) {
        val wide = maxWidth >= 720.dp
        val sidebar = columnWidth(maxWidth)
        val short = maxHeight < 490.dp
        BackHandler(selection != null) { selection = null }
        SharedTransitionLayout {
        AnimatedContent(if (wide) null else selection, transitionSpec = {
            (fadeIn(tween(230, delayMillis = 55)) + slideInVertically(tween(300)) { it / 36 })
                .togetherWith(fadeOut(tween(140)))
        }, label = "Fleet navigation") { screen ->
        val destination = if (wide) selection else screen
        val machine = fleet?.machines?.firstOrNull { it.id == destination }
            ?: if (wide && selection == null) fleet?.machines?.firstOrNull() else null
        val detail = !wide && screen != null && fleet != null
        val picture: @Composable (String) -> Modifier = { id ->
            if (wide) Modifier else Modifier.sharedElement(rememberSharedContentState(id), this@AnimatedContent)
        }
        val heading = when (destination) {
            "alerts" -> "Alerts"
            "requests" -> "Waiting for you"
            else -> machine?.name ?: "Fleet"
        }
        val backdrop = if (detail) MaterialTheme.colorScheme.surface else water()
        if (wide) Box(Modifier.width(sidebar).fillMaxHeight().background(Brush.verticalGradient(
            0f to water(), 0.42f to MaterialTheme.colorScheme.surface)))
        Scaffold(modifier = if (wide) Modifier else Modifier.background(Brush.verticalGradient(
            0f to backdrop, 0.42f to MaterialTheme.colorScheme.surface)), containerColor = Color.Transparent, contentWindowInsets = WindowInsets(0, 0, 0, 0), topBar = {
            Row {
            TopAppBar(modifier = if (wide) Modifier.width(sidebar) else Modifier.fillMaxWidth(),
                colors = TopAppBarDefaults.topAppBarColors(containerColor = if (compact) backdrop else Color.Transparent),
                title = {
                    if (detail) Text(heading)
                    else if (searching) TextField(query, { query = it }, singleLine = true, placeholder = { Text("Find a machine") })
                    else if (compact && fleet != null) Row(verticalAlignment = Alignment.CenterVertically) {
                        Image(painterResource(face(fleet, model.problem != null)), null, Modifier.width(34.dp))
                        Text(fleet.online, Modifier.padding(start = 10.dp), style = MaterialTheme.typography.titleMedium)
                    } else Text("Fleet", style = MaterialTheme.typography.headlineMedium)
                },
                navigationIcon = {
                    if (detail) IconButton({ selection = null }) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, "Back to Fleet")
                    }
                },
                actions = {
                    if (!detail) IconButton({ searching = !searching; query = "" }) {
                        if (searching) Icon(Icons.Default.Close, "Close search") else Icon(Icons.Default.Search, "Search")
                    }
                    if (detail && machine != null) ShareButton(machine.hostname, "Share hostname")
                    else IconButton({ menu = true }) { Icon(Icons.Default.AccountCircle, "Hubs") }
                    DropdownMenu(menu, { menu = false }) {
                        model.hubs.forEach { hub ->
                            DropdownMenuItem(text = { Text(hub.origin) },
                                leadingIcon = if (hub == model.hubs.first()) {
                                    { Icon(Icons.Default.Check, "Current hub") }
                                } else null, onClick = { menu = false; model.switch(hub) })
                        }
                        DropdownMenuItem(text = { Text("Refresh") }, onClick = { menu = false; model.reload() })
                        DropdownMenuItem(text = { Text("Add hub") }, onClick = { menu = false; model.addHub(true) })
                        DropdownMenuItem(text = { Text("Sign out") }, onClick = { menu = false; model.signOut() })
                    }
                }
            )
            if (wide) TopAppBar(title = { Text(heading, maxLines = 1, overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis) },
                actions = { if (machine != null && destination != "alerts" && destination != "requests") ShareButton(machine.hostname, "Share hostname") })
            }
        }) { padding ->
            Column(Modifier.padding(padding)) {
                if (model.busy && fleet == null) LinearProgressIndicator(Modifier.fillMaxWidth())
                model.problem?.let {
                    Text(it, Modifier.padding(16.dp), color = MaterialTheme.colorScheme.error)
                    if (fleet != null) Text("Last updated " + java.text.DateFormat.getTimeInstance(java.text.DateFormat.SHORT).format(java.util.Date(fleet.loaded)),
                        Modifier.padding(horizontal = 16.dp), style = MaterialTheme.typography.bodySmall)
                    if (model.expired) {
                        TextButton({ model.connect(model.hubs.first().origin, open) }) { Text("Sign in again") }
                    } else TextButton(model::reload) { Text("Try again") }
                }
                if (fleet == null) return@Column
                Row(Modifier.fillMaxSize()) {
                    if (!detail) {
                        val pullState = rememberPullToRefreshState()
                        PullToRefreshBox(model.busy, model::reload, state = pullState, indicator = {},
                            modifier = if (wide) Modifier.width(sidebar) else Modifier.fillMaxWidth()) {
                        FleetList(fleet, Modifier.fillMaxWidth(), short, scroll, query, collapsed, model.problem != null, picture, pullState.distanceFraction, model.busy,
                            selected = if (wide) selection ?: machine?.id else null,
                            navigate = { selection = it }, review = { model.review(it, open) })
                        }
                    }
                    if (wide) VerticalDivider()
                    if (detail || wide) key(destination) {
                        Column(Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(horizontal = if (selection == "alerts") 12.dp else 18.dp)) {
                            when (destination) {
                                "requests" -> fleet.requests.forEach { review ->
                                    ListItem(headlineContent = { Text(review.title) },
                                        supportingContent = { Text(review.detail) },
                                        modifier = Modifier.clickable { model.review(review, open) })
                                }
                                "alerts" -> Card(Modifier.fillMaxWidth().padding(top = 8.dp),
                                    colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainer)) {
                                    fleet.alerts.forEach { alert ->
                                        ListItem(headlineContent = { Text(alert.title) },
                                            supportingContent = { Text(alert.detail) },
                                            colors = ListItemDefaults.colors(containerColor = MaterialTheme.colorScheme.surfaceContainer),
                                            modifier = if (alert.machineId == null) Modifier else
                                                Modifier.clickable { selection = alert.machineId })
                                    }
                                }
                                else -> if (machine != null) MachineDetails(machine, model.hubs.first(), picture(machine.id))
                            }
                        }
                    }
                }
            }
        }
    }
        }
    }
}

@Composable
private fun FleetList(fleet: Fleet, modifier: Modifier, short: Boolean, scroll: LazyListState, query: String, collapsed: MutableList<String>,
                      unavailable: Boolean, picture: @Composable (String) -> Modifier, pull: Float, refreshing: Boolean, selected: String?, navigate: (String) -> Unit,
                      review: (Review) -> Unit) {
    fun row(id: String, action: () -> Unit): Modifier =
        if (selected == null) Modifier.clickable(onClick = action)
        else Modifier.selectable(selected == id, onClick = action)

    val visible = fleet.machines.filter { it.name.contains(query, true) || it.hostname.contains(query, true) }
    val groups = fleet.groups.associateBy { it.id }
    LazyColumn(modifier, state = scroll, contentPadding = PaddingValues(bottom = 16.dp + WindowInsets.navigationBars.asPaddingValues().calculateBottomPadding())) {
        if (query.isEmpty()) {
            if (!short) item { FleetOverview(fleet, unavailable, pull.coerceIn(0f, 1f), refreshing) }
            if (fleet.requests.isNotEmpty()) item {
                Surface(row("requests") { fleet.requests.singleOrNull()?.let(review) ?: navigate("requests") }
                    .padding(horizontal = 14.dp, vertical = 4.dp).fillMaxWidth(),
                    shape = RoundedCornerShape(20.dp), color = if (isSystemInDarkTheme()) Color(0xFF193553) else Color(0xFFD9EAFF),
                    contentColor = MaterialTheme.colorScheme.primary) {
                    Row(Modifier.padding(16.dp), verticalAlignment = Alignment.CenterVertically) {
                        Icon(Icons.Default.CheckCircle, null)
                        Text(fleet.requests.size.toString() + " waiting for you", Modifier.weight(1f).padding(start = 12.dp),
                            style = MaterialTheme.typography.titleMedium)
                        Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, null)
                    }
                }
            }
            if (fleet.alerts.isNotEmpty()) item {
                Surface(row("alerts") { navigate("alerts") }.padding(horizontal = 14.dp, vertical = 4.dp).fillMaxWidth(),
                    shape = RoundedCornerShape(20.dp), color = if (isSystemInDarkTheme()) Color(0xFF33280F) else Color(0xFFFDF1DC),
                    contentColor = MaterialTheme.colorScheme.tertiary) {
                    Row(Modifier.padding(16.dp), verticalAlignment = Alignment.CenterVertically) {
                        Icon(Icons.Default.Warning, null)
                        Text(fleet.alerts.singleOrNull()?.title ?: (fleet.alerts.size.toString() + " alerts"),
                            Modifier.weight(1f).padding(start = 12.dp), style = MaterialTheme.typography.titleMedium)
                        Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, null)
                    }
                }
            }
        }
        if (visible.isEmpty()) item { SectionTitle(if (query.isEmpty()) "No machines" else "No matching machines") }
        (fleet.groups.map { it.id } + listOf(null)).forEach { id ->
            val group = id?.let(groups::get)
            val rows = visible.filter { if (id == null) it.groupId !in groups else it.groupId == id }
            if (rows.isEmpty()) return@forEach
            val closed = id != null && id in collapsed && query.isEmpty()
            if (group != null) item {
                TextButton({ if (!collapsed.remove(group.id)) collapsed.add(group.id) },
                    Modifier.fillMaxWidth().padding(horizontal = 8.dp).semantics {
                        heading()
                        stateDescription = if (closed) "Collapsed" else "Expanded"
                    }, enabled = query.isEmpty()) {
                    Text(group.name, Modifier.weight(1f), color = sectionColor(group.color),
                        style = MaterialTheme.typography.titleMedium)
                    Icon(if (closed) Icons.AutoMirrored.Filled.KeyboardArrowRight else Icons.Default.KeyboardArrowDown,
                        null, tint = sectionColor(group.color))
                }
            } else if (groups.isNotEmpty()) item { SectionTitle("Other") }
            if (!closed) itemsIndexed(rows, key = { _, machine -> machine.id }) { index, machine ->
                val top = if (index == 0) 24.dp else 5.dp
                val bottom = if (index == rows.lastIndex) 24.dp else 5.dp
                Row(Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 1.dp)
                    .clip(if (selected == machine.id) RoundedCornerShape(16.dp) else RoundedCornerShape(top, top, bottom, bottom))
                    .background(if (selected == machine.id) MaterialTheme.colorScheme.secondaryContainer else MaterialTheme.colorScheme.surfaceContainer)
                    .then(row(machine.id) { navigate(machine.id) }).padding(14.dp),
                    verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(14.dp)) {
                    MachineIcon(machine, picture(machine.id).size(52.dp, 44.dp))
                    Column {
                        Text(machine.name, style = MaterialTheme.typography.titleMedium)
                        MachineSummary(machine)
                    }
                }
            }
        }
    }
}

@Composable
private fun MachineSummary(machine: Machine) {
    val label = MaterialTheme.typography.bodySmall.copy(fontFeatureSettings = "tnum")
    val quiet = MaterialTheme.colorScheme.onSurfaceVariant
    val warning = MaterialTheme.colorScheme.tertiary
    FlowRow(horizontalArrangement = Arrangement.spacedBy(11.dp)) {
        if (!machine.online) Text("Offline", style = label, color = warning)
        else {
            if (machine.outdated) Text("Update available", style = label, color = warning)
            machine.cpu?.let { Text("CPU " + percent(it), Modifier.widthIn(min = 63.dp), style = label, color = quiet) }
            if (machine.memory != null && machine.memory > 0 && machine.usedMemory != null)
                Text("RAM " + percent(machine.usedMemory / machine.memory), Modifier.widthIn(min = 63.dp), style = label, color = quiet)
            machine.disks.firstOrNull()?.let {
                Text("Disk " + percent(it.share), style = label, color = if (it.share >= 0.9) warning else quiet)
            }
        }
    }
}

@Composable
fun SectionTitle(title: String) {
    Text(title, Modifier.padding(start = 14.dp, top = 22.dp, bottom = 8.dp).semantics { heading() },
        color = MaterialTheme.colorScheme.onSurface, style = MaterialTheme.typography.titleMedium)
}

private fun bytes(n: Double): String {
    val (unit, count) = when {
        n < 1e9 -> "MB" to n / 1e6
        n < 1e12 -> "GB" to n / 1e9
        else -> "TB" to n / 1e12
    }
    return NumberFormat.getNumberInstance().apply { maximumFractionDigits = if (unit == "TB") 1 else 0 }.format(count) + " " + unit
}

private fun percent(value: Double) = NumberFormat.getPercentInstance().format(value)

@Composable
private fun Meter(title: String, value: Double, note: String? = null) {
    Column(Modifier.fillMaxWidth().padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Row {
            Text(title, Modifier.weight(1f))
            Text(percent(value))
        }
        LinearProgressIndicator(progress = { value.toFloat().coerceIn(0f, 1f) },
            modifier = Modifier.fillMaxWidth(),
            color = if (value >= 0.9) MaterialTheme.colorScheme.tertiary else MaterialTheme.colorScheme.primary,
            trackColor = MaterialTheme.colorScheme.surfaceVariant)
        if (note != null) Text(note, fontSize = 14.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

private fun uptime(boot: Instant): String {
    val minutes = java.time.Duration.between(boot, Instant.now()).toMinutes().coerceAtLeast(0)
    val (value, unit) = when {
        minutes >= 1440 -> minutes / 1440 to "day"
        minutes >= 60 -> minutes / 60 to "hour"
        else -> minutes to "minute"
    }
    return "$value $unit" + if (value == 1L) "" else "s"
}

@Composable
private fun MachineDetails(machine: Machine, hub: Hub, picture: Modifier) {
    var more by rememberSaveable(machine.id) { mutableStateOf(false) }
    MachineIcon(machine, picture.fillMaxWidth().height(128.dp))
    Text(listOfNotNull(machine.processor, machine.os).joinToString(" · "), Modifier.fillMaxWidth().wrapContentWidth(),
        style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
    if (machine.online) FlowRow(Modifier.fillMaxWidth().padding(top = 6.dp),
        horizontalArrangement = Arrangement.spacedBy(12.dp, Alignment.CenterHorizontally)) {
        Text(machine.bootedAt?.let { "Online · Up " + uptime(it) } ?: "Online",
            style = MaterialTheme.typography.bodySmall, color = sectionColor("green"))
        machine.runningAgents?.takeIf { it > 0 }?.let { Text(if (it == 1) "1 agent running" else "$it agents running", style = MaterialTheme.typography.bodySmall) }
    }
    (machine.repositories.size.takeIf { it > 0 } ?: machine.repoProblems)?.takeIf { it > 0 }?.let { count ->
        var expanded by rememberSaveable(machine.id) { mutableStateOf(false) }
        val canOpen = machine.repositories.isNotEmpty()
        Surface(Modifier.padding(top = 16.dp, bottom = 4.dp).fillMaxWidth(),
            shape = RoundedCornerShape(20.dp), color = if (isSystemInDarkTheme()) Color(0xFF33280F) else Color(0xFFFDF1DC),
            contentColor = MaterialTheme.colorScheme.tertiary) {
            Column {
                Row(Modifier.fillMaxWidth().clickable(enabled = canOpen) { expanded = !expanded }
                    .semantics { if (canOpen) stateDescription = if (expanded) "Expanded" else "Collapsed" }
                    .padding(16.dp), verticalAlignment = Alignment.CenterVertically) {
                    Icon(Icons.Default.Warning, null)
                    Text(if (count == 1) "1 repo needs attention" else "$count repos need attention",
                        Modifier.weight(1f).padding(start = 12.dp), style = MaterialTheme.typography.titleMedium)
                    if (canOpen) Icon(if (expanded) Icons.Default.KeyboardArrowDown else Icons.AutoMirrored.Filled.KeyboardArrowRight, null)
                }
                if (expanded) machine.repositories.forEach { (name, reason) ->
                    Column(Modifier.padding(start = 52.dp, end = 16.dp, bottom = 16.dp)) {
                        Text(name, style = MaterialTheme.typography.titleMedium, color = MaterialTheme.colorScheme.onSurface)
                        Text(reason, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                }
            }
        }
    }
    if (!machine.online) Text("Offline", color = MaterialTheme.colorScheme.error)
    if (machine.outdated) Text("Agent update available")
    Performance(hub, machine)
    machine.sampledAt?.let { time ->
        val updated = runCatching { Instant.parse(time).toEpochMilli() }.getOrNull()
        if (updated != null && System.currentTimeMillis() - updated >= 180000) Text("Updated " + DateUtils.getRelativeTimeSpanString(updated),
            Modifier.padding(12.dp), style = MaterialTheme.typography.bodySmall)
    }
    if (machine.disks.isNotEmpty()) {
        SectionTitle("Storage")
        Card(Modifier.fillMaxWidth()) {
            machine.disks.forEach { Meter(it.name, it.share, bytes(it.free) + " free of " + bytes(it.total)) }
        }
    }
    TextButton({ more = !more }) { Text(if (more) "Less" else "More") }
    if (more) {
        Text(machine.hostname)
        Text(machine.os)
        machine.processor?.let { Text(it) }
        Text("Agent " + machine.agent)
    }
    Spacer(Modifier.height(20.dp).navigationBarsPadding())
}
