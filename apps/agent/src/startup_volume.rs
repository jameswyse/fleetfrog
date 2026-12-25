use std::ffi::{c_char, c_void};
use std::ptr::{null, null_mut};

use crate::disks::StartupVolume;

type Reference = *const c_void;

#[link(name = "CoreFoundation", kind = "framework")]
unsafe extern "C" {
    static kCFURLVolumeAvailableCapacityForImportantUsageKey: Reference;
    static kCFURLVolumeNameKey: Reference;

    fn CFURLCreateFromFileSystemRepresentation(
        allocator: Reference,
        path: *const u8,
        length: isize,
        is_directory: u8,
    ) -> Reference;
    fn CFURLCopyResourcePropertyForKey(
        url: Reference,
        key: Reference,
        value: *mut Reference,
        error: *mut Reference,
    ) -> u8;
    fn CFNumberGetValue(number: Reference, kind: isize, value: *mut c_void) -> u8;
    fn CFStringGetCString(string: Reference, buffer: *mut c_char, size: isize, encoding: u32)
    -> u8;
    fn CFRelease(object: Reference);
}

const SIGNED_64_BIT: isize = 4;
const UTF_8: u32 = 0x0800_0100;
const LONGEST_NAME: usize = 1024;

struct Owned(Reference);

impl Owned {
    fn new(created: Reference) -> Option<Owned> {
        (!created.is_null()).then(|| Owned(created))
    }
}

impl Drop for Owned {
    fn drop(&mut self) {
        unsafe { CFRelease(self.0) }
    }
}

fn read_property(url: &Owned, key: Reference) -> Option<Owned> {
    let mut value = null();

    let read = unsafe { CFURLCopyResourcePropertyForKey(url.0, key, &mut value, null_mut()) };

    Owned::new(value).filter(|_| read != 0)
}

pub fn read_startup_volume(home: &str) -> StartupVolume {
    let url = unsafe {
        CFURLCreateFromFileSystemRepresentation(null(), home.as_ptr(), home.len() as isize, 1)
    };
    let Some(url) = Owned::new(url) else {
        return StartupVolume::default();
    };
    let (capacity_key, name_key) = unsafe {
        (
            kCFURLVolumeAvailableCapacityForImportantUsageKey,
            kCFURLVolumeNameKey,
        )
    };

    StartupVolume {
        name: read_property(&url, name_key).and_then(|name| {
            let mut buffer = [0u8; LONGEST_NAME];

            let copied = unsafe {
                CFStringGetCString(
                    name.0,
                    buffer.as_mut_ptr().cast(),
                    buffer.len() as isize,
                    UTF_8,
                )
            };

            std::ffi::CStr::from_bytes_until_nul(&buffer)
                .ok()
                .filter(|_| copied != 0)?
                .to_str()
                .ok()
                .filter(|name| !name.is_empty())
                .map(String::from)
        }),
        capacity_after_purging: read_property(&url, capacity_key).and_then(|capacity| {
            let mut bytes = 0i64;

            let copied =
                unsafe { CFNumberGetValue(capacity.0, SIGNED_64_BIT, (&raw mut bytes).cast()) };

            u64::try_from(bytes).ok().filter(|_| copied != 0)
        }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_mac_names_its_startup_disk_and_says_what_it_could_free() {
        let volume = read_startup_volume("/");

        assert!(volume.name.is_some_and(|name| !name.is_empty()));
        assert!(
            volume
                .capacity_after_purging
                .is_some_and(|bytes| bytes > 1_000_000)
        );
        assert_eq!(
            read_startup_volume("/no/such/folder"),
            StartupVolume::default()
        );
    }
}
