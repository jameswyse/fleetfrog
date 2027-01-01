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
        "access-point" -> R.drawable.device_access_point
        "apple-tv" -> R.drawable.device_apple_tv
        "cabinet" -> R.drawable.device_cabinet
        "camera" -> R.drawable.device_camera
        "cloud" -> R.drawable.device_cloud
        "container" -> R.drawable.device_container
        "desktop" -> R.drawable.device_desktop
        "dock" -> R.drawable.device_dock
        "doorbell" -> R.drawable.device_doorbell
        "e-reader" -> R.drawable.device_e_reader
        "external-drive" -> R.drawable.device_external_drive
        "firewall" -> R.drawable.device_firewall
        "games-console" -> R.drawable.device_games_console
        "gaming" -> R.drawable.device_gaming
        "gpu" -> R.drawable.device_gpu
        "handheld" -> R.drawable.device_handheld
        "headphones" -> R.drawable.device_headphones
        "home-hub" -> R.drawable.device_home_hub
        "imac" -> R.drawable.device_imac
        "keyboard" -> R.drawable.device_keyboard
        "kvm" -> R.drawable.device_kvm
        "laptop" -> R.drawable.device_laptop
        "mac-mini" -> R.drawable.device_mac_mini
        "mac-pro" -> R.drawable.device_mac_pro
        "mac-studio" -> R.drawable.device_mac_studio
        "macbook" -> R.drawable.device_macbook
        "microphone" -> R.drawable.device_microphone
        "mini-pc" -> R.drawable.device_mini_pc
        "modem" -> R.drawable.device_modem
        "monitor" -> R.drawable.device_monitor
        "mouse" -> R.drawable.device_mouse
        "nas-2" -> R.drawable.device_nas_2
        "nas-4" -> R.drawable.device_nas_4
        "nas-8" -> R.drawable.device_nas_8
        "office-printer" -> R.drawable.device_office_printer
        "phone" -> R.drawable.device_phone
        "printer" -> R.drawable.device_printer
        "projector" -> R.drawable.device_projector
        "router" -> R.drawable.device_router
        "sandbox" -> R.drawable.device_sandbox
        "sbc" -> R.drawable.device_sbc
        "server" -> R.drawable.device_server
        "shelf" -> R.drawable.device_shelf
        "smart-bulb" -> R.drawable.device_smart_bulb
        "smart-display" -> R.drawable.device_smart_display
        "smart-plug" -> R.drawable.device_smart_plug
        "smart-speaker" -> R.drawable.device_smart_speaker
        "smartwatch" -> R.drawable.device_smartwatch
        "switch" -> R.drawable.device_switch
        "tablet" -> R.drawable.device_tablet
        "tv" -> R.drawable.device_tv
        "tv-box" -> R.drawable.device_tv_box
        "ups" -> R.drawable.device_ups
        "vm" -> R.drawable.device_vm
        "vr-headset" -> R.drawable.device_vr_headset
        "webcam" -> R.drawable.device_webcam
        else -> if (machine.os.startsWith("macOS")) R.drawable.device_mac_mini else R.drawable.device_server
    }
    Image(painterResource(picture), null, modifier)
}
