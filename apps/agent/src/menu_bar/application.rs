use std::fs::DirBuilder;
use std::os::unix::fs::{DirBuilderExt, PermissionsExt};
use std::path::{Path, PathBuf};

use objc2_foundation::NSBundle;

use crate::config::config_directory;
use crate::installed_app;
use crate::instance;
use crate::process::run_tool;
use crate::update::{UPDATES_ITSELF, released_file, unpack};
use crate::version::{AGENT_VERSION, agent_build};

const LAUNCH_SERVICES: &str = "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister";
const SIGNED_APPLICATION: &str = "fleetfrog-macos-aarch64-app.zip";
const ICON: &[u8] = include_bytes!("FleetFrog.icns");
const MACH_O_64: u32 = 0xfeed_facf;
const MACH_O_HEADER: usize = 32;
const LC_UUID: u32 = 0x1b;
const UUID_LENGTH: usize = 16;
const MENU_BAR_UUID_CHANGE: u8 = 0xff;
const INSTALLED_APP_UUID_CHANGE: u8 = 0x0f;

pub fn running_identifier() -> Option<String> {
    NSBundle::mainBundle()
        .bundleIdentifier()
        .map(|identifier| identifier.to_string())
}

pub fn is_application() -> bool {
    running_identifier().is_some()
}

pub fn is_installed_app() -> bool {
    running_identifier().is_some_and(|identifier| installed_app::is_identifier(&identifier))
}

pub fn take_instance_from_bundle() {
    if let Some(identifier) = running_identifier()
        && let Some(name) = installed_app::instance_in(&identifier)
    {
        instance::take_from_bundle(name);
    }
}

fn identifier() -> String {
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
    if let Some(application) = installed_app::around(agent) {
        return Ok(application.into());
    }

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

pub fn write_unsigned_menu_bar(application: &Path) -> Result<(), String> {
    write_unsigned(application, Contents::of)
}

pub fn write_unsigned_app(application: &Path) -> Result<(), String> {
    write_unsigned(application, Contents::of_installed_app)
}

fn write_unsigned(
    application: &Path,
    contents_of: fn(&Path) -> Result<Contents, String>,
) -> Result<(), String> {
    let agent = std::env::current_exe().map_err(|error| error.to_string())?;

    contents_of(&agent)?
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
        let source: String =
            crate::hex(&take_new_uuid(&mut program, MENU_BAR_UUID_CHANGE)?).collect();

        Ok(Self {
            program,
            properties: properties(
                &identifier(),
                env!("CARGO_PKG_VERSION"),
                ("FleetFrogAgent", &source),
            ),
        })
    }

    fn of_installed_app(agent: &Path) -> Result<Self, String> {
        let mut program = std::fs::read(agent).map_err(|error| error.to_string())?;

        take_new_uuid(&mut program, INSTALLED_APP_UUID_CHANGE)?;

        Ok(Self {
            program,
            properties: properties(
                &installed_app::identifier(),
                AGENT_VERSION,
                ("LSMinimumSystemVersion", "14.0"),
            ),
        })
    }

    fn are_in(&self, application: &Path) -> bool {
        std::fs::read(application.join("Contents/Info.plist"))
            .is_ok_and(|current| current == self.properties.as_bytes())
    }

    fn write(&self, application: &Path) -> std::io::Result<()> {
        let executable = installed_app::program_in(application);

        for part in ["Contents/MacOS", "Contents/Resources"] {
            std::fs::create_dir_all(application.join(part))?;
        }

        std::fs::write(application.join("Contents/Info.plist"), &self.properties)?;
        std::fs::write(application.join("Contents/Resources/FleetFrog.icns"), ICON)?;
        std::fs::write(&executable, &self.program)?;
        std::fs::set_permissions(executable, PermissionsExt::from_mode(0o755))
    }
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

fn properties(identifier: &str, build: &str, (key, value): (&str, &str)) -> String {
    format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleIdentifier</key>
  <string>{identifier}</string>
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
  <string>{build}</string>
  <key>{key}</key>
  <string>{value}</string>
  <key>LSUIElement</key>
  <true/>
</dict>
</plist>
"#,
        name(),
        agent_build(),
    )
}

fn take_new_uuid(program: &mut [u8], change: u8) -> Result<[u8; UUID_LENGTH], String> {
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
            uuid[UUID_LENGTH - 1] ^= change;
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
        let uuid_after = |change| {
            let mut copy = agent.clone();
            let original = take_new_uuid(&mut copy, change).unwrap();
            let changed = agent.iter().zip(&copy).filter(|(a, b)| a != b).count();
            let uuid = take_new_uuid(&mut copy, change).unwrap();

            assert_eq!(changed, 1);
            assert_ne!(uuid, original);
            uuid
        };

        assert_ne!(
            uuid_after(MENU_BAR_UUID_CHANGE),
            uuid_after(INSTALLED_APP_UUID_CHANGE)
        );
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
            properties: String::new(),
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
        let program = installed_app::program_in(&application);

        assert!(contents.are_in(&application));
        assert!(!other.are_in(&application));
        assert_eq!(
            program.metadata().unwrap().permissions().mode() & 0o777,
            0o755
        );
    }
}
