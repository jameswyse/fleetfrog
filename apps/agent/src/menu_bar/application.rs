use std::fs::DirBuilder;
use std::os::unix::fs::{DirBuilderExt, PermissionsExt};
use std::path::{Path, PathBuf};

use objc2_foundation::NSBundle;

use crate::config::config_directory;
use crate::instance;
use crate::machine::{AGENT_VERSION, agent_build};
use crate::process::run_tool;
use crate::update::{UPDATES_ITSELF, released_file};

const LAUNCH_SERVICES: &str = "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister";
const SIGNED_APPLICATION: &str = "fleetfrog-macos-aarch64-app.zip";
const ICON: &[u8] = include_bytes!("FleetFrog.icns");
const MACH_O_64: u32 = 0xfeed_facf;
const MACH_O_HEADER: usize = 32;
const LC_UUID: u32 = 0x1b;
const UUID_LENGTH: usize = 16;

pub fn is_application() -> bool {
    NSBundle::mainBundle().bundleIdentifier().is_some()
}

pub fn identifier() -> String {
    instance::named("net.fleetfrog.menu-bar")
}

fn name() -> String {
    match instance::current() {
        Some(name) => format!("FleetFrog {name}"),
        None => "FleetFrog".into(),
    }
}

fn path() -> PathBuf {
    PathBuf::from(config_directory()).join("FleetFrog.app")
}

fn unfinished() -> PathBuf {
    path().with_file_name("FleetFrog.next")
}

pub async fn uninstall() -> std::io::Result<()> {
    let application = path();

    if application.exists() {
        let _ = run_tool(
            LAUNCH_SERVICES,
            "/",
            &["-u", &application.to_string_lossy()],
        )
        .await;
    }

    remove(&unfinished())?;
    remove(&application)
}

pub async fn prepare(agent: &Path) -> Result<PathBuf, String> {
    let application = path();
    let contents = Contents::of(agent)?;

    if contents.are_in(&application) {
        return Ok(application);
    }

    let folder = unfinished();
    let next = folder.join("FleetFrog.app");

    remove(&folder)
        .and_then(|()| DirBuilder::new().mode(0o700).create(&folder))
        .map_err(|error| error.to_string())?;

    if UPDATES_ITSELF && instance::current().is_none() {
        let archive = released_file(AGENT_VERSION, SIGNED_APPLICATION).await?;

        unpack(&archive, &folder).await?;

        if !contents.are_in(&next) {
            return Err(format!("{SIGNED_APPLICATION} doesn't belong to this agent"));
        }
    } else {
        contents.write(&next).map_err(|error| error.to_string())?;
        sign_on_this_mac(&next).await?;
    }

    std::fs::set_permissions(&next, PermissionsExt::from_mode(0o700))
        .and_then(|()| remove(&application))
        .and_then(|()| std::fs::rename(&next, &application))
        .and_then(|()| remove(&folder))
        .map_err(|error| error.to_string())?;
    Ok(application)
}

pub fn write_unsigned(application: &Path) -> Result<(), String> {
    let agent = std::env::current_exe().map_err(|error| error.to_string())?;

    Contents::of(&agent)?
        .write(application)
        .map_err(|error| error.to_string())
}

struct Contents {
    program: Vec<u8>,
    properties: String,
}

impl Contents {
    fn of(agent: &Path) -> Result<Self, String> {
        let mut program = std::fs::read(agent).map_err(|error| error.to_string())?;
        let properties = properties(take_new_uuid(&mut program)?);

        Ok(Self {
            program,
            properties,
        })
    }

    fn are_in(&self, application: &Path) -> bool {
        std::fs::read(application.join("Contents/Info.plist"))
            .is_ok_and(|current| current == self.properties.as_bytes())
    }

    fn write(&self, application: &Path) -> std::io::Result<()> {
        let executable = application.join("Contents/MacOS/FleetFrog");

        for part in ["Contents/MacOS", "Contents/Resources"] {
            std::fs::create_dir_all(application.join(part))?;
        }

        std::fs::write(application.join("Contents/Info.plist"), &self.properties)?;
        std::fs::write(application.join("Contents/Resources/FleetFrog.icns"), ICON)?;
        std::fs::write(&executable, &self.program)?;
        std::fs::set_permissions(executable, PermissionsExt::from_mode(0o755))
    }
}

