#[cfg(target_os = "linux")]
mod system {
    use std::path::{Path, PathBuf};

    fn read_name(file: &Path) -> Option<String> {
        Some(std::fs::read_to_string(file).ok()?.trim().to_string())
    }

    fn read_celsius(file: &Path) -> Option<f64> {
        let thousandths: f64 = std::fs::read_to_string(file).ok()?.trim().parse().ok()?;

        Some(thousandths / 1000.0).filter(|celsius| *celsius > 0.0)
    }

    fn folders(parent: &Path) -> impl Iterator<Item = PathBuf> {
        std::fs::read_dir(parent)
            .into_iter()
            .flatten()
            .flatten()
            .map(|entry| entry.path())
    }

    fn is_processor_zone(kind: &str) -> bool {
        let kind = kind.to_ascii_lowercase();

        kind == "x86_pkg_temp" || (kind.starts_with("cpu") && kind.contains("therm"))
    }

    fn read_processor_zone(zone: PathBuf) -> Option<f64> {
        is_processor_zone(&read_name(&zone.join("type"))?)
            .then(|| read_celsius(&zone.join("temp")))
            .flatten()
    }

    fn read_amd_processor(chip: PathBuf) -> Option<f64> {
        if !matches!(
            read_name(&chip.join("name"))?.as_str(),
            "k10temp" | "zenpower"
        ) {
            return None;
        }

        let without_offset = (1..=2).find(|input| {
            read_name(&chip.join(format!("temp{input}_label"))).as_deref() == Some("Tdie")
        });

        read_celsius(&chip.join(format!("temp{}_input", without_offset.unwrap_or(1))))
    }

    pub fn read_celsius_in(class: &Path) -> Option<f64> {
        folders(&class.join("thermal"))
            .filter_map(read_processor_zone)
            .chain(folders(&class.join("hwmon")).filter_map(read_amd_processor))
            .reduce(f64::max)
    }

    pub fn read_processor_celsius() -> Option<f64> {
        read_celsius_in(Path::new("/sys/class"))
    }
}

#[cfg(target_os = "macos")]
mod system {
    use std::sync::LazyLock;

    use crate::apple_sensors::AppleSensors;

    pub fn read_processor_celsius() -> Option<f64> {
        static SENSORS: LazyLock<Option<AppleSensors>> = LazyLock::new(AppleSensors::open);

        SENSORS.as_ref()?.cpu_celsius()
    }
}

#[cfg(windows)]
mod system {
    pub fn read_processor_celsius() -> Option<f64> {
        None
    }
}

pub fn read_cpu_celsius() -> Option<f64> {
    system::read_processor_celsius().map(|celsius| (celsius * 10.0).round() / 10.0)
}

#[cfg(all(test, target_os = "linux"))]
mod tests {
    use std::path::Path;

    use super::system::read_celsius_in;
    use crate::test_support::Sandbox;

    fn read(files: &[(&str, &str)]) -> Option<f64> {
        let sandbox = Sandbox::new();

        for (file, text) in files {
            let (folder, _) = file.rsplit_once('/').unwrap();

            std::fs::create_dir_all(sandbox.path(folder)).unwrap();
            std::fs::write(sandbox.path(file), format!("{text}\n")).unwrap();
        }

        read_celsius_in(Path::new(&sandbox.path("")))
    }

    #[test]
    fn reads_the_hottest_intel_package_and_no_other_sensor() {
        assert_eq!(
            read(&[
                ("thermal/thermal_zone0/type", "acpitz"),
                ("thermal/thermal_zone0/temp", "27800"),
                ("thermal/thermal_zone1/type", "pch_cannonlake"),
                ("thermal/thermal_zone1/temp", "84000"),
                ("thermal/thermal_zone2/type", "x86_pkg_temp"),
                ("thermal/thermal_zone2/temp", "47000"),
                ("thermal/thermal_zone3/type", "x86_pkg_temp"),
                ("thermal/thermal_zone3/temp", "52000"),
                ("hwmon/hwmon1/name", "r8169_0_100:00"),
                ("hwmon/hwmon1/temp1_input", "69500"),
            ]),
            Some(52.0)
        );
    }

    #[test]
    fn reads_an_arm_boards_processor_and_not_its_graphics() {
        assert_eq!(
            read(&[
                ("thermal/thermal_zone0/type", "cpu-thermal"),
                ("thermal/thermal_zone0/temp", "52582"),
                ("thermal/thermal_zone1/type", "gpu-thermal"),
                ("thermal/thermal_zone1/temp", "60000"),
            ]),
            Some(52.582)
        );
    }

    #[test]
    fn prefers_amds_reading_without_the_fan_offset() {
        let ryzen = [
            ("hwmon/hwmon0/name", "nvme"),
            ("hwmon/hwmon0/temp1_input", "71000"),
            ("hwmon/hwmon2/name", "k10temp"),
            ("hwmon/hwmon2/temp1_label", "Tctl"),
            ("hwmon/hwmon2/temp1_input", "68250"),
        ];
        let threadripper = [
            ("hwmon/hwmon2/temp2_label", "Tdie"),
            ("hwmon/hwmon2/temp2_input", "41250"),
        ];

        assert_eq!(read(&ryzen), Some(68.25));
        assert_eq!(read(&[&ryzen[..], &threadripper].concat()), Some(41.25));
    }

    #[test]
    fn reports_nothing_without_a_processor_sensor_that_works() {
        assert_eq!(read(&[]), None);
        assert_eq!(
            read(&[
                ("thermal/thermal_zone0/type", "acpitz"),
                ("thermal/thermal_zone0/temp", "27800"),
                ("thermal/thermal_zone1/type", "cpu-thermal"),
                ("thermal/thermal_zone1/temp", "0"),
            ]),
            None
        );
    }
}
