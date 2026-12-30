package dev.fleetfrog.app

import org.json.JSONObject

fun JSONObject.text(key: String): String? = if (isNull(key)) null else getString(key)
fun JSONObject.number(key: String): Double? = if (isNull(key)) null else getDouble(key)
fun <T> JSONObject.items(key: String, parse: (JSONObject) -> T): List<T> {
    val array = getJSONArray(key)
    return List(array.length()) { parse(array.getJSONObject(it)) }
}

class FleetGroup(json: JSONObject) {
    val id = json.getString("id")
    val name = json.getString("name")
    val color = json.text("color")
}

class Capacity(json: JSONObject) {
    val machines = json.getInt("machines")
    val total = json.number("total")
}

class Stats(json: JSONObject) {
    val machines = json.getInt("machines")
    val cores = Capacity(json.getJSONObject("cpuCores"))
    val memory = Capacity(json.getJSONObject("memoryBytes"))
    val disk = Capacity(json.getJSONObject("diskBytes"))
}

class Fleet(json: JSONObject) {
    val groups = if (json.has("groups")) json.items("groups", ::FleetGroup) else emptyList()
    val stats = json.optJSONObject("stats")?.let(::Stats)
    val loaded = System.currentTimeMillis()
    val machines = json.items("machines", ::Machine)
    val online = "${machines.count { it.online }} of ${machines.size} online"
    val alerts = json.items("alerts", ::Alert)
    val requests = json.items("requests", ::Review)
}

class Machine(json: JSONObject) {
    val id = json.getString("id")
    val name = json.getString("name")
    val groupId = json.text("groupId")
    val picture = json.text("picture")
    val runningAgents = json.number("runningAgents")?.toInt()
    val repoProblems = json.number("repoProblems")?.toInt()
    val repositories = if (json.has("repositories")) json.items("repositories") {
        it.getString("label") to it.getString("reason")
    } else emptyList()
    val hostname = json.getString("hostname")
    val os = json.getString("os")
    val agent = json.getString("agent")
    val online = json.getBoolean("online")
    val bootedAt = instant(json.text("bootedAt"))
    val outdated = json.getBoolean("outdated")
    val processor = json.text("processor")
    val cpu = json.number("cpu")
    val gpu = json.number("gpu")
    val memory = json.number("memory")
    val usedMemory = json.number("usedMemory")
    val temperature = json.number("temperature")
    val sampledAt = json.text("sampledAt")
    val disks = json.items("disks", ::Disk)
}

class Disk(json: JSONObject) {
    val name = json.getString("name")
    val total = json.getDouble("totalBytes")
    val free = json.getDouble("freeBytes")
    val share = if (total > 0) 1 - free / total else 0.0
}

class Review(json: JSONObject) {
    val id = json.getString("id")
    val title = json.text("title") ?: json.getString("name")
    val detail = listOfNotNull(json.getString("action"), json.text("machine"), json.text("client")).joinToString(" · ")
}

class Alert(json: JSONObject) {
    val title = json.getString("title")
    val detail = json.getString("detail")
    val machineId = json.text("machineId")
}
