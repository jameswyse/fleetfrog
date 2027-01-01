package dev.fleetfrog.app

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class FleetTest {
    @Test fun historyUsesTheNewestWholeReadingEvenWhenLiveIsAvailable() {
        val snapshot = Sample(120, 0.4, null, null, 90.0, null, null)
        val streamed = snapshot.copy(time = 130, cpu = null, temperature = 92.0)
        assertEquals(streamed, latestReading(snapshot, streamed))
        assertNull(latestReading(snapshot, streamed).cpu)
        assertEquals(snapshot, latestReading(snapshot, null))
        assertEquals(snapshot, latestReading(snapshot, streamed.copy(time = 100)))
    }

    @Test fun draggingToTheEndDotSelectsThePlottedReadingOverANearbyBucket() {
        val bucket = Sample(200, null, null, null, 70.0, null, null)
        val points = historyPoints(listOf(bucket), bucket.copy(time = 208, temperature = 92.0), 200, 100)
        assertEquals(1, readingIndex(points, 200, 10, 2, points.lastIndex))
        val nearby = listOf(bucket.copy(time = 199), points.last())
        assertEquals(1, readingIndex(nearby, 199, 10, 2, nearby.lastIndex))
        assertEquals(0, readingIndex(nearby, 196, 10, 2, nearby.lastIndex))
        assertEquals(-1, readingIndex(nearby, 140, 10, 2, nearby.lastIndex))
    }

    @Test fun aBucketBoundaryJustAfterTheSampleKeepsTheDotOnTheReading() {
        val bucket = Sample(60000, null, null, null, 70.0, null, null)
        val reading = bucket.copy(time = 59000, temperature = 92.0)
        val points = historyPoints(listOf(bucket), reading, 60000, 60000)
        val dot = readingDot(points, reading)
        assertEquals(92.0, points[dot].temperature)
        assertEquals(59000L, points[dot].time)
        assertEquals(dot, readingIndex(points, 60000, 150000, 2000, dot))
        assertEquals(points.lastIndex, readingDot(points, null))
        val old = reading.copy(time = 42000)
        assertEquals(1, readingDot(listOf(old, bucket), old))
    }

    @Test fun chartAndPeakIncludeTheLastReadingWithoutChangingTheStoredAverage() {
        fun sample(at: Long, temp: Double?) = Sample(at, null, null, null, temp, null, null)
        val history = listOf(sample(110, 40.0), sample(130, 70.0))
        fun window(time: Long) = historyPoints(history, sample(time, 90.0), 200, 100)
        assertEquals(90.0, window(150).last().temperature)
        assertEquals(90.0, window(150).mapNotNull { it.temperature }.maxOrNull())
        assertEquals(55.0, history.mapNotNull { it.temperature }.average(), 0.001)
        assertEquals(history, window(99))
        assertEquals(history, historyPoints(history, null, 200, 100))
        assertEquals(100L, window(100).first().time)
        assertEquals(200L, window(200).last().time)
        assertEquals(200L, window(201).last().time)
        assertEquals(history, window(500).dropLast(1))
        assertEquals(90.0, window(500).last().temperature)
        val missing = listOf(sample(110, null))
        assertEquals(90.0, historyPoints(missing, sample(150, 90.0), 200, 100).last().temperature)
    }

    private val machines = listOf(Machine(JSONObject("""{
        "id":"fern","name":"Fern","hostname":"fern","os":"Linux","agent":"1",
        "online":true,"outdated":false,"memory":1000,"disks":[]
    }""")))

    private fun batch(at: String, rows: String) =
        JSONObject("""{"at":"2026-12-31T10:$at.000Z","changed":[$rows]}""")

    private val reading = """{"machineId":"fern","stopped":false,"cpu":0.35,"usedMemory":800,"sentBytesPerSecond":15}"""

    @Test fun opensLastAvailableTab() {
        assertEquals(Screen.Fleet, Screen.last(null))
        assertEquals(Screen.Fleet, Screen.last("Sessions"))
        assertEquals(Screen.entries - Screen.Library, Screen.tabs(library = false))
        assertEquals(Screen.entries, Screen.tabs(library = true))
        Screen.entries.forEach { assertEquals(it, Screen.last(it.name)) }
    }

    @Test fun changedReadingsReplaceMissingValuesAndIgnoreOtherMachines() {
        val start = LiveReadings().append(batch("00:00", reading), machines)
        val current = start.current.getValue("fern")
        assertEquals(0.8, current.memory!!, 0.001)
        assertEquals(15.0, current.sent!!, 0.001)
        assertNull(current.received)
        val next = start.append(batch("00:02", """{"machineId":"fern","stopped":false,"cpu":null},{"machineId":"away"}"""), machines)
        assertNull(next.current.getValue("fern").cpu)
        assertNull(next.current.getValue("fern").memory)
        assertFalse("away" in next.current)
        assertEquals(2, next.history.getValue("fern").size)
    }

    @Test fun stopsUsingStaleValuesButKeepsTheLastMinute() {
        val start = LiveReadings().append(batch("00:00", reading), machines).append(batch("00:02", reading), machines)
        val stopped = start.append(batch("00:12", """{"machineId":"fern","stopped":true}"""), machines)
        assertNull(stopped.current["fern"])
        assertEquals(2, stopped.history.getValue("fern").size)
        val pruned = stopped.append(batch("01:01", ""), machines)
        assertEquals(1, pruned.history.getValue("fern").size)
        assertTrue(pruned.append(batch("01:02", reading), emptyList()).history.isEmpty())
    }

    @Test fun heartbeatExtendsAnUnchangedLineUntilTheStreamRestarts() {
        var series = LiveReadings().append(batch("00:00", reading), machines)
        for (time in listOf("00:15", "00:30", "00:45", "01:00", "01:15")) {
            series = series.append(batch(time, ""), machines)
        }
        val points = series.history.getValue("fern")
        assertEquals(5, points.size)
        assertTrue(points.all { it.cpu == 0.35 })
        val next = series.reconnect().append(batch("01:16", ""), machines)
        assertNull(next.current["fern"])
        assertEquals(points.drop(1), next.history.getValue("fern"))
    }

    @Test fun liveAndHistoricalTimesUseTheSameClock() {
        assertEquals("h:mm:ss a", clockPattern(false, true))
        assertEquals("h:mm a", clockPattern(false, false))
        assertEquals("HH:mm:ss", clockPattern(true, true))
        assertEquals("HH:mm", clockPattern(true, false))
    }

    @Test fun noProviderReadingIsNotAnEmptyFleet() {
        assertEquals(0, Sandboxes(JSONObject("""{"count":0,"providers":[]}""")).count)
        val partial = Sandboxes(JSONObject("""{"count":null,"providers":[{"provider":"fly","name":"Fly.io","failure":"offline",
            "readAt":null,"sandboxes":[{"id":"fern","name":"Fern","state":"stopped","awake":false}]}]}"""))
        assertNull(partial.count)
        assertNull(partial.find("sandbox/fly/fern")!!.monthly)
        assertNull(partial.find("sandbox/boat/fern"))
    }

    @Test fun onlyFlyCostsAreEstimates() {
        fun label(id: String) = SandboxProvider(JSONObject("""{"provider":"$id","name":"Example","sandboxes":[]}""")).costLabel
        assertEquals("Estimated cost", label("fly"))
        assertEquals("Cost", label("boat"))
        assertEquals("Cost", label("exeDev"))
    }

    @Test fun sandboxRatesPreserveFractionalCentsAcrossLocales() {
        val usd = java.util.Currency.getInstance("USD")
        for (locale in listOf(java.util.Locale.US, java.util.Locale.JAPAN)) {
            assertTrue(sandboxPrice(0.036, usd, hourly = true, locale = locale).endsWith("0.036"))
            assertTrue(sandboxPrice(4.2, usd, hourly = false, locale = locale).endsWith("4.20"))
        }
        assertTrue(sandboxPrice(4.2, usd, hourly = false, locale = java.util.Locale.GERMANY).contains("4,20"))
    }

    @Test fun networkHistoryRequiresLiveReadingSupport() {
        val id = "beeffeed-1111-4444-8888-000000000000"
        assertEquals("/machines/$id/day", historyPath(id, "day", false))
        assertEquals("/machines/$id/day?network=1", historyPath(id, "day", true))
        val legacy = Sample(JSONObject("""{"at":"2026-12-31T10:00:00Z","sentBytesPerSecond":null}"""))
        assertNull(legacy.received)
        assertNull(legacy.sent)
        val sample = Sample(JSONObject("""{"at":"2026-12-31T10:00:00Z","receivedBytesPerSecond":0,"sentBytesPerSecond":72}"""))
        assertEquals(0.0, sample.received)
        assertEquals(72.0, sample.sent)
    }
}
