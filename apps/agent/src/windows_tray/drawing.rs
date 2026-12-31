use std::ptr::null_mut;

use windows_sys::Win32::Graphics::GdiPlus::{
    DashCapRound, FillModeWinding, GdipAddPathBezier, GdipAddPathLine, GdipClosePathFigure,
    GdipCreateBitmapFromScan0, GdipCreateHICONFromBitmap, GdipCreatePath, GdipCreatePen1,
    GdipCreateSolidFill, GdipDeleteBrush, GdipDeleteGraphics, GdipDeletePath, GdipDeletePen,
    GdipDisposeImage, GdipDrawPath, GdipFillPath, GdipGetImageGraphicsContext,
    GdipScaleWorldTransform, GdipSetPenLineCap197819, GdipSetPenLineJoin, GdipSetPixelOffsetMode,
    GdipSetSmoothingMode, GdipStartPathFigure, GdipTranslateWorldTransform, GdiplusStartup,
    GdiplusStartupInput, GpGraphics, GpPath, LineCapRound, LineJoinRound, MatrixOrderPrepend,
    PixelOffsetModeHalf, SmoothingModeAntiAlias8x8, UnitWorld,
};
use windows_sys::Win32::UI::WindowsAndMessaging::HICON;

use crate::frog::{
    FACE, FACE_FLOOR, FACE_MIDDLE, FACE_WIDTH, LEFT_EYE, Paint, RIGHT_EYE, SMILE, Stroke,
    UNREACHABLE, WELL, strokes,
};
use crate::status::ServiceStatus;

const OPAQUE: u32 = 0xff00_0000;
const PIXEL_FORMAT_32_BPP_ARGB: i32 = 0x0026_200a;
const LINE: f32 = 9.5;
const FACE_TOP: f64 = 6.0;

const ASLEEP: Paint = Paint {
    fill: 0xa9b8ae,
    ink: 0x26332d,
};
const LEFT_EYE_CLOSED: &str = "M34 44C38 52 49 52 53 44";
const RIGHT_EYE_CLOSED: &str = "M106 46C110 54 121 54 125 46";

fn start_drawing() {
    static STARTED: std::sync::Once = std::sync::Once::new();

    STARTED.call_once(|| {
        let input = GdiplusStartupInput {
            GdiplusVersion: 1,
            ..Default::default()
        };
        let mut token = 0;

        unsafe { GdiplusStartup(&mut token, &input, null_mut()) };
    });
}

fn with_path(data: &str, draw: impl FnOnce(*mut GpPath)) {
    let mut path = null_mut();
    let mut at = [0.0; 2];

    unsafe { GdipCreatePath(FillModeWinding, &mut path) };

    for stroke in strokes(data) {
        let [x, y] = at.map(|value| value as f32);

        unsafe {
            match stroke {
                Stroke::Move(to) => {
                    GdipStartPathFigure(path);
                    at = to;
                }
                Stroke::Line(to) => {
                    GdipAddPathLine(path, x, y, to[0] as f32, to[1] as f32);
                    at = to;
                }
                Stroke::Curve(from, towards, to) => {
                    GdipAddPathBezier(
                        path,
                        x,
                        y,
                        from[0] as f32,
                        from[1] as f32,
                        towards[0] as f32,
                        towards[1] as f32,
                        to[0] as f32,
                        to[1] as f32,
                    );
                    at = to;
                }
                Stroke::Close => {
                    GdipClosePathFigure(path);
                }
            }
        }
    }

    draw(path);
    unsafe { GdipDeletePath(path) };
}

fn paint_frog(canvas: *mut GpGraphics, status: ServiceStatus) {
    let (paint, eyes) = match status {
        ServiceStatus::Connected => (WELL, [LEFT_EYE, RIGHT_EYE]),
        ServiceStatus::Disconnected => (UNREACHABLE, [LEFT_EYE, RIGHT_EYE]),
        ServiceStatus::Stopped | ServiceStatus::NotInstalled => {
            (ASLEEP, [LEFT_EYE_CLOSED, RIGHT_EYE_CLOSED])
        }
    };
    let (mut fill, mut pen) = (null_mut(), null_mut());

    unsafe {
        GdipCreateSolidFill(OPAQUE | paint.fill, &mut fill);
        GdipCreatePen1(OPAQUE | paint.ink, LINE, UnitWorld, &mut pen);
        GdipSetPenLineCap197819(pen, LineCapRound, LineCapRound, DashCapRound);
        GdipSetPenLineJoin(pen, LineJoinRound);
    }

    with_path(FACE, |path| unsafe {
        GdipFillPath(canvas, fill.cast(), path);
    });

    for part in [FACE, eyes[0], eyes[1], SMILE] {
        with_path(part, |path| unsafe {
            GdipDrawPath(canvas, pen, path);
        });
    }

    unsafe {
        GdipDeletePen(pen);
        GdipDeleteBrush(fill.cast());
    }
}

pub fn draw_frog(status: ServiceStatus, size: i32) -> Option<HICON> {
    let (mut bitmap, mut canvas, mut icon) = (null_mut(), null_mut(), null_mut());
    let scale = size as f32 / FACE_WIDTH as f32;
    let middle = size as f32 / 2.0;

    start_drawing();

    unsafe {
        GdipCreateBitmapFromScan0(
            size,
            size,
            0,
            PIXEL_FORMAT_32_BPP_ARGB,
            std::ptr::null(),
            &mut bitmap,
        );
        GdipGetImageGraphicsContext(bitmap.cast(), &mut canvas);
        GdipSetSmoothingMode(canvas, SmoothingModeAntiAlias8x8);
        GdipSetPixelOffsetMode(canvas, PixelOffsetModeHalf);
        GdipTranslateWorldTransform(canvas, middle, middle, MatrixOrderPrepend);
        GdipScaleWorldTransform(canvas, scale, scale, MatrixOrderPrepend);
        GdipTranslateWorldTransform(
            canvas,
            -FACE_MIDDLE as f32,
            -((FACE_TOP + FACE_FLOOR) / 2.0) as f32,
            MatrixOrderPrepend,
        );
    }

    paint_frog(canvas, status);

    unsafe {
        GdipCreateHICONFromBitmap(bitmap, &mut icon);
        GdipDeleteGraphics(canvas);
        GdipDisposeImage(bitmap.cast());
    }

    (!icon.is_null()).then_some(icon)
}

#[test]
fn every_status_can_be_drawn_at_every_scale() {
    for status in [
        ServiceStatus::Connected,
        ServiceStatus::Disconnected,
        ServiceStatus::Stopped,
    ] {
        for size in [16, 20, 24, 32, 48, 80] {
            assert!(draw_frog(status, size).is_some(), "{status:?} at {size}");
        }
    }
}
