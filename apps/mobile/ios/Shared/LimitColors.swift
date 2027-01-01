import SwiftUI

extension Color {
    static func pond(_ day: UInt32, _ night: UInt32) -> Color {
        Color(uiColor: UIColor { trait in
            let rgb = trait.userInterfaceStyle == .dark ? night : day
            return UIColor(red: CGFloat(rgb >> 16) / 255, green: CGFloat(rgb >> 8 & 255) / 255,
                           blue: CGFloat(rgb & 255) / 255, alpha: 1)
        })
    }

    static func series(_ color: SeriesColor) -> Color { .pond(color.day, color.night) }

    static func brand(_ tool: String?) -> Color { .series(Brand.of(tool: tool)?.shades.first ?? .chart1) }

    static let ink = pond(0x1b1c1b, 0xe5e9e5)
    static let warning = pond(0x905200, 0xe8b04f)
}

extension LimitReading.Tone {
    var color: Color? {
        switch self {
        case .plain: nil
        case .ahead: .warning
        case .danger: .pond(0xb3261e, 0xf0857c)
        }
    }
}