async fn unpack(archive: &[u8], folder: &Path) -> Result<(), String> {
    let file = folder.join(SIGNED_APPLICATION);

    std::fs::write(&file, archive).map_err(|error| error.to_string())?;
    run_tool(
        "/usr/bin/ditto",
        "/",
        &[
            "-x",
            "-k",
            &file.to_string_lossy(),
            &folder.to_string_lossy(),
        ],
    )
    .await
    .map(drop)
    .map_err(|error| error.message)
}

async fn sign_on_this_mac(application: &Path) -> Result<(), String> {
    let requirement = format!("=designated => identifier \"{}\"", identifier());

    run_tool(
        "/usr/bin/codesign",
        "/",
        &[
            "--force",
            "--sign",
            "-",
            "--requirements",
            &requirement,
            &application.to_string_lossy(),
        ],
    )
    .await
    .map(drop)
    .map_err(|error| error.message)
}

fn remove(application: &Path) -> std::io::Result<()> {
    match std::fs::remove_dir_all(application) {
        Err(error) if error.kind() != std::io::ErrorKind::NotFound => Err(error),
        _ => Ok(()),
    }
}

fn properties(source: [u8; UUID_LENGTH]) -> String {
    let source: String = source.iter().map(|byte| format!("{byte:02x}")).collect();

    format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleIdentifier</key>
  <string>{}</string>
  <key>CFBundleName</key>
  <string>{}</string>
  <key>CFBundleExecutable</key>
  <string>FleetFrog</string>
  <key>CFBundleIconFile</key>
  <string>FleetFrog</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>{}</string>
  <key>CFBundleVersion</key>
  <string>{}</string>
  <key>FleetFrogAgent</key>
  <string>{source}</string>
  <key>LSUIElement</key>
  <true/>
</dict>
</plist>
"#,
        identifier(),
        name(),
        agent_build(),
        env!("CARGO_PKG_VERSION"),
    )
}

fn take_new_uuid(program: &mut [u8]) -> Result<[u8; UUID_LENGTH], String> {
    let word = |program: &[u8], at: usize| {
        program
            .get(at..at + 4)
            .map(|bytes| u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]))
            .ok_or("The agent's program ends too soon")
    };

    if word(program, 0)? != MACH_O_64 {
        return Err("The agent's program isn't a 64-bit Mac program".into());
    }

    let mut at = MACH_O_HEADER;

    for _ in 0..word(program, 16)? {
        let length = word(program, at + 4)? as usize;

        if word(program, at)? == LC_UUID
            && let Some(uuid) = program.get_mut(at + 8..at + 8 + UUID_LENGTH)
        {
            let mut original = [0; UUID_LENGTH];

            original.copy_from_slice(uuid);
            uuid[UUID_LENGTH - 1] ^= 0xff;
            return Ok(original);
        }

        at += length;
    }

    Err("The agent's program has no UUID".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::Sandbox;

    #[test]
    fn the_application_never_shares_the_agents_uuid() {
        let agent = std::fs::read(std::env::current_exe().unwrap()).unwrap();
        let mut copy = agent.clone();
        let original = take_new_uuid(&mut copy).unwrap();
        let changed = agent.iter().zip(&copy).filter(|(a, b)| a != b).count();

        assert_eq!(changed, 1);
        assert_ne!(take_new_uuid(&mut copy).unwrap(), original);
    }

    #[tokio::test]
    async fn an_unpacked_application_is_recognised_as_this_agents() {
        let home = Sandbox::new();
        let agent = std::env::current_exe().unwrap();
        let built = PathBuf::from(home.path("built/FleetFrog.app"));
        let archive = home.path("archive.zip");
        let unpacked = PathBuf::from(home.path("unpacked"));
        let contents = Contents::of(&agent).unwrap();
        let other = Contents {
            program: Vec::new(),
            properties: properties([0; UUID_LENGTH]),
        };

        contents.write(&built).unwrap();
        run_tool(
            "/usr/bin/ditto",
            "/",
            &[
                "-c",
                "-k",
                "--keepParent",
                &built.to_string_lossy(),
                &archive,
            ],
        )
        .await
        .map_err(|error| error.message)
        .unwrap();
        std::fs::create_dir(&unpacked).unwrap();
        unpack(&std::fs::read(archive).unwrap(), &unpacked)
            .await
            .unwrap();

        let application = unpacked.join("FleetFrog.app");
        let program = application.join("Contents/MacOS/FleetFrog");

        assert!(contents.are_in(&application));
        assert!(!other.are_in(&application));
        assert_eq!(
            program.metadata().unwrap().permissions().mode() & 0o777,
            0o755
        );
    }
}
