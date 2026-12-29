use std::fs::DirBuilder;
use std::os::unix::fs::{DirBuilderExt, PermissionsExt};
use std::path::{Path, PathBuf};

use objc2_foundation::NSBundle;

use crate::config::config_directory;
use crate::instance;
use crate::machine::agent_build;
use crate::process::run_tool;

const LAUNCH_SERVICES: &str = "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister";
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

    remove(&application)
}

pub async fn prepare(agent: &Path) -> Result<PathBuf, String> {
    let application = path();
    let executable = |application: &Path| application.join("Contents/MacOS/FleetFrog");
    let mut program = std::fs::read(agent).map_err(|error| error.to_string())?;
    let properties = properties(take_new_uuid(&mut program)?);
    let current = std::fs::read(application.join("Contents/Info.plist"));

    if current.is_ok_and(|current| current == properties.as_bytes()) {
        return Ok(application);
    }

    let next = application.with_file_name("FleetFrog.next.app");
    let write = || {
        remove(&next)?;
        DirBuilder::new().mode(0o700).create(&next)?;

        for part in ["Contents/MacOS", "Contents/Resources"] {
            std::fs::create_dir_all(next.join(part))?;
        }

        std::fs::write(next.join("Contents/Info.plist"), &properties)?;
        std::fs::write(next.join("Contents/Resources/FleetFrog.icns"), ICON)?;
        std::fs::write(executable(&next), &program)?;
        std::fs::set_permissions(executable(&next), PermissionsExt::from_mode(0o755))
    };

    write().map_err(|error| error.to_string())?;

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
            &next.to_string_lossy(),
        ],
    )
    .await
    .map_err(|error| error.message)?;

    remove(&application)
        .and_then(|()| std::fs::rename(&next, &application))
        .map_err(|error| error.to_string())?;
    Ok(application)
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

    #[test]
    fn the_application_never_shares_the_agents_uuid() {
        let agent = std::fs::read(std::env::current_exe().unwrap()).unwrap();
        let mut copy = agent.clone();
        let original = take_new_uuid(&mut copy).unwrap();
        let changed = agent.iter().zip(&copy).filter(|(a, b)| a != b).count();

        assert_eq!(changed, 1);
        assert_ne!(take_new_uuid(&mut copy).unwrap(), original);
    }
}
