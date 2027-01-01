import AVKit
import PDFKit
import SwiftUI

struct TextFile: UIViewRepresentable {
    let text: String

    func makeUIView(context: Context) -> UITextView {
        let view = UITextView()
        view.isEditable = false
        view.isFindInteractionEnabled = true
        view.alwaysBounceVertical = true
        view.adjustsFontForContentSizeCategory = true
        view.font = UIFontMetrics(forTextStyle: .subheadline).scaledFont(for: .monospacedSystemFont(ofSize: 14, weight: .regular))
        view.textContainerInset = UIEdgeInsets(top: 14, left: 12, bottom: 24, right: 12)
        view.backgroundColor = UIColor(Color.card)
        view.text = text
        return view
    }

    func updateUIView(_ view: UITextView, context: Context) {
        if view.text != text { view.text = text }
    }
}

struct PDFFile: UIViewRepresentable {
    let document: PDFDocument

    func makeCoordinator() -> Links { Links() }

    func makeUIView(context: Context) -> PDFView {
        let view = PDFView()
        view.autoScales = true
        view.displayMode = .singlePageContinuous
        view.backgroundColor = UIColor(Color.shore)
        view.delegate = context.coordinator
        view.document = document
        return view
    }

    func updateUIView(_ view: PDFView, context: Context) {}

    @MainActor final class Links: NSObject, @MainActor PDFViewDelegate {
        func pdfViewWillClick(onLink sender: PDFView, with url: URL) {
            if ["https", "http"].contains(url.scheme?.lowercased() ?? "") { UIApplication.shared.open(url) }
        }
    }
}

struct ImageFile: UIViewRepresentable {
    let image: UIImage

    func makeUIView(context: Context) -> ZoomingImage { ZoomingImage(image) }
    func updateUIView(_ view: ZoomingImage, context: Context) {}

    final class ZoomingImage: UIScrollView, UIScrollViewDelegate {
        private let picture: UIImageView
        private var fitted = CGSize.zero

        init(_ image: UIImage) {
            picture = UIImageView(image: image)
            super.init(frame: .zero)
            picture.contentMode = .scaleAspectFit
            picture.accessibilityIgnoresInvertColors = true
            delegate = self
            maximumZoomScale = 8
            showsVerticalScrollIndicator = false
            showsHorizontalScrollIndicator = false
            addSubview(picture)
            let tap = UITapGestureRecognizer(target: self, action: #selector(toggleZoom))
            tap.numberOfTapsRequired = 2
            addGestureRecognizer(tap)
        }

        required init?(coder: NSCoder) { nil }

        override func layoutSubviews() {
            super.layoutSubviews()
            if bounds.size != fitted, let size = picture.image?.size, size.width > 0, size.height > 0 {
                fitted = bounds.size
                zoomScale = 1
                let scale = min(bounds.width / size.width, bounds.height / size.height)
                picture.frame = CGRect(x: 0, y: 0, width: size.width * scale, height: size.height * scale)
                contentSize = picture.frame.size
            }
            contentInset = UIEdgeInsets(top: max(0, (bounds.height - picture.frame.height) / 2),
                                        left: max(0, (bounds.width - picture.frame.width) / 2), bottom: 0, right: 0)
        }

        func viewForZooming(in scrollView: UIScrollView) -> UIView? { picture }

        @objc private func toggleZoom(_ tap: UITapGestureRecognizer) {
            let reduce = UIAccessibility.isReduceMotionEnabled
            if zoomScale > 1 { return setZoomScale(1, animated: !reduce) }
            let point = tap.location(in: picture)
            let size = CGSize(width: bounds.width / 3, height: bounds.height / 3)
            zoom(to: CGRect(x: point.x - size.width / 2, y: point.y - size.height / 2, width: size.width, height: size.height), animated: !reduce)
        }
    }
}

struct VideoFile: View {
    @State private var player: AVPlayer

    init(url: URL) { _player = State(initialValue: AVPlayer(url: url)) }

    var body: some View {
        VideoPlayer(player: player)
    }
}

struct WebsiteFile: View {
    let files: ItemFiles
    let path: String
    var drawing = false
    @State private var viewer: SiteViewer?
    @State private var problem: String?
    @State private var attempt = 0

    var body: some View {
        ZStack {
            if viewer?.stopped == true {
                FileProblem(problem: "This page stopped working.") {
                    viewer = nil
                    attempt += 1
                }
            } else if let viewer {
                SiteView(viewer: viewer)
                if viewer.loading { ProgressView() }
            } else if let problem {
                FileProblem(problem: problem) { attempt += 1 }
            } else {
                ProgressView()
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .toolbar {
            if let viewer, viewer.canGoBack {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Previous page", systemImage: "arrow.uturn.backward") { viewer.view.goBack() }
                }
            }
        }
        .alert("Couldn't open this page", isPresented: Binding(get: { viewer?.problem != nil }, set: { if !$0 { viewer?.problem = nil } }),
               presenting: viewer?.problem) { problem in
            if problem.errorCode == SiteProblem.notSaved.errorCode {
                Button("OK", role: .cancel) {}
            } else {
                Button("Try again") { viewer?.retry() }
                Button("Cancel", role: .cancel) {}
            }
        } message: { Text($0.message) }
        .task(id: attempt) {
            guard viewer == nil else { return }
            problem = nil
            do {
                _ = try await files.open(path)
                viewer = try await SiteViewer.open(SiteFiles(files: files, drawing: drawing ? path : nil), at: drawing ? "" : path)
            } catch {
                if !Task.isCancelled { problem = error.localizedDescription }
            }
        }
    }
}

private struct SiteView: UIViewRepresentable {
    let viewer: SiteViewer
    func makeUIView(context: Context) -> UIView { viewer.view }
    func updateUIView(_ view: UIView, context: Context) {}
}

struct FileProblem: View {
    let problem: String
    let retry: () -> Void

    var body: some View {
        ContentUnavailableView {
            Label("Couldn't open this file", systemImage: "doc")
        } description: {
            Text(problem)
        } actions: {
            Button("Try again", action: retry)
        }
    }
}
