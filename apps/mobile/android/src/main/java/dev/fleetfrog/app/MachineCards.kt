package dev.fleetfrog.app

import android.text.format.DateUtils
import androidx.compose.foundation.Image
import androidx.compose.foundation.clickable
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import java.text.NumberFormat
import java.time.Instant

@Composable
private fun ResourceCard(name: String, description: String?, state: String, active: Boolean, selected: Boolean,
                         action: Modifier, icon: @Composable () -> Unit, metrics: List<Pair<String, Double?>>) {
    Surface(Modifier.padding(horizontal = 14.dp, vertical = 5.dp).fillMaxWidth(), shape = RoundedCornerShape(18.dp),
        color = if (selected) sectionColor("green").copy(alpha = 0.15f) else MaterialTheme.colorScheme.surfaceContainer) {
        Column(action.padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                icon()
                Column(Modifier.weight(1f)) {
                    Text(name, style = MaterialTheme.typography.titleMedium)
                    description?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant) }
                }
                Text(state, style = MaterialTheme.typography.labelMedium,
                    color = if (active && !selected) sectionColor("green") else MaterialTheme.colorScheme.onSurfaceVariant)
            }
            Gauges(metrics)
        }
    }
}

@Composable
private fun Gauges(metrics: List<Pair<String, Double?>>) {
    val values = metrics.mapNotNull { (title, value) -> value?.let { title to it } }
    if (values.isNotEmpty()) Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(14.dp)) {
        values.forEach { (label, share) ->
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(5.dp)) {
                FlowRow(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                    Text(label, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    Text(percent(share), style = MaterialTheme.typography.labelMedium)
                }
                LinearProgressIndicator(progress = { share.toFloat().coerceIn(0f, 1f) },
                    modifier = Modifier.fillMaxWidth(), drawStopIndicator = {},
                    color = if (share >= 0.9) MaterialTheme.colorScheme.tertiary else sectionColor("green"),
                    trackColor = MaterialTheme.colorScheme.surfaceVariant)
            }
        }
    }
}

private val Sandbox.metrics get() = listOf("CPU" to cpu, "RAM" to ram, "Disk" to disk)

@Composable
fun MachineCard(machine: Machine, live: Sample?, stats: Boolean, selected: Boolean, modifier: Modifier) {
    val metrics = if (stats && machine.online) listOf(
        "CPU" to if (live == null) machine.cpu else live.cpu,
        "RAM" to if (live == null) machine.memoryShare else live.memory,
        "Disk" to machine.disks.firstOrNull()?.share
    ) else emptyList()
    val description = listOfNotNull(machine.processor ?: machine.os, if (machine.outdated) "Update available" else null)
    ResourceCard(machine.name, description.joinToString(" · "), if (machine.online) "Online" else "Offline",
        machine.online, selected, modifier, { MachineIcon(machine) }, metrics)
}

private fun checked(at: Instant) = "Checked " + DateUtils.getRelativeTimeSpanString(at.toEpochMilli())

@Composable
fun SandboxList(updates: FleetUpdates, scroll: androidx.compose.foundation.lazy.LazyListState, query: String, selected: String?, retry: () -> Unit, navigate: (String) -> Unit) {
    val providers = updates.sandboxes?.providers.orEmpty()
    val rows = providers.map { provider ->
        provider to provider.sandboxes.filter { it.name.contains(query, true) || provider.name.contains(query, true) }
    }
    LazyColumn(Modifier.fillMaxSize(), state = scroll, contentPadding = PaddingValues(bottom = 18.dp + WindowInsets.navigationBars.asPaddingValues().calculateBottomPadding())) {
        if (updates.sandboxError) item {
            Text("Couldn't refresh sandboxes.", Modifier.padding(16.dp))
            TextButton(retry) { Text("Try again") }
        }
        if (!updates.sandboxError && updates.sandboxes?.count == 0) item { SectionTitle("No sandboxes") }
        else if (query.isNotEmpty() && rows.all { it.second.isEmpty() }) item { SectionTitle("No matching sandboxes") }
        rows.forEach { (provider, matches) ->
            if (matches.isEmpty() && (query.isNotEmpty() || provider.failure == null && provider.readAt != null)) return@forEach
            item {
                FlowRow(Modifier.fillMaxWidth().padding(horizontal = 18.dp, vertical = 12.dp),
                    horizontalArrangement = Arrangement.SpaceBetween) {
                    Text(provider.name, Modifier.semantics { heading() }, style = MaterialTheme.typography.titleMedium)
                    provider.readAt?.let { Text(checked(it), style = MaterialTheme.typography.bodySmall) }
                }
                if (provider.failure != null || provider.readAt == null) {
                    Text(if (provider.failure != null) "Couldn't refresh " + provider.name else "Waiting for the first reading",
                        Modifier.padding(horizontal = 18.dp), color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
            items(matches, key = { it.key }) { item ->
                ResourceCard(item.name, item.region ?: item.memory?.let(::memorySize), item.state,
                    item.awake, selected == item.key, if (selected == null) Modifier.clickable { navigate(item.key) }
                    else Modifier.selectable(selected == item.key) { navigate(item.key) },
                    { Image(painterResource(R.drawable.device_sandbox), null, Modifier.size(50.dp, 44.dp)) },
                    item.metrics)
            }
        }
    }
}

@Composable
fun SandboxDetails(item: Sandbox, stale: Boolean) {
    Row(Modifier.padding(vertical = 14.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(14.dp)) {
        Image(painterResource(R.drawable.device_sandbox), null, Modifier.size(72.dp))
        Column {
            Text(item.name, Modifier.semantics { heading() }, style = MaterialTheme.typography.headlineSmall)
            Text(listOfNotNull(item.provider.name, item.region).joinToString(" · "))
        }
    }
    val since = item.awakeSince?.takeIf { item.awake }?.let(::uptime)
    Text(listOfNotNull(item.state, since).joinToString(" · "), style = MaterialTheme.typography.titleMedium)
    item.provider.readAt?.let { Text(checked(it), color = MaterialTheme.colorScheme.onSurfaceVariant) }
    if (stale || item.provider.failure != null) Text("Couldn't refresh " + item.provider.name)
    val resources = listOfNotNull(item.cores?.let { if (it == 1) "1 vCPU" else "$it vCPUs" },
        item.memory?.let { memorySize(it) + " memory" }, item.storage?.let { bytes(it) + " disk" })
    if (resources.isNotEmpty() || item.metrics.any { it.second != null }) {
        SectionTitle("Resources", 0.dp)
        Card(Modifier.fillMaxWidth()) {
            Column(Modifier.fillMaxWidth().padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                if (resources.isNotEmpty()) Text(resources.joinToString(" · "))
                Gauges(item.metrics)
            }
        }
    }
    if (item.currency != null && (item.hourly != null || item.monthly != null)) {
        val amount = NumberFormat.getCurrencyInstance().apply { currency = item.currency }
        SectionTitle("Estimated cost · " + item.currency.currencyCode, 0.dp)
        Card(Modifier.fillMaxWidth()) {
            Column(Modifier.padding(16.dp)) {
                item.monthly?.let { Text(amount.format(it) + " this month") }
                item.hourly?.let { Text(amount.format(it) + " per hour") }
            }
        }
    }
}
