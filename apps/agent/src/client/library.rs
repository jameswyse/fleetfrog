use super::arguments::Command;
use super::connection::Account;
use crate::{http, hub::tls};
use aws_lc_rs::digest;
use rustix::{
    fs::{AtFlags, Mode, OFlags, linkat, mkdirat, openat, unlinkat},
    io::Errno,
};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Seek, Write};
use std::os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt};
use std::path::{Path, PathBuf};
use url::Url;

const INVALID: &str = "The hub returned an invalid Library transfer.";
const UNREADABLE: &str = "Could not read a local file. Check its path and permissions.";
const CONFLICT: &str =
    "A destination already exists with different contents, or is a link. Choose another folder.";

fn checked_path(name: &str) -> Result<&str, String> {
    for part in name.split('/') {
        let normal=part.chars().filter(|c|!matches!(c,'\u{200c}'..='\u{200f}'|'\u{202a}'..='\u{202e}'|'\u{206a}'..='\u{206f}'|'\u{feff}')).collect::<String>();
        let base = normal
            .split(':')
            .next()
            .unwrap_or_default()
            .trim_end_matches([' ', '.']);
        if matches!(part, "" | "." | "..")
            || part.contains('\\')
            || part.chars().any(char::is_control)
            || base.eq_ignore_ascii_case(".git")
            || base.eq_ignore_ascii_case("git~1")
        {
            return Err(
                "Unsafe file name. Use a relative path outside Git metadata folders.".into(),
            );
        }
    }
    Ok(name)
}

fn open(path: &Path) -> io::Result<File> {
    let file = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)?;
    if !file.metadata()?.is_file() {
        return Err(io::Error::other(UNREADABLE));
    }
    Ok(file)
}

fn digest(file: &mut File) -> io::Result<(u64, String)> {
    file.rewind()?;
    let mut hash = digest::Context::new(&digest::SHA256);
    let mut size = 0;
    let mut buffer = vec![0; 65536];
    loop {
        let n = file.read(&mut buffer)?;
        if n == 0 {
            break;
        }
        size += n as u64;
        hash.update(&buffer[..n]);
    }
    Ok((size, crate::hex(hash.finish().as_ref()).collect()))
}

pub fn checksum(path: &str) -> Result<String, String> {
    open(Path::new(path))
        .and_then(|mut file| digest(&mut file))
        .map(|(_, hash)| hash)
        .map_err(|_| format!("{UNREADABLE} {path}"))
}

struct Upload {
    path: PathBuf,
    identity: (u64, u64),
    size: u64,
    hash: String,
}

fn path_hint(source: &Path) -> String {
    let name = source.file_name().and_then(|name| name.to_str());
    let source_name = super::page::shell_word(&source.to_string_lossy());
    if source.is_dir() {
        let subfolder = super::page::shell_word(name.unwrap_or("pages"));
        format!(
            "Choose where to save the contents of {source_name}. Use --path . for the root of the Library folder or --path {subfolder} for a subfolder."
        )
    } else {
        let name = name.unwrap_or("index.html");
        let folder = source
            .parent()
            .and_then(Path::file_name)
            .and_then(|value| value.to_str())
            .unwrap_or("pages");
        let root = super::page::shell_word(name);
        let nested = super::page::shell_word(&format!("{folder}/{name}"));
        format!(
            "Give the full path for {source_name} inside the Library folder, including the filename. Use --path {root} for the root or --path {nested} for a subfolder."
        )
    }
}

pub fn check_save_path(input: &Value, paths: &[String]) -> Result<(), String> {
    let destination = input["path"].as_str();
    if !input["in"].is_string() || !input["version"].is_number() {
        if destination.is_some() {
            return Err("Use --path only with --in and --version.".into());
        }
        return Ok(());
    }
    let [source] = paths else {
        return Err("Give one file or directory per folder update and use --path to choose its destination.".into());
    };
    let source = Path::new(source);
    let Some(name) = destination else {
        return Err(path_hint(source));
    };
    if name == "." || name.ends_with('/') {
        if !source.is_dir() {
            return Err(path_hint(source));
        }
        if name == "." {
            return Ok(());
        }
    }
    checked_path(name.strip_suffix('/').unwrap_or(name))?;
    Ok(())
}

