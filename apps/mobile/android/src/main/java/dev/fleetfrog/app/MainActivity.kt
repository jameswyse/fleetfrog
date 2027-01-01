package dev.fleetfrog.app

import android.app.Application
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.viewModels
import androidx.browser.customtabs.CustomTabsIntent
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.repeatOnLifecycle
import androidx.lifecycle.viewModelScope
import dev.fleetfrog.app.library.LibraryCache
import dev.fleetfrog.app.library.LibraryTab
import dev.fleetfrog.app.library.SavedFiles
import dev.fleetfrog.app.library.organise.LibraryAccess
import dev.fleetfrog.app.library.organise.LibraryEditor
import dev.fleetfrog.app.library.comments.CommentDrafts
import dev.fleetfrog.app.library.comments.LibraryComments
import dev.fleetfrog.app.library.organise.UnansweredChange
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.io.File
import java.util.UUID

class MainActivity : ComponentActivity() {
    private val model by viewModels<FleetModel>()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        if (savedInstanceState == null) handle(intent)
        lifecycleScope.launch {
            repeatOnLifecycle(Lifecycle.State.RESUMED) {
                model.browserClosed()
                launch { model.keepSavedCurrent() }
                while (true) {
                    if (!model.busy) model.refresh()
                    delay(45000)
                }
            }
        }
        setContent {
            MaterialTheme(colorScheme = if (isSystemInDarkTheme()) night else day) {
                FleetApp(model) { url -> CustomTabsIntent.Builder().build().launchUrl(this, url) }
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        handle(intent)
    }

    private fun handle(intent: Intent) {
        if (intent.action == WeeklyLimits.OPEN) model.openUsage()
        else intent.data?.let(model::callback)
    }
}

class FleetModel(application: Application) : AndroidViewModel(application) {
    private val storage = HubStorage(application)
    private val preferences = application.getSharedPreferences("navigation", 0)
    var screen by mutableStateOf(Screen.last(preferences.getString("tab", null)))
        private set
    var showStats by mutableStateOf(preferences.getBoolean("stats", true))
        private set

    fun navigate(destination: Screen) {
        screen = destination
        preferences.edit().putString("tab", destination.name).apply()
    }

    fun toggleStats() {
        showStats = !showStats
        preferences.edit().putBoolean("stats", showStats).apply()
    }

    private var pending: SignIn? = null
    private var generation = 0
    var projectView: Pair<String, ProjectNavigation>? = null
    var library: LibraryTab? = null
    private val savedFiles = File(application.noBackupFilesDir, "library")
    var saved by mutableStateOf<SavedFiles?>(null)
        private set
    var editor by mutableStateOf<LibraryEditor?>(null)
        private set
    var comments by mutableStateOf<LibraryComments?>(null)
        private set
    private val commentDrafts = File(application.noBackupFilesDir, "library-comments")
    private val unansweredChanges = File(application.noBackupFilesDir, "library-changes")
    var hasLibrary by mutableStateOf(false)
        private set
    var pullReading by mutableStateOf<Reading?>(null)
    var usageReading by mutableStateOf<Reading?>(null)
    var usageRequest by mutableStateOf(0)
        private set

    fun openUsage() { usageRequest++ }
    fun consumedUsage() { usageRequest = 0 }

    fun saveLimits(hub: Hub, page: WorkPage) {
        if (hub === hubs.firstOrNull() && !expired && !adding) {
            WeeklyLimits.save(getApplication(), page.rows.filterIsInstance<Plan>())
        }
    }
    var hubs by mutableStateOf(emptyList<Hub>())
        private set
    var updates by mutableStateOf(FleetUpdates())
        private set
    var fleet by mutableStateOf<Fleet?>(null)
        private set
    var adding by mutableStateOf(false)
        private set

    var ready by mutableStateOf(false)
        private set
    var expired by mutableStateOf(false)
        private set
    var removeLocally by mutableStateOf(false)
        private set
    var interrupted by mutableStateOf(false)
        private set

    fun dismissInterruption() { interrupted = false }

    fun addHub(show: Boolean) {
        generation++
        pending = null
        problem = null
        adding = show
        if (!show) reload()
    }
    var busy by mutableStateOf(false)
        private set
    var problem by mutableStateOf<String?>(null)
        private set

    init { load() }

