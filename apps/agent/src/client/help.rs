use super::arguments::{Command, commands, default_verb};
use std::env;
use std::io::{self, IsTerminal, Write};

const AGENT: &[(&str, &str, &str)] = &[
    ("status", "", "Check pairing and the background service"),
    (
        "pair",
        "<pairing-string> [--insecure] [--allow <tier>]...",
        "Connect this machine to a hub",
    ),
    ("run", "", "Run the agent in this terminal"),
    ("install", "", "Start the agent whenever you log in"),
    ("uninstall", "", "Stop and remove the background service"),
    (
        "allow",
        "<tier> [folder]",
        "Allow an action tier or resume sending sessions",
    ),
    (
        "deny",
        "<tier> [folder]",
        "Block an action tier or keep sessions here",
    ),
];

fn wide_terminal() -> bool {
    let mut size = libc::winsize {
        ws_row: 0,
        ws_col: 0,
        ws_xpixel: 0,
        ws_ypixel: 0,
    };
    let result = unsafe { libc::ioctl(libc::STDOUT_FILENO, libc::TIOCGWINSZ, &mut size) };
    result == 0 && size.ws_col >= 80
}

fn top(out: &mut impl Write, json: bool) -> io::Result<()> {
    let mut lines = include_str!("help.txt").lines();
    let title = format!(
        "{} {}",
        lines.next().unwrap(),
        crate::machine::AGENT_VERSION
    );
    let description = lines.next().unwrap();
    if json
        || !io::stdout().is_terminal()
        || env::var_os("NO_COLOR").is_some()
        || env::var("TERM").is_ok_and(|term| term == "dumb")
        || !wide_terminal()
    {
        writeln!(out, "{title}\n{description}")?;
        for line in lines {
            writeln!(out, "{line}")?;
        }
        return Ok(());
    }
    let rgb = env::var("COLORTERM").is_ok_and(|s| matches!(s.as_str(), "truecolor" | "24bit"));
    let light = env::var("COLORFGBG")
        .ok()
        .and_then(|s| s.rsplit(';').next()?.parse::<u8>().ok())
        .is_some_and(|bg| matches!(bg, 7 | 15 | 231..=255));
    let accent = match (rgb, light) {
        (true, false) => "2;132;222;170",
        (true, true) => "2;7;100;76",
        (false, false) => "5;115",
        (false, true) => "5;29",
    };
    let colour = |pixel| match (pixel, rgb) {
        (b'g', true) => "2;120;223;62",
        (b'g', false) => "5;113",
        (_, true) => "2;7;62;48",
        (_, false) => "5;22",
    };
    let pixels: Vec<_> = include_str!("frog.txt").lines().collect();
    for (index, rows) in pixels.as_chunks::<2>().0.iter().enumerate() {
        for (a, b) in rows[0].bytes().zip(rows[1].bytes()) {
            match (a, b) {
                (b'.', b'.') => write!(out, " ")?,
                (b'.', b) => write!(out, "\x1b[38;{}m▄\x1b[0m", colour(b))?,
                (a, b'.') => write!(out, "\x1b[38;{}m▀\x1b[0m", colour(a))?,
                _ => write!(out, "\x1b[38;{};48;{}m▀\x1b[0m", colour(a), colour(b))?,
            }
        }
        match index {
            3 => writeln!(out, "   \x1b[38;{accent}m{title}\x1b[0m")?,
            4 => writeln!(out, "   {description}")?,
            _ => writeln!(out)?,
        }
    }
    for line in lines {
        if matches!(line, "Usage" | "Explore" | "On this machine" | "Options") {
            writeln!(out, "\x1b[38;{accent}m{line}\x1b[0m")?;
        } else if let Some((word, rest)) = line
            .strip_prefix("  ")
            .and_then(|s| s.split_once(' '))
            .filter(|(word, _)| word.starts_with(char::is_lowercase))
        {
            writeln!(out, "  \x1b[38;{accent}m{word}\x1b[0m {rest}")?;
        } else {
            writeln!(out, "{line}")?;
        }
    }
    Ok(())
}

