enum SeriesColor: CaseIterable, Comparable, Sendable {
    case anthropic1, anthropic2, anthropic3
    case openai1, openai2, openai3
    case deepseek1, deepseek2, deepseek3
    case xai1, xai2, pi1, opencode1, kimi1, kimi2, google1, google2, zai1
    case chart1, chart2, chart3, chart4, chart5, chart6, rest

    var day: UInt32 { shades.day }
    var night: UInt32 { shades.night }

    private var shades: (day: UInt32, night: UInt32) {
        switch self {
        case .anthropic1: (0xc85a35, 0xd97757)
        case .anthropic2: (0x7a2a08, 0x983d1d)
        case .anthropic3: (0xee9374, 0xfdcaba)
        case .openai1: (0x049373, 0x3fc8a1)
        case .openai2: (0x034f3c, 0x0d745b)
        case .openai3: (0x63b89c, 0x9ff3d8)
        case .deepseek1: (0x4d6bfe, 0x6988fe)
        case .deepseek2: (0x222ba5, 0x3b51bc)
        case .deepseek3: (0x8fa9fe, 0xb7c9fd)
        case .xai1: (0x1b1c1b, 0xe5e9e5)
        case .xai2: (0x5c605c, 0x868e86)
        case .pi1: (0xad7c17, 0xf1be58)
        case .opencode1: (0x9d4fb5, 0xd59cea)
        case .kimi1: (0x0a4f8f, 0xa8d4ff)
        case .kimi2: (0x55b4e8, 0x2f6f9f)
        case .google1: (0x6a3fc4, 0xb9a0f5)
        case .google2: (0xb79df0, 0x6f4fc0)
        case .zai1: (0xa42763, 0xff8abc)
        case .chart1: (0x048dc6, 0x3abefc)
        case .chart2: (0x7a5101, 0xb27e03)
        case .chart3: (0xcc53a6, 0xff94c8)
        case .chart4: (0x6e8e35, 0xabd16e)
        case .chart5: (0x761f91, 0xab79f0)
        case .chart6: (0x02686d, 0x16a099)
        case .rest: (0xaeb6ae, 0x666e66)
        }
    }
}

enum Brand: CaseIterable, Sendable {
    case anthropic, openai, deepseek, xai, pi, opencode, kimi, google, zai

    private static let tools: [String: Brand] = [
        "claude-code": .anthropic, "codex": .openai, "deepseek": .deepseek, "grok-build": .xai, "pi": .pi,
        "opencode": .opencode, "kimi-code": .kimi, "antigravity": .google, "zcode": .zai
    ]

    private static let models: [(prefix: String, brand: Brand)] = [
        ("claude", .anthropic), ("gpt", .openai), ("deepseek-", .deepseek), ("grok-", .xai), ("k3", .kimi),
        ("kimi-", .kimi), ("gemini-", .google), ("glm-", .zai)
    ]

    static func of(tool: String?) -> Brand? { tool.flatMap { tools[$0] } }

    static func of(model: String?) -> Brand? {
        guard let name = model?.split(separator: "/").last else { return nil }
        return models.first { name.hasPrefix($0.prefix) }?.brand
    }

    var shades: [SeriesColor] {
        switch self {
        case .anthropic: [.anthropic1, .anthropic2, .anthropic3]
        case .openai: [.openai1, .openai2, .openai3]
        case .deepseek: [.deepseek1, .deepseek2, .deepseek3]
        case .xai: [.xai1, .xai2]
        case .pi: [.pi1]
        case .opencode: [.opencode1]
        case .kimi: [.kimi1, .kimi2]
        case .google: [.google1, .google2]
        case .zai: [.zai1]
        }
    }
}

extension UsageGrouping {
    private static let charted = 6
    private static let unbranded: [SeriesColor] = [.chart1, .chart2, .chart3, .chart4, .chart5, .chart6]

    private func choices(_ id: String?) -> [SeriesColor] {
        switch self {
        case .agent: Brand.of(tool: id).map { Array($0.shades.prefix(1)) } ?? Self.unbranded
        case .model: Brand.of(model: id)?.shades ?? Self.unbranded
        case .project: Self.unbranded
        }
    }

    func colors(largestFirst ids: [String?]) -> [String?: SeriesColor] {
        let most = ids.count == Self.charted + 1 ? ids.count : Self.charted
        var colors: [String?: SeriesColor] = [:]
        for id in ids where colors.count < most {
            if let color = choices(id).first(where: { !colors.values.contains($0) }) { colors[id] = color }
        }
        return colors
    }
}
