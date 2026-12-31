use std::fs::OpenOptions;
use std::io::{Error, ErrorKind, Result, Write};
use std::os::windows::fs::OpenOptionsExt;
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use std::path::Path;
use std::ptr::{null, null_mut};

use windows_sys::Win32::Foundation::{
    CloseHandle, ERROR_ALREADY_EXISTS, ERROR_SUCCESS, HANDLE, INVALID_HANDLE_VALUE, LocalFree,
};
use windows_sys::Win32::Security::Authorization::{
    ConvertSidToStringSidW, ConvertStringSecurityDescriptorToSecurityDescriptorW, SDDL_REVISION_1,
    SE_FILE_OBJECT, SetNamedSecurityInfoW,
};
use windows_sys::Win32::Security::{
    ACL, DACL_SECURITY_INFORMATION, GetSecurityDescriptorDacl, GetSecurityDescriptorOwner,
    GetTokenInformation, OWNER_SECURITY_INFORMATION, PROTECTED_DACL_SECURITY_INFORMATION,
    PSECURITY_DESCRIPTOR, SECURITY_ATTRIBUTES, TOKEN_QUERY, TOKEN_USER, TokenUser,
};
use windows_sys::Win32::Storage::FileSystem::{
    CREATE_NEW, CreateDirectoryW, CreateFileW, FILE_ATTRIBUTE_NORMAL, FILE_FLAG_BACKUP_SEMANTICS,
    FILE_GENERIC_WRITE, FILE_READ_ATTRIBUTES, GetVolumeInformationByHandleW,
};
use windows_sys::Win32::System::SystemServices::FILE_PERSISTENT_ACLS;
use windows_sys::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};

use crate::windows_text::wide;

const LARGEST_TOKEN_USER: usize = 128;

fn current_user() -> Result<String> {
    let mut token: HANDLE = null_mut();

    if unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) } == 0 {
        return Err(Error::last_os_error());
    }

    let mut user = [0u64; LARGEST_TOKEN_USER / size_of::<u64>()];
    let mut length = 0;
    let read = unsafe {
        GetTokenInformation(
            token,
            TokenUser,
            user.as_mut_ptr().cast(),
            LARGEST_TOKEN_USER as u32,
            &mut length,
        )
    };
    let failure = Error::last_os_error();

    unsafe { CloseHandle(token) };

    if read == 0 {
        return Err(failure);
    }

    let mut text = null_mut();

    unsafe {
        let user = &*user.as_ptr().cast::<TOKEN_USER>();

        if ConvertSidToStringSidW(user.User.Sid, &mut text) == 0 {
            return Err(Error::last_os_error());
        }

        let length = (0..).take_while(|index| *text.add(*index) != 0).count();
        let sid = String::from_utf16_lossy(std::slice::from_raw_parts(text, length));

        LocalFree(text.cast());
        Ok(sid)
    }
}

pub struct AccessRules {
    descriptor: PSECURITY_DESCRIPTOR,
}

impl AccessRules {
    fn for_users_file() -> Result<Self> {
        Self::described_by(&format!("D:P(A;;FA;;;{})(A;;FA;;;BA)", current_user()?))
    }

    fn for_users_folder() -> Result<Self> {
        Self::described_by(&format!(
            "D:P(A;OICI;FA;;;{})(A;OICI;FA;;;BA)",
            current_user()?
        ))
    }

    pub fn described_by(rules: &str) -> Result<Self> {
        let mut descriptor = null_mut();
        let converted = unsafe {
            ConvertStringSecurityDescriptorToSecurityDescriptorW(
                wide(rules).as_ptr(),
                SDDL_REVISION_1,
                &mut descriptor,
                null_mut(),
            )
        };

        if converted == 0 {
            return Err(Error::last_os_error());
        }

        Ok(Self { descriptor })
    }

    pub fn descriptor(&self) -> PSECURITY_DESCRIPTOR {
        self.descriptor
    }

    fn attributes(&self) -> SECURITY_ATTRIBUTES {
        SECURITY_ATTRIBUTES {
            nLength: size_of::<SECURITY_ATTRIBUTES>() as u32,
            lpSecurityDescriptor: self.descriptor,
            bInheritHandle: 0,
        }
    }

