use std::time::Duration;

pub const LONG_WITHOUT_HUB: Duration = Duration::from_secs(3 * 60);

pub const FACE: &str = "M25 53C18 39 23 19 38 14C54 8 68 19 73 33C78 32 84 32 90 34C97 19 108 12 121 15C139 19 144 38 136 55C150 66 153 80 143 94C130 111 104 117 81 117C57 117 31 112 17 98C4 86 9 68 25 53Z";
pub const LEFT_EYE: &str = "M39 34L52 44L39 54";
pub const RIGHT_EYE: &str = "M105 50L125 50";
pub const SMILE: &str = "M45 78C63 95 96 98 117 79";
pub const FACE_WIDTH: f64 = 158.0;
pub const FACE_MIDDLE: f64 = 79.5;
pub const FACE_FLOOR: f64 = 122.0;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Paint {
    pub fill: u32,
    pub ink: u32,
}

pub const WELL: Paint = Paint {
    fill: 0x78df3e,
    ink: 0x073e30,
};
pub const UNREACHABLE: Paint = Paint {
    fill: 0xff5b4f,
    ink: 0x4d0b0b,
};

pub type Point = [f64; 2];

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Stroke {
    Move(Point),
    Line(Point),
    Curve(Point, Point, Point),
    Close,
}

pub fn strokes(data: &str) -> Vec<Stroke> {
    let mut strokes = Vec::new();
    let mut rest = data;

    while let Some(command) = rest.chars().next() {
        let end = rest[1..]
            .find(|letter: char| letter.is_ascii_uppercase())
            .map_or(rest.len(), |at| at + 1);
        let numbers: Vec<f64> = rest[1..end]
            .split_whitespace()
            .filter_map(|number| number.parse().ok())
            .collect();
        let point = |at: usize| [numbers[at], numbers[at + 1]];

        strokes.push(match command {
            'M' => Stroke::Move(point(0)),
            'L' => Stroke::Line(point(0)),
            'C' => Stroke::Curve(point(0), point(2), point(4)),
            _ => Stroke::Close,
        });

        rest = &rest[end..];
    }

    strokes
}

#[test]
fn a_drawing_is_read_in_order() {
    assert_eq!(
        strokes("M1 2L3 4.5C5 6 7 8 9 10Z"),
        [
            Stroke::Move([1.0, 2.0]),
            Stroke::Line([3.0, 4.5]),
            Stroke::Curve([5.0, 6.0], [7.0, 8.0], [9.0, 10.0]),
            Stroke::Close,
        ]
    );
}
