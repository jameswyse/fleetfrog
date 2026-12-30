use super::super::access::{key_file, legacy_path};
use std::{fs::File, io, os::unix::fs::FileExt};

pub(super) fn check(path: &str, file: &File) -> Result<(), String> {
    if legacy_path(path)
        || key_file(path) && !presentation(file).map_err(|_| super::unreadable(path))?
    {
        return Err(format!(
            "Update the receiving agent before sending. It can't receive {path}."
        ));
    }
    Ok(())
}

fn presentation(file: &File) -> io::Result<bool> {
    let mut buffer = [0; 8192];
    let len = file.metadata()?.len().min(buffer.len() as u64) as usize;
    file.read_exact_at(&mut buffer[..len], 0)?;
    let data = String::from_utf8_lossy(&buffer[..len]);
    for marker in [
        "PRIVATE KEY-----",
        "PRIVATE KEY BLOCK-----",
        "PuTTY-User-Key-File-",
        "AGE-SECRET-KEY-",
        "openssh-key-v1",
        "aws_secret_access_key",
        "\"refresh_token\"",
        "\"private_key\"",
        "\"access_token\"",
        "\"client_secret\"",
        "\"certificatePem\"",
        "\"agentUrl\"",
    ] {
        if data.contains(marker) {
            return Ok(false);
        }
    }
    if !buffer.starts_with(b"PK\x03\x04") {
        return Ok(false);
    }
    match zip(file) {
        Ok(valid) => Ok(valid),
        Err(error) => match error.into_kind() {
            rawzip::ErrorKind::IO(e) => Err(e),
            _ => Ok(false),
        },
    }
}

fn zip(file: &File) -> Result<bool, rawzip::Error> {
    let mut buffer = vec![0; rawzip::RECOMMENDED_BUFFER_SIZE];
    let archive = rawzip::ZipArchive::from_file(file.try_clone()?, &mut buffer)?;
    if archive.end_offset() != file.metadata()?.len() {
        return Ok(false);
    }
    let mut entries = archive.entries(&mut buffer);
    let mut count = 0;
    while let Some(entry) = entries.next_entry()? {
        archive.get_entry(entry.wayfinder())?;
        count += 1;
    }
    Ok(count > 0 && count == archive.entries_hint())
}
