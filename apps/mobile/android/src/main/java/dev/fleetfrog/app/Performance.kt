package dev.fleetfrog.app

import androidx.compose.foundation.Canvas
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
import org.json.JSONObject
import java.text.NumberFormat
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.UUID
import kotlin.math.abs
import kotlin.math.roundToInt

private class Sample(json: JSONObject) {
    val time = Instant.parse(json.getString("at")).toEpochMilli()
    val cpu = json.number("cpu")
    val memory = json.number("memory")
    val gpu = json.number("gpu")
    val temperature = json.number("temperature")
}

@Composable
fun Performance(hub: Hub, machine: Machine) {
    val ranges = listOf("Hour", "Day", "Week")
    var range by rememberSaveable { mutableStateOf("Day") }
    val lifecycle by LocalLifecycleOwner.current.lifecycle.currentStateAsState()
    var until by remember(machine.id, range) { mutableLongStateOf(System.currentTimeMillis()) }
    var failed by remember(machine.id, range) { mutableStateOf(false) }
    var waiting by remember(machine.id, range) { mutableStateOf(true) }
    var history by remember(machine.id, range) { mutableStateOf(emptyList<Sample>()) }
    var selected by remember(machine.id, range) { mutableStateOf<Int?>(null) }
    val haptic = LocalHapticFeedback.current
    val select: (Int?) -> Unit = { index ->
        if (index != null && index >= 0 && index != selected) haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
        selected = index
    }
    var retry by remember { mutableIntStateOf(0) }
    LaunchedEffect(machine, range, lifecycle, retry) {
        if (lifecycle != Lifecycle.State.RESUMED) return@LaunchedEffect
        while (true) {
            try {
                if (selected != null) { delay(1000); continue }
                val path = "/machines/" + UUID.fromString(machine.id) + "/" + range.lowercase()
                val report = hub.request(path)
                if (selected != null) continue
                history = report.items("readings", ::Sample)
                until = Instant.parse(report.getString("until")).toEpochMilli()
                failed = false
            } catch (error: CancellationException) { throw error }
            catch (_: Exception) { failed = true }
            waiting = false
            delay(60000)
        }
    }
    SectionTitle("Performance")
    Card(Modifier.fillMaxWidth(), colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainer)) {
        SingleChoiceSegmentedButtonRow(Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 10.dp)) {
            ranges.forEachIndexed { index, period ->
                SegmentedButton(range == period, { range = period },
                    shape = SegmentedButtonDefaults.itemShape(index, ranges.size)) { Text(period) }
            }
        }
        if (failed) {
            Text(if (history.isEmpty()) "Couldn't load history" else "Showing earlier readings", Modifier.padding(horizontal = 16.dp), style = MaterialTheme.typography.bodySmall)
            TextButton({ retry++ }) { Text("Try again") }
        }
        val span = when (range) { "Hour" -> 3600000L; "Day" -> 86400000L; else -> 604800000L }
        val memory = machine.memory?.takeIf { it > 0 }?.let { machine.usedMemory?.div(it) }
        val gap = when (range) { "Hour" -> 150000L; "Day" -> 1500000L; else -> 9000000L }
        val metrics = listOf(
            Metric("CPU", sectionColor("blue"), machine.cpu, Sample::cpu),
            Metric("Memory", sectionColor("green"), memory, Sample::memory),
            Metric("Graphics", sectionColor("violet"), machine.gpu, Sample::gpu),
            Metric("Temperature", sectionColor("amber"), machine.temperature, Sample::temperature)
        )
        metrics.forEach { metric ->
            ReadingChart(metric, history, gap, selected, select, waiting, until - span, span)
        }
    }
}

private data class Metric(val name: String, val color: Color, val latest: Double?, val value: (Sample) -> Double?)

@Composable
private fun ReadingChart(metric: Metric, samples: List<Sample>, gap: Long, selected: Int?, select: (Int?) -> Unit, waiting: Boolean, start: Long, span: Long) {
    val active = selected?.let(samples::getOrNull)
    val temperature = metric.name == "Temperature"
    val value = if (selected != null) active?.let(metric.value) else metric.latest ?: samples.lastOrNull()?.let(metric.value)
    if (value == null && samples.none { metric.value(it) != null }) return
    val display = if (value == null) "–" else if (temperature) value.roundToInt().toString() + " °C"
        else NumberFormat.getPercentInstance().format(value)
    val context = LocalContext.current
    val time = if (android.text.format.DateFormat.is24HourFormat(context)) "HH:mm" else "h:mm a"
    val date = DateTimeFormatter.ofPattern(if (gap > 1000000L) "EEE $time" else time).withZone(ZoneId.systemDefault())
    fun label(index: Int) = if (index < 0) "–" else date.format(Instant.ofEpochMilli(samples[index].time))
    val available = samples.size > 1 && samples.any { metric.value(it) != null }
    Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 10.dp).semantics(mergeDescendants = true) {
        if (available) {
            stateDescription = display + " at " + label(selected ?: samples.lastIndex)
            customActions = listOf(
                CustomAccessibilityAction("Previous reading") { select(((selected ?: samples.lastIndex) - 1).coerceAtLeast(0)); true },
                CustomAccessibilityAction("Next reading") { select(((selected ?: samples.lastIndex) + 1).coerceAtMost(samples.lastIndex)); true },
                CustomAccessibilityAction("Latest") { select(null); true }
            )
        }
    }) {
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
            Text(metric.name, style = MaterialTheme.typography.titleMedium)
            if (selected != null) Text(label(selected), color = MaterialTheme.colorScheme.onSurfaceVariant)
            Text(display, color = metric.color, style = MaterialTheme.typography.titleMedium)
        }
        if (!available) {
            if (waiting) Spacer(Modifier.height(101.dp))
            return@Column
        }
        val upper = if (temperature) maxOf(100.0, samples.maxOf { metric.value(it) ?: 0.0 }) else 1.0
        val grid = MaterialTheme.colorScheme.outlineVariant
        val currentSelect by rememberUpdatedState(select)
        Canvas(Modifier.fillMaxWidth().height(85.dp).padding(vertical = 6.dp)
            .pointerInput(samples, start) {
                fun pick(x: Float) {
                    val at = start + span * (x / size.width).coerceIn(0f, 1f).toDouble()
                    val nearest = samples.indices.minBy { abs(samples[it].time - at.toLong()) }
                    currentSelect(if (abs(samples[nearest].time - at.toLong()) <= gap / 2) nearest else -1)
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
            val fill = Brush.verticalGradient(listOf(metric.color.copy(alpha = 0.24f), Color.Transparent))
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
                        drawLine(metric.color, last, point, 2.dp.toPx())
                    }
                    if (index == selected) {
                        drawLine(metric.color, Offset(point.x, 0f), Offset(point.x, size.height))
                        drawCircle(metric.color, 4.dp.toPx(), point)
                    }
                    previousTime = sample.time
                    previous = point
                }
            }
        }
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
            for (time in listOf(start, start + span / 2, start + span)) {
                Text(date.format(Instant.ofEpochMilli(time)), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
    }
}