fn gather(
    path: &Path,
    destination: Option<&Path>,
    files: &mut BTreeMap<String, PathBuf>,
    left: &mut Vec<PathBuf>,
) -> Result<(), String> {
    let metadata = path.symlink_metadata().map_err(|_| UNREADABLE)?;
    if metadata.is_dir() {
        let folder = destination.unwrap_or(Path::new(""));
        for entry in fs::read_dir(path).map_err(|_| UNREADABLE)? {
            let entry = entry.map_err(|_| UNREADABLE)?;
            let kind = entry.file_type().map_err(|_| UNREADABLE)?;
            if entry.file_name().as_encoded_bytes().starts_with(b".")
                || !(kind.is_file() || kind.is_dir())
            {
                left.push(entry.path());
            } else {
                gather(
                    &entry.path(),
                    Some(&folder.join(entry.file_name())),
                    files,
                    left,
                )?;
            }
        }
    } else {
        let key = destination
            .or_else(|| path.file_name().map(Path::new))
            .and_then(Path::to_str)
            .ok_or(UNREADABLE)?;
        checked_path(key)?;
        if files.contains_key(key) {
            return Err(format!("More than one file would be saved as {key}."));
        }
        if !metadata.is_file() {
            return Err(UNREADABLE.into());
        }
        if files.len() >= 1000 {
            return Err("Save up to 1000 files at a time.".into());
        }
        files.insert(key.into(), path.into());
    }
    Ok(())
}

fn address(hub: &str, entry: &Value, prefix: &str) -> Result<Url, String> {
    let url = Url::parse(entry["address"].as_str().ok_or(INVALID)?).map_err(|_| INVALID)?;
    if url.origin().ascii_serialization() != hub
        || !url.path().starts_with(prefix)
        || !url.username().is_empty()
        || url.password().is_some()
        || url.fragment().is_some()
    {
        return Err(INVALID.into());
    }
    Ok(url)
}

fn tls_for(url: &Url) -> Result<Option<rustls::ClientConfig>, String> {
    (url.scheme() == "https")
        .then(|| tls::client_config(None))
        .transpose()
}

fn destination(root: &File, name: &str) -> Result<(File, String), String> {
    let mut folder = root.try_clone().map_err(|_| CONFLICT)?;
    let mut parts = checked_path(name)?.split('/');
    let file = parts.next_back().ok_or(INVALID)?.to_owned();
    for part in parts {
        let flags = OFlags::DIRECTORY | OFlags::NOFOLLOW | OFlags::CLOEXEC;
        let open = || openat(&folder, part, flags, Mode::empty());
        let child = match open() {
            Err(Errno::NOENT) => {
                mkdirat(&folder, part, Mode::RWXU).map_err(|_| CONFLICT)?;
                open()
            }
            result => result,
        };
        folder = child.map_err(|_| CONFLICT)?.into();
    }
    Ok((folder, file))
}

fn matches(file: &mut File, entry: &Value) -> bool {
    digest(file).is_ok_and(|(size, hash)| entry["size"] == size && entry["sha256"] == hash)
}

struct Draft(File, String);
impl Drop for Draft {
    fn drop(&mut self) {
        let _ = unlinkat(&self.0, self.1.as_str(), AtFlags::empty());
    }
}

async fn upload_file(url: &Url, file: &Upload, receipt: &Value) -> Result<(), String> {
    for attempt in 0..2 {
        let source = open(&file.path).map_err(|_| UNREADABLE)?;
        let metadata = source.metadata().map_err(|_| UNREADABLE)?;
        if (metadata.dev(), metadata.ino()) != file.identity {
            return Err("A file changed during upload. Start the save again.".into());
        }
        let response = http::upload(url, tls_for(url)?, source, file.size).await;
        let reply = match response {
            Ok(reply) => reply,
            Err(_) if attempt == 0 => continue,
            Err(_) => return Err("Upload interrupted. Retry with the same --save ID.".into()),
        };
        let progress = serde_json::from_slice::<Value>(&reply.body).ok();
        if attempt == 0 && matches!(reply.status, 502..=504) && progress.is_none() {
            continue;
        }
        if reply.status == 410 {
            return Ok(());
        }
        let unexpected = || {
            json!({"reason":"UnreadableReply","outcome":"Unknown","message":"The file may have been saved. Update fleetfrog to match the hub and retry with the same --save ID."}).to_string()
        };
        if reply.status == 503 {
            return Err(unexpected());
        }
        if reply.status == 409
            && let Some(progress) = progress.as_ref()
            && progress["_tag"] == "LibraryRefused"
            && let Some(reason) = progress["reason"]["_tag"].as_str()
        {
            let mut problem = progress["reason"].clone();
            problem["reason"] = json!(reason);
            problem["message"] = json!(match reason {
                "NameTaken" => format!(
                    "Another file or folder took this name during upload. Check {} before saving again.",
                    problem["id"].as_str().unwrap_or("the destination")
                ),
                "OutOfDate" => "A newer version arrived during upload. Read it before saving again.".to_owned(),
                "NeedsAgreement" => "The folder settings changed during upload. Ask before turning on Keep together.".to_owned(),
                _ => format!("The Library changed during upload ({reason}). Check the destination before saving again."),
            });
            return Err(problem.to_string());
        }
        if !(200..300).contains(&reply.status) {
            return Err(format!(
                "The hub refused a file (HTTP {}). Retry with the same --save ID.",
                reply.status
            ));
        }
        let progress = progress.ok_or_else(unexpected)?;
        if progress["save"] != receipt["save"]
            || progress["item"] != receipt["item"]
            || !matches!(progress["_tag"].as_str(), Some("Saved" | "Uploading"))
        {
            return Err(unexpected());
        }
        return Ok(());
    }
    Err("Retry with the same --save ID.".into())
}