    fun load() = perform {
        withContext(Dispatchers.IO) { LibraryCache.clear(getApplication()) }
        val stored = withContext(Dispatchers.IO) { storage.load().also { SavedFiles.keepOnly(savedFiles, it.map(Hub::origin)) } }
        withContext(Dispatchers.IO) { UnansweredChange.keepOnly(unansweredChanges, stored.map(Hub::signInKey)) }
        CommentDrafts.keepOnly(commentDrafts, stored.map(Hub::origin))
        openSaved(stored.firstOrNull())
        openEditor(stored.firstOrNull())
        hubs = stored
        restoreLibrary()
        ready = true
        refresh()
    }

    private suspend fun openSaved(hub: Hub?) {
        saved?.close()
        saved = hub?.let { SavedFiles(SavedFiles.home(savedFiles, it.origin), it.signInKey, viewModelScope, details = it::libraryItem, picture = it::picture, download = it::download) }
            ?.also { files ->
                files.load()
                hub.renewed = files::renewed
                hub.ended = { disconnected ->
                    files.lock()
                    if (disconnected) viewModelScope.launch {
                        if (hub === hubs.firstOrNull()) removeEditor()
                        files.clear()
                        val others = hubs.filter { it !== hub }
                        CommentDrafts.keepOnly(commentDrafts, others.map(Hub::origin))
                        withContext(Dispatchers.IO) { UnansweredChange.keepOnly(unansweredChanges, others.map(Hub::signInKey)) }
                        HubPictures.clear()
                        withContext(Dispatchers.IO) { LibraryCache.clear(getApplication()) }
                    }
                }
            }
    }

    private suspend fun openEditor(hub: Hub?) {
        if (hub == null) return removeEditor()
        closeEditor()
        val place = "organise " + hub.origin
        val (key, access) = preferences.getString(place, null)?.split(' ').orEmpty().let { it.getOrNull(0) to it.getOrNull(1) }
        val request: suspend (String, JSONObject?) -> JSONObject = { path, body ->
            try {
                hub.request(path, body)
            } catch (error: HubProblem) {
                if (error.expired) reload()
                throw error
            }
        }
        val opened = LibraryEditor(UnansweredChange(unansweredChanges, hub.signInKey), saved, viewModelScope,
            access = LibraryAccess.entries.firstOrNull { it.name == access && key == hub.signInKey } ?: LibraryAccess.Hidden,
            accessChanged = { preferences.edit().putString(place, hub.signInKey + " " + it.name).apply() }, request)
        opened.load()
        val drafts = CommentDrafts(commentDrafts, hub.origin, viewModelScope)
        drafts.load()
        comments = LibraryComments(drafts, viewModelScope, opened::becameReadOnly, request)
        editor = opened
    }

    private fun closeEditor() {
        editor?.close()
        comments?.close()
    }

    private fun removeEditor() {
        closeEditor()
        editor = null
        comments = null
    }

    private suspend fun findAccess(hub: Hub, features: List<String>) {
        val current = editor?.takeIf { hub === hubs.firstOrNull() } ?: return
        val access = when {
            "libraryEdits" !in features -> LibraryAccess.Hidden
            current.confirmed -> return
            hub.request("/sign-in").optBoolean("canOrganizeLibrary") -> LibraryAccess.Allowed
            else -> LibraryAccess.ReadOnly
        }
        if (current === editor) current.found(access)
    }

    private suspend fun confirmAccount(hub: Hub) {
        if (hub !== hubs.firstOrNull()) return
        val files = saved?.takeIf { !it.known } ?: return
        val signIn = hub.request("/sign-in")
        if (files === saved) files.confirm(signIn.getString("accountId"), requireNotNull(instant(signIn.getString("expiresAt"))))
    }

    suspend fun keepSavedCurrent() {
        while (true) {
            snapshotFlow { fleet != null && problem == null && !expired }.first { it }
            saved?.updateAll()
            delay(45000)
        }
    }

    private fun restoreLibrary() {
        hasLibrary = hubs.firstOrNull()?.let { preferences.getBoolean("library " + it.origin, false) } ?: false
    }

    private suspend fun findLibrary(hub: Hub) {
        val found = try {
            val features = hub.features()
            if ("signIn" in features) confirmAccount(hub)
            findAccess(hub, features)
            "library" in features
        } catch (error: CancellationException) {
            throw error
        } catch (_: Exception) {
            return
        }
        if (hub !== hubs.firstOrNull()) return
        hasLibrary = found
        preferences.edit().putBoolean("library " + hub.origin, found).apply()
    }

    fun resetStorage() = perform {
        WeeklyLimits.save(getApplication(), emptyList())
        withContext(Dispatchers.IO) {
            storage.reset()
            SavedFiles.keepOnly(savedFiles, emptyList())
            UnansweredChange.keepOnly(unansweredChanges, emptyList())
        }
        CommentDrafts.keepOnly(commentDrafts, emptyList())
        ready = true
    }

