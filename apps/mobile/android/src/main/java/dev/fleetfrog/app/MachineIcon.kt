package dev.fleetfrog.app

import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.unit.dp

@Composable
fun MachineIcon(machine: Machine, modifier: Modifier = Modifier.size(52.dp, 44.dp)) {
    val picture = when (machine.picture) {
        "cabinet" -> R.drawable.device_cabinet
        "cloud" -> R.drawable.device_cloud
        "container" -> R.drawable.device_container
        "desktop" -> R.drawable.device_desktop
        "gaming" -> R.drawable.device_gaming
        "gpu" -> R.drawable.device_gpu
        "handheld" -> R.drawable.device_handheld
        "imac" -> R.drawable.device_imac
        "laptop" -> R.drawable.device_laptop
        "mac-mini" -> R.drawable.device_mac_mini
        "mac-pro" -> R.drawable.device_mac_pro
        "mac-studio" -> R.drawable.device_mac_studio
        "macbook" -> R.drawable.device_macbook
        "mini-pc" -> R.drawable.device_mini_pc
        "nas-2" -> R.drawable.device_nas_2
        "nas-4" -> R.drawable.device_nas_4
        "phone" -> R.drawable.device_phone
        "printer" -> R.drawable.device_printer
        "router" -> R.drawable.device_router
        "sandbox" -> R.drawable.device_sandbox
        "sbc" -> R.drawable.device_sbc
        "server" -> R.drawable.device_server
        "shelf" -> R.drawable.device_shelf
        "switch" -> R.drawable.device_switch
        "tablet" -> R.drawable.device_tablet
        "tv-box" -> R.drawable.device_tv_box
        "vm" -> R.drawable.device_vm
        else -> if (machine.os.startsWith("macOS")) R.drawable.device_mac_mini else R.drawable.device_server
    }
    Image(painterResource(picture), null, modifier)
}
