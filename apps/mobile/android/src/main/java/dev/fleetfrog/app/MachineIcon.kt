package dev.fleetfrog.app

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.unit.dp

internal val machineDrawings = mapOf(
    "access-point" to R.drawable.device_access_point,
    "apple-tv" to R.drawable.device_apple_tv,
    "cabinet" to R.drawable.device_cabinet,
    "camera" to R.drawable.device_camera,
    "cloud" to R.drawable.device_cloud,
    "container" to R.drawable.device_container,
    "desktop" to R.drawable.device_desktop,
    "dock" to R.drawable.device_dock,
    "doorbell" to R.drawable.device_doorbell,
    "e-reader" to R.drawable.device_e_reader,
    "external-drive" to R.drawable.device_external_drive,
    "firewall" to R.drawable.device_firewall,
    "games-console" to R.drawable.device_games_console,
    "gaming" to R.drawable.device_gaming,
    "gpu" to R.drawable.device_gpu,
    "handheld" to R.drawable.device_handheld,
    "headphones" to R.drawable.device_headphones,
    "home-hub" to R.drawable.device_home_hub,
    "imac" to R.drawable.device_imac,
    "keyboard" to R.drawable.device_keyboard,
    "kvm" to R.drawable.device_kvm,
    "laptop" to R.drawable.device_laptop,
    "mac-mini" to R.drawable.device_mac_mini,
    "mac-pro" to R.drawable.device_mac_pro,
    "mac-studio" to R.drawable.device_mac_studio,
    "macbook" to R.drawable.device_macbook,
    "microphone" to R.drawable.device_microphone,
    "mini-pc" to R.drawable.device_mini_pc,
    "modem" to R.drawable.device_modem,
    "monitor" to R.drawable.device_monitor,
    "mouse" to R.drawable.device_mouse,
    "nas-2" to R.drawable.device_nas_2,
    "nas-4" to R.drawable.device_nas_4,
    "nas-8" to R.drawable.device_nas_8,
    "office-printer" to R.drawable.device_office_printer,
    "phone" to R.drawable.device_phone,
    "printer" to R.drawable.device_printer,
    "projector" to R.drawable.device_projector,
    "router" to R.drawable.device_router,
    "sandbox" to R.drawable.device_sandbox,
    "sbc" to R.drawable.device_sbc,
    "server" to R.drawable.device_server,
    "shelf" to R.drawable.device_shelf,
    "smart-bulb" to R.drawable.device_smart_bulb,
    "smart-display" to R.drawable.device_smart_display,
    "smart-plug" to R.drawable.device_smart_plug,
    "smart-speaker" to R.drawable.device_smart_speaker,
    "smartwatch" to R.drawable.device_smartwatch,
    "switch" to R.drawable.device_switch,
    "tablet" to R.drawable.device_tablet,
    "tv" to R.drawable.device_tv,
    "tv-box" to R.drawable.device_tv_box,
    "ups" to R.drawable.device_ups,
    "vm" to R.drawable.device_vm,
    "vr-headset" to R.drawable.device_vr_headset,
    "webcam" to R.drawable.device_webcam,
)

internal fun machineDrawing(picture: String?, os: String) = machineDrawings[picture]
    ?: if (os.startsWith("macOS")) R.drawable.device_mac_mini else R.drawable.device_server

@Composable
fun MachineIcon(hub: Hub, machine: Machine, modifier: Modifier = Modifier.size(52.dp, 44.dp)) {
    val picture = hubPicture(hub, machine.iconUrl, machine)
    val symbol = machine.icon?.takeIf(Dashboard.icons::has)
    if (picture.loading) return Box(modifier)
    if (picture.bitmap == null && symbol == null) return Image(painterResource(machineDrawing(machine.picture, machine.os)), null, modifier)
    BoxWithConstraints(modifier, contentAlignment = Alignment.Center) {
        val symbolSize = maxHeight * .58f
        val tile = Modifier.fillMaxHeight().aspectRatio(1f).clip(RoundedCornerShape(20))
        if (picture.bitmap != null) Image(picture.bitmap.asImageBitmap(), null, tile, contentScale = ContentScale.Fit)
        else Box(tile.background(MaterialTheme.colorScheme.primary.copy(alpha = .12f)), contentAlignment = Alignment.Center) {
            ProjectGlyph(symbol, MaterialTheme.colorScheme.primary, symbolSize)
        }
    }
}