    fn replace_rules_on(&self, path: &str) -> Result<()> {
        let (mut present, mut defaulted) = (0, 0);
        let mut rules: *mut ACL = null_mut();
        let mut owner = null_mut();

        if unsafe {
            GetSecurityDescriptorDacl(self.descriptor, &mut present, &mut rules, &mut defaulted)
                == 0
                || GetSecurityDescriptorOwner(self.descriptor, &mut owner, &mut defaulted) == 0
        } {
            return Err(Error::last_os_error());
        }

        let mut replaced = DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION;

        if !owner.is_null() {
            replaced |= OWNER_SECURITY_INFORMATION;
        }

        let result = unsafe {
            SetNamedSecurityInfoW(
                wide(path).as_ptr(),
                SE_FILE_OBJECT,
                replaced,
                owner,
                null_mut(),
                rules,
                null(),
            )
        };

        if result == ERROR_SUCCESS {
            Ok(())
        } else {
            Err(Error::from_raw_os_error(result as i32))
        }
    }
}

impl Drop for AccessRules {
    fn drop(&mut self) {
        unsafe { LocalFree(self.descriptor) };
    }
}

pub fn create_private_folder(folder: &str) -> Result<()> {
    if let Some(parent) = Path::new(folder).parent() {
        std::fs::create_dir_all(parent)?;
    }

    create_folder(folder, &AccessRules::for_users_folder()?)
}

pub fn create_folder(folder: &str, access: &AccessRules) -> Result<()> {
    if unsafe { CreateDirectoryW(wide(folder).as_ptr(), &access.attributes()) } != 0 {
        return Ok(());
    }

    let failure = Error::last_os_error();

    if failure.raw_os_error() == Some(ERROR_ALREADY_EXISTS as i32) && Path::new(folder).is_dir() {
        Ok(())
    } else {
        Err(failure)
    }
}

fn drive_keeps_permissions(folder: &str) -> Result<bool> {
    let opened = OpenOptions::new()
        .access_mode(FILE_READ_ATTRIBUTES)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS)
        .open(folder)?;
    let mut abilities = 0;
    let read = unsafe {
        GetVolumeInformationByHandleW(
            opened.as_raw_handle(),
            null_mut(),
            0,
            null_mut(),
            null_mut(),
            &mut abilities,
            null_mut(),
            0,
        )
    };

    if read == 0 {
        return Err(Error::last_os_error());
    }

    Ok(abilities & FILE_PERSISTENT_ACLS != 0)
}

pub fn make_folder_private(folder: &str) -> Result<()> {
    protect_folder(folder, &AccessRules::for_users_folder()?)
}

pub fn protect_folder(folder: &str, access: &AccessRules) -> Result<()> {
    if !drive_keeps_permissions(folder)? {
        return Err(Error::new(
            ErrorKind::Unsupported,
            "this drive can't keep the machine's key private. Use a folder on an NTFS drive",
        ));
    }

    access.replace_rules_on(folder)
}

fn create_file(path: &str, access: &AccessRules) -> Result<std::fs::File> {
    let handle = unsafe {
        CreateFileW(
            wide(path).as_ptr(),
            FILE_GENERIC_WRITE,
            0,
            &access.attributes(),
            CREATE_NEW,
            FILE_ATTRIBUTE_NORMAL,
            null_mut(),
        )
    };

    if handle == INVALID_HANDLE_VALUE {
        return Err(Error::last_os_error());
    }

    Ok(unsafe { OwnedHandle::from_raw_handle(handle) }.into())
}

pub fn check_writable(folder: &str) -> Result<()> {
    let probe = Path::new(folder).join(format!("{}.tmp", crate::random_suffix()));

    create_file(&probe.to_string_lossy(), &AccessRules::for_users_file()?)?;
    std::fs::remove_file(probe)
}

pub fn replace_private(path: &str, contents: &[u8]) -> Result<()> {
    replace_file(path, contents, &AccessRules::for_users_file()?)
}