fn detail(out: &mut impl Write, command: &Command) -> io::Result<()> {
    let mut usage = command.name.replacen('-', " ", 1);
    for key in &command.positions {
        let field = command.fields.iter().find(|f| &f.key == key).unwrap();
        let word = match (command.name.as_str(), key.as_str()) {
            ("projects-rename", "name") => "new-name",
            ("library-save", "files") => "files...",
            _ => &field.flag,
        };
        if command.required(field) {
            usage.push_str(&format!(" <{word}>"));
        } else {
            usage.push_str(&format!(" [{word}]"));
        }
    }
    match command.name.as_str() {
        "library-download" => usage.push_str(" [folder]"),
        "actions-run" => usage.push_str(" [field=value]..."),
        "settings-set" => usage.push_str(" <field=value>..."),
        _ => {}
    }
    writeln!(
        out,
        "{}\n\nUsage\n  fleetfrog {usage} [options]\n",
        command.summary
    )?;
    match command.name.as_str() {
        "projects-find" => writeln!(out, "Choose one clue or use the current folder.")?,
        "projects-show" | "problems-list" | "repos-show" => {
            writeln!(out, "Leave out the name or ID to use the current folder.")?
        }
        "machines-show" => writeln!(out, "  <machine>               Machine name or ID")?,
        "library-download" => writeln!(
            out,
            "  <item>                  Item title or ID\n  [folder]                Destination (default a new folder named after the ID)"
        )?,
        "library-save" => writeln!(
            out,
            "Give --title for a new item or --item for a new version."
        )?,
        "actions-run" | "actions-list" => {
            if let Some(choices) = command
                .fields
                .iter()
                .find(|f| f.key == "area")
                .and_then(|f| f.options.as_ref())
            {
                writeln!(out, "Choose {}.", choices.join(", "))?;
            }
            if command.name == "actions-run" {
                writeln!(out, "  -y, --yes               Run without asking")?;
            }
        }
        "settings-set" => writeln!(
            out,
            "Use settings list <area> to see field names.\n  -y, --yes               Apply without asking"
        )?,
        _ => {}
    }
    for field in &command.fields {
        if command.positional(&field.key) {
            continue;
        }
        let kind = match field.kind.as_str() {
            "integer" => " <number>",
            "boolean" => "",
            "json" => " <json>",
            _ => " <text>",
        };
        let flag = format!("--{}{kind}", field.flag);
        let mut hints = vec![];
        if command.required(field) {
            hints.push("Required.".into());
        }
        if field.generate {
            hints.push("Generated unless supplied.".into());
        }
        if field.nullable {
            hints.push("Use null for none.".into());
        }
        if let Some(max) = field.maximum {
            hints.push(format!("At most {max}."));
        }
        if let Some(choices) = &field.options {
            hints.push(choices.join(", "));
        }
        let description = match field.key.as_str() {
            "project" if field.generate => "Project ID",
            "project" => "Project name or ID",
            "machine" => "Machine name or ID",
            "path" if command.name == "projects-find" => "Absolute folder path",
            "remote" => "Git remote or host and path",
            "worktrees" => "Include linked worktrees",
            "jira" => "Jira project or issue key",
            "target" if command.name.starts_with("actions-") => {
                "Repo or machine name, key, ID or all"
            }
            "target" if command.name.starts_with("settings-") => "Machine name, ID or model",
            "text" => "Search phrase",
            "before" | "after" => "Cursor from the previous page",
            "title" => "Title of the item",
            "folder" => "Library folder",
            "item" | "replacement" => "Library title or ID",
            "session" => "Session title or ID",
            "repository" | "repo" => "Repo name or key",
            "input" => "Fields as a JSON object",
            "problem" => "Existing problem title or ID",
            "explanation" => "Why this matters",
            "replaces" => "Record ID to supersede",
            "library" => "Saved item and version",
            "limit" => "Maximum results",
            "version" => "Version number (default latest)",
            "revision" | "expectedVersion" => "Refuse if this revision has changed",
            "sha256" => "Find a file by its checksum",
            "from" | "to" if field.kind == "string" => "Date (YYYY-MM-DD)",
            _ => "",
        };
        if !description.is_empty() {
            hints.insert(
                0,
                if hints.is_empty() {
                    description.into()
                } else {
                    format!("{description}.")
                },
            );
        }
        writeln!(out, "  {flag:24}{}", hints.join(" "))?;
    }
    writeln!(
        out,
        "  --json                  Print JSON (automatic when piped)\n  -h, --help              Show help"
    )
}

