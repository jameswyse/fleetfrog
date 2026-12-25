#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Field<'a> {
    Number(u64),
    Bytes(&'a [u8]),
    Fixed,
}

#[derive(Debug, Default, PartialEq, Eq)]
pub(super) struct Message<'a>(Vec<(u64, Field<'a>)>);

fn varint(bytes: &mut &[u8]) -> Option<u64> {
    let mut number = 0;

    for shift in (0..64).step_by(7) {
        let (&byte, rest) = bytes.split_first()?;

        if shift == 63 && byte > 1 {
            return None;
        }
        *bytes = rest;
        number |= u64::from(byte & 0x7f) << shift;
        if byte < 0x80 {
            return Some(number);
        }
    }
    None
}

fn take<'a>(bytes: &mut &'a [u8], length: u64) -> Option<&'a [u8]> {
    let (taken, rest) = bytes.split_at_checked(length.try_into().ok()?)?;

    *bytes = rest;
    Some(taken)
}

impl<'a> Message<'a> {
    pub(super) fn parse(mut bytes: &'a [u8]) -> Option<Self> {
        let mut fields = Vec::new();

        while !bytes.is_empty() {
            let tag = varint(&mut bytes)?;
            let field = match tag & 7 {
                0 => Field::Number(varint(&mut bytes)?),
                1 => take(&mut bytes, 8).map(|_| Field::Fixed)?,
                2 => {
                    let length = varint(&mut bytes)?;

                    Field::Bytes(take(&mut bytes, length)?)
                }
                5 => take(&mut bytes, 4).map(|_| Field::Fixed)?,
                _ => return None,
            };

            fields.push((tag >> 3, field));
        }
        Some(Self(fields))
    }

    fn all(&self, number: u64) -> impl DoubleEndedIterator<Item = Field<'a>> + '_ {
        self.0
            .iter()
            .filter(move |(found, _)| *found == number)
            .map(|(_, field)| *field)
    }

    pub(super) fn number(&self, number: u64) -> Option<u64> {
        self.all(number).rev().find_map(|field| match field {
            Field::Number(value) => Some(value),
            _ => None,
        })
    }

    pub(super) fn numbers(&self, number: u64) -> Vec<u64> {
        self.all(number)
            .flat_map(|field| match field {
                Field::Number(value) => vec![value],
                Field::Bytes(mut packed) => std::iter::from_fn(|| varint(&mut packed)).collect(),
                Field::Fixed => Vec::new(),
            })
            .collect()
    }

    pub(super) fn texts(&self, number: u64) -> impl DoubleEndedIterator<Item = &'a str> + '_ {
        self.all(number)
            .filter_map(|field| match field {
                Field::Bytes(bytes) => std::str::from_utf8(bytes).ok(),
                _ => None,
            })
            .filter(|text| !text.is_empty())
    }

    pub(super) fn text(&self, number: u64) -> Option<&'a str> {
        self.texts(number).next_back()
    }

    pub(super) fn messages(&self, number: u64) -> Vec<Message<'a>> {
        self.all(number)
            .filter_map(|field| match field {
                Field::Bytes(bytes) => Message::parse(bytes),
                _ => None,
            })
            .collect()
    }

    pub(super) fn message(&self, number: u64) -> Option<Message<'a>> {
        self.messages(number).pop()
    }
}

#[cfg(test)]
mod tests {
    use super::Message;

    #[test]
    fn reads_the_fields_the_encoding_guide_gives() {
        let message = Message::parse(&[
            0x08, 0x96, 0x01, 0x12, 0x07, b't', b'e', b's', b't', b'i', b'n', b'g', 0x32, 0x06,
            0x03, 0x8e, 0x02, 0x9e, 0xa7, 0x05,
        ])
        .unwrap();

        assert_eq!(message.number(1), Some(150));
        assert_eq!(message.text(2), Some("testing"));
        assert_eq!(message.numbers(6), [3, 270, 86942]);
        assert_eq!(message.number(9), None);

        let largest = Message::parse(&[
            0x08, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x01,
        ])
        .unwrap();

        assert_eq!(largest.number(1), Some(u64::MAX));
    }

    #[test]
    fn refuses_a_message_that_ends_early() {
        for cut_off in [
            &[0x08][..],
            &[0x08, 0x96],
            &[0x12, 0x07, b't'],
            &[0x0d, 0x00],
            &[0x0b],
            &[0xff; 12],
            &[
                0x08, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x02,
            ],
        ] {
            assert_eq!(Message::parse(cut_off), None, "{cut_off:?}");
        }
    }
}
