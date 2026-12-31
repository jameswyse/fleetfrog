#[cfg(target_os = "linux")]
use std::path::Path;

#[cfg(target_os = "linux")]
fn busiest_card(drm: &Path) -> Option<u8> {
    std::fs::read_dir(drm)
        .ok()?
        .flatten()
        .filter_map(|entry| {
            entry
                .file_name()
                .to_str()?
                .strip_prefix("card")?
                .parse::<u32>()
                .ok()?;
            let device = entry.path().join("device");
            if std::fs::read_to_string(device.join("power/control"))
                .ok()?
                .trim()
                != "on"
            {
                return None;
            }
            std::fs::read_to_string(device.join("gpu_busy_percent"))
                .ok()?
                .trim()
                .parse()
                .ok()
        })
        .filter(|value| *value <= 100)
        .max()
}

#[cfg(any(target_os = "macos", test))]
fn busiest_accelerator(registry: &str) -> Option<u8> {
    registry
        .split(r#""Device Utilization %"="#)
        .skip(1)
        .filter_map(|tail| tail.split([',', '}']).next()?.parse().ok())
        .filter(|value| *value <= 100)
        .max()
}

#[cfg(windows)]
pub async fn read_gpu_used_share() -> Option<f64> {
    None
}

#[cfg(unix)]
pub async fn read_gpu_used_share() -> Option<f64> {
    #[cfg(target_os = "macos")]
    let percent = busiest_accelerator(
        &tokio::time::timeout(
            std::time::Duration::from_millis(250),
            crate::process::run_tool(
                "/usr/sbin/ioreg",
                "/",
                &["-r", "-c", "IOAccelerator", "-d", "1", "-l", "-w", "0"],
            ),
        )
        .await
        .ok()?
        .ok()?,
    );
    #[cfg(target_os = "linux")]
    let percent = busiest_card(Path::new("/sys/class/drm"));

    percent.map(|value| f64::from(value) / 100.0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_device_utilization_only() {
        assert_eq!(
            busiest_accelerator(r#"{"Renderer Utilization %"=72}"#),
            None
        );
        assert_eq!(
            busiest_accelerator(r#"{"Device Utilization %"=0}"#),
            Some(0)
        );
        assert_eq!(
            busiest_accelerator(
                r#"{"Device Utilization %"=42,"Renderer Utilization %"=73}
        {"Device Utilization %"=101}
        {"Device Utilization %"=11}"#
            ),
            Some(42)
        );
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn reports_only_cards_with_runtime_suspend_disabled() {
        let sandbox = crate::test_support::Sandbox::new();
        let drm = sandbox.path("");
        let read = || busiest_card(Path::new(&drm));
        for (name, text, control) in [
            ("card0", "bad", Some("on")),
            ("card1", "101", Some("on")),
            ("card2-HDMI-A-1", "80", Some("on")),
            ("card3", "90", Some("auto")),
            ("card4", "95", None),
        ] {
            let folder = sandbox.path(&format!("{name}/device"));
            std::fs::create_dir_all(Path::new(&folder).join("power")).unwrap();
            if let Some(control) = control {
                std::fs::write(
                    Path::new(&folder).join("power/control"),
                    format!("{control}\n"),
                )
                .unwrap();
            }
            std::fs::write(Path::new(&folder).join("gpu_busy_percent"), text).unwrap();
        }
        std::fs::write(
            sandbox.path("card3/device/power/runtime_status"),
            "active\n",
        )
        .unwrap();
        assert_eq!(read(), None);
        std::fs::write(sandbox.path("card0/device/gpu_busy_percent"), "0\n").unwrap();
        assert_eq!(read(), Some(0));
        std::fs::write(sandbox.path("card1/device/gpu_busy_percent"), "75\n").unwrap();
        assert_eq!(read(), Some(75));
    }
}
