use super::terminal::{Screen, Tone};
use unicode_width::UnicodeWidthStr;

const ELLIPSIS: char = '…';
const GAP: usize = 2;

fn sequence_end(kind: char, rest: &str) -> Option<usize> {
    match kind {
        '[' => rest
            .char_indices()
            .find(|(_, ch)| ('\u{40}'..='\u{7e}').contains(ch))
            .map(|(at, ch)| at + ch.len_utf8()),
        ']' | 'P' | 'X' | '^' | '_' => ["\u{7}", "\u{9c}", "\u{1b}\\"]
            .iter()
            .filter_map(|end| Some(rest.find(end)? + end.len()))
            .min(),
        ' '..='/' => rest
            .find(|ch| !(' '..='/').contains(&ch))
            .filter(|at| rest[*at..].starts_with(|ch| ('0'..='~').contains(&ch)))
            .map(|at| at + 1),
        '0'..='~' => Some(0),
        _ => None,
    }
}

pub fn clean(text: &str) -> String {
    without_controls(text, "  ")
}

fn without_controls(text: &str, tab: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(ch) = rest.chars().next() {
        rest = &rest[ch.len_utf8()..];
        match ch {
            '\u{1b}' => {
                let kind = rest.chars().next().unwrap_or(' ');
                if let Some(end) = sequence_end(kind, rest.get(1..).unwrap_or_default()) {
                    rest = &rest[1 + end..];
                }
            }
            '\u{90}'..='\u{9f}' => {
                let kind = char::from(ch as u8 - 0x40);
                rest = &rest[sequence_end(kind, rest).unwrap_or(0)..];
            }
            '\n' => out.push('\n'),
            '\t' => out.push_str(tab),
            '\u{200e}' | '\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}' => {}
            ch if ch.is_control() => {}
            ch => out.push(ch),
        }
    }
    out
}

pub fn one_line(text: &str) -> String {
    clean(text).split_whitespace().collect::<Vec<_>>().join(" ")
}

pub fn width(text: &str) -> usize {
    text.width()
}

fn fitting(text: &str, room: usize) -> usize {
    let mut end = 0;
    let mut used = 0;
    let mut start = 0;
    for (at, ch) in text.char_indices() {
        let next = at + ch.len_utf8();
        let joined = ch == '\u{200d}' || text[..at].ends_with('\u{200d}');
        if !joined && width(&text[at..next]) > 0 {
            used += width(&text[start..at]);
            start = at;
        }
        if used + width(&text[start..next]) > room {
            return end;
        }
        end = next;
    }
    end
}

pub fn shorten(text: &str, room: usize) -> String {
    if width(text) <= room {
        return text.to_owned();
    }
    if room == 0 {
        return String::new();
    }
    let kept = &text[..fitting(text, room - 1)];
    format!(
        "{}{ELLIPSIS}",
        kept.trim_end_matches(|ch: char| ch.is_whitespace() || ch == '\u{200d}')
    )
}

fn shorten_start(text: &str, room: usize) -> String {
    if width(text) <= room {
        return text.to_owned();
    }
    let kept = text
        .char_indices()
        .map(|(at, _)| &text[at..])
        .find(|end| !end.starts_with('\u{200d}') && width(end) < room)
        .unwrap_or_default();
    format!("{ELLIPSIS}{kept}")
}

pub fn wrap(text: &str, room: usize) -> Vec<String> {
    let room = room.max(1);
    let mut lines = Vec::new();
    for paragraph in text.lines() {
        let indent = paragraph.len() - paragraph.trim_start_matches(' ').len();
        let indent = if width(paragraph) > room {
            indent.min(room / 2)
        } else {
            indent
        };
        let indent = " ".repeat(indent);
        let mut line = indent.clone();
        let mut empty = true;
        let mut rest = paragraph.trim();
        while !rest.is_empty() {
            let word_at = rest.find(|ch: char| !ch.is_whitespace()).unwrap_or(0);
            let (gap, after) = rest.split_at(word_at);
            let end = after.find(char::is_whitespace).unwrap_or(after.len());
            let mut word = &after[..end];
            rest = &after[end..];
            if !empty && width(&line) + width(gap) + width(word) > room {
                lines.push(std::mem::replace(&mut line, indent.clone()));
                empty = true;
            }
            while empty && width(&line) + width(word) > room {
                let cut = fitting(word, room - width(&line));
                if cut == 0 {
                    break;
                }
                lines.push(format!("{line}{}", &word[..cut]));
                word = &word[cut..];
                line = indent.clone();
            }
            if !empty {
                line.push_str(gap);
            }
            line.push_str(word);
            empty = false;
        }
        lines.push(line);
    }
    lines
}

