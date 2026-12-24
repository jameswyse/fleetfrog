const UNKNOWN_ARM: &str = "ARM";

fn arm_core(implementer: &str, part: &str) -> Option<&'static str> {
    Some(match (implementer, part) {
        ("0x41", "0xb76") => "ARM1176",
        ("0x41", "0xc05") => "Cortex-A5",
        ("0x41", "0xc07") => "Cortex-A7",
        ("0x41", "0xc08") => "Cortex-A8",
        ("0x41", "0xc09") => "Cortex-A9",
        ("0x41", "0xc0d" | "0xc0e") => "Cortex-A17",
        ("0x41", "0xc0f") => "Cortex-A15",
        ("0x41", "0xd01") => "Cortex-A32",
        ("0x41", "0xd03") => "Cortex-A53",
        ("0x41", "0xd04") => "Cortex-A35",
        ("0x41", "0xd05") => "Cortex-A55",
        ("0x41", "0xd07") => "Cortex-A57",
        ("0x41", "0xd08") => "Cortex-A72",
        ("0x41", "0xd09") => "Cortex-A73",
        ("0x41", "0xd0a") => "Cortex-A75",
        ("0x41", "0xd0b") => "Cortex-A76",
        ("0x41", "0xd0c") => "Neoverse-N1",
        ("0x41", "0xd0d") => "Cortex-A77",
        ("0x41", "0xd40") => "Neoverse-V1",
        ("0x41", "0xd41") => "Cortex-A78",
        ("0x41", "0xd42") => "Cortex-A78AE",
        ("0x41", "0xd44") => "Cortex-X1",
        ("0x41", "0xd46") => "Cortex-A510",
        ("0x41", "0xd47") => "Cortex-A710",
        ("0x41", "0xd48") => "Cortex-X2",
        ("0x41", "0xd49") => "Neoverse-N2",
        ("0x41", "0xd4d") => "Cortex-A715",
        ("0x41", "0xd4e") => "Cortex-X3",
        ("0x41", "0xd4f") => "Neoverse-V2",
        ("0x41", "0xd80") => "Cortex-A520",
        ("0x41", "0xd81") => "Cortex-A720",
        ("0x41", "0xd82") => "Cortex-X4",
        ("0x41", "0xd84") => "Neoverse-V3",
        ("0x41", "0xd85") => "Cortex-X925",
        ("0x41", "0xd87") => "Cortex-A725",
        ("0x41", "0xd8e") => "Neoverse-N3",
        ("0xc0", "0xac3") => "Ampere-1",
        ("0xc0", "0xac4") => "Ampere-1a",
        _ => return None,
    })
}

pub fn processor_name(cpuinfo: &str) -> Option<String> {
    let fields = || {
        cpuinfo
            .lines()
            .filter_map(|line| line.split_once(':'))
            .map(|(key, value)| (key.trim(), value.trim()))
    };
    let mut implementer = None;
    let mut cores: Vec<&str> = Vec::new();

    for (key, value) in fields() {
        match key {
            "CPU implementer" => implementer = Some(value),
            "CPU part" => {
                if let Some(core) = implementer.and_then(|maker| arm_core(maker, value))
                    && !cores.contains(&core)
                {
                    cores.push(core);
                }
            }
            _ => {}
        }
    }

    if !cores.is_empty() {
        return Some(cores.join(" + "));
    }

    fields()
        .find(|(key, value)| {
            matches!(*key, "model name" | "Processor" | "cpu model") && !value.is_empty()
        })
        .map(|(_, value)| value.to_string())
        .or_else(|| implementer.map(|_| UNKNOWN_ARM.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn arm(cores: &[(&str, &str)]) -> String {
        cores
            .iter()
            .enumerate()
            .map(|(index, (implementer, part))| {
                format!(
                    "processor\t: {index}\nBogoMIPS\t: 108.00\nCPU implementer\t: {implementer}\nCPU architecture: 8\nCPU variant\t: 0x0\nCPU part\t: {part}\nCPU revision\t: 3\n\n"
                )
            })
            .collect()
    }

    #[test]
    fn names_arm_processors_from_their_part_numbers() {
        assert_eq!(
            processor_name(&arm(&[("0x41", "0xd08"), ("0x41", "0xd08")])).as_deref(),
            Some("Cortex-A72")
        );
        assert_eq!(
            processor_name(&arm(&[
                ("0x41", "0xd05"),
                ("0x41", "0xd05"),
                ("0x41", "0xd0b")
            ]))
            .as_deref(),
            Some("Cortex-A55 + Cortex-A76")
        );
        assert_eq!(
            processor_name(&arm(&[("0x99", "0xfff")])).as_deref(),
            Some("ARM")
        );
    }

    #[test]
    fn prefers_the_core_to_the_revision_a_32_bit_system_reports() {
        let cpuinfo = "processor\t: 0\nmodel name\t: ARMv7 Processor rev 4 (v7l)\nCPU implementer\t: 0x41\nCPU part\t: 0xd03\n";

        assert_eq!(processor_name(cpuinfo).as_deref(), Some("Cortex-A53"));
        assert_eq!(
            processor_name(&cpuinfo.replace("0xd03", "0xfff")).as_deref(),
            Some("ARMv7 Processor rev 4 (v7l)")
        );
    }

    #[test]
    fn keeps_the_name_other_processors_give_themselves() {
        assert_eq!(
            processor_name("vendor_id\t: Orchard\nmodel name\t: Orchard(R) Plum(TM) 9000\n")
                .as_deref(),
            Some("Orchard(R) Plum(TM) 9000")
        );
        assert_eq!(processor_name("processor\t: 0\nhart\t: 1\n"), None);
    }
}