impl Account {
    pub async fn save(
        &self,
        mut input: Value,
        paths: Vec<String>,
        command: &Command,
        replaced: Vec<(&str, &str)>,
    ) -> Result<Value, String> {
        if input["item"].is_string() && input.get("expectedVersion").is_none() {
            let details = self
                .call(
                    "library-show",
                    json!({"item":input["item"],"only":"details"}),
                )
                .await?;
            let current = details["latestVersion"].as_u64().ok_or(INVALID)?;
            eprint!(
                "{} is at version {current}. Save this as version {}? [y/N] ",
                super::page::one_line(details["title"].as_str().unwrap_or("This item")),
                current + 1
            );
            io::stderr()
                .flush()
                .map_err(|_| "Could not show the version.")?;
            let mut confirm = String::new();
            io::stdin()
                .read_line(&mut confirm)
                .map_err(|_| "Could not read confirmation.")?;
            if !matches!(confirm.trim().to_ascii_lowercase().as_str(), "y" | "yes") {
                return Ok(json!({"changed":false}));
            }
            input["expectedVersion"] = json!(current);
        }
        let target = input.as_object_mut().and_then(|args| args.remove("path"));
        let destination = target
            .as_ref()
            .and_then(Value::as_str)
            .map(|name| Path::new(if name == "." { "" } else { name }));
        let mut files = BTreeMap::new();
        let mut left = Vec::new();
        for source in paths {
            gather(Path::new(&source), destination, &mut files, &mut left)?;
        }
        if files.is_empty() {
            return Err("No files to save.".into());
        }
        let files = files
            .into_iter()
            .map(|(key, path)| {
                let mut source = open(&path).map_err(|_| UNREADABLE)?;
                let metadata = source.metadata().map_err(|_| UNREADABLE)?;
                let identity = (metadata.dev(), metadata.ino());
                let (size, hash) = digest(&mut source).map_err(|_| UNREADABLE)?;
                Ok((
                    key,
                    Upload {
                        path,
                        size,
                        hash,
                        identity,
                    },
                ))
            })
            .collect::<Result<BTreeMap<_, _>, String>>()?;
        input["files"] = Value::Array(
            files
                .iter()
                .map(|(name, file)| json!({"path":name,"size":file.size,"sha256":file.hash}))
                .collect(),
        );
        let mut retry = json!({"save":input["save"]});
        if let Some(project) = input.get("project") {
            retry["project"] = project.clone();
        }
        if let Some(version) = input.get("expectedVersion") {
            retry["expectedVersion"] = version.clone();
            retry["item"] = input["item"].clone();
        }
        let options = command
            .fields
            .iter()
            .filter(|field| matches!(field.key.as_str(), "save" | "expectedVersion"))
            .filter_map(|field| Some((field.flag.clone(), retry.get(&field.key)?)))
            .collect();
        super::retry::keep(&retry, options, replaced);
        let mut answer = self.call("library-save", input.clone()).await?;
        let uploads = answer["uploads"].as_array().ok_or(INVALID)?;
        if !uploads.is_empty() {
            let receipt = &answer["receipt"];
            if !super::retry::for_person() {
                let _ = writeln!(io::stderr(), "{}", receipt);
            }
            for upload in uploads {
                let url = address(&self.hub, upload, "/library-uploads/")?;
                let file = files
                    .get(upload["path"].as_str().ok_or(INVALID)?)
                    .ok_or(INVALID)?;
                upload_file(&url, file, receipt).await?;
            }
            let saved = self.call("library-save", input).await?;
            if saved["receipt"]["item"].is_null() {
                let similar = answer.get_mut("similar").map(Value::take);
                answer = saved;
                if let Some(similar) = similar {
                    answer["similar"] = similar;
                }
            } else {
                for key in ["receipt", "version", "link"] {
                    answer[key] = saved[key].clone();
                }
            }
        }
        if answer["receipt"]["status"] != "SavedToLibrary" {
            return Err("Save incomplete. Retry with the same --save ID.".into());
        }
        if let Some(fields) = answer.as_object_mut() {
            fields.remove("uploads");
            fields.remove("expiresAt");
        }
        let mut output = answer;
        if destination.is_some()
            && let Some(saved) = output["files"].as_array_mut()
        {
            for (file, path) in saved.iter_mut().zip(files.keys()) {
                file["path"] = json!(path);
            }
        }
        if let Some(similar) = output.get_mut("similar").and_then(Value::as_object_mut) {
            similar.remove("advice");
        }
        if !left.is_empty() {
            output["leftOut"] = json!(left);
        }
        Ok(output)
    }