#[derive(Clone)]
pub struct Cell {
    text: String,
    tone: Tone,
    whole: bool,
}

pub fn cell(text: impl AsRef<str>) -> Cell {
    Cell {
        text: one_line(text.as_ref()),
        tone: Tone::Plain,
        whole: false,
    }
}

impl Cell {
    pub fn tone(mut self, tone: Tone) -> Cell {
        self.tone = tone;
        self
    }

    pub fn strong(self) -> Cell {
        self.tone(Tone::Strong)
    }

    pub fn quiet(self) -> Cell {
        self.tone(Tone::Quiet)
    }

    pub fn whole(mut self) -> Cell {
        self.whole = true;
        self
    }
}

pub struct Column {
    title: &'static str,
    right: bool,
    shrinks_to: Option<usize>,
    optional: bool,
    keeps_end: bool,
    gives_way: bool,
}

pub fn column(title: &'static str) -> Column {
    Column {
        title,
        right: false,
        shrinks_to: None,
        optional: false,
        keeps_end: false,
        gives_way: false,
    }
}

impl Column {
    pub fn right(mut self) -> Column {
        self.right = true;
        self
    }

    pub fn shrinks_to(mut self, least: usize) -> Column {
        self.shrinks_to = Some(least);
        self
    }

    pub fn gives_way_to(mut self, least: usize) -> Column {
        self.gives_way = true;
        self.shrinks_to(least)
    }

    pub fn keeps_end(mut self) -> Column {
        self.keeps_end = true;
        self
    }

    pub fn optional(mut self) -> Column {
        self.optional = true;
        self
    }
}

fn cut(
    columns: &[Column],
    widths: &mut [Option<usize>],
    mut excess: usize,
    willing: fn(&Column) -> bool,
) -> usize {
    for (column, wide) in columns.iter().zip(widths).rev() {
        if let (Some(least), Some(wide)) = (column.shrinks_to, wide.as_mut())
            && willing(column)
        {
            let cut = excess.min(wide.saturating_sub(least));
            *wide -= cut;
            excess -= cut;
        }
    }
    excess
}

fn fit(columns: &[Column], natural: &[usize], room: usize) -> Vec<Option<usize>> {
    let mut widths: Vec<Option<usize>> = natural
        .iter()
        .map(|&wide| (wide > 0).then_some(wide))
        .collect();
    loop {
        let shown = widths.iter().flatten().count();
        let total = widths.iter().flatten().sum::<usize>() + GAP * shown.saturating_sub(1);
        let mut fitted = widths.clone();
        let mut excess = total.saturating_sub(room);
        excess = cut(columns, &mut fitted, excess, |column| column.gives_way);
        excess = cut(columns, &mut fitted, excess, |column| column.optional);
        if excess == 0 {
            return fitted;
        }
        if let Some(dropped) =
            (0..columns.len()).rfind(|&at| columns[at].optional && widths[at].is_some())
        {
            widths[dropped] = None;
            continue;
        }
        excess = cut(columns, &mut fitted, excess, |_| true);
        while excess > 0
            && let Some(widest) = fitted.iter_mut().flatten().max().filter(|wide| **wide > 4)
        {
            *widest -= 1;
            excess -= 1;
        }
        return fitted;
    }
}

pub struct Page<'a> {
    pub screen: &'a Screen,
    out: String,
    noted_at: usize,
}

