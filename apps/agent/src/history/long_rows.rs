const TEXT_LIMIT: usize = 8 * 1024 * 1024;
const TEXTS_LIMIT: usize = 2 * TEXT_LIMIT;
const ROW_LIMIT: usize = TEXTS_LIMIT + 1024 * 1024;
const SHORTEST_TEXT_LIMIT: usize = 4096;
const KEY_MARKER: &[u8] = b"PRIVATE KEY";

struct Text {
    start: usize,
    limit: usize,
    escaping: bool,
    omitted: usize,
    marker_bytes: usize,
}

#[derive(Default)]
pub(super) struct LongRow {
    kept: Vec<u8>,
    text: Option<Text>,
}

fn after_last_line(text: &[u8]) -> Option<usize> {
    text.windows(2)
        .rposition(|pair| pair == br"\n")
        .map(|at| at + 2)
}

fn after_last_quote(text: &[u8]) -> Option<usize> {
    text.iter().rposition(|&byte| byte == b'"').map(|at| at + 1)
}

impl LongRow {
    pub(super) fn push(&mut self, bytes: &[u8]) {
        for &byte in bytes {
            if self.is_too_long() {
                return;
            }

            let Some(text) = &mut self.text else {
                self.kept.push(byte);
                if byte == b'"' {
                    self.open_text();
                }
                continue;
            };

            if byte == b'"' && !text.escaping {
                self.close_text();
                self.kept.push(byte);
                continue;
            }

            text.escaping = byte == b'\\' && !text.escaping;
            text.marker_bytes = match KEY_MARKER.get(text.marker_bytes) {
                Some(&next) if next == byte => text.marker_bytes + 1,
                Some(_) => usize::from(byte == KEY_MARKER[0]),
                None => text.marker_bytes,
            };

            if self.kept.len() - text.start < text.limit {
                self.kept.push(byte);
            } else {
                text.omitted += 1;
            }
        }
    }

    fn is_too_long(&self) -> bool {
        self.kept.len() > ROW_LIMIT
    }

    fn open_text(&mut self) {
        let start = self.kept.len();

        self.text = Some(Text {
            start,
            limit: TEXTS_LIMIT
                .saturating_sub(start)
                .clamp(SHORTEST_TEXT_LIMIT, TEXT_LIMIT),
            escaping: false,
            omitted: 0,
            marker_bytes: 0,
        });
    }

    fn close_text(&mut self) {
        let Some(text) = self.text.take().filter(|text| text.omitted > 0) else {
            return;
        };
        let beginning = &self.kept[text.start..];
        let holds_key = text.marker_bytes == KEY_MARKER.len();
        let cut = after_last_line(beginning)
            .or_else(|| after_last_quote(beginning))
            .filter(|_| !holds_key)
            .unwrap_or(0);
        let omitted = beginning.len() - cut + text.omitted;

        self.kept.truncate(text.start + cut);
        self.kept
            .extend_from_slice(format!("[{:.1} MB omitted]", omitted as f64 / 1e6).as_bytes());
    }

    pub(super) fn finish(self) -> Option<Vec<u8>> {
        (!self.is_too_long()).then_some(self.kept)
    }
}

#[cfg(test)]
mod tests {
    use serde_json::{Value, json};

    use super::{LongRow, ROW_LIMIT, TEXT_LIMIT};
    use crate::history::content::clean;

    fn shorten(row: &Value) -> Option<Value> {
        let mut long = LongRow::default();

        for part in row.to_string().as_bytes().chunks(65_521) {
            long.push(part);
        }

        let kept = long.finish()?;

        assert!(kept.len() <= ROW_LIMIT);
        Some(serde_json::from_slice(&kept).unwrap())
    }

    #[test]
    fn keeps_the_first_whole_lines_of_a_text_that_is_too_long() {
        let line = |number: usize| format!("{number} \\ \"kiwi\" 🥝 TOKEN=hunter{number}\t.");
        let lines: Vec<String> = (0..300_000).map(line).collect();
        let row = json!({"id":"before","text":lines.join("\n"),"after":[1,"after"]});
        let shortened = shorten(&row).unwrap();
        let text = shortened["text"].as_str().unwrap();
        let (beginning, note) = text.split_once("\n[").unwrap();
        let kept = beginning.lines().count();

        assert!(kept > 100_000);
        assert!(beginning.lines().eq(&lines[..kept]));
        assert!(note.ends_with(" MB omitted]"));
        assert_eq!(shortened["id"], "before");
        assert_eq!(shortened["after"], json!([1, "after"]));
    }

    #[test]
    fn keeps_no_part_of_a_credential_that_the_filter_can_no_longer_recognise() {
        let dots = |count| ".".repeat(count);
        let end = TEXT_LIMIT - 25;

        for (before, credential, after) in [
            (0, "password=\"orchard meadow\"", "."),
            (end, "password=\"orchard meadow\"", "."),
            (end, "https://kiwi:orchard,meadow@example.test", "."),
            (9_000_000, "curl -u KIWI\\nick:orchard1 ", ""),
            (9_000_000, "Authorization:\n  \"Basic orchard1\"", ""),
            (9_000_000, "-----BEGIN PRIVATE KEY-----\norchard\n", ""),
            (end, "\norchard\n-----END PRIVATE KEY-----\n", "."),
            (end, "\norchard\n-----END PGP PRIVATE KEY BLOCK-----\n", "."),
        ] {
            let text = format!("{} {credential} {}", dots(before), after.repeat(9_000_000));
            let shortened = shorten(&json!({ "text": text })).unwrap();
            let text = shortened["text"].as_str().unwrap();

            assert!(text.ends_with(" MB omitted]"));
            assert!(!clean(text).contains("orchard"), "{credential}");
        }
    }

    #[test]
    fn keeps_a_long_row_whole_when_none_of_its_texts_is_too_long() {
        let row = json!({"text":"kiwi\n\"🥝\"".repeat(450_000),"other":"plum ".repeat(1_300_000)});

        assert_eq!(shorten(&row).unwrap(), row);
    }

    #[test]
    fn limits_a_row_of_many_long_texts_without_losing_its_short_ones() {
        let block =
            |number| json!({"id":format!("call-{number}"),"text":"kiwi\n".repeat(1_400_000)});
        let row = json!((0..9).map(block).collect::<Vec<_>>());
        let shortened = shorten(&row).unwrap();

        for (number, block) in shortened.as_array().unwrap().iter().enumerate() {
            assert_eq!(block["id"], format!("call-{number}"));
        }
        assert_eq!(shorten(&json!(vec![1.5; 5_000_000])), None);
    }
}
