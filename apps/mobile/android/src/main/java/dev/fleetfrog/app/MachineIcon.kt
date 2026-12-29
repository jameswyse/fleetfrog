package dev.fleetfrog.app

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.size
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.unit.dp

@Composable
fun MachineIcon(machine: Machine) {
    val ink = MaterialTheme.colorScheme.primary
    Canvas(Modifier.size(24.dp)) {
        val unit = size.width / 24
        val line = Stroke(1.8f * unit)
        fun box(x: Int, y: Int, width: Int, height: Int) {
            drawRoundRect(ink, Offset(x * unit, y * unit), Size(width * unit, height * unit),
                CornerRadius(2 * unit), style = line)
        }
        when {
            machine.os.startsWith("macOS") && machine.name.contains("book", ignoreCase = true) -> {
                box(4, 4, 16, 13)
                drawLine(ink, Offset(unit, 20 * unit), Offset(23 * unit, 20 * unit), line.width)
            }
            machine.os.startsWith("macOS") -> {
                box(2, 7, 20, 10)
                drawCircle(ink, unit, Offset(18 * unit, 12 * unit))
            }
            else -> for (top in listOf(3, 14)) {
                box(2, top, 20, 7)
                drawCircle(ink, unit, Offset(6 * unit, (top + 3.5f) * unit))
                drawCircle(ink, unit, Offset(10 * unit, (top + 3.5f) * unit))
            }
        }
    }
}
