import Foundation

struct PullQuery: Equatable {
    enum Filter: String, CaseIterable {
        case all, review, blocked
    }

    var page = 0
    var search = ""
    var filter = Filter.all

    func parameters(detailed: Bool) -> String {
        guard detailed else { return "?page=\(page)" }
        var components = URLComponents()
        var items = [URLQueryItem(name: "page", value: String(page))]
        items.append(URLQueryItem(name: "filter", value: filter.rawValue))
        let term = search.trimmingCharacters(in: .whitespacesAndNewlines)
        if !term.isEmpty { items.append(URLQueryItem(name: "q", value: term)) }
        components.queryItems = items
        return "?" + (components.percentEncodedQuery ?? "").replacingOccurrences(of: "+", with: "%2B")
    }
}