pub fn show(args: &[String], json: bool) -> io::Result<()> {
    let out = &mut io::stdout().lock();
    let mut words = args
        .iter()
        .map(String::as_str)
        .filter(|arg| !arg.starts_with('-'));
    let Some(group) = words.next() else {
        return top(out, json);
    };
    let verb = words.next();
    match group {
        "login" => writeln!(
            out,
            "Sign in through your browser\n\nUsage\n  fleetfrog login [hub-url] [--no-browser] [--insecure]\n\n  --no-browser  Print a link to open on another machine\n  --insecure    Allow HTTP over an encrypted network such as Tailscale\n\nSet FLEETFROG_HUB_URL to omit the address. Signing in leaves pairing alone."
        )?,
        "status" => writeln!(
            out,
            "Check your sign-in and this machine's pairing\n\n  fleetfrog status [--json]"
        )?,
        "logout" => writeln!(out, "Revoke this sign-in on the hub\n\n  fleetfrog logout")?,
        "mcp" => writeln!(
            out,
            "Start the MCP server on standard input and output\n\n  fleetfrog mcp"
        )?,
        "update" => writeln!(
            out,
            "Update FleetFrog to the hub's version\n\n  fleetfrog update [-y | --yes]"
        )?,
        "guide" => writeln!(
            out,
            "Read the guide for coding agents\n\n  fleetfrog guide [--json]"
        )?,
        _ => {
            let definitions = commands();
            let mut rows = Vec::new();
            if group == "agent" {
                for &(name, usage, about) in AGENT {
                    if verb == Some(name) {
                        writeln!(out, "{about}\n\nUsage\n  fleetfrog agent {name} {usage}")?;
                        if matches!(name, "allow" | "deny" | "pair") {
                            writeln!(
                                out,
                                "\nTiers\n  git, cleanup, update, sessions\n\nOnly sessions accepts a folder. Use an absolute path."
                            )?;
                        }
                        if name == "pair" {
                            writeln!(
                                out,
                                "Use --insecure only to pair over plain HTTP on a trusted network."
                            )?;
                        }
                        return Ok(());
                    }
                    rows.push((name, about));
                }
            } else {
                for command in &definitions {
                    if let Some((prefix, name)) = command.name.split_once('-')
                        && prefix == group
                    {
                        if verb == Some(name) {
                            return detail(out, command);
                        }
                        rows.push((name, command.summary.as_str()));
                    }
                }
            }
            let default = default_verb(group);
            let Some((_, description)) = rows.iter().find(|(name, _)| *name == default) else {
                return top(out, json);
            };
            writeln!(
                out,
                "{description}.\n\nUsage\n  fleetfrog {group} [command] [options]\n\nCommands"
            )?;
            rows.sort_by_key(|(name, _)| *name != default);
            for (name, summary) in rows {
                let suffix = if name == default { " (default)" } else { "" };
                writeln!(out, "  {name:18}{summary}{suffix}")?;
            }
            writeln!(out, "\nRun fleetfrog {group} <command> --help for options.")?;
        }
    }
    Ok(())
}
