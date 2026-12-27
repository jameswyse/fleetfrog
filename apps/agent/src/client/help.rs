use super::arguments::{Command, commands, default_verb};
use std::env;
use std::io::{self, IsTerminal};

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

fn top(json: bool) {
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
        println!("{title}\n{description}");
        for line in lines {
            println!("{line}");
        }
        return;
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
                (b'.', b'.') => print!(" "),
                (b'.', b) => print!("\x1b[38;{}m▄\x1b[0m", colour(b)),
                (a, b'.') => print!("\x1b[38;{}m▀\x1b[0m", colour(a)),
                _ => print!("\x1b[38;{};48;{}m▀\x1b[0m", colour(a), colour(b)),
            }
        }
        match index {
            3 => println!("   \x1b[38;{accent}m{title}\x1b[0m"),
            4 => println!("   {description}"),
            _ => println!(),
        }
    }
    for line in lines {
        if matches!(line, "Usage" | "Explore" | "On this machine" | "Options") {
            println!("\x1b[38;{accent}m{line}\x1b[0m");
        } else if let Some((word, rest)) = line
            .strip_prefix("  ")
            .and_then(|s| s.split_once(' '))
            .filter(|(word, _)| word.starts_with(char::is_lowercase))
        {
            println!("  \x1b[38;{accent}m{word}\x1b[0m {rest}");
        } else {
            println!("{line}");
        }
    }
}

fn detail(command: &Command) {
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
    println!(
        "{}\n\nUsage\n  fleetfrog {usage} [options]\n",
        command.summary
    );
    match command.name.as_str() {
        "projects-find" => println!("Choose one clue or use the current folder."),
        "projects-show" | "problems-list" | "repos-show" => {
            println!("Leave out the name or ID to use the current folder.")
        }
        "machines-show" => println!("  <machine>               Machine name or ID"),
        "library-download" => println!(
            "  <item>                  Item title or ID\n  [folder]                Destination (default a new folder named after the ID)"
        ),
        "library-save" => println!("Give --title for a new item or --item for a new version."),
        "actions-run" | "actions-list" => {
            if let Some(choices) = command
                .fields
                .iter()
                .find(|f| f.key == "area")
                .and_then(|f| f.options.as_ref())
            {
                println!("Choose {}.", choices.join(", "));
            }
            if command.name == "actions-run" {
                println!("  -y, --yes               Run without asking");
            }
        }
        "settings-set" => println!(
            "Use settings list <area> to see field names.\n  -y, --yes               Apply without asking"
        ),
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
        println!("  {flag:24}{}", hints.join(" "));
    }
    println!(
        "  --json                  Print JSON (automatic when piped)\n  -h, --help              Show help"
    );
}

pub fn show(args: &[String], json: bool) {
    let mut words = args
        .iter()
        .map(String::as_str)
        .filter(|arg| !arg.starts_with('-'));
    let Some(group) = words.next() else {
        return top(json);
    };
    let verb = words.next();
    match group {
        "login" => println!(
            "Sign in through your browser\n\nUsage\n  fleetfrog login [hub-url] [--no-browser] [--insecure]\n\n  --no-browser  Print a link to open on another machine\n  --insecure    Allow HTTP over an encrypted network such as Tailscale\n\nSet FLEETFROG_HUB_URL to omit the address. Signing in leaves pairing alone."
        ),
        "status" => {
            println!("Check your sign-in and this machine's pairing\n\n  fleetfrog status [--json]")
        }
        "logout" => println!("Revoke this sign-in on the hub\n\n  fleetfrog logout"),
        "mcp" => println!("Start the MCP server on standard input and output\n\n  fleetfrog mcp"),
        "update" => {
            println!("Update FleetFrog to the hub's version\n\n  fleetfrog update [-y | --yes]")
        }
        "guide" => println!("Read the guide for coding agents\n\n  fleetfrog guide [--json]"),
        _ => {
            let definitions = commands();
            let mut rows = Vec::new();
            if group == "agent" {
                for &(name, usage, about) in AGENT {
                    if verb == Some(name) {
                        println!("{about}\n\nUsage\n  fleetfrog agent {name} {usage}");
                        if matches!(name, "allow" | "deny" | "pair") {
                            println!(
                                "\nTiers\n  git, cleanup, update, sessions\n\nOnly sessions accepts a folder. Use an absolute path."
                            );
                        }
                        if name == "pair" {
                            println!(
                                "Use --insecure only to pair over plain HTTP on a trusted network."
                            );
                        }
                        return;
                    }
                    rows.push((name, about));
                }
            } else {
                for command in &definitions {
                    if let Some((prefix, name)) = command.name.split_once('-')
                        && prefix == group
                    {
                        if verb == Some(name) {
                            return detail(command);
                        }
                        rows.push((name, command.summary.as_str()));
                    }
                }
            }
            let default = default_verb(group);
            let Some((_, description)) = rows.iter().find(|(name, _)| *name == default) else {
                return top(json);
            };
            println!(
                "{description}.\n\nUsage\n  fleetfrog {group} [command] [options]\n\nCommands"
            );
            rows.sort_by_key(|(name, _)| *name != default);
            for (name, summary) in rows {
                let suffix = if name == default { " (default)" } else { "" };
                println!("  {name:18}{summary}{suffix}");
            }
            println!("\nRun fleetfrog {group} <command> --help for options.");
        }
    }
}
