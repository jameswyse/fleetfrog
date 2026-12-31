package dev.fleetfrog.app

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.ui.Alignment
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.semantics.*
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.currentStateAsState
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import java.text.NumberFormat
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.UUID
import kotlin.math.abs
import kotlin.math.roundToInt

@Composable
fun LiveControl(updates: FleetUpdates) {
    TextButton(updates::pause, enabled = !updates.disconnected || updates.paused) {
        Text(when {
            updates.paused -> "Resume"
            updates.disconnected -> "Reconnecting…"
            else -> "Pause live"
        }, color = sectionColor("green"))
    }
}

@Composable
fun Performance(hub: Hub, machine: Machine, updates: FleetUpdates) {
    val offersLive = machine.online && updates.live
    val ranges = listOfNotNull(if (offersLive) "Live" else null, "1 h", "24 h", "7 d")
    var chosen by rememberSaveable(machine.id) { mutableStateOf<String?>(null) }
    val range = chosen?.takeIf { it in ranges } ?: if (offersLive) "Live" else "24 h"
    val live = range == "Live"
    if (live) DisposableEffect(updates) {
        updates.visibleCharts++
        onDispose { updates.visibleCharts-- }
    }
    val lifecycle by LocalLifecycleOwner.current.lifecycle.currentStateAsState()
    var until by remember(machine.id, range) { mutableLongStateOf(System.currentTimeMillis()) }
    var failed by remember(machine.id, range) { mutableStateOf(false) }
    var waiting by remember(machine.id, range) { mutableStateOf(true) }
    var history by remember(machine.id, range) { mutableStateOf(emptyList<Sample>()) }
    var selected by remember(machine.id, range) { mutableStateOf<Int?>(null) }
    val haptic = LocalHapticFeedback.current
    var held by remember(machine.id, range) { mutableStateOf<Pair<LiveReadings, Sample>?>(null) }
    val readings = held?.first ?: updates.readings
    val last = readings.current[machine.id]?.takeUnless { !offersLive || updates.disconnected }
    val sampledAt = instant(machine.sampledAt)?.toEpochMilli()
    val snapshot = Sample(sampledAt ?: 0L, machine.cpu, machine.memoryShare, machine.gpu, machine.temperature, null, null)
    val latest = held?.second ?: latestReading(snapshot, last)
    val select: (Int?) -> Unit = { index ->
        held = if (index == null) null else held ?: (readings to latest)
        if (index != null && index >= 0 && index != selected) haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
        selected = index
    }
    var retry by remember { mutableIntStateOf(0) }
    val network = updates.live
    LaunchedEffect(machine, range, lifecycle, retry, network) {
        if (live || lifecycle != Lifecycle.State.RESUMED) return@LaunchedEffect
        while (true) {
            try {
                if (selected != null) { delay(1000); continue }
                val period = when (range) { "1 h" -> "hour"; "24 h" -> "day"; else -> "week" }
                val report = hub.request(historyPath(machine.id, period, network))
                if (selected != null) continue
                history = report.items("readings") { Sample(it) }
                until = Instant.parse(report.getString("until")).toEpochMilli()
                failed = false
            } catch (error: CancellationException) { throw error }
            catch (_: Exception) { failed = true }
            waiting = false
            delay(60000)
        }
    }
    val samples = if (live) readings.history[machine.id].orEmpty() else history
    val end = if (live && readings.at > 0) readings.at else until
    val span = when (range) { "Live" -> 60000L; "1 h" -> 3600000L; "24 h" -> 86400000L; else -> 604800000L }
    val gap = when (range) { "Live" -> 20000L; "1 h" -> 150000L; "24 h" -> 1500000L; else -> 9000000L }
    val fallback = if (live) last == null else samples.isEmpty()
    val metrics = listOf(
        Metric("CPU", Sample::cpu), Metric("Memory", Sample::memory),
        Metric("GPU", Sample::gpu), Metric("Temperature", Sample::temperature),
        Metric("Received", Sample::received), Metric("Sent", Sample::sent)
    ).filter { metric -> samples.any { metric.value(it) != null } || (fallback || !live) && metric.value(latest) != null }
    var metricName by rememberSaveable { mutableStateOf("CPU") }
    val current = metrics.firstOrNull { it.name == metricName } ?: metrics.firstOrNull()
    if (!machine.online) {
        val age = sampledAt?.takeIf { selected == null }?.let {
            if (System.currentTimeMillis() - it < 60000) "Just now" else relative(Instant.ofEpochMilli(it))
        }
        Text(listOfNotNull("Offline", age).joinToString(" · "), color = MaterialTheme.colorScheme.error)
    }
    if (machine.outdated) Text("Agent update available")
    SingleChoiceSegmentedButtonRow(Modifier.fillMaxWidth().padding(vertical = 12.dp)) {
        ranges.forEachIndexed { index, period ->
            SegmentedButton(range == period, { chosen = period }, icon = {},
                colors = SegmentedButtonDefaults.colors(activeContainerColor = selectionColor(),
                    activeContentColor = MaterialTheme.colorScheme.onSurface),
                shape = SegmentedButtonDefaults.itemShape(index, ranges.size)) { Text(period) }
        }
    }
    Card(Modifier.fillMaxWidth(), shape = RoundedCornerShape(18.dp),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainer)) {
        if (failed) {
            Text(if (history.isEmpty()) "Couldn't load history" else "Showing earlier readings", Modifier.padding(horizontal = 16.dp), style = MaterialTheme.typography.bodySmall)
            TextButton({ retry++ }) { Text("Try again") }
        }
        if (!live && waiting) LoadingBar(Modifier.fillMaxWidth())
        if (current == null) {
            if (!failed && (live || !waiting)) Text(if (live) "No recent readings" else "No readings in this period", Modifier.padding(16.dp))
            if (live) LiveControl(updates)
            return@Card
        }
        val point = latest.takeIf { !live && it.time > 0 && current.value(it) != null }
        val points = historyPoints(samples, point, end, span)
        val values = points.mapNotNull(current.value)
        val active = selected?.let(points::getOrNull)
        fun value(metric: Metric) = when {
            selected != null -> active?.let(metric.value)
            fallback -> metric.value(latest)
            live -> last?.let(metric.value)
            else -> samples.mapNotNull(metric.value).takeIf { it.isNotEmpty() }?.average()
        }
        val green = sectionColor("green")
        Row(Modifier.fillMaxWidth().padding(16.dp), verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text(if (selected != null) current.name else if (fallback) "Last " + current.noun else if (live) current.name else "Average " + current.noun, style = MaterialTheme.typography.labelLarge)
                Text(current.format(value(current)), style = MaterialTheme.typography.headlineMedium)
            }
            if (live) LiveControl(updates)
            else if (!fallback) Column(horizontalAlignment = Alignment.End) {
                current.value(latest)?.let {
                    Text("Last " + current.format(it), style = MaterialTheme.typography.bodyMedium)
                }
                values.maxOrNull()?.let { Text("Peak " + current.format(it), style = MaterialTheme.typography.bodyMedium) }
            }
        }
        if (values.isNotEmpty()) ReadingChart(current, points, gap, selected, select, end - span, span, green, readingDot(points, point))
        FlowRow(Modifier.fillMaxWidth().padding(12.dp), maxItemsInEachRow = 2,
            horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            metrics.forEach { metric ->
                val number = value(metric)
                val on = metric == current
                Surface(Modifier.weight(1f).widthIn(min = 124.dp), shape = RoundedCornerShape(12.dp),
                    color = if (on) green.copy(alpha = 0.13f) else MaterialTheme.colorScheme.surface,
                    contentColor = MaterialTheme.colorScheme.onSurface) {
                    Column(Modifier.selectable(on, role = Role.RadioButton) {
                        select(null)
                        metricName = metric.name
                    }.padding(12.dp)) {
                        Text(metric.name, style = MaterialTheme.typography.labelMedium)
                        Text(metric.format(number), style = MaterialTheme.typography.titleMedium)
                    }
                }
            }
        }
    }
}

