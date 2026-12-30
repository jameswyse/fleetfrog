package dev.fleetfrog.app

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.view.View
import android.widget.RemoteViews
import org.json.JSONArray
import org.json.JSONObject
import java.text.NumberFormat
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter

class WeeklyLimits : AppWidgetProvider() {
    override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) {
        render(context, manager, ids)
    }

    override fun onAppWidgetOptionsChanged(context: Context, appWidgetManager: AppWidgetManager,
        appWidgetId: Int, newOptions: android.os.Bundle) {
        render(context, appWidgetManager, intArrayOf(appWidgetId))
    }

    companion object {
        const val OPEN = "dev.fleetfrog.app.OPEN_USAGE"

        fun save(context: Context, plans: List<Plan>) {
            val rows = plans.mapNotNull { plan ->
                val window = plan.week ?: return@mapNotNull null
                val left = window.remaining ?: return@mapNotNull null
                val at = plan.at ?: return@mapNotNull null
                JSONObject().put("name", plan.summary).put("left", left).put("at", at.toEpochMilli())
                    .put("reset", window.reset?.toEpochMilli())
            }.sortedBy { it.getDouble("left") }.take(3)
            context.getSharedPreferences("weekly", Context.MODE_PRIVATE)
                .edit().putString("plans", JSONArray(rows).toString()).apply()
            val manager = AppWidgetManager.getInstance(context)
            render(context, manager, manager.getAppWidgetIds(ComponentName(context, WeeklyLimits::class.java)))
        }

        private fun render(context: Context, manager: AppWidgetManager, ids: IntArray) {
            if (ids.isEmpty()) return
            val raw = context.getSharedPreferences("weekly", Context.MODE_PRIVATE).getString("plans", "[]")
            val rows = runCatching {
                val array = JSONArray(raw)
                List(array.length()) { array.getJSONObject(it) }
            }.getOrDefault(emptyList())
            val clock = if (android.text.format.DateFormat.is24HourFormat(context)) "HH:mm" else "h:mm a"
            for (id in ids) {
                val options = manager.getAppWidgetOptions(id)
                val compact = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH, 280) < 250
                val widget = RemoteViews(context.packageName, R.layout.weekly_limits)
                widget.setViewVisibility(R.id.heading, if (compact && rows.isNotEmpty()) View.GONE else View.VISIBLE)
                val zone = ZoneId.systemDefault()
                val shown = rows.take(if (compact) 2 else 3)
                val at = shown.minOfOrNull { it.optLong("at") }?.let { Instant.ofEpochMilli(it).atZone(zone) }
                widget.setTextViewText(R.id.as_of, at?.format(DateTimeFormatter.ofPattern("'As of' d MMM $clock")).orEmpty())
                widget.setViewVisibility(R.id.empty, if (rows.isEmpty()) View.VISIBLE else View.GONE)
                widget.removeAllViews(R.id.plans)
                for (row in shown) {
                    val reset = row.number("reset")?.let { Instant.ofEpochMilli(it.toLong()).atZone(zone) }
                    val changed = reset?.toInstant()?.isAfter(Instant.now()) == false
                    val left = row.optDouble("left")
                    val amount = NumberFormat.getPercentInstance().apply { maximumFractionDigits = 1 }.format(left / 100)
                    val view = RemoteViews(context.packageName, R.layout.weekly_plan)
                    if (compact) view.setViewVisibility(R.id.reset, View.GONE)
                    view.setTextViewText(R.id.name, row.optString("name"))
                    view.setTextViewText(R.id.reset, if (changed) "" else reset?.format(DateTimeFormatter.ofPattern("EEE $clock")))
                    val low = left <= 10 && !changed
                    view.setViewVisibility(R.id.low, if (low) View.VISIBLE else View.GONE)
                    view.setViewVisibility(R.id.left, if (low) View.GONE else View.VISIBLE)
                    view.setTextViewText(if (low) R.id.low else R.id.left, if (changed) "Open to update" else amount + " left")
                    widget.addView(R.id.plans, view)
                }
                val open = Intent(context, MainActivity::class.java).setAction(OPEN)
                widget.setOnClickPendingIntent(R.id.widget, PendingIntent.getActivity(context, 0, open, PendingIntent.FLAG_IMMUTABLE))
                manager.updateAppWidget(id, widget)
            }
        }
    }
}
