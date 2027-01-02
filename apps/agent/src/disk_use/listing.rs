use std::collections::BTreeSet;
use std::ffi::OsString;
use std::fs::{File, OpenOptions};
use std::io;
use std::ops::ControlFlow;
use std::os::fd::{AsRawFd, RawFd};
use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
use std::path::Path;
use std::sync::{Mutex, MutexGuard, PoisonError};

static OPEN_FOLDERS: Mutex<BTreeSet<RawFd>> = Mutex::new(BTreeSet::new());

pub fn open_folders_while_none_opens_or_closes() -> MutexGuard<'static, BTreeSet<RawFd>> {
    OPEN_FOLDERS.lock().unwrap_or_else(PoisonError::into_inner)
}

pub struct FileSize {
    pub bytes: u64,
    pub private_bytes: Option<u64>,
    pub shared_id: Option<u64>,
    pub modified_seconds: i64,
    pub modified_nanos: i64,
    pub inode: u64,
    pub logical_bytes: u64,
    pub linked: bool,
    pub changed: (i64, i64),
}

pub enum Entry {
    Folder(OsString),
    File { name: OsString, size: FileSize },
    Unreadable,
}

pub struct Folder {
    file: Option<File>,
    pub device: u64,
    pub owner: u32,
    pub own_bytes: u64,
    pub modified_seconds: i64,
}

impl Folder {
    pub fn open(path: &Path) -> io::Result<Folder> {
        let mut open = open_folders_while_none_opens_or_closes();
        let file = OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW)
            .open(path)?;
        let metadata = file.metadata()?;
        open.insert(file.as_raw_fd());

        Ok(Folder {
            device: metadata.dev(),
            owner: metadata.uid(),
            own_bytes: metadata.blocks() * 512,
            modified_seconds: metadata.mtime(),
            file: Some(file),
        })
    }

    pub fn list(&self, each: impl FnMut(Entry) -> ControlFlow<()>) -> io::Result<()> {
        match &self.file {
            Some(file) => system::list(file, each),
            None => Ok(()),
        }
    }
}

impl Drop for Folder {
    fn drop(&mut self) {
        let mut open = open_folders_while_none_opens_or_closes();
        if let Some(file) = self.file.take() {
            open.remove(&file.as_raw_fd());
        }
    }
}

#[cfg(not(target_os = "macos"))]
mod system {
    use super::*;
    use std::os::fd::AsRawFd;

    fn read(entry: &std::fs::DirEntry) -> io::Result<Entry> {
        if entry.file_type()?.is_dir() {
            return Ok(Entry::Folder(entry.file_name()));
        }

        let metadata = entry.metadata()?;
        let bytes = metadata.blocks() * 512;

        Ok(Entry::File {
            name: entry.file_name(),
            size: FileSize {
                bytes,
                private_bytes: Some(if metadata.nlink() > 1 { 0 } else { bytes }),
                shared_id: (metadata.nlink() > 1).then(|| metadata.ino()),
                modified_seconds: metadata.mtime(),
                modified_nanos: metadata.mtime_nsec(),
                inode: metadata.ino(),
                logical_bytes: metadata.len(),
                linked: metadata.nlink() > 1,
                changed: (metadata.ctime(), metadata.ctime_nsec()),
            },
        })
    }

    pub fn list(folder: &File, mut each: impl FnMut(Entry) -> ControlFlow<()>) -> io::Result<()> {
        for entry in std::fs::read_dir(format!("/proc/self/fd/{}", folder.as_raw_fd()))? {
            let entry = match read(&entry?) {
                Err(error) if error.kind() == io::ErrorKind::NotFound => continue,
                read => read.unwrap_or(Entry::Unreadable),
            };

            if each(entry).is_break() {
                break;
            }
        }

        Ok(())
    }
}

#[cfg(target_os = "macos")]
mod system {
    use super::*;
    use std::os::fd::AsRawFd;
    use std::os::unix::ffi::OsStringExt;

    const BUFFER_BYTES: usize = 128 * 1024;
    const FOLDER: u32 = 2;
    const ATTR_CMN_ERROR: libc::attrgroup_t = 0x2000_0000;
    const EF_IS_SPARSE: u64 = 0x10;

