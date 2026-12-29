use objc2::msg_send;
use objc2::rc::Retained;
use objc2::runtime::{AnyObject, Bool};
use objc2_app_kit::{
    NSAppearance, NSAppearanceNameAqua, NSAppearanceNameDarkAqua, NSBezierPath, NSColor, NSFont,
    NSFontAttributeName, NSForegroundColorAttributeName, NSGraphicsContext, NSImage,
    NSLineBreakMode, NSLineCapStyle, NSLineJoinStyle, NSMutableParagraphStyle,
    NSParagraphStyleAttributeName, NSStringDrawing,
};
use objc2_foundation::{
    NSAffineTransform, NSArray, NSDictionary, NSPoint, NSRect, NSSize, NSString,
};

const FACE: &str = "M25 53C18 39 23 19 38 14C54 8 68 19 73 33C78 32 84 32 90 34C97 19 108 12 121 15C139 19 144 38 136 55C150 66 153 80 143 94C130 111 104 117 81 117C57 117 31 112 17 98C4 86 9 68 25 53Z";
const LEFT_EYE: &str = "M39 34L52 44L39 54";
const RIGHT_EYE: &str = "M105 50L125 50";
const SMILE: &str = "M45 78C63 95 96 98 117 79";
const FACE_WIDTH: f64 = 158.0;
const FACE_MIDDLE: f64 = 79.5;
const FACE_FLOOR: f64 = 122.0;

const TRIANGLE: &str = "M8.7 1.6C9.5 0.2 11.5 0.2 12.3 1.6L20.6 15.9C21.4 17.3 20.4 19 18.8 19L2.2 19C0.6 19 -0.4 17.3 0.4 15.9Z";
const EXCLAMATION: &str = "M10.5 6L10.5 11.6M10.5 15.2L10.5 15.3";
const ALERT_YELLOW: u32 = 0xffd21f;

pub const ICON_SIZE: NSSize = NSSize::new(22.0, 20.0);

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Mood {
    Well,
    Alert,
    Unreachable,
}

impl Mood {
    fn paint(self) -> (Retained<NSColor>, Retained<NSColor>) {
        match self {
            Mood::Well => (hex(0x78df3e), hex(0x073e30)),
            Mood::Alert => (hex(ALERT_YELLOW), hex(0x4a3200)),
            Mood::Unreachable => (hex(0xff5b4f), hex(0x4d0b0b)),
        }
    }
}

pub fn hex(value: u32) -> Retained<NSColor> {
    let part = |shift: u32| f64::from(value >> shift & 255) / 255.0;

    NSColor::colorWithSRGBRed_green_blue_alpha(part(16), part(8), part(0), 1.0)
}

pub fn rect(x: f64, y: f64, width: f64, height: f64) -> NSRect {
    NSRect::new(NSPoint::new(x, y), NSSize::new(width, height))
}

pub fn path(data: &str) -> Retained<NSBezierPath> {
    let path = NSBezierPath::bezierPath();
    let mut rest = data;

    while let Some(command) = rest.chars().next() {
        let end = rest[1..]
            .find(|letter: char| letter.is_ascii_uppercase())
            .map_or(rest.len(), |at| at + 1);
        let numbers: Vec<f64> = rest[1..end]
            .split_whitespace()
            .filter_map(|number| number.parse().ok())
            .collect();
        let point = |at: usize| NSPoint::new(numbers[at], numbers[at + 1]);

        match command {
            'M' => path.moveToPoint(point(0)),
            'L' => path.lineToPoint(point(0)),
            'C' => path.curveToPoint_controlPoint1_controlPoint2(point(4), point(0), point(2)),
            _ => path.closePath(),
        }

        rest = &rest[end..];
    }

    path.setLineCapStyle(NSLineCapStyle::Round);
    path.setLineJoinStyle(NSLineJoinStyle::Round);
    path
}

fn draw_scaled(x: f64, y: f64, scale: f64, draw: impl FnOnce()) {
    let Some(context) = NSGraphicsContext::currentContext() else {
        return;
    };
    let transform = NSAffineTransform::new();

    context.saveGraphicsState();
    transform.translateXBy_yBy(x, y);
    transform.scaleBy(scale);
    let _: () = unsafe { msg_send![&*transform, concat] };
    draw();
    context.restoreGraphicsState();
}

fn draw_frog(area: NSRect, scale: f64, line: f64, ink: &NSColor, fill: Option<&NSColor>) {
    let x = area.origin.x + area.size.width / 2.0 - FACE_MIDDLE * scale;
    let y = area.origin.y + area.size.height - FACE_FLOOR * scale;

    draw_scaled(x, y, scale, || {
        if let Some(fill) = fill {
            fill.set();
            path(FACE).fill();
        }

        ink.set();

        for part in [FACE, LEFT_EYE, RIGHT_EYE, SMILE] {
            let part = path(part);

            part.setLineWidth(line);
            part.stroke();
        }
    });
}

pub fn draw_colour_frog(area: NSRect, line: f64, mood: Mood) {
    let (fill, ink) = mood.paint();

    draw_frog(area, area.size.width / FACE_WIDTH, line, &ink, Some(&fill));
}

pub fn image(size: NSSize, draw: impl Fn(NSRect) + 'static) -> Retained<NSImage> {
    let handler = block2::RcBlock::new(move |area: NSRect| -> Bool {
        draw(area);
        Bool::YES
    });

    NSImage::imageWithSize_flipped_drawingHandler(size, true, &handler)
}

