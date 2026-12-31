package dev.fleetfrog.app

import androidx.compose.runtime.*
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.currentStateAsState
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay

class FleetUpdates {
    var sandboxes by mutableStateOf<Sandboxes?>(null)
        private set
    var sandboxError by mutableStateOf(false)
        private set
    var live by mutableStateOf(false)
        private set
    var disconnected by mutableStateOf(false)
        private set
    var readings by mutableStateOf(LiveReadings())
        private set
    var paused by mutableStateOf(false)
        private set
    var visibleCharts by mutableIntStateOf(0)

    fun pause() { paused = !paused }

    suspend fun discover(hub: Hub) {
        var advertised = sandboxes != null || sandboxError
        try {
            val features = Hub(hub.origin, "").request("").optJSONArray("features")
            val available = features?.let { names -> List(names.length()) { names.getString(it) } }.orEmpty()
            live = "liveReadings" in available
            if (!live) readings = LiveReadings()
            advertised = "sandboxes" in available
            sandboxes = if (advertised) Sandboxes(hub.request("/sandboxes")) else null
            sandboxError = false
        } catch (error: CancellationException) {
            throw error
        } catch (error: Exception) {
            if (error is HubProblem && error.expired) throw error
            if (error is HubProblem && error.missing) {
                sandboxError = false
                sandboxes = null
            } else sandboxError = advertised
        }
    }

    suspend fun stream(hub: Hub, model: FleetModel) {
        while (true) {
            readings = readings.reconnect()
            try {
                hub.liveReadings().collect { batch ->
                    readings = readings.append(batch, model.fleet?.machines.orEmpty())
                    disconnected = false
                }
            } catch (error: CancellationException) {
                throw error
            } catch (error: Exception) {
                if (error is HubProblem && error.expired) {
                    model.reload()
                    return
                }
                if (error is HubProblem && error.missing) {
                    live = false
                    readings = LiveReadings()
                    return
                }
            }
            disconnected = true
            delay(5000)
        }
    }
}

@Composable
fun fleetUpdates(model: FleetModel): FleetUpdates {
    val hub = model.hubs.first()
    val updates = model.updates
    val lifecycle by LocalLifecycleOwner.current.lifecycle.currentStateAsState()
    val active = lifecycle == Lifecycle.State.RESUMED && model.fleet != null && !model.expired
    LaunchedEffect(active, model.fleet) {
        if (!active) return@LaunchedEffect
        try {
            updates.discover(hub)
        } catch (error: HubProblem) {
            if (error.expired) model.reload()
        }
    }
    return updates
}

@Composable
fun FleetUpdates.Subscribe(model: FleetModel, listVisible: Boolean) {
    val lifecycle by LocalLifecycleOwner.current.lifecycle.currentStateAsState()
    val active = lifecycle == Lifecycle.State.RESUMED && model.fleet != null && !model.expired
    val visible = (listVisible && model.showStats) || visibleCharts > 0
    LaunchedEffect(active, visible, live, paused) {
        if (active && visible && live && !paused) stream(model.hubs.first(), model)
    }
}