internal fun latestReading(snapshot: Sample, streamed: Sample?): Sample =
    streamed?.takeIf { it.time >= snapshot.time } ?: snapshot

internal fun readingDot(samples: List<Sample>, latest: Sample?): Int {
    if (latest == null || samples.last().time - latest.time > 10000) return samples.lastIndex
    return samples.indexOfLast { it.time <= latest.time }.takeIf { it >= 0 } ?: samples.lastIndex
}

internal fun readingIndex(samples: List<Sample>, at: Long, gap: Long, radius: Long, dot: Int): Int {
    if (abs(samples[dot].time - at) <= radius) return dot
    val nearest = samples.indices.minBy { abs(samples[it].time - at) }
    return if (abs(samples[nearest].time - at) <= gap / 2) nearest else -1
}

internal fun historyPoints(history: List<Sample>, latest: Sample?, until: Long, span: Long): List<Sample> {
    if (latest == null || latest.time < until - span) return history
    val point = latest.copy(time = minOf(latest.time, until))
    val points = history + point
    return if (history.isEmpty() || point.time >= history.last().time) points else points.sortedBy { it.time }
}

internal fun historyPath(machine: String, period: String, network: Boolean) =
    "/machines/" + UUID.fromString(machine) + "/" + period + if (network) "?network=1" else ""