impl<'a> Page<'a> {
    pub fn new(screen: &'a Screen) -> Page<'a> {
        Page {
            screen,
            out: String::new(),
            noted_at: 0,
        }
    }

    pub fn finish(self) -> String {
        self.out
    }

    pub fn gap(&mut self) {
        if !self.out.is_empty() && !self.out.ends_with("\n\n") {
            self.out.push('\n');
        }
    }

    pub fn line(&mut self, indent: usize, cells: &[Cell]) {
        let mut room = self.screen.width.saturating_sub(indent);
        self.out.push_str(&" ".repeat(indent));
        for (at, cell) in cells
            .iter()
            .filter(|cell| !cell.text.is_empty())
            .enumerate()
        {
            if at > 0 {
                if room < 3 {
                    break;
                }
                self.out.push_str("  ");
                room -= 2;
            }
            let text = shorten(&cell.text, room);
            room -= width(&text);
            self.out.push_str(&self.screen.paint(cell.tone, &text));
        }
        self.out.push('\n');
    }

    pub fn choice(&mut self, name: &str, about: &str) {
        let name = self.screen.paint(Tone::Accent, name);
        self.out.push_str(format!("  {name}  {about}").trim_end());
        self.out.push('\n');
    }

    pub fn heading(&mut self, text: impl AsRef<str>) {
        self.gap();
        let text = shorten(&one_line(text.as_ref()), self.screen.width);
        self.out.push_str(&self.screen.paint(Tone::Accent, &text));
        self.out.push('\n');
    }

    pub fn title(&mut self, text: impl AsRef<str>) {
        self.prose(0, Tone::Strong, text.as_ref(), None);
    }

    pub fn prose(&mut self, indent: usize, tone: Tone, text: &str, most: Option<usize>) -> usize {
        let room = self.screen.width.saturating_sub(indent).max(10);
        let mut lines = wrap(&clean(text), room);
        let left_out = most.map_or(0, |most| lines.len().saturating_sub(most));
        lines.truncate(lines.len() - left_out);
        if left_out > 0
            && let Some(last) = lines.last_mut()
        {
            *last = shorten(&format!("{last} {ELLIPSIS}"), room);
        }
        for line in lines {
            if !line.is_empty() {
                self.out.push_str(&" ".repeat(indent));
                self.out.push_str(&self.screen.paint(tone, &line));
            }
            self.out.push('\n');
        }
        left_out
    }

    pub fn verbatim(&mut self, text: &str) {
        self.out.push_str(&without_controls(text, "\t"));
        if !self.out.ends_with('\n') {
            self.out.push('\n');
        }
    }

    pub fn link(&mut self, indent: usize, link: &str) {
        self.out.push_str(&" ".repeat(indent));
        self.out
            .push_str(&self.screen.paint(Tone::Accent, &one_line(link)));
        self.out.push('\n');
    }

    pub fn facts(&mut self, indent: usize, facts: &[&str], kept: Option<&str>) {
        let kept = kept.map(one_line);
        if let Some(kept) = &kept
            && let Some(first) = facts.iter().find(|fact| !fact.is_empty())
            && indent + width(&one_line(first)) + 3 + width(kept) > self.screen.width
        {
            self.facts(indent, facts, None);
            self.facts(indent, &[], Some(kept));
            return;
        }
        let mut facts: Vec<String> = facts
            .iter()
            .map(|fact| one_line(fact))
            .filter(|fact| !fact.is_empty())
            .collect();
        let line = loop {
            let line = facts
                .iter()
                .chain(&kept)
                .map(String::as_str)
                .collect::<Vec<_>>()
                .join(" · ");
            if width(&line) + indent <= self.screen.width || facts.is_empty() {
                break line;
            }
            if facts.len() == 1 {
                break shorten(&facts[0], self.screen.width.saturating_sub(indent));
            }
            facts.pop();
        };
        if !line.is_empty() {
            self.out.push_str(&" ".repeat(indent));
            self.out.push_str(&self.screen.paint(Tone::Quiet, &line));
            self.out.push('\n');
        }
    }

    pub fn pairs(&mut self, indent: usize, pairs: &[(&str, Cell)]) {
        let shown = pairs.iter().filter(|(_, cell)| !cell.text.is_empty());
        let widest = shown.clone().map(|(name, _)| width(&clean(name))).max();
        let room = self
            .screen
            .width
            .saturating_sub(indent + widest.unwrap_or(0) + GAP);
        for (name, cell) in shown {
            let name = one_line(name);
            let padding = " ".repeat(widest.unwrap_or(0) - width(&name) + GAP);
            self.out.push_str(&" ".repeat(indent));
            self.out.push_str(&self.screen.paint(Tone::Quiet, &name));
            self.out.push_str(&padding);
            let text = if cell.whole {
                cell.text.clone()
            } else {
                shorten(&cell.text, room)
            };
            self.out.push_str(&self.screen.paint(cell.tone, &text));
            self.out.push('\n');
        }
    }

    pub fn table(&mut self, indent: usize, columns: &[Column], rows: &[Vec<Cell>]) {
        let natural: Vec<usize> = columns
            .iter()
            .enumerate()
            .map(|(at, column)| {
                let widest = rows.iter().map(|row| width(&row[at].text)).max();
                match widest.unwrap_or(0) {
                    0 => 0,
                    widest => widest.max(width(column.title)),
                }
            })
            .collect();
        let widths = fit(columns, &natural, self.screen.width.saturating_sub(indent));
        let header: Vec<Cell> = columns
            .iter()
            .map(|column| cell(column.title).tone(Tone::Accent))
            .collect();
        let titled = columns.iter().any(|column| !column.title.is_empty());
        for row in titled.then_some(&header).into_iter().chain(rows) {
            let mut line = " ".repeat(indent);
            let mut padding = 0;
            let mut first = true;
            for ((column, cell), wide) in columns.iter().zip(row).zip(&widths) {
                let Some(wide) = *wide else { continue };
                let text = if column.keeps_end {
                    shorten_start(&cell.text, wide)
                } else {
                    shorten(&cell.text, wide)
                };
                let spare = wide - width(&text);
                if !first {
                    padding += GAP;
                }
                first = false;
                let (before, after) = if column.right { (spare, 0) } else { (0, spare) };
                padding += before;
                if !text.is_empty() {
                    line.push_str(&" ".repeat(padding));
                    line.push_str(&self.screen.paint(cell.tone, &text));
                    padding = 0;
                } else {
                    padding += width(&text);
                }
                padding += after;
            }
            self.out.push_str(&line);
            self.out.push('\n');
        }
    }

    pub fn note(&mut self, text: impl AsRef<str>) {
        self.aside();
        self.prose(0, Tone::Quiet, text.as_ref(), None);
        self.noted_at = self.out.len();
    }

    pub fn hint(&mut self, words: &str, command: impl AsRef<str>) {
        self.aside();
        let command = clean(command.as_ref());
        if width(words) + 1 + width(&command) > self.screen.width {
            self.prose(0, Tone::Quiet, words, None);
            self.out.push_str("  ");
        } else {
            self.out.push_str(&self.screen.paint(Tone::Quiet, words));
            self.out.push(' ');
        }
        self.out.push_str(&command);
        self.out.push('\n');
        self.noted_at = self.out.len();
    }

    fn aside(&mut self) {
        if self.out.len() != self.noted_at {
            self.gap();
        }
    }
}

pub fn shell_word(text: &str) -> String {
    let text = if clean(text) == text && !text.contains('\n') {
        text.to_owned()
    } else {
        one_line(text)
    };
    if !text.is_empty()
        && text
            .chars()
            .all(|ch| ch.is_alphanumeric() || "-_./:@=+%,".contains(ch))
        && !text.starts_with('-')
    {
        return text;
    }
    let quoted = format!("'{}'", text.replace('\'', r"'\''"));
    if text.starts_with('-') {
        format!("-- {quoted}")
    } else {
        quoted
    }
}

#[cfg(test)]
pub fn plain(width: usize) -> Screen {
    Screen {
        width,
        accent: None,
        truecolor: false,
        now: crate::time::Utc::parse("2026-06-10T02:00:00Z").unwrap(),
        offset: |_| 10 * 3600,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn control_sequences_leave_no_trace() {
        for (raw, shown) in [
            ("\u{1b}[31mred\u{1b}[0m", "red"),
            (
                "\u{1b}]8;;https://evil.test\u{7}link\u{1b}]8;;\u{7}",
                "link",
            ),
            ("\u{1b}]0;title\u{1b}\\text", "text"),
            ("\u{1b}]0;never ends", "]0;never ends"),
            ("\u{9b}31mred", "red"),
            ("\u{9d}0;title\u{9c}text", "text"),
            ("bold\u{1b}(B\u{1b}[m off", "bold off"),
            ("\u{1b}7saved\u{1b}8", "saved"),
            ("over\rwrite\u{8}", "overwrite"),
            ("\u{202e}txt.exe", "txt.exe"),
        ] {
            assert_eq!(clean(raw), shown);
        }
    }

    #[test]
    fn wide_characters_line_up_and_are_never_cut_in_half() {
        let screen = plain(16);
        let mut page = Page::new(&screen);
        page.table(
            0,
            &[column("NAME").shrinks_to(5), column("N").right()],
            &[
                vec![cell("池と蛙の観察日記"), cell("1")],
                vec![cell("👩‍👩‍👧 family"), cell("22")],
                vec![cell("pond"), cell("333")],
            ],
        );
        let text = page.finish();
        for line in text.lines() {
            assert_eq!(width(line), 16, "{line}");
        }
        assert!(text.contains("👩‍👩‍👧"), "{text}");
        assert_eq!(shorten("池と蛙", 4), "池…");
    }

    #[test]
    fn a_narrow_table_shortens_then_drops_the_least_important_columns() {
        let table = |width| {
            let screen = plain(width);
            let mut page = Page::new(&screen);
            page.table(
                0,
                &[
                    column("REPO"),
                    column("BRANCH").shrinks_to(6),
                    column("PATH").shrinks_to(8).optional(),
                ],
                &[vec![
                    cell("orchard"),
                    cell("feature/pears"),
                    cell("/home/kit/orchard"),
                ]],
            );
            page.finish()
        };
        assert!(table(60).contains("/home/kit/orchard"));
        assert!(table(34).contains("orchard  feature/pears  /home/kit…"));
        assert!(table(24).contains("orchard  feature/pears\n"));
        assert!(table(16).contains("orchard  featur…\n"));
    }

    #[test]
    fn wrapping_keeps_the_spaces_inside_a_line() {
        assert_eq!(wrap("a  = 1   ; b", 20), ["a  = 1   ; b"]);
        assert_eq!(wrap("            }", 14), ["            }"]);
        assert_eq!(
            wrap("  pear   quince  fig", 12),
            ["  pear", "  quince", "  fig"]
        );
        assert_eq!(wrap("  pear   fig  plum", 12), ["  pear   fig", "  plum"]);
    }

    #[test]
    fn prose_wraps_within_the_width_and_says_what_it_cut() {
        let screen = plain(20);
        let mut page = Page::new(&screen);
        let left = page.prose(
            2,
            Tone::Plain,
            "One long sentence about pears in the orchard",
            Some(2),
        );
        assert_eq!(left, 1);
        assert_eq!(page.finish(), "  One long sentence\n  about pears in th…\n");
    }

    #[test]
    fn a_suggested_command_is_never_wrapped_or_changed() {
        let screen = plain(20);
        let mut page = Page::new(&screen);
        page.line(0, &[cell("Pond")]);
        page.hint("Open it with", "fleetfrog open '/work/two  ponds.'");
        page.note("Nothing is deleted.");
        assert_eq!(
            page.finish(),
            "Pond\n\nOpen it with\n  fleetfrog open '/work/two  ponds.'\nNothing is deleted.\n"
        );
    }

    #[test]
    fn a_name_in_a_suggested_command_is_quoted() {
        assert_eq!(shell_word("Lilypad"), "Lilypad");
        assert_eq!(shell_word("Kit's $(pond)"), r"'Kit'\''s $(pond)'");
        assert_eq!(shell_word("--help"), "-- '--help'");
        assert_eq!(shell_word("path=/work/pear."), "path=/work/pear.");
        assert_eq!(shell_word("/work/two  ponds"), "'/work/two  ponds'");
    }
}
