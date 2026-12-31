package dev.fleetfrog.app

import org.junit.Assert.*
import org.junit.Test

class DashboardTest {
    private fun bundled(name: String): String {
        val stream = requireNotNull(javaClass.getResourceAsStream("/$name.json"))
        return stream.bufferedReader().use { it.readText() }
    }

    @Test fun includesTheDashboardToolNames() {
        val names = bundled("agent-names")
        assertTrue(names.contains("\"claude-code\":\"Claude\""))
        assertTrue(names.contains("\"grok-build\":\"Grok\""))
    }

    @Test fun includesSymbolsBeyondTheSuggestedOnes() {
        val icons = bundled("project-icons")
        for (name in listOf("origami", "alarm-clock", "arrow-up-0-1")) {
            assertTrue(name, icons.contains("\"$name\":\"iVBORw0KGgo"))
        }
    }
}
