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
