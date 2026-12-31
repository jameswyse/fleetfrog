package dev.fleetfrog.app

import org.json.JSONObject
import java.text.NumberFormat
import java.util.Currency
import java.util.Locale

class Sandboxes(json: JSONObject) {
    val providers = json.items("providers", ::SandboxProvider)
    val count = json.number("count")?.toInt()?.takeIf { providers.all { it.failure == null && it.readAt != null } }

    fun find(key: String?) = providers.firstNotNullOfOrNull { provider ->
        provider.sandboxes.firstOrNull { it.key == key }
    }
}

class SandboxProvider(json: JSONObject) {
    val id = json.getString("provider")
    val name = json.getString("name")
    val readAt = instant(json.text("readAt"))
    val failure = json.text("failure")
    val costLabel = if (id == "fly") "Estimated cost" else "Cost"
    val sandboxes = json.items("sandboxes") { Sandbox(it, this) }
}

class Sandbox(json: JSONObject, val provider: SandboxProvider) {
    val key = "sandbox/" + provider.id + "/" + json.getString("id")
    val name = json.getString("name")
    val state = json.getString("state").replaceFirstChar { it.uppercase() }
    val awake = json.getBoolean("awake")
    val awakeSince = instant(json.text("awakeSince"))
    val cores = json.number("vcpus")?.toInt()
    val memory = json.number("memoryBytes")
    val storage = json.number("diskBytes")
    val cpu = json.number("cpu")
    val ram = json.number("memory")
    val disk = json.number("disk")
    val hourly = json.number("dollarsPerHour")
    val monthly = json.number("dollarsThisMonth")
    val currency = json.text("currency")?.let { runCatching { Currency.getInstance(it) }.getOrNull() }
}

internal fun sandboxPrice(value: Double, unit: Currency, hourly: Boolean, locale: Locale = Locale.getDefault(Locale.Category.FORMAT)): String =
    NumberFormat.getCurrencyInstance(locale).apply {
        currency = unit
        val digits = unit.defaultFractionDigits.takeIf { it >= 0 } ?: minimumFractionDigits
        minimumFractionDigits = digits
        maximumFractionDigits = if (hourly) maxOf(3, digits) else digits
    }.format(value)
