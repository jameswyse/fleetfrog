use std::fs;
use std::path::PathBuf;

pub struct Sandbox(PathBuf);

impl Sandbox {
    pub fn new() -> Self {
        let root = std::env::temp_dir().join(format!(
            "fleetfrog-{}",
            crate::actions::trash::random_uuid()
        ));
        fs::create_dir(&root).unwrap();
        Self(root.canonicalize().unwrap())
    }

    pub fn path(&self, relative: &str) -> String {
        self.0
            .join(relative)
            .into_os_string()
            .into_string()
            .unwrap()
    }
}

impl Drop for Sandbox {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.0).unwrap();
    }
}
