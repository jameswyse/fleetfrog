use std::io::Write;
use std::sync::OnceLock;

const ROTATE_AT_BYTES: u64 = 1024 * 1024;

static LOG: OnceLock<String> = OnceLock::new();

pub fn log_to(path: String) {
    let _ = LOG.set(path);
}

pub fn write_log(line: &str) -> bool {
    let Some(path) = LOG.get() else {
        return false;
    };

    if std::fs::metadata(path).is_ok_and(|log| log.len() >= ROTATE_AT_BYTES) {
        let _ = std::fs::rename(path, format!("{path}.1"));
    }

    let _ = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)
        .and_then(|mut log| log.write_all(format!("{line}\r\n").as_bytes()));

    true
}
