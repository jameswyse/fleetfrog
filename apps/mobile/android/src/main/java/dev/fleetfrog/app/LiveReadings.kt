package dev.fleetfrog.app

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.asExecutor
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.channels.trySendBlocking
import kotlinx.coroutines.flow.callbackFlow
import org.json.JSONObject
import java.net.HttpURLConnection
import java.time.Instant

internal fun HttpURLConnection.batches() = callbackFlow {
    val io = Dispatchers.IO.asExecutor()
    io.execute {
        try {
            if (responseCode == 401) throw HubProblem("Your sign-in has ended.", expired = true)
            if (responseCode != 200) throw HubProblem("Live readings unavailable", missing = responseCode == 404)
            inputStream.bufferedReader().useLines { lines ->
                for (line in lines) {
                    if (line.isNotBlank() && trySendBlocking(JSONObject(line)).isFailure) break
                }
            }
            close()
        } catch (error: Exception) {
            close(error)
        }
    }
    awaitClose { io.execute { disconnect() } }
}

data class Sample(
    val time: Long, val cpu: Double?, val memory: Double?, val gpu: Double?,
    val temperature: Double?, val received: Double?, val sent: Double?
) {
    constructor(json: JSONObject, at: Long = Instant.parse(json.getString("at")).toEpochMilli(),
                memory: Double? = json.number("memory")) :
        this(at, json.number("cpu"), memory, json.number("gpu"), json.number("temperature"),
            json.number("receivedBytesPerSecond"), json.number("sentBytesPerSecond"))
}

val Machine.memoryShare get() = memory?.takeIf { it > 0 }?.let { usedMemory?.div(it) }

class LiveReadings(
    val at: Long = 0,
    val history: Map<String, List<Sample>> = emptyMap(),
    val current: Map<String, Sample> = emptyMap()
) {
    fun reconnect() = LiveReadings(at, history)

    fun append(batch: JSONObject, machines: List<Machine>): LiveReadings {
        val time = Instant.parse(batch.getString("at")).toEpochMilli()
        val capacity = machines.associate { it.id to it.memory }
        val recent = mutableMapOf<String, List<Sample>>()
        for ((id, rows) in history) {
            if (id in capacity) recent[id] = rows.filter { it.time in (time - 60_000)..time }
        }
        val latest = current.filterKeys { it in capacity }.toMutableMap()
        for (row in batch.items("changed") { it }) {
            val id = row.getString("machineId")
            if (id !in capacity) continue
            if (row.getBoolean("stopped")) {
                latest.remove(id)
                continue
            }
            val ram = capacity[id]?.takeIf { it > 0 }?.let { row.number("usedMemory")?.div(it) }
            latest[id] = Sample(row, time, ram)
        }
        for ((id, sample) in latest) {
            recent[id] = recent[id].orEmpty().dropLastWhile { it.time == time } + sample.copy(time = time)
        }
        return LiveReadings(time, recent, latest)
    }
}
