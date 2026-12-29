use super::{CHANGED, Stamp};
use rustix::{
    fs::{AtFlags, Mode, OFlags, RenameFlags, openat, renameat_with, unlinkat},
    io::Errno,
};
use std::fs::File;

const CREATE: &str = "Couldn't check the receiving folder. Choose a writable folder.";
const CLEANUP: &str = "Couldn't remove a temporary file from the receiving folder.";

pub(super) fn message(error: Errno, flags: RenameFlags) -> &'static str {
    if matches!(error, Errno::INVAL | Errno::NOSYS | Errno::OPNOTSUPP) || error == Errno::NOTSUP {
        if flags == RenameFlags::EXCHANGE {
            "This disk can't replace files safely. Choose another folder."
        } else {
            "This disk can't save new files safely. Choose another folder."
        }
    } else {
        CHANGED
    }
}

fn temporary(dir: &File, name: &str) -> Result<File, &'static str> {
    openat(
        dir,
        name,
        OFlags::CREATE | OFlags::EXCL | OFlags::WRONLY | OFlags::NOFOLLOW | OFlags::CLOEXEC,
        Mode::RUSR | Mode::WUSR,
    )
    .map(File::from)
    .map_err(|_| CREATE)
}

fn remove(dir: &File, name: &str, file: &File) -> Result<(), &'static str> {
    let actual = super::open(dir, name).map_err(|_| CLEANUP)?;
    if !super::same_file(file, &actual) {
        return Err(CLEANUP);
    }
    unlinkat(dir, name, AtFlags::empty()).map_err(|_| CLEANUP)
}

fn probe(
    dir: &File,
    flags: RenameFlags,
    rename: impl FnOnce(&str, &str) -> Result<(), Errno>,
) -> Result<(), &'static str> {
    let name = || format!(".fleetfrog-{}", crate::actions::trash::random_uuid());
    let a = name();
    let b = name();
    let first = temporary(dir, &a)?;
    let second = if flags == RenameFlags::EXCHANGE {
        match temporary(dir, &b) {
            Ok(file) => Some(file),
            Err(e) => {
                remove(dir, &a, &first)?;
                return Err(e);
            }
        }
    } else {
        None
    };
    let result = rename(&a, &b);
    let (first_name, second_name) = if result.is_ok() { (&b, &a) } else { (&a, &b) };
    let cleanup = remove(dir, first_name, &first);
    if let Some(file) = second {
        remove(dir, second_name, &file)?;
    }
    cleanup?;
    result.map_err(|e| message(e, flags))
}

pub(super) fn check(dir: &File, stamps: &[Option<Stamp>]) -> Result<(), String> {
    let try_rename = |flags| {
        probe(dir, flags, |from, to| {
            renameat_with(dir, from, dir, to, flags)
        })
    };
    if stamps.iter().any(Option::is_none) {
        try_rename(RenameFlags::NOREPLACE)?;
    }
    if stamps.iter().any(Option::is_some) {
        try_rename(RenameFlags::EXCHANGE)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::Sandbox;
    #[test]
    fn probes_both_operations_without_leaving_files() {
        let home = Sandbox::new();
        let dir = File::open(home.path("")).unwrap();
        for flags in [RenameFlags::NOREPLACE, RenameFlags::EXCHANGE] {
            probe(&dir, flags, |from, to| {
                renameat_with(&dir, from, &dir, to, flags)
            })
            .unwrap();
            assert_eq!(std::fs::read_dir(home.path("")).unwrap().count(), 0);
            for e in [Errno::INVAL, Errno::NOSYS, Errno::OPNOTSUPP, Errno::NOTSUP] {
                let error = probe(&dir, flags, |_, _| Err(e)).unwrap_err();
                assert_eq!(std::fs::read_dir(home.path("")).unwrap().count(), 0);
                assert!(error.contains(if flags == RenameFlags::EXCHANGE {
                    "replace files safely"
                } else {
                    "save new files safely"
                }));
            }
            assert_eq!(message(Errno::EXIST, flags), CHANGED);
        }
    }
}
