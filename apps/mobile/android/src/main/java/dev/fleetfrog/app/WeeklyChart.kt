package dev.fleetfrog.app

import android.icu.text.CompactDecimalFormat
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.*
import androidx.compose.ui.unit.dp
import java.text.NumberFormat
import java.time.format.DateTimeFormatter
import java.util.Locale

@Composable
fun AgentMark(tool: String) {
    val dark = isSystemInDarkTheme()
    val icon = when (tool) {
        "codex" -> if (dark) R.drawable.agent_openai_night else R.drawable.agent_openai_day
        "claude-code" -> if (dark) R.drawable.agent_anthropic_night else R.drawable.agent_anthropic_day
        "grok-build" -> if (dark) R.drawable.agent_xai_night else R.drawable.agent_xai_day
        "deepseek" -> if (dark) R.drawable.agent_deepseek_night else R.drawable.agent_deepseek_day
        "opencode" -> if (dark) R.drawable.agent_opencode_night else R.drawable.agent_opencode_day
        "pi" -> if (dark) R.drawable.agent_pi_night else R.drawable.agent_pi_day
        "kimi-code" -> if (dark) R.drawable.agent_kimi_night else R.drawable.agent_kimi_day
        "antigravity" -> if (dark) R.drawable.agent_google_night else R.drawable.agent_google_day
        "zcode" -> if (dark) R.drawable.agent_zai_night else R.drawable.agent_zai_day
        else -> return
    }
    Image(painterResource(icon), null, Modifier.size(26.dp))
}

@Composable
fun agentColor(tool: String?) = when (tool) {
    "codex" -> if (isSystemInDarkTheme()) Color(0xff3fc8a1) else Color(0xff048568)
    "claude-code" -> if (isSystemInDarkTheme()) Color(0xffd97757) else Color(0xffc85a35)
    "deepseek" -> sectionColor("blue")
    "antigravity" -> if (isSystemInDarkTheme()) Color(0xffee8fbb) else Color(0xffa52a69)
    "opencode" -> if (isSystemInDarkTheme()) Color(0xffe5b675) else Color(0xff895c2a)
    "pi" -> if (isSystemInDarkTheme()) Color(0xff62d6e6) else Color(0xff00869b)
    "kimi-code" -> if (isSystemInDarkTheme()) Color(0xffb8ca64) else Color(0xff657322)
    "zcode" -> if (isSystemInDarkTheme()) Color(0xffec857d) else Color(0xffa13730)
    "grok-build" -> MaterialTheme.colorScheme.onSurface
    else -> sectionColor("violet")
}

fun compact(value: Double) = CompactDecimalFormat.getInstance(Locale.getDefault(), CompactDecimalFormat.CompactStyle.SHORT)
    .apply { maximumSignificantDigits = 3 }.format(value)

private fun money(value: Double?, partial: Boolean): String {
    if (value == null) return "–"
    val prefix = if (partial) "≥" else if (value > 0 && value < 0.01) "<" else ""
    return prefix + NumberFormat.getCurrencyInstance(Locale.US).format(if (prefix == "<") 0.01 else value)
}

private val localDay get() = DateTimeFormatter.ofPattern(android.text.format.DateFormat.getBestDateTimePattern(Locale.getDefault(), "EEEEdMMMM"))

