import Foundation
import Testing
@testable import MobileNavigation

@Test func markdownKeepsListsTablesAndCode() throws {
    let blocks = MarkdownBlocks.read("""
    # Field notes

    Bring the **paper map** and `tide.csv`
    today.

    - [x] Map
    - [ ] Torch
    - Water
      - Two litres

      Each
    1. Park
    2. Walk

    > [!NOTE]
    > Leave at dusk.

    | Stop | Distance |
    | --- | --- |
    | Jetty **one** | 0 km |
    | Hut | |

    ---

    ```swift
    let a = 1

    let b = 2
    ```

    ![Chart](images/chart.png)
    """)
    #expect(blocks.map(\.kind) == ["heading", "paragraph", "paragraph", "paragraph", "paragraph", "paragraph", "paragraph",
                                    "paragraph", "paragraph", "quote", "table", "rule", "code", "paragraph"])
    #expect(blocks.map(\.level).first == 1)
    #expect(blocks[1].spans.map(\.text).joined() == "Bring the paper map and tide.csv today.")
    #expect(blocks[1].spans.compactMap(\.style) == ["strong", "code"])
    #expect(blocks[2...8].map(\.marker) == ["☑", "☐", "•", "•", nil, "1.", "2."])
    #expect(blocks[2...8].map(\.depth) == [1, 1, 1, 2, 1, 1, 1])
    #expect(blocks[9].spans.map(\.text).joined() == "Note Leave at dusk.")
    #expect(blocks[10].rows == [["Stop", "Distance"], ["Jetty one", "0 km"], ["Hut", ""]])
    #expect(blocks[12].spans.map(\.text).joined() == "let a = 1\n\nlet b = 2\n")
    #expect(blocks[13].spans.first?.href == "images/chart.png")
}
