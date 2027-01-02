import Foundation

func instant(_ iso: String?) -> Date? {
    guard let iso else { return nil }
    return try? Date(iso, strategy: Date.ISO8601FormatStyle(includingFractionalSeconds: true))
}

func timestamp(_ date: Date) -> String {
    date.formatted(Date.ISO8601FormatStyle(includingFractionalSeconds: true))
}
