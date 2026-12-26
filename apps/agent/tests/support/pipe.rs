use std::fs::{self, File};
use std::path::PathBuf;

pub struct Pipe(PathBuf);

impl Pipe {
    pub fn new(path: PathBuf) -> Self {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        assert!(
            std::process::Command::new("mkfifo")
                .arg(&path)
                .status()
                .unwrap()
                .success()
        );
        Self(path)
    }

    pub async fn until_read(self) -> File {
        tokio::task::spawn_blocking(move || File::options().write(true).open(self.0).unwrap())
            .await
            .unwrap()
    }
}
