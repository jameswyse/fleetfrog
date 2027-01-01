import PDFKit
import SwiftUI

private struct Opened {
    let item: LibraryItem
    let files: ItemFiles
}

struct LibraryItemScreen: View {
    let hub: Hub
    let entry: LibraryEntry
    @State private var page = PageLoad<Opened>()
    @State private var attempt = 0
    @State private var showsComments = false
    @Environment(OfflineLibrary.self) private var offline
    @Environment(LibraryEdits.self) private var edits
    @Environment(CommentsByItem.self) private var commentsByItem
    @Environment(\.dismiss) private var dismiss
    @Environment(\.isPresented) private var isPresented

    private var comments: LibraryComments { commentsByItem[entry.id] }

    var body: some View {
        Group {
            if let opened = page.value {
                content(opened)
            } else if let problem = page.problem {
                FileProblem(problem: problem) { attempt += 1 }
            } else {
                ProgressView()
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .modifier(ReadingArea(line: line))
        .navigationTitle(page.value?.item.entry.name ?? entry.name).navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if let opened = page.value, opened.item.files.count > 1 {
                ToolbarItem(placement: .topBarTrailing) {
                    NavigationLink {
                        LibraryFileList(page: page, recheck: load)
                    } label: {
                        Label("Files", systemImage: "list.bullet")
                    }
                }
            }
        }
        .toolbar {
            if let opened = page.value, offline.access != .locked {
                ToolbarItem(placement: .topBarTrailing) { SaveOfflineButton(item: opened.item) }
            }
        }
        .toolbar { LibraryMoreMenu(entry: page.value?.item.entry ?? entry) }
        .onLibraryUpdate { edit in
            guard let opened = page.value else { return }
            guard let changed = edit.applied(to: opened.item.entry) else {
                if isPresented { dismiss() }
                return
            }
            var item = opened.item
            item.entry = changed
            page.show(Opened(item: item, files: opened.files))
        } reread: { edit in
            if let edit, edit.applied(to: page.value?.item.entry ?? entry) == nil { return }
            await load()
        }
        .hidesTabsWhileReading()
        .sheet(isPresented: $showsComments) {
            CommentsSheet(name: page.value?.item.entry.name ?? entry.name, version: page.value?.item.version, comments: comments)
        }
        .task(id: [edits.access != .hidden && edits.connected ? "ready" : nil, page.value?.item.version.map(String.init)]) {
            if edits.access != .hidden && edits.connected && page.value != nil { await comments.load() }
        }
        .task(id: attempt) { if page.value == nil || page.problem != nil { await load() } }
        .onChange(of: offline.items.first { $0.entry.id == entry.id }) { _, saved in
            if let saved { page.show(opened(saved, savedOffline: true)) } else { Task { await load() } }
        }
    }

    private var line: CommentsLine? {
        edits.access == .hidden ? nil : CommentsLine(comments: comments) { showsComments = true }
    }

    @ViewBuilder private func content(_ opened: Opened) -> some View {
        switch opened.item.opening {
        case .nothing:
            ContentUnavailableView("No files", systemImage: "doc")
        case .file(let file):
            LibraryFileView(file: file, listed: opened.item.files, files: opened.files, recheck: load).id(opened.item.readingID(of: file))
        case .images(let images):
            ScrollView {
                LazyVStack(spacing: 18) {
                    ForEach(images) { file in
                        NavigationLink {
                            LibraryFileScreen(file: file, page: page, recheck: load)
                        } label: {
                            VStack(alignment: .leading, spacing: 8) {
                                if file.viewer == .image { FilePicture(files: opened.files, file: file, label: file.name).id(file.sha256) }
                                Text(file.name).font(.subheadline).foregroundStyle(.secondary)
                            }
                        }.buttonStyle(.plain)
                    }
                }.padding(16)
            }
        }
    }

    private func load() async {
        defer { if !edits.connected { Task { await edits.check() } } }
        let saved = await OfflineStore.shared.item(entry.id, hub.signIn)
        if let saved, page.value == nil { page.show(opened(saved, savedOffline: true)) }
        await page.load {
            guard let saved else { return opened(try await hub.libraryItem(entry.id)) }
            let item = try await offline.update(saved)
            return opened(item, savedOffline: await OfflineStore.shared.item(entry.id, hub.signIn)?.files == item.files)
        }
    }

    private func opened(_ item: LibraryItem, savedOffline: Bool = false) -> Opened {
        if let value = page.value, value.item == item, value.files.savedOffline == savedOffline { return value }
        return Opened(item: item, files: LibraryCache.files(of: item, hub: hub, savedOffline: savedOffline))
    }
}

private struct WhileOpen<Content: View>: View {
    let page: PageLoad<Opened>
    let recheck: () async -> Void
    @ViewBuilder let content: (Opened) -> Content

    var body: some View {
        if let opened = page.value {
            content(opened)
        } else if let problem = page.problem {
            FileProblem(problem: problem) { Task { await recheck() } }
        } else {
            ProgressView()
        }
    }
}

private struct ReadingArea: ViewModifier {
    var line: CommentsLine?
    @Environment(\.tabBarHeight) private var tabBarHeight

    func body(content: Content) -> some View {
        VStack(spacing: 0) {
            line
            content
        }
        .padding(.bottom, tabBarHeight)
        .ignoresSafeArea(edges: tabBarHeight == 0 ? .bottom : [])
        .background(Color.shore)
    }
}

private struct LibraryFileList: View {
    let page: PageLoad<Opened>
    let recheck: () async -> Void

