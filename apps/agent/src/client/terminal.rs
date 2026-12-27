use crate::time::Utc;
use std::env;
use std::io::IsTerminal;
use std::os::fd::AsRawFd;

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Tone {
    Plain,
    Strong,
    Accent,
    Quiet,
    Warning,
    Bad,
}

#[derive(Clone, Copy)]
pub enum Accent {
    OnDark,
    OnLight,
    Either,
}

pub struct Screen {
    pub width: usize,
    pub accent: Option<Accent>,
    pub truecolor: bool,
    pub now: Utc,
    pub offset: fn(Utc) -> i64,
}

fn columns(fd: i32) -> usize {
    let mut size = libc::winsize {
        ws_row: 0,
        ws_col: 0,
        ws_xpixel: 0,
        ws_ypixel: 0,
    };
    let result = unsafe { libc::ioctl(fd, libc::TIOCGWINSZ, &mut size) };
    if result == 0 && size.ws_col > 0 {
        usize::from(size.ws_col)
    } else {
        80
    }
}

fn accent() -> Option<Accent> {
    if env::var_os("NO_COLOR").is_some_and(|value| !value.is_empty())
        || env::var("TERM").is_ok_and(|term| term == "dumb")
    {
        return None;
    }
    let background = env::var("COLORFGBG")
        .ok()
        .and_then(|s| s.rsplit(';').next()?.parse::<u8>().ok());
    Some(match background {
        None => Accent::Either,
        Some(7 | 15 | 231..=255) => Accent::OnLight,
        Some(_) => Accent::OnDark,
    })
}

pub fn plain_screen(width: usize) -> Screen {
    Screen {
        width,
        accent: None,
        truecolor: false,
        now: Utc::now(),
        offset: Utc::local_offset,
    }
}

impl Screen {
    pub fn of(stream: &(impl IsTerminal + AsRawFd)) -> Option<Screen> {
        stream.is_terminal().then(|| Screen {
            width: columns(stream.as_raw_fd()),
            accent: accent(),
            truecolor: env::var("COLORTERM")
                .is_ok_and(|s| matches!(s.as_str(), "truecolor" | "24bit")),
            now: Utc::now(),
            offset: Utc::local_offset,
        })
    }

    pub fn paint(&self, tone: Tone, text: &str) -> String {
        let Some(accent) = self.accent else {
            return text.to_owned();
        };
        let code = match tone {
            Tone::Plain => return text.to_owned(),
            Tone::Strong => "1",
            Tone::Quiet => "2",
            Tone::Warning => "33",
            Tone::Bad => "31",
            Tone::Accent => match (accent, self.truecolor) {
                (Accent::OnDark, true) => "38;2;132;222;170",
                (Accent::OnLight, true) => "38;2;7;100;76",
                (Accent::Either, true) => "38;2;38;150;96",
                (Accent::OnDark, false) => "38;5;115",
                (Accent::OnLight | Accent::Either, false) => "38;5;29",
            },
        };
        if text.is_empty() {
            return String::new();
        }
        format!("\x1b[{code}m{text}\x1b[0m")
    }
}
