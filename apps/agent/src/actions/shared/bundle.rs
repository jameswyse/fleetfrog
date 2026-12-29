use std::io;
use std::path::Path;
use std::process::Stdio;

use crate::process::tool_command;

pub fn git(directory: &Path, args: &[&str]) -> io::Result<Vec<u8>> {
    let result = tool_command(
        "git",
        directory
            .to_str()
            .ok_or_else(|| io::Error::other("Git needs a UTF-8 path."))?,
    )
    .into_std()
    .env("GIT_NO_LAZY_FETCH", "1")
    .env("GIT_NO_REPLACE_OBJECTS", "1")
    .env("GIT_ALLOW_PROTOCOL", "")
    .args([
        "-c",
        "gc.auto=0",
        "-c",
        "maintenance.auto=false",
        "-c",
        "transfer.fsckObjects=true",
        "-c",
        "core.fsmonitor=false",
        "-c",
        "core.hooksPath=/dev/null",
    ])
    .args(args)
    .stdin(Stdio::null())
    .output()?;
    if !result.status.success() {
        return Err(io::Error::other(format!(
            "Git couldn't prepare the archive. {}",
            String::from_utf8_lossy(&result.stderr).trim()
        )));
    }
    Ok(result.stdout)
}

pub fn create(checkout: &Path, bundle: &Path) -> io::Result<String> {
    let missing = git(
        checkout,
        &[
            "fsck",
            "--connectivity-only",
            "--unreachable",
            "--no-reflogs",
            "--no-progress",
        ],
    )?;
    for line in String::from_utf8_lossy(&missing).lines() {
        if let Some(id) = line.strip_prefix("unreachable commit ") {
            git(
                checkout,
                &[
                    "update-ref",
                    &format!("refs/fleetfrog/archive/commits/{id}"),
                    id,
                    "",
                ],
            )?;
        }
    }
    let stashes = git(checkout, &["stash", "list", "--format=%H"])?;
    for (index, id) in String::from_utf8_lossy(&stashes).lines().enumerate() {
        git(
            checkout,
            &[
                "update-ref",
                &format!("refs/fleetfrog/archive/stashes/{index}"),
                id,
                "",
            ],
        )?;
    }
    let path = bundle
        .to_str()
        .ok_or_else(|| io::Error::other("Git needs a UTF-8 path."))?;
    git(checkout, &["bundle", "create", path, "--all", "HEAD"])?;
    let format = git(checkout, &["rev-parse", "--show-object-format"])?;
    Ok(String::from_utf8_lossy(&format).trim().to_owned())
}

pub fn verify(bundle: &Path, verification: &Path, format: &str) -> io::Result<()> {
    let path = bundle
        .to_str()
        .ok_or_else(|| io::Error::other("Git needs a UTF-8 path."))?;
    git(
        verification,
        &[
            "init",
            "--bare",
            "--template=",
            &format!("--object-format={format}"),
        ],
    )?;
    git(verification, &["bundle", "unbundle", path])?;
    git(verification, &["fsck", "--full", "--no-progress"])?;
    Ok(())
}
