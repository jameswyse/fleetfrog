use std::path::Path;

use crate::disks::HomeDisk;
use crate::process::run_tool;
use crate::protocol::{DiskUseGroup, DiskUseKind, DiskUsePart};

const UNITS: [(&str, f64); 6] = [
    ("PB", 1e15),
    ("TB", 1e12),
    ("GB", 1e9),
    ("MB", 1e6),
    ("kB", 1e3),
    ("B", 1.0),
];

fn parse_size(size: &str) -> Option<u64> {
    let (number, unit) = UNITS
        .iter()
        .find_map(|(suffix, unit)| Some((size.strip_suffix(suffix)?, unit)))?;

    Some((number.parse::<f64>().ok()? * unit) as u64)
}

fn parse_parts(output: &str) -> Vec<DiskUsePart> {
    output
        .lines()
        .filter_map(|line| {
            let (kind, size) = line.split_once('\t')?;
            let name = match kind {
                "Local Volumes" => "Volumes",
                "Build Cache" => "Build cache",
                kind => kind,
            };

            Some(DiskUsePart {
                name: name.into(),
                bytes: parse_size(size).filter(|bytes| *bytes > 0)?,
            })
        })
        .collect()
}

fn group(mut parts: Vec<DiskUsePart>, incomplete: bool) -> DiskUseGroup {
    parts.sort_by_key(|part| std::cmp::Reverse(part.bytes));

    DiskUseGroup {
        kind: DiskUseKind::Containers,
        bytes: parts.iter().map(|part| part.bytes).sum(),
        incomplete,
        parts,
    }
}

pub async fn measure(home: &str, disk: &HomeDisk) -> Option<DiskUseGroup> {
    let docker = async |arguments: &[&str]| run_tool("docker", home, arguments).await.ok();
    let host = docker(&[
        "context",
        "inspect",
        "--format",
        "{{.Endpoints.docker.Host}}",
    ])
    .await?;

    if !host.starts_with("unix://") {
        return None;
    }

    let Some(root) = docker(&["info", "--format", "{{.DockerRootDir}}"]).await else {
        return Some(group(Vec::new(), true));
    };
    let in_virtual_machine = cfg!(target_os = "macos");

    if !in_virtual_machine && !disk.holds(Path::new(root.trim())) {
        return None;
    }

    let used = docker(&["system", "df", "--format", "{{.Type}}\t{{.Size}}"]).await;

    Some(match used {
        Some(output) => group(parse_parts(&output), in_virtual_machine),
        None => group(Vec::new(), true),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_what_docker_says_it_uses() {
        let parts: Vec<(String, u64)> = parse_parts(
            "Images\t12.5GB\nContainers\t0B\nLocal Volumes\t1.25kB\nBuild Cache\t340MB\nNew\tlots\n",
        )
        .into_iter()
        .map(|part| (part.name, part.bytes))
        .collect();

        assert_eq!(
            parts,
            [
                ("Images".into(), 12_500_000_000),
                ("Volumes".into(), 1_250),
                ("Build cache".into(), 340_000_000),
            ]
        );
    }
}