internal fun clockPattern(twentyFourHour: Boolean, seconds: Boolean) = when {
    twentyFourHour -> if (seconds) "HH:mm:ss" else "HH:mm"
    else -> if (seconds) "h:mm:ss a" else "h:mm a"
}

private class Metric(val name: String, val value: (Sample) -> Double?) {
    val noun = if (name == "CPU" || name == "GPU") name else name.lowercase()
    val rate = name == "Received" || name == "Sent"

    fun format(number: Double?) = when {
        number == null -> "–"
        name == "Temperature" -> number.roundToInt().toString() + " °C"
        rate && number < 1000 -> number.roundToInt().toString() + " B/s"
        rate && number < 1000000 -> (number / 1000).roundToInt().toString() + " kB/s"
        rate -> bytes(number) + "/s"
        else -> percent(number)
    }
}

@Composable
private fun ReadingChart(metric: Metric, samples: List<Sample>, gap: Long, selected: Int?, select: (Int?) -> Unit, start: Long, span: Long, color: Color, dot: Int) {
    val display = metric.format(samples.getOrNull(selected ?: dot)?.let(metric.value))
    val context = LocalContext.current
    val time = clockPattern(android.text.format.DateFormat.is24HourFormat(context), span == 60000L)
    val date = DateTimeFormatter.ofPattern(if (gap > 1000000L) "EEE $time" else time).withZone(ZoneId.systemDefault())
    fun label(index: Int) = if (index !in samples.indices) "–" else date.format(Instant.ofEpochMilli(samples[index].time))
    val available = samples.size > 1 && samples.any { metric.value(it) != null }
    Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 10.dp).semantics(mergeDescendants = true) {
        if (available) {
            stateDescription = display + " at " + label(selected ?: dot)
            customActions = listOf(
                CustomAccessibilityAction("Previous reading") { select(((selected ?: dot) - 1).coerceAtLeast(0)); true },
                CustomAccessibilityAction("Next reading") { select(((selected ?: dot) + 1).coerceAtMost(samples.lastIndex)); true },
                CustomAccessibilityAction("Latest") { select(null); true }
            )
        }
    }) {
        if (selected != null) Text(label(selected), color = MaterialTheme.colorScheme.onSurfaceVariant)
        val upper = when {
            metric.rate -> maxOf(1.0, samples.maxOf { metric.value(it) ?: 0.0 })
            metric.name == "Temperature" -> maxOf(100.0, samples.maxOf { metric.value(it) ?: 0.0 })
            else -> 1.0
        }
        val grid = MaterialTheme.colorScheme.outlineVariant
        val currentSelect by rememberUpdatedState(select)
        Canvas(Modifier.fillMaxWidth().height(128.dp).padding(vertical = 6.dp)
            .pointerInput(samples, start, dot) {
                fun pick(x: Float) {
                    val at = start + span * (x / size.width).coerceIn(0f, 1f).toDouble()
                    val radius = (span * 3.dp.toPx() / size.width).toLong()
                    currentSelect(readingIndex(samples, at.toLong(), gap, radius, dot))
                }
                detectHorizontalDragGestures(onDragStart = { pick(it.x) }, onDragEnd = { currentSelect(null) },
                    onDragCancel = { currentSelect(null) }) { change, _ -> pick(change.position.x) }
            }) {
            for (index in 0..3) {
                val x = size.width * index / 3
                drawLine(grid, Offset(x, 0f), Offset(x, size.height))
            }
            var previous: Offset? = null
            var previousTime = 0L
            val fill = Brush.verticalGradient(listOf(color.copy(alpha = 0.24f), Color.Transparent))
            samples.forEachIndexed { index, sample ->
                val y = metric.value(sample)
                if (y != null) {
                    val point = Offset(size.width * (sample.time - start).coerceIn(0, span) / span,
                        size.height * (1 - (y / upper).coerceIn(0.0, 1.0)).toFloat())
                    val last = previous
                    if (last != null && sample.time - previousTime <= gap) {
                        drawPath(Path().apply {
                            moveTo(last.x, size.height)
                            lineTo(last.x, last.y)
                            lineTo(point.x, point.y)
                            lineTo(point.x, size.height)
                            close()
                        }, fill)
                        drawLine(color, last, point, 2.dp.toPx())
                    }
                    if (index == dot) drawCircle(color, 3.dp.toPx(), point)
                    if (index == selected) {
                        drawLine(color, Offset(point.x, 0f), Offset(point.x, size.height))
                        drawCircle(color, 4.dp.toPx(), point)
                    }
                    previousTime = sample.time
                    previous = point
                } else previous = null
            }
        }
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
            for (time in listOf(start, start + span / 2, start + span)) {
                Text(date.format(Instant.ofEpochMilli(time)), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
    }
}
