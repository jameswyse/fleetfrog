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
                "Build Cache" => return None,
                "Local Volumes" => "Volumes",
                kind => kind,
            };

            Some(DiskUsePart {
                name: name.into(),
                bytes: parse_size(size).filter(|bytes| *bytes > 0)?,
            })
        })
        .collect()
}

fn parse_unshared_build_cache(output: &str) -> Option<DiskUsePart> {
    let bytes = output
        .lines()
        .filter_map(|line| line.strip_prefix("false\t"))
        .filter_map(parse_size)
        .sum();

    (bytes > 0).then(|| DiskUsePart {
        name: "Build cache".into(),
        bytes,
    })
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

    let (used, build_cache) = tokio::join!(
        docker(&["system", "df", "--format", "{{.Type}}\t{{.Size}}"]),
        docker(&[
            "system",
            "df",
            "-v",
            "--format",
            "{{range .BuildCache}}{{.Shared}}\t{{.Size}}\n{{end}}",
        ]),
    );
    let incomplete = in_virtual_machine || used.is_none() || build_cache.is_none();
    let mut parts = parse_parts(&used.unwrap_or_default());

    parts.extend(parse_unshared_build_cache(&build_cache.unwrap_or_default()));

    Some(group(parts, incomplete))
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
            [("Images".into(), 12_500_000_000), ("Volumes".into(), 1_250),]
        );
    }

    #[test]
    fn counts_build_cache_that_images_share_only_with_the_images() {
        let part = parse_unshared_build_cache("true\t2GB\nfalse\t340MB\nfalse\t60MB\n").unwrap();

        assert_eq!(part.bytes, 400_000_000);
        assert!(parse_unshared_build_cache("true\t2GB\n").is_none());
    }
}
