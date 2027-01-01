package dev.fleetfrog.app.library.organise

import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.longClick
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTouchInput
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import dev.fleetfrog.app.Hub
import dev.fleetfrog.app.library.LibraryEntry
import dev.fleetfrog.app.library.LibraryRow
import dev.fleetfrog.app.library.comments.CommentDrafts
import dev.fleetfrog.app.library.comments.LibraryComments
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancel
import org.json.JSONArray
import org.json.JSONObject
import org.junit.After
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File

@RunWith(AndroidJUnit4::class)
class LibraryMenuTest {
    @get:Rule val compose = createComposeRule()
    private val scope = CoroutineScope(Dispatchers.Main + Job())
    private val hub = Hub("http://127.0.0.1:9", "")
    private var shown by mutableStateOf(entry(1, "Coast.pdf"))

    private fun entry(number: Int, name: String) = LibraryEntry(JSONObject().put("id", "00000000-0000-4000-8000-00000000000$number").put("name", name)
        .put("path", JSONArray()).put("pinned", false).put("folder", JSONObject.NULL).put("contents", JSONObject.NULL).put("previewUrl", JSONObject.NULL)
        .put("changedAt", "2026-12-01T11:00:00.000Z"))

    private fun show(content: @Composable () -> Unit) {
        val folder = File(InstrumentationRegistry.getInstrumentation().targetContext.cacheDir, "menu-test")
        val editor = LibraryEditor(UnansweredChange(folder, "key"), null, scope, LibraryAccess.Allowed) { _, _ -> error("unexpected request") }
        val comments = LibraryComments(CommentDrafts(folder, hub.origin, scope), scope, {}) { _, _ -> error("unexpected request") }
        compose.setContent { CompositionLocalProvider(LocalOrganiser provides LibraryOrganiser(editor, comments, hub) {}, content = content) }
    }

    private fun refreshPutsAnotherFileThere() {
        compose.onNodeWithText("Move to Trash").assertExists()
        compose.mainClock.autoAdvance = false
        compose.runOnUiThread { shown = entry(2, "Bilge.pdf") }
        compose.mainClock.advanceTimeByFrame()
        compose.mainClock.advanceTimeByFrame()
        compose.onNodeWithText("Bilge.pdf").assertExists()
        compose.onAllNodesWithText("Move to Trash").assertCountEquals(0)
    }

    @After fun stop() = scope.cancel()

    @Test fun aRowsMenuClosesWhenAnotherFileTakesItsPlace() {
        show { LibraryRow(hub, shown, emptyList()) {} }
        compose.onNodeWithText("Coast.pdf").performTouchInput { longClick() }
        refreshPutsAnotherFileThere()
    }

    @Test fun aLongPressEndsWhenAnotherFileTakesItsPlace() {
        show { LibraryRow(hub, shown, emptyList()) {} }
        compose.onNodeWithText("Coast.pdf").performTouchInput { down(center) }
        compose.runOnUiThread { shown = entry(2, "Bilge.pdf") }
        compose.onNodeWithText("Bilge.pdf").assertExists()
        compose.mainClock.advanceTimeBy(2000)
        compose.onAllNodesWithText("Move to Trash").assertCountEquals(0)
    }

    @Test fun anItemsMenuClosesWhenAnotherItemOpens() {
        show {
            Text(shown.name)
            LibraryOverflow(shown)
        }
        compose.onNodeWithContentDescription("More").performClick()
        refreshPutsAnotherFileThere()
    }
}