    pub async fn download(&self, input: Value, folder: Option<&String>) -> Result<Value, String> {
        let key = if input.get("id").is_some() {
            "id"
        } else {
            "item"
        };
        let item = input[key]
            .as_str()
            .filter(|s| crate::config::is_uuid(s))
            .ok_or(INVALID)?;
        let root =
            std::path::absolute(folder.map_or(item, String::as_str)).map_err(|_| CONFLICT)?;
        let result = self.call("library-download", input).await?;
        let entries = result["files"].as_array().ok_or(INVALID)?;
        fs::DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(&root)
            .map_err(|_| CONFLICT)?;
        let folder = OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW)
            .open(&root)
            .map_err(|_| CONFLICT)?;
        let mut waiting = Vec::new();
        let mut files = Vec::new();
        let mut missing = Vec::new();
        for entry in entries {
            let name = entry["path"].as_str().ok_or(INVALID)?;
            let (parent, leaf) = destination(&folder, name)?;
            match openat(
                &parent,
                leaf.as_str(),
                OFlags::CLOEXEC | OFlags::NOFOLLOW | OFlags::NONBLOCK,
                Mode::empty(),
            ) {
                Ok(fd) => {
                    let mut file = File::from(fd);
                    if !file.metadata().is_ok_and(|m| m.is_file()) || !matches(&mut file, entry) {
                        return Err(CONFLICT.into());
                    }
                    files.push(name);
                }
                Err(Errno::NOENT) if entry["missing"] == true || entry["deleted"] == true => {
                    missing.push(name)
                }
                Err(Errno::NOENT) => waiting.push((name, entry)),
                _ => return Err(CONFLICT.into()),
            }
        }
        for (name, entry) in waiting {
            let url = address(&self.hub, entry, "/library-downloads/")?;
            let (parent, leaf) = destination(&folder, name)?;
            let name_part = format!(".{}.fleetfrog", crate::random_suffix());
            let mut file = File::from(
                openat(
                    &parent,
                    name_part.as_str(),
                    OFlags::CREATE | OFlags::EXCL | OFlags::RDWR | OFlags::CLOEXEC,
                    Mode::RUSR | Mode::WUSR,
                )
                .map_err(|_| "Could not write a file in the destination folder.")?,
            );
            let draft = Draft(parent, name_part);
            let size = entry["size"].as_u64().ok_or(INVALID)?;
            match http::download(&url, tls_for(&url)?, &mut file, size)
                .await
                .map_err(|_| "Download interrupted. Try again.")?
            {
                404 => return Err("A download address expired or the file is unavailable. Try the download again.".into()),
                200 if matches(&mut file, entry) => {
                    linkat(&draft.0,draft.1.as_str(),&draft.0,leaf.as_str(),AtFlags::empty()).map_err(|_| CONFLICT)?;
                    files.push(name);
                }
                200 => return Err("A downloaded file did not match its checksum.".into()),
                status => return Err(format!("Download failed (HTTP {status}).")),
            }
        }
        let title = if key == "id" { "name" } else { "title" };
        let mut output = json!({(key):result[key],(title):result[title],"version":result["version"],"link":result["link"],"folder":root,"files":files});
        if let Some(archived) = result.get("archived") {
            output["archived"] = archived.clone();
        }
        if !missing.is_empty() {
            output["missing"] = json!(missing);
        }
        Ok(output)
    }
}
