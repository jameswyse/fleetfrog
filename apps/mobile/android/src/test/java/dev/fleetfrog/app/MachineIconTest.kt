package dev.fleetfrog.app

import org.junit.Assert.*
import org.junit.Test
import java.io.File

class MachineIconTest {
    @Test fun everyDrawingIsShownForItsName() {
        val files = File("../art/drawable-nodpi").list().orEmpty().map { it.removeSuffix(".png") }.filter { it.startsWith("device_") }
        val drawings = files.associateWith { R.drawable::class.java.getField(it).getInt(null) }
        assertTrue(drawings.isNotEmpty())
        assertEquals(drawings, machineDrawings.mapKeys { (name) -> "device_" + name.replace('-', '_') })
    }

    @Test fun anUnknownDrawingFallsBackToTheSystem() {
        assertEquals(R.drawable.device_nas_4, machineDrawing("nas-4", "macOS 27"))
        assertEquals(R.drawable.device_mac_mini, machineDrawing("hoverboard", "macOS 27"))
        assertEquals(R.drawable.device_server, machineDrawing("hoverboard", "Debian 14"))
    }
}