pub fn colour_icon(mood: Mood) -> Retained<NSImage> {
    image(ICON_SIZE, move |_| {
        draw_colour_frog(rect(0.0, 1.5, 22.0, 17.0), 9.5, mood)
    })
}

pub fn alert_mark() -> Retained<NSImage> {
    image(NSSize::new(21.0, 20.0), |_| {
        let mark = path(EXCLAMATION);

        hex(ALERT_YELLOW).set();
        path(TRIANGLE).fill();
        hex(0x2b2100).set();
        mark.setLineWidth(2.2);
        mark.stroke();
    })
}

pub fn mono_icon() -> Retained<NSImage> {
    let icon = image(ICON_SIZE, |_| {
        draw_frog(
            rect(0.0, 1.5, 22.0, 16.6),
            0.136,
            9.3,
            &NSColor::blackColor(),
            None,
        )
    });

    icon.setTemplate(true);
    icon
}

pub fn is_dark(appearance: &NSAppearance) -> bool {
    let (light, dark) = unsafe { (NSAppearanceNameAqua, NSAppearanceNameDarkAqua) };

    appearance
        .bestMatchFromAppearancesWithNames(&NSArray::from_slice(&[light, dark]))
        .is_some_and(|name| &*name == dark)
}

pub fn brand(tool: &str, dark: bool) -> Retained<NSColor> {
    match (tool, dark) {
        ("claude-code", false) => hex(0xc85a35),
        ("claude-code", true) => hex(0xd97757),
        ("codex", false) => hex(0x049373),
        ("codex", true) => hex(0x3fc8a1),
        ("antigravity", false) => hex(0x6a3fc4),
        ("antigravity", true) => hex(0xb9a0f5),
        _ => NSColor::labelColor(),
    }
}

pub fn draw_tool_mark(tool: &str, origin: NSPoint, size: f64, color: &NSColor) {
    draw_scaled(origin.x, origin.y, size / 24.0, || {
        color.set();

        if tool == "antigravity" {
            path("M12 1C12.9 7 16.6 11.1 23 12C16.6 12.9 12.9 17 12 23C11.1 17 7.4 12.9 1 12C7.4 11.1 11.1 7 12 1Z").fill();
            return;
        }

        let shapes = match tool {
            "claude-code" => (0..6)
                .map(|spoke| {
                    let (sin, cos) = (f64::from(spoke) * std::f64::consts::PI / 6.0).sin_cos();
                    let line = path("");

                    line.moveToPoint(NSPoint::new(12.0 - 10.0 * sin, 12.0 - 10.0 * cos));
                    line.lineToPoint(NSPoint::new(12.0 + 10.0 * sin, 12.0 + 10.0 * cos));
                    line
                })
                .collect(),
            "codex" => vec![
                path("M12 2L21 7L21 17L12 22L3 17L3 7Z"),
                path("M7 10L10 12L7 14"),
                path("M13 14L17 14"),
            ],
            "grok-build" => vec![
                arc(145.0, 306.0),
                arc(-35.0, 126.0),
                path("M2 22L22 2L12 14"),
            ],
            _ => Vec::new(),
        };

        for shape in shapes {
            shape.setLineWidth(2.0);
            shape.stroke();
        }
    });
}

fn arc(start: f64, end: f64) -> Retained<NSBezierPath> {
    let arc = path("");

    arc.appendBezierPathWithArcWithCenter_radius_startAngle_endAngle(
        NSPoint::new(12.0, 12.0),
        8.6,
        start,
        end,
    );
    arc
}

pub fn draw_bar(area: NSRect, color: &NSColor) {
    let radius = area.size.height.min(area.size.width) / 2.0;

    color.set();
    NSBezierPath::bezierPathWithRoundedRect_xRadius_yRadius(area, radius, radius).fill();
}

pub struct Text {
    text: Retained<NSString>,
    attributes: Retained<NSDictionary<NSString, AnyObject>>,
    size: NSSize,
}

impl Text {
    pub fn new(text: &str, font: &NSFont, color: &NSColor) -> Self {
        let text = NSString::from_str(text);
        let paragraph = NSMutableParagraphStyle::new();

        paragraph.setLineBreakMode(NSLineBreakMode::ByTruncatingTail);

        let keys = unsafe {
            [
                NSFontAttributeName,
                NSForegroundColorAttributeName,
                NSParagraphStyleAttributeName,
            ]
        };
        let values: [&AnyObject; 3] = [font, color, &paragraph];
        let attributes = NSDictionary::from_slices(&keys, &values);
        let size = unsafe { text.sizeWithAttributes(Some(&attributes)) };

        Self {
            text,
            attributes,
            size,
        }
    }

    pub fn width(&self) -> f64 {
        self.size.width
    }

    pub fn draw_left(&self, x: f64, y: f64, widest: f64) -> f64 {
        let width = self.size.width.ceil().min(widest.max(0.0));

        unsafe {
            self.text.drawInRect_withAttributes(
                rect(x, y, width, self.size.height.ceil()),
                Some(&self.attributes),
            );
        }
        x + width
    }

    pub fn draw_right(&self, right: f64, y: f64) -> f64 {
        let x = right - self.size.width.ceil();

        self.draw_left(x, y, f64::INFINITY);
        x
    }
}
