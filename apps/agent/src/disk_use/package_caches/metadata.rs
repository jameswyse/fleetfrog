use std::path::Path;

#[derive(Clone, Copy)]
pub(super) enum Format {
    Mirror,
    Legacy,
    Release,
}

#[derive(Clone, Copy)]
pub(super) enum Layout {
    Private,
    Descriptor,
    Registries(Format),
    Packages(Format),
    Scope(Format),
    Versions,
    Unknown,
}

fn digits(value: &str) -> bool {
    !value.is_empty() && value.bytes().all(|byte| byte.is_ascii_digit())
}

fn registry(name: &str) -> bool {
    name.strip_prefix("https%3A+")
        .or_else(|| name.strip_prefix("http%3A+"))
        .is_some_and(|host| !host.is_empty())
        || (name.len() == 64 && name.bytes().all(|byte| byte.is_ascii_hexdigit()))
}

fn mirror(name: &str) -> Layout {
    match name {
        "metadata" | "metadata-full" | "metadata-full-filtered" | "metadata-pnpr" => {
            Layout::Registries(Format::Mirror)
        }
        "metadata-pnpr-records" => Layout::Registries(Format::Release),
        _ => Layout::Unknown,
    }
}

pub(super) fn layout(cache: &Path, folder: &Path) -> Option<Layout> {
    let mut parts = folder.strip_prefix(cache).ok()?.iter();
    let first = parts.next()?.to_str()?;
    let versioned = first.strip_prefix('v').is_some_and(digits);
    let name = if versioned {
        parts.next()?.to_str()?
    } else {
        first
    };
    if !name.starts_with("metadata") {
        return None;
    }
    let mut layout = match (first, name) {
        ("v11" | "v12", "metadata-private") => Layout::Private,
        ("v11" | "v12", _) => mirror(name),
        (
            _,
            "metadata" | "metadata-full" | "metadata-v1.1" | "metadata-v1.2" | "metadata-v1.3"
            | "metadata-full-v1.3" | "metadata-ff-v1.3",
        ) if !versioned => Layout::Registries(Format::Legacy),
        _ => Layout::Unknown,
    };
    for part in parts {
        let Some(name) = part.to_str().filter(|name| !name.starts_with('.')) else {
            return Some(Layout::Unknown);
        };
        layout = match layout {
            Layout::Private => Layout::Descriptor,
            Layout::Descriptor => mirror(name),
            Layout::Registries(format) if first != "v12" || registry(name) => {
                Layout::Packages(format)
            }
            Layout::Packages(format) if name.starts_with('@') => Layout::Scope(format),
            Layout::Packages(Format::Release) | Layout::Scope(Format::Release) => Layout::Versions,
            _ => Layout::Unknown,
        };
    }
    Some(layout)
}

fn permanent_name(name: &str) -> Option<&str> {
    if let Some((file, suffix)) = name.rsplit_once("_tmp_")
        && (digits(suffix)
            || suffix
                .split_once('_')
                .is_some_and(|(pid, thread)| digits(pid) && digits(thread)))
    {
        return Some(file);
    }
    let Some(temp) = name.strip_suffix(".tmp") else {
        return Some(name);
    };
    let (temp, counter) = temp.rsplit_once('.')?;
    let (name, pid) = temp.rsplit_once('.')?;
    (digits(pid) && digits(counter)).then_some(name)
}

impl Layout {
    pub(super) fn accepts(self, name: &std::ffi::OsStr) -> bool {
        let Some(name) = name.to_str().and_then(permanent_name) else {
            return false;
        };
        if name.starts_with('.') || name.contains(char::is_whitespace) {
            return false;
        }
        match self {
            Self::Packages(Format::Mirror) | Self::Scope(Format::Mirror) => {
                name.ends_with(".jsonl")
            }
            Self::Packages(Format::Legacy) | Self::Scope(Format::Legacy) => name.ends_with(".json"),
            Self::Versions => name
                .strip_suffix(".json")
                .and_then(|base| {
                    base.strip_suffix(".gated")
                        .unwrap_or(base)
                        .rsplit_once("+r")
                })
                .is_some_and(|(version, revision)| !version.is_empty() && digits(revision)),
            _ => false,
        }
    }
}

pub(super) fn move_files(folder: &Path) -> String {
    format!(
        "Check {}. Move your files out of the pnpm cache, then scan again.",
        folder.display()
    )
}
