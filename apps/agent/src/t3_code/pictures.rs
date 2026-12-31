use std::collections::HashSet;
use std::path::Path;

use base64::Engine;
use base64::engine::general_purpose::STANDARD;

use crate::files::{create_private_folder, replace_private};
use crate::{paths, sha256_hex, store};

const SIGNATURE: [u8; 8] = *b"\x89PNG\r\n\x1a\n";
const LARGEST: usize = 64 * 1024;
const HASH_LENGTH: usize = 64;

pub fn folder() -> String {
    paths::join(&store::data_directory(), "t3-project-icons")
}

pub fn decode(encoded: &str) -> Option<Vec<u8>> {
    if encoded.len() > LARGEST.div_ceil(3) * 4 {
        return None;
    }

    let picture = STANDARD.decode(encoded).ok()?;

    (picture.len() <= LARGEST && picture.starts_with(&SIGNATURE)).then_some(picture)
}

pub fn save(folder: &str, picture: &[u8]) -> std::io::Result<String> {
    let path = paths::join(folder, &format!("{}.png", sha256_hex(picture)));

    if std::fs::read(&path).is_ok_and(|saved| saved == picture) {
        return Ok(path);
    }

    create_private_folder(folder)?;
    replace_private(&path, picture)?;
    Ok(path)
}

pub fn saved_hash<'a>(folder: &str, path: &'a str) -> Option<&'a str> {
    let path = Path::new(path);
    let hash = path.file_name()?.to_str()?.strip_suffix(".png")?;

    (path.parent()? == Path::new(folder)
        && hash.len() == HASH_LENGTH
        && hash
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte)))
    .then_some(hash)
}

pub fn delete_unused(folder: &str, used: &HashSet<&str>) -> std::io::Result<()> {
    let entries = match std::fs::read_dir(folder) {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        entries => entries?,
    };

    for entry in entries {
        let path = entry?.path();
        let Some(path) = path.to_str() else {
            continue;
        };

        if saved_hash(folder, path).is_some() && !used.contains(path) {
            std::fs::remove_file(path)?;
        }
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use std::os::unix::fs::PermissionsExt;

    use super::*;
    use crate::test_support::Sandbox;

    fn png(contents: &str) -> Vec<u8> {
        [&SIGNATURE[..], contents.as_bytes()].concat()
    }

    #[test]
    fn accepts_only_small_png_pictures() {
        let picture = png("apple");
        let largest = [&SIGNATURE[..], &vec![0; LARGEST - SIGNATURE.len()]].concat();
        let too_large = [&largest[..], &[0]].concat();

        assert_eq!(decode(&STANDARD.encode(&picture)), Some(picture));
        assert_eq!(decode(&STANDARD.encode(&largest)), Some(largest));
        assert_eq!(decode(&STANDARD.encode(&too_large)), None);
        assert_eq!(decode(&STANDARD.encode("<svg/>")), None);
        assert_eq!(decode("not base64"), None);
    }

    #[test]
    fn keeps_private_pictures_until_no_project_uses_them() {
        let home = Sandbox::new();
        let folder = home.path("data/t3-project-icons");
        let apple = save(&folder, &png("apple")).unwrap();
        let pear = save(&folder, &png("pear")).unwrap();
        let someone_elses = home.path("data/t3-project-icons/notes.png");

        std::fs::write(&someone_elses, "").unwrap();
        assert_eq!(save(&folder, &png("apple")).unwrap(), apple);
        assert_eq!(
            std::fs::metadata(&folder).unwrap().permissions().mode() & 0o777,
            0o700
        );
        assert_eq!(
            std::fs::metadata(&apple).unwrap().permissions().mode() & 0o777,
            0o600
        );

        delete_unused(&folder, &HashSet::from([pear.as_str()])).unwrap();

        assert!(!Path::new(&apple).exists());
        assert!(Path::new(&pear).exists());
        assert!(Path::new(&someone_elses).exists());
        assert_eq!(saved_hash(&folder, &home.path("elsewhere.png")), None);
        delete_unused(&home.path("missing"), &HashSet::new()).unwrap();
    }
}
