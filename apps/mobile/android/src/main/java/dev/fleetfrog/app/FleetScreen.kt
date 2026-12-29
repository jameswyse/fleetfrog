package dev.fleetfrog.app

import android.net.Uri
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
        } else if (hub == null || model.adding) {
            Connect(model, open)
        } else {
            key(hub) { Workspace(model, hub, open) }
        }
    }
}

@Composable
private fun Connect(model: FleetModel, open: (Uri) -> Unit) {
    var address by rememberSaveable { mutableStateOf("") }
    BackHandler(model.adding) { if (!model.busy) model.addHub(false) }
    Column(Modifier.safeDrawingPadding().imePadding().fillMaxWidth().wrapContentWidth()
        .widthIn(max = 520.dp).verticalScroll(rememberScrollState()).padding(24.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp)) {
        Spacer(Modifier.height(32.dp))
        Text("Connect to a hub", style = MaterialTheme.typography.headlineLarge)
        OutlinedTextField(
            value = address, onValueChange = { address = it },
            label = { Text("Hub address") }, placeholder = { Text("https://hub.example") },
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri),
            singleLine = true, modifier = Modifier.fillMaxWidth()
        )
        model.problem?.let { Text(it, color = MaterialTheme.colorScheme.error) }
        Button({ model.connect(address, open) }, Modifier.fillMaxWidth(), enabled = !model.busy) {
            Text("Sign in")
        }
        if (BuildConfig.DEBUG) {
            TextButton({ model.connect("http://10.0.2.2:57420", open) }, enabled = !model.busy) {
                Text("Connect to local demo")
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
        val machine = fleet?.machines?.firstOrNull { it.id == selection }
            ?: if (wide && selection == null) fleet?.machines?.firstOrNull() else null
        val detail = !wide && selection != null && fleet != null
        BackHandler(selection != null) { selection = null }
        val heading = when (selection) {
            "alerts" -> "Alerts"
            "requests" -> "Waiting for you"
            else -> machine?.name ?: "Fleet"
        }
        Scaffold(topBar = {
            TopAppBar(
                title = { Text(if (detail) heading else "Fleet") },
                navigationIcon = {
                    if (detail) IconButton({ selection = null }) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, "Back to Fleet")
                    }
                },
                actions = {
                    IconButton(model::reload, enabled = !model.busy) { Icon(Icons.Default.Refresh, "Refresh") }
                    IconButton({ menu = true }) { Icon(Icons.Default.AccountCircle, "Hubs") }
                    DropdownMenu(menu, { menu = false }) {
                        model.hubs.forEach { hub ->
                            DropdownMenuItem(text = { Text(hub.origin) },
                                leadingIcon = if (hub == model.hubs.first()) {
                                    { Icon(Icons.Default.Check, "Current hub") }
                                } else null, onClick = { menu = false; model.switch(hub) })
                        }
                        DropdownMenuItem(text = { Text("Add hub") }, onClick = { menu = false; model.addHub(true) })
                        DropdownMenuItem(text = { Text("Sign out") }, onClick = { menu = false; model.signOut() })
                    }
                }
            )
        }) { padding ->
            Column(Modifier.padding(padding)) {
                if (model.busy) LinearProgressIndicator(Modifier.fillMaxWidth())
                model.problem?.let {
                    Text(it, Modifier.padding(16.dp), color = MaterialTheme.colorScheme.error)
                    if (model.expired) {
                        TextButton({ model.connect(model.hubs.first().origin, open) }) { Text("Sign in again") }
                    } else TextButton(model::reload) { Text("Try again") }
                }
                if (fleet == null) return@Column
                Row(Modifier.fillMaxSize()) {
                    if (!detail) {
                        FleetList(fleet, if (wide) Modifier.width(330.dp) else Modifier.fillMaxWidth(),
                            selected = if (wide) selection ?: machine?.id else null,
                            navigate = { selection = it }, review = { model.review(it, open) })
                    }
                    if (wide) VerticalDivider()
                    if (detail || wide) key(selection) {
                        Column(Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(horizontal = if (selection == "alerts") 12.dp else 18.dp)) {
                            if (wide) Text(heading, Modifier.padding(vertical = 14.dp),
                                style = MaterialTheme.typography.headlineMedium)
                            when (selection) {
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
                                else -> if (machine != null) MachineDetails(machine)
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun FleetList(fleet: Fleet, modifier: Modifier, selected: String?, navigate: (String) -> Unit,
                      review: (Review) -> Unit) {
    fun row(id: String, action: () -> Unit): Modifier =
        if (selected == null) Modifier.clickable(onClick = action)
        else Modifier.selectable(selected == id, onClick = action)

    LazyColumn(modifier, contentPadding = PaddingValues(horizontal = 12.dp, vertical = 8.dp)) {
        if (fleet.requests.isNotEmpty() || fleet.alerts.isNotEmpty()) item {
            Card(Modifier.fillMaxWidth(), colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainer)) {
                val colors = ListItemDefaults.colors(containerColor = MaterialTheme.colorScheme.surfaceContainer)
                if (fleet.requests.isNotEmpty()) ListItem(
                    headlineContent = { Text("Waiting for you") },
                    leadingContent = { Icon(if (selected == "requests") Icons.Default.Check else Icons.Default.CheckCircle, null, tint = MaterialTheme.colorScheme.primary) },
                    trailingContent = { Text(fleet.requests.size.toString()) },
                    colors = colors,
                    modifier = row("requests") { fleet.requests.singleOrNull()?.let(review) ?: navigate("requests") })
                if (fleet.alerts.isNotEmpty()) ListItem(
                    headlineContent = { Text("Alerts") },
                    leadingContent = { Icon(if (selected == "alerts") Icons.Default.Check else Icons.Default.Warning, null, tint = MaterialTheme.colorScheme.error) },
                    trailingContent = { Text(fleet.alerts.size.toString()) },
                    colors = colors, modifier = row("alerts") { navigate("alerts") })
            }
        }
        item { SectionTitle(fleet.machines.count { it.online }.toString() + " of " + fleet.machines.size + " online") }
        items(fleet.machines, key = { it.id }) { machine ->
            val full = machine.disks.firstOrNull()?.share ?: 0.0
            val status = when {
                !machine.online -> "Offline"
                machine.outdated -> "Update available"
                full >= 0.9 -> "Disk " + percent(full)
                else -> null
            }
            ListItem(
                leadingContent = { if (selected == machine.id) Icon(Icons.Default.Check, null) else MachineIcon(machine) },
                headlineContent = { Text(machine.name) },
                trailingContent = { if (status != null) Text(status, color = MaterialTheme.colorScheme.tertiary) },
                colors = ListItemDefaults.colors(containerColor = if (selected == machine.id)
                    MaterialTheme.colorScheme.secondaryContainer else MaterialTheme.colorScheme.surface),
                modifier = row(machine.id) { navigate(machine.id) })
        }
    }
}

@Composable
fun SectionTitle(title: String) {
    Text(title, Modifier.padding(start = 14.dp, top = 22.dp, bottom = 8.dp).semantics { heading() },
        color = MaterialTheme.colorScheme.primary, style = MaterialTheme.typography.titleSmall)
}

private fun bytes(n: Double): String {
    val unit = if (n >= 1099511627776.0) "TB" else "GB"
    val count = n / if (unit == "TB") 1099511627776.0 else 1073741824.0
    return NumberFormat.getNumberInstance().apply { maximumFractionDigits = 2 }.format(count) + " " + unit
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

@Composable
private fun MachineDetails(machine: Machine) {
    var more by rememberSaveable(machine.id) { mutableStateOf(false) }
    if (!machine.online) Text("Offline", color = MaterialTheme.colorScheme.error)
    if (machine.outdated) Text("Agent update available")
    SectionTitle("Performance")
    Card(Modifier.fillMaxWidth()) {
        machine.cpu?.let { Meter("Processor", it) }
        if (machine.usedMemory != null && machine.memory != null && machine.memory > 0) {
            Meter("Memory", machine.usedMemory / machine.memory,
                bytes(machine.usedMemory) + " of " + bytes(machine.memory) + " used")
        }
        machine.gpu?.let { Meter("Graphics", it) }
        machine.temperature?.let { Text("Processor temperature " + it.roundToInt() + " °C", Modifier.padding(16.dp)) }
    }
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
    Spacer(Modifier.height(20.dp))
}