@Composable
fun WeeklyChart(totals: Totals, agent: Agent?, cost: Boolean, setCost: (Boolean) -> Unit,
                selected: String?, showSwitch: Boolean = true, select: (String?) -> Unit) {
    val all = agent?.amount ?: totals.current
    val entries = totals.daily.filter { agent == null || it.tool == agent.amount.tool }
    val parts = entries.filter { it.day == selected }
    val tokens = if (selected == null) all.tokens else parts.sumOf { it.tokens }
    val dollars = if (selected == null) all.dollars else if (tokens > 0 && parts.none { it.dollars != null }) null
        else parts.sumOf { it.dollars ?: 0.0 }
    val partial = if (selected == null) all.partial else parts.any { it.partial }
    val days = totals.days
    val series = entries.groupBy { it.day }
    val peak = series.values.maxOfOrNull { samples -> samples.sumOf { it.value(cost) } } ?: 0.0
    val feedback = LocalHapticFeedback.current
    Column(Modifier.fillMaxWidth().padding(vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(7.dp)) {
        if (showSwitch && totals.current.dollars != null) SingleChoiceSegmentedButtonRow(Modifier.fillMaxWidth()) {
            listOf("Tokens", "Est. cost (USD)").forEachIndexed { index, name ->
                SegmentedButton(selected = cost == (index == 1), onClick = { setCost(index == 1) },
                    colors = SegmentedButtonDefaults.colors(activeContainerColor = selectionColor(),
                        activeContentColor = MaterialTheme.colorScheme.onSurface),
                    shape = SegmentedButtonDefaults.itemShape(index, 2)) { Text(name) }
            }
        }
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(if (cost) money(dollars, partial) else compact(tokens),
                style = MaterialTheme.typography.headlineLarge, fontWeight = androidx.compose.ui.text.font.FontWeight.Bold)
            Text(if (cost) compact(tokens) + " tokens" else "tokens" + if (dollars == null) "" else " · " + money(dollars, partial),
                Modifier.padding(top = 14.dp), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        val previous = totals.previous
        if (selected != null) Text(java.time.LocalDate.parse(selected).format(localDay), style = MaterialTheme.typography.bodySmall)
        else if (agent == null && previous != null && previous.value(cost) > 0 && (!cost || (!partial && !previous.partial && dollars != null))) {
            val change = all.value(cost) / previous.value(cost) - 1
            Text((if (change > 0) "+" else "") + NumberFormat.getPercentInstance().format(change) + " vs previous 7 days",
                style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        if (peak > 0) Row(Modifier.fillMaxWidth()) {
            val sorted = totals.agents.sortedByDescending { it.value(cost) }
            days.forEach { date ->
                val samples = series[date.toString()].orEmpty()
                val value = samples.sumOf { it.value(cost) }
                val active = selected == date.toString()
                Column(Modifier.weight(1f).clickable {
                    feedback.performHapticFeedback(HapticFeedbackType.ContextClick)
                    select(if (active) null else date.toString())
                }.clearAndSetSemantics {
                    contentDescription = date.format(localDay) + ", " + if (cost) money(value, samples.any { it.partial }) else compact(value) + " tokens"
                    this.selected = active
                    onClick { select(if (active) null else date.toString()); true }
                }, horizontalAlignment = Alignment.CenterHorizontally) {
                    Column(Modifier.fillMaxWidth(0.6f).height(105.dp).clip(RoundedCornerShape(3.dp)),
                        verticalArrangement = Arrangement.Bottom) {
                        for (part in sorted.asReversed()) {
                            val v = samples.filter { it.tool == part.tool }.sumOf { it.value(cost) }
                            val height by animateFloatAsState((v / peak).toFloat(), tween(230))
                            Box(Modifier.fillMaxWidth().height(104.dp * height)
                                .background(agentColor(part.tool).copy(alpha = if (selected == null || active) 1f else 0.3f)))
                        }
                    }
                    Text(date.format(DateTimeFormatter.ofPattern("EEE")), Modifier.padding(top = 5.dp),
                        style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
        }
    }
}

@Composable
fun AgentRow(agent: Agent, cost: Boolean, day: String?) {
    val samples = agent.totals.daily.filter { it.day == day }
    val parts = samples.filter { it.tool == agent.amount.tool }
    val total = if (day == null) agent.totals.current.value(cost) else samples.sumOf { it.value(cost) }
    val value = if (day == null) agent.amount.value(cost) else parts.sumOf { it.value(cost) }
    val partial = if (day == null) agent.amount.partial else parts.any { it.partial }
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Box(Modifier.size(9.dp).background(agentColor(agent.amount.tool), CircleShape))
        Text(agent.title, Modifier.weight(1f), style = MaterialTheme.typography.titleSmall)
        if (total > 0 && !(cost && partial && value == 0.0)) Text(if (value > 0 && value / total < .01) "<1%" else NumberFormat.getPercentInstance().format(value / total),
            color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodyMedium)
        Text(if (cost) money(if (partial && value == 0.0) null else value, partial) else compact(value),
            style = MaterialTheme.typography.titleSmall)
    }
}
