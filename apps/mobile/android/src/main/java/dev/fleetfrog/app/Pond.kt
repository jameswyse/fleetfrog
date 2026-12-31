package dev.fleetfrog.app

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.*
import androidx.compose.ui.unit.dp
import java.text.NumberFormat

@Composable
fun water() = if (isSystemInDarkTheme()) Color(0xFF0F2B33) else Color(0xFFD9ECF0)

@Composable
fun sectionColor(color: String?): Color = when (color) {
    "blue" -> MaterialTheme.colorScheme.primary
    "amber" -> MaterialTheme.colorScheme.tertiary
    "red" -> MaterialTheme.colorScheme.error
    "violet" -> if (isSystemInDarkTheme()) Color(0xFFBCA1ED) else Color(0xFF7347AF)
    "green" -> if (isSystemInDarkTheme()) Color(0xFF6FCF8A) else Color(0xFF2F7A45)
    else -> if (isSystemInDarkTheme()) Color(0xFF93B0AB) else Color(0xFF2F5F59)
}

@Composable
fun selectionColor() = sectionColor("green").copy(alpha = 0.15f)

@Composable
fun onlineColor(selected: Boolean) =
    if (selected && !isSystemInDarkTheme()) Color(0xFF256538) else sectionColor("green")

@Composable
fun LoadingBar(modifier: Modifier = Modifier) {
    LinearProgressIndicator(modifier, color = sectionColor("green"), trackColor = MaterialTheme.colorScheme.surfaceVariant)
}

@Composable
fun Pond(modifier: Modifier, face: Int = R.drawable.frog_wink, pull: Float = 0f, refreshing: Boolean = false) {
    val progress = remember { Animatable(0f) }
    val motion = android.animation.ValueAnimator.areAnimatorsEnabled()
    LaunchedEffect(refreshing) {
        progress.snapTo(if (motion) 0f else 1f)
        if (motion) progress.animateTo(1f, tween(490, delayMillis = if (refreshing) 0 else 310))
    }
    Box(modifier.aspectRatio(320f / 136f).then(LocalLanding.current).clipToBounds()) {
        Image(painterResource(if (isSystemInDarkTheme()) R.drawable.pond_night else R.drawable.pond_day),
            null, Modifier.fillMaxSize().graphicsLayer { scaleY = if (motion) 1f + pull * 0.17f else 1f })
        Canvas(Modifier.fillMaxSize()) {
            val amount = progress.value
            val w = size.width * (0.41f + 0.4f * amount)
            val h = size.height * (0.18f + 0.21f * amount)
            drawOval(Color(0xff3792be), Offset(center.x - w / 2, size.height * 0.69f - h / 2),
                Size(w, h), alpha = (1f - amount) * 0.95f, style = Stroke(2.3.dp.toPx()))
        }
        Image(painterResource(face), null, Modifier.align(Alignment.Center).fillMaxWidth(0.356f)
            .graphicsLayer {
                translationY = size.height * (-0.07f - progress.value * 0.10f)
                scaleY = if (motion) 1f - pull * 0.2f else 1f
            })
    }
}

@Composable
fun WaterBackdrop() {
    Box(Modifier.fillMaxSize().background(Brush.verticalGradient(listOf(
        MaterialTheme.colorScheme.surface, water(), water(),
        if (isSystemInDarkTheme()) Color(0xff0b1e26) else Color(0xffb0d8df)
    )))) {
    }
}

fun memorySize(bytes: Double) = NumberFormat.getNumberInstance().apply { maximumFractionDigits = 1 }.format(bytes / 1073741824) + " GB"

@Composable
fun FleetOverview(fleet: Fleet, statsVisible: Boolean, updates: FleetUpdates) {
    Row(Modifier.fillMaxWidth().padding(horizontal = 18.dp).heightIn(min = 48.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(fleet.online, Modifier.weight(1f), style = MaterialTheme.typography.titleMedium)
        if (statsVisible && updates.live) LiveControl(updates)
    }
    if (!statsVisible) return
    fleet.stats?.let { stats ->
        FlowRow(Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 4.dp)
            .background(MaterialTheme.colorScheme.surfaceContainer, androidx.compose.foundation.shape.RoundedCornerShape(18.dp)).padding(16.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Figure("Cores", stats.cores, stats.machines, null, Modifier.weight(1f))
            Figure("Memory", stats.memory, stats.machines, 1024.0, Modifier.weight(1f))
            Figure("Disk", stats.disk, stats.machines, 1000.0, Modifier.weight(1f))
        }
        if (stats.machines != fleet.machines.size) Text(if (stats.machines == 1) "Totals for 1 machine" else "Totals for " + stats.machines + " machines",
            Modifier.padding(horizontal = 20.dp), style = MaterialTheme.typography.bodySmall)
    }
}

@Composable
private fun Figure(label: String, reading: Capacity, count: Int, base: Double?, modifier: Modifier) {
    var amount = reading.total
    var unit = ""
    if (base != null && amount != null) {
        amount /= base * base
        unit = "MB"
        for (next in listOf("GB", "TB", "PB")) {
            if (amount < base) break
            amount /= base
            unit = next
        }
    }
    Column(modifier.semantics(mergeDescendants = true) {}) {
        Text(label, style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.onSurfaceVariant)
        val number = amount?.let {
            NumberFormat.getNumberInstance().apply { maximumFractionDigits = if (it >= 100 || unit == "GB") 0 else 1 }.format(it)
        } ?: "–"
        FlowRow(horizontalArrangement = Arrangement.spacedBy(3.dp)) {
            Text(number, Modifier.alignByBaseline(), style = MaterialTheme.typography.headlineMedium)
            if (unit.isNotEmpty()) Text(unit, Modifier.alignByBaseline(), style = MaterialTheme.typography.labelLarge)
        }
        if (reading.machines < count) Text(reading.machines.toString() + " of " + count + if (count == 1) " machine" else " machines", style = MaterialTheme.typography.bodySmall)
    }
}
