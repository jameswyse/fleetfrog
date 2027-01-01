import SwiftUI

struct LimitBar: View {
    let left: Double?
    let timeLeft: Double?
    let color: Color
    var height: CGFloat = 8

    var body: some View {
        GeometryReader { frame in
            ZStack(alignment: .leading) {
                Capsule().fill(Color.pond(0xe1e6e2, 0x363c38)).frame(height: height)
                if let left, left > 0 { Capsule().fill(color).frame(width: max(height, frame.size.width * min(1, left)), height: height) }
                if let timeLeft {
                    ZStack {
                        Rectangle().frame(width: 6, height: height).blendMode(.destinationOut)
                        Capsule().fill(Color.ink).frame(width: 2, height: height + 6)
                    }.offset(x: frame.size.width * min(max(timeLeft, 0), 1) - 3)
                }
            }.frame(height: height).compositingGroup()
        }.frame(height: height)
    }
}