    struct Record<'a> {
        bytes: &'a [u8],
        at: usize,
    }

    impl Record<'_> {
        fn take<const LENGTH: usize>(&mut self) -> [u8; LENGTH] {
            let value = self.bytes[self.at..self.at + LENGTH].try_into().unwrap();

            self.at += LENGTH;
            value
        }

        fn take_u32(&mut self) -> u32 {
            u32::from_ne_bytes(self.take())
        }

        fn take_u64(&mut self) -> u64 {
            u64::from_ne_bytes(self.take())
        }

        fn take_name(&mut self) -> OsString {
            let start = self.at + self.take_u32() as usize;
            let length = self.take_u32() as usize;

            OsString::from_vec(self.bytes[start..start + length.saturating_sub(1)].to_vec())
        }
    }

    fn read(bytes: &[u8]) -> Entry {
        let mut record = Record { bytes, at: 0 };

        record.take::<16>();

        let attributes = record.take_u32();
        let tells_clones = attributes & libc::ATTR_CMNEXT_CLONEID != 0;
        let failure = record.take_u32();
        let name = record.take_name();
        let kind = record.take_u32();

        if failure != 0 {
            return Entry::Unreadable;
        }

        if kind == FOLDER {
            return Entry::Folder(name);
        }

        let modified_seconds = record.take_u64() as i64;
        let modified_nanos = record.take_u64() as i64;
        let changed_seconds = record.take_u64() as i64;
        let changed_nanos = record.take_u64() as i64;
        let inode = record.take_u64();

        let links = record.take_u32();
        let logical_bytes = record.take_u64();
        let bytes = record.take_u64();
        let private_bytes = record.take_u64();
        let clone_id = record.take_u64();
        let flags = record.take_u64();
        let pending_allocation =
            flags & EF_IS_SPARSE != 0 && bytes >= logical_bytes && private_bytes < bytes;
        let shares_every_block = links > 1 || (private_bytes == 0 && bytes > 0);

        Entry::File {
            name,
            size: FileSize {
                bytes: if tells_clones && !shares_every_block && !pending_allocation {
                    private_bytes
                } else {
                    bytes
                },
                private_bytes: if links > 1 || bytes == 0 {
                    Some(0)
                } else {
                    (attributes & libc::ATTR_CMNEXT_PRIVATESIZE != 0 && !pending_allocation)
                        .then_some(private_bytes)
                },
                shared_id: (tells_clones && shares_every_block).then_some(clone_id),
                modified_seconds,
                modified_nanos,
                inode,
                logical_bytes,
                linked: links > 1,
                changed: (changed_seconds, changed_nanos),
            },
        }
    }

    pub fn list(folder: &File, mut each: impl FnMut(Entry) -> ControlFlow<()>) -> io::Result<()> {
        let mut wanted = libc::attrlist {
            bitmapcount: libc::ATTR_BIT_MAP_COUNT,
            reserved: 0,
            commonattr: libc::ATTR_CMN_RETURNED_ATTRS
                | ATTR_CMN_ERROR
                | libc::ATTR_CMN_NAME
                | libc::ATTR_CMN_OBJTYPE
                | libc::ATTR_CMN_MODTIME
                | libc::ATTR_CMN_CHGTIME
                | libc::ATTR_CMN_FILEID,
            volattr: 0,
            dirattr: 0,
            fileattr: libc::ATTR_FILE_LINKCOUNT
                | libc::ATTR_FILE_TOTALSIZE
                | libc::ATTR_FILE_ALLOCSIZE,
            forkattr: libc::ATTR_CMNEXT_PRIVATESIZE
                | libc::ATTR_CMNEXT_CLONEID
                | libc::ATTR_CMNEXT_EXT_FLAGS,
        };
        let mut buffer = vec![0_u8; BUFFER_BYTES];

        loop {
            let count = unsafe {
                libc::getattrlistbulk(
                    folder.as_raw_fd(),
                    (&raw mut wanted).cast(),
                    buffer.as_mut_ptr().cast(),
                    buffer.len(),
                    u64::from(libc::FSOPT_ATTR_CMN_EXTENDED | libc::FSOPT_PACK_INVAL_ATTRS),
                )
            };

            match count {
                0 => return Ok(()),
                count if count < 0 => return Err(io::Error::last_os_error()),
                _ => {}
            }

            let mut start = 0;

            for _ in 0..count {
                let length =
                    u32::from_ne_bytes(buffer[start..start + 4].try_into().unwrap()) as usize;

                if each(read(&buffer[start + 4..start + length])).is_break() {
                    return Ok(());
                }

                start += length;
            }
        }
    }
}