    var body: some View {
        WhileOpen(page: page, recheck: recheck) { opened in
            ListWithoutLines {
                ForEach(opened.item.files.filter { !$0.deleted }) { file in
                    NavigationLink {
                        LibraryFileScreen(file: file, page: page, recheck: recheck)
                    } label: {
                        VStack(alignment: .leading, spacing: 4) {
                            Text(file.name)
                            let folder = file.path.split(separator: "/").dropLast().joined(separator: " / ")
                            let size = file.missing ? "Missing" : Int64(file.size).formatted(.byteCount(style: .file))
                            Text(folder.isEmpty ? size : folder + " · " + size).font(.subheadline).foregroundStyle(.secondary)
                        }.padding(.vertical, 3)
                    }.disabled(file.missing)
                }.listRowBackground(Color.card)
            }
            .projectListStyle()
        }
        .navigationTitle("Files")
        .hidesTabsWhileReading()
    }
}

private struct LibraryFileScreen: View {
    let file: LibraryFile
    let page: PageLoad<Opened>
    let recheck: () async -> Void

    var body: some View {
        let shown = page.value?.item.current(file)
        WhileOpen(page: page, recheck: recheck) { opened in
            if let shown {
                LibraryFileView(file: shown, listed: opened.item.files, files: opened.files, recheck: recheck)
                    .id(opened.item.readingID(of: shown))
            } else {
                FileProblem(problem: HubError.removed.rawValue) { Task { await recheck() } }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .modifier(ReadingArea())
        .navigationTitle(shown?.name ?? file.name).navigationBarTitleDisplayMode(.inline)
        .hidesTabsWhileReading()
    }
}

private struct LibraryFileView: View {
    let file: LibraryFile
    let listed: [LibraryFile]
    let files: ItemFiles
    let recheck: () async -> Void
    @State private var page = PageLoad<Shown>()
    @State private var attempt = 0

    private enum Shown {
        case markdown([Conversation.Block], URL)
        case text(String, URL)
        case image(UIImage, URL)
        case pdf(PDFDocument, URL)
        case site(drawing: Bool, URL)
        case video(URL)
        case other(URL)

        var url: URL {
            switch self {
            case .markdown(_, let url), .text(_, let url), .image(_, let url), .pdf(_, let url), .site(_, let url),
                 .video(let url), .other(let url): url
            }
        }
    }

    var body: some View {
        Group {
            switch page.value {
            case .markdown(let blocks, _): MarkdownFile(blocks: blocks, path: file.path, listed: listed, files: files)
            case .text(let text, _): TextFile(text: text)
            case .image(let image, _): ImageFile(image: image).accessibilityElement().accessibilityLabel(file.name).accessibilityAddTraits(.isImage)
            case .pdf(let document, _): PDFFile(document: document)
            case .site(let drawing, _): WebsiteFile(files: files, path: file.path, drawing: drawing)
            case .video(let url): VideoFile(url: url)
            case .other(let url):
                ContentUnavailableView {
                    Label(file.name, systemImage: "doc")
                } description: {
                    Text("FleetFrog can't show this type of file.")
                } actions: {
                    ShareLink("Open in another app", item: url)
                }
            case .none:
                if let problem = page.problem {
                    FileProblem(problem: problem) { attempt += 1 }
                } else if waits && attempt == 0 {
                    ContentUnavailableView {
                        Label(file.name, systemImage: "doc")
                    } description: {
                        if file.viewer == .unsupported { Text("FleetFrog can't show this type of file.") }
                    } actions: {
                        Button("Download (\(Int64(file.size).formatted(.byteCount(style: .file))))") { attempt += 1 }
                    }
                } else {
                    ProgressView()
                }
            }
        }
        .toolbar {
            if let url = page.value?.url, !isPartOfSite {
                ToolbarItem(placement: .topBarTrailing) { ShareLink(item: url) }
            }
        }
        .task(id: "\(attempt)/\(waits)") { if page.value == nil && (attempt > 0 || !waits) { await load() } }
    }

    private var isPartOfSite: Bool { file.viewer == .website && listed.count > 1 }

    private var waits: Bool { !files.savedOffline && (file.isLarge || file.viewer == .unsupported) }

    private func load() async {
        await page.load { try await Self.show(file, at: files.open(file.path)) }
        if page.problem == HubError.missing.rawValue { await recheck() }
    }

    nonisolated private static func show(_ file: LibraryFile, at url: URL) async throws -> Shown {
        switch file.viewer {
        case .markdown:
            guard let text = readableText(try Data(contentsOf: url)) else { return .other(url) }
            return .markdown(MarkdownBlocks.read(text), url)
        case .text, .unknown:
            guard let text = readableText(try Data(contentsOf: url)) else { return .other(url) }
            return .text(text, url)
        case .image: return await readPicture(url).map { .image($0, url) } ?? .other(url)
        case .pdf: return PDFDocument(url: url).map { .pdf($0, url) } ?? .other(url)
        case .website: return .site(drawing: false, url)
        case .drawing: return .site(drawing: true, url)
        case .video:
            let input = try FileHandle(forReadingFrom: url)
            defer { try? input.close() }
            return isStreamingPlaylist(try input.read(upToCount: 4096) ?? Data()) ? .other(url) : .video(url)
        case .unsupported: return .other(url)
        }
    }
}