pub fn replace_file(path: &str, contents: &[u8], access: &AccessRules) -> Result<()> {
    let staged = format!("{path}.{}.tmp", crate::random_suffix());
    let replaced = create_file(&staged, access)
        .and_then(|mut file| file.write_all(contents).and_then(|()| file.sync_all()))
        .and_then(|()| std::fs::rename(&staged, path));

    if replaced.is_err() {
        let _ = std::fs::remove_file(&staged);
    }

    replaced
}

#[cfg(test)]
mod tests {
    use windows_sys::Win32::Security::Authorization::{
        ConvertSecurityDescriptorToStringSecurityDescriptorW, GetNamedSecurityInfoW,
    };

    use super::*;

    struct Folder(String);

    impl Folder {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!("fleetfrog-{}", crate::random_suffix()));

            Self(path.to_string_lossy().into_owned())
        }

        fn path(&self, name: &str) -> String {
            format!("{}\\{name}", self.0)
        }
    }

    impl Drop for Folder {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn rules_in(descriptor: PSECURITY_DESCRIPTOR) -> String {
        let mut text = null_mut();
        let mut length = 0;

        unsafe {
            assert_ne!(
                ConvertSecurityDescriptorToStringSecurityDescriptorW(
                    descriptor,
                    SDDL_REVISION_1,
                    DACL_SECURITY_INFORMATION,
                    &mut text,
                    &mut length,
                ),
                0
            );

            let rules = String::from_utf16_lossy(std::slice::from_raw_parts(text, length as usize));

            LocalFree(text.cast());
            rules.trim_end_matches('\0').to_string()
        }
    }

    fn rules_on(path: &str) -> String {
        let mut descriptor = null_mut();

        unsafe {
            assert_eq!(
                GetNamedSecurityInfoW(
                    wide(path).as_ptr(),
                    SE_FILE_OBJECT,
                    DACL_SECURITY_INFORMATION,
                    null_mut(),
                    null_mut(),
                    null_mut(),
                    null_mut(),
                    &mut descriptor,
                ),
                ERROR_SUCCESS
            );

            let rules = rules_in(descriptor);

            LocalFree(descriptor);
            rules
        }
    }

    #[test]
    fn a_saved_file_and_its_folder_let_in_only_the_current_user_and_administrators() {
        let folder = Folder::new();
        let file = folder.path("agent.json");

        create_private_folder(&folder.0).unwrap();
        replace_private(&file, b"one").unwrap();

        let private_rules_on_folder = rules_in(AccessRules::for_users_folder().unwrap().descriptor);
        let private_rules_on_file = rules_in(AccessRules::for_users_file().unwrap().descriptor);

        assert_eq!(rules_on(&folder.0), private_rules_on_folder);
        assert_eq!(rules_on(&file), private_rules_on_file);
        assert_eq!(private_rules_on_file.matches('(').count(), 2);
        assert!(
            private_rules_on_file.starts_with("D:P"),
            "{private_rules_on_file}"
        );
    }

    #[test]
    fn a_folder_and_file_others_could_read_become_private() {
        let folder = Folder::new();
        let file = folder.path("agent.json");

        std::fs::create_dir(&folder.0).unwrap();
        std::fs::write(&file, "one").unwrap();
        AccessRules::described_by("D:(A;OICI;FA;;;WD)")
            .unwrap()
            .replace_rules_on(&folder.0)
            .unwrap();
        assert!(rules_on(&file).contains(";WD)"), "{}", rules_on(&file));

        create_private_folder(&folder.0).unwrap();
        make_folder_private(&folder.0).unwrap();
        assert!(!rules_on(&folder.0).contains(";WD)"));
        assert!(!rules_on(&file).contains(";WD)"));

        replace_private(&file, b"two").unwrap();
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "two");
        assert_eq!(std::fs::read_dir(&folder.0).unwrap().count(), 1);
    }

    #[test]
    fn a_folder_it_cannot_write_to_is_refused() {
        let folder = Folder::new();

        assert!(check_writable(&folder.0).is_err());
        create_private_folder(&folder.0).unwrap();
        check_writable(&folder.0).unwrap();
        assert_eq!(std::fs::read_dir(&folder.0).unwrap().count(), 0);
    }
}