    private fun perform(failed: (String) -> Unit = {}, action: suspend () -> Unit) {
        if (busy) return
        busy = true
        problem = null
        viewModelScope.launch {
            try {
                action()
            } catch (error: CancellationException) {
                throw error
            } catch (error: Exception) {
                problem = message(error)
                failed(message(error))
            } finally {
                busy = false
            }
        }
    }

    private fun message(error: Exception) =
        (error as? HubProblem)?.message ?: "Couldn't connect. Check the hub address and your network, then try again."

    fun connect(address: String, open: (Uri) -> Unit, failed: (String) -> Unit = {}) = perform(failed) {
        val signIn = SignIn(address)
        pending = signIn
        try {
            val url = signIn.start()
            if (pending === signIn) open(url)
        } catch (error: Exception) {
            pending = null
            throw error
        }
    }

    fun browserClosed() {
        if (!busy) pending = null
    }

    fun callback(url: Uri) {
        val signIn = pending ?: run {
            interrupted = true
            return
        }
        pending = null
        perform {
            val hub = signIn.complete(url)
            val old = hubs.firstOrNull { it.origin == hub.origin }
            val updated = listOf(hub) + hubs.filter { it.origin != hub.origin }
            val first = prepareSignIn(
                save = { save(updated) },
                revoke = { runCatching { hub.request("/logout", JSONObject()) } }
            ) {
                if (old != null) runCatching { old.request("/logout", JSONObject()) }
                try { Fleet(hub.request("/fleet")) } catch (error: CancellationException) {
                    throw error
                } catch (_: Exception) { null }
            }
            show(updated, first)
        }
    }

    private suspend fun save(updated: List<Hub>) {
        withContext(Dispatchers.IO) { storage.save(updated) }
        if (updated.firstOrNull() !== hubs.firstOrNull()) {
            WeeklyLimits.save(getApplication(), emptyList())
            HubPictures.clear()
            closeEditor()
            saved?.close()
            CommentDrafts.keepOnly(commentDrafts, updated.map(Hub::origin))
            withContext(Dispatchers.IO) {
                UnansweredChange.keepOnly(unansweredChanges, updated.map(Hub::signInKey))
                LibraryCache.clear(getApplication())
                SavedFiles.keepOnly(savedFiles, updated.map(Hub::origin))
            }
        }
    }

    private suspend fun select(updated: List<Hub>) {
        save(updated)
        show(updated, null)
    }

    private suspend fun show(updated: List<Hub>, first: Fleet?) {
        openSaved(updated.firstOrNull())
        openEditor(updated.firstOrNull())
        generation++
        updates = FleetUpdates()
        fleet = first
        problem = null
        expired = false
        usageReading = null
        pullReading = null
        projectView = null
        library = null
        hubs = updated
        restoreLibrary()
        adding = false
        if (first == null) refresh() else updated.firstOrNull()?.let { findLibrary(it) }
    }

    fun switch(hub: Hub) = perform { select(listOf(hub) + (hubs - hub)) }

    fun signOut() = perform {
        try {
            hubs.first().request("/logout", JSONObject())
        } catch (error: CancellationException) {
            throw error
        } catch (_: Exception) {
            removeLocally = true
            return@perform
        }
        select(hubs.drop(1))
    }

    fun resolveRemoval(remove: Boolean) {
        removeLocally = false
        if (remove) perform { select(hubs.drop(1)) } else reload()
    }

    fun review(request: Review, open: (Uri) -> Unit) = perform {
        val id = UUID.fromString(request.id)
        open(Uri.parse(hubs.first().origin + "/approve/" + id))
    }

    fun reload() = perform { refresh() }

    suspend fun refresh() {
        if (adding || pending != null || removeLocally) return
        val hub = hubs.firstOrNull() ?: return
        val current = ++generation
        try {
            val result = Fleet(hub.request("/fleet"))
            if (generation == current) {
                expired = false
                fleet = result
                problem = null
                findLibrary(hub)
            }
        } catch (error: CancellationException) {
            throw error
        } catch (error: Exception) {
            if (generation == current) {
                if ((error as? HubProblem)?.expired == true) {
                    usageReading = null
                    pullReading = null
                    projectView = null
                    library = null
                    expired = true
                    updates = FleetUpdates()
                    fleet = null
                    WeeklyLimits.save(getApplication(), emptyList())
                }
                problem = message(error)
            }
        }
    }
}
