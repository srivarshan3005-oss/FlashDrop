import SwiftUI
import UniformTypeIdentifiers
import Network
import WebKit

/// FlashDrop for iOS: the existing web app (bundled folder `web`) in a WKWebView, served from a loopback-only HTTP server
/// (http://127.0.0.1:<port>), so the page is a SECURE CONTEXT. That is what camera QR scanning and WebCrypto need; a custom
/// URL scheme would not reliably give that, so none is used. Adds native saving: the web app's save/folder picker calls are
/// answered by the iOS document picker (`IosFs`), and files are streamed to the folder the user chose.
/// NOT BUILT OR TESTED (no Mac/Xcode available). Things to confirm on a device: the secure-context behaviour of
/// 127.0.0.1 in WKWebView, security-scoped folder access, and background suspension (iOS suspends the app, so transfers pause).
struct WebHost: UIViewRepresentable {
    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeUIView(context: Context) -> WKWebView {
        let cfg = WKWebViewConfiguration()
        cfg.userContentController.add(context.coordinator, name: "flashdropSave")
        cfg.userContentController.addScriptMessageHandler(context.coordinator.fs, contentWorld: .page, name: "flashdropFs")
        cfg.userContentController.addUserScript(WKUserScript(source: Coordinator.downloadHook, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        cfg.allowsInlineMediaPlayback = true
        let web = WKWebView(frame: .zero, configuration: cfg)
        web.navigationDelegate = context.coordinator
        context.coordinator.web = web
        if let root = Bundle.main.url(forResource: "web", withExtension: nil), let server = try? LocalServer(root: root), let port = try? server.start() {
            context.coordinator.server = server
            context.coordinator.port = port
            web.load(URLRequest(url: URL(string: "http://127.0.0.1:\(port)/FlashDrop/index.html")!))
        } else {
            web.loadHTMLString("<h3>FlashDrop could not start its local page.</h3>", baseURL: nil)
        }
        return web
    }

    func updateUIView(_ uiView: WKWebView, context: Context) {}

    final class Coordinator: NSObject, WKNavigationDelegate, WKScriptMessageHandler {
        weak var web: WKWebView?
        var server: LocalServer?
        var port: UInt16 = 0
        let fs = IosFs()
        private var handle: FileHandle?
        private var tempURL: URL?
        private var finalName = "FlashDrop-file"

        /// Intercepts clicks on <a download href="blob:..."> and streams the blob to native code in 1 MiB slices (never whole in memory).
        static let downloadHook = """
        document.addEventListener('click', async (e) => {
          const a = e.target.closest && e.target.closest('a[download][href^="blob:"]');
          if (!a) return;
          e.preventDefault();
          const post = (m) => window.webkit.messageHandlers.flashdropSave.postMessage(m);
          try {
            const blob = await (await fetch(a.href)).blob();
            post({ op: 'begin', name: a.getAttribute('download') || 'FlashDrop-file' });
            const STEP = 1024 * 1024;
            for (let o = 0; o < blob.size; o += STEP) {
              const buf = new Uint8Array(await blob.slice(o, o + STEP).arrayBuffer());
              let bin = ''; for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
              post({ op: 'write', data: btoa(bin) });
            }
            post({ op: 'end' });
          } catch (err) { post({ op: 'abort' }); }
        }, true);
        """

        static func safeName(_ raw: String) -> String {
            let base = raw.split(whereSeparator: { $0 == "/" || $0 == "\\" }).last.map(String.init) ?? ""
            let bad = CharacterSet(charactersIn: "<>:\"|?*").union(.controlCharacters)
            var n = base.unicodeScalars.map { bad.contains($0) ? "_" : String($0) }.joined()
            n = String(n.drop(while: { $0 == "." })).trimmingCharacters(in: .whitespaces)
            return String((n.isEmpty ? "FlashDrop-file" : n).prefix(180))
        }

        func userContentController(_ c: WKUserContentController, didReceive message: WKScriptMessage) {
            guard let body = message.body as? [String: Any], let op = body["op"] as? String else { return }
            switch op {
            case "begin":
                closeAndDelete()
                finalName = Coordinator.safeName((body["name"] as? String) ?? "")
                let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
                try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
                let url = dir.appendingPathComponent(finalName)
                FileManager.default.createFile(atPath: url.path, contents: nil)
                handle = try? FileHandle(forWritingTo: url)
                tempURL = url
            case "write":
                if let s = body["data"] as? String, let d = Data(base64Encoded: s) {
                    do { try handle?.write(contentsOf: d) } catch { closeAndDelete() }
                }
            case "end":
                try? handle?.close(); handle = nil
                if let url = tempURL { present(url) }
            default:
                closeAndDelete()
            }
        }

        private func closeAndDelete() {
            try? handle?.close(); handle = nil
            if let u = tempURL { try? FileManager.default.removeItem(at: u.deletingLastPathComponent()) }
            tempURL = nil
        }

        private func present(_ url: URL) {
            DispatchQueue.main.async {
                let picker = UIDocumentPickerViewController(forExporting: [url], asCopy: true) // "Save to Files"
                guard let root = UIApplication.shared.connectedScenes.compactMap({ ($0 as? UIWindowScene)?.keyWindow?.rootViewController }).first else { return }
                var top = root; while let p = top.presentedViewController { top = p }
                top.present(picker, animated: true)
            }
        }

        /// Only the bundled app may load; web links open in Safari.
        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
            guard let url = action.request.url else { return decisionHandler(.cancel) }
            switch url.scheme {
            case "blob", "about": decisionHandler(.allow)
            case "http", "https":
                if url.host == "127.0.0.1" && url.port == Int(port) { decisionHandler(.allow) }
                else { UIApplication.shared.open(url); decisionHandler(.cancel) }
            default: decisionHandler(.cancel)
            }
        }
    }
}

/// Minimal static file server on 127.0.0.1 only, for the bundled `web` folder. GET and HEAD only; the Host header must be
/// 127.0.0.1:<port> (blocks DNS-rebinding pages); paths cannot leave the folder.
final class LocalServer {
    private let listener: NWListener
    private let root: URL
    private let queue = DispatchQueue(label: "flashdrop.localserver")
    private(set) var port: UInt16 = 0

    init(root: URL) throws {
        self.root = root.standardizedFileURL
        let params = NWParameters.tcp
        params.requiredLocalEndpoint = NWEndpoint.hostPort(host: .ipv4(.loopback), port: .any)
        listener = try NWListener(using: params)
    }

    func start() throws -> UInt16 {
        let ready = DispatchSemaphore(value: 0)
        listener.stateUpdateHandler = { state in
            switch state { case .ready, .failed, .cancelled: ready.signal(); default: break }
        }
        listener.newConnectionHandler = { [weak self] c in self?.handle(c) }
        listener.start(queue: queue)
        _ = ready.wait(timeout: .now() + 5)
        guard let p = listener.port?.rawValue, p != 0 else { throw URLError(.cannotConnectToHost) }
        port = p
        return p
    }

    deinit { listener.cancel() }

    private func handle(_ c: NWConnection) {
        c.start(queue: queue)
        c.receive(minimumIncompleteLength: 1, maximumLength: 8192) { [weak self] data, _, _, _ in
            guard let self, let data, let text = String(data: data, encoding: .utf8) else { return c.cancel() }
            let lines = text.components(separatedBy: "\r\n")
            let parts = lines.first?.split(separator: " ") ?? []
            let host = lines.first(where: { $0.lowercased().hasPrefix("host:") })?.dropFirst(5).trimmingCharacters(in: .whitespaces)
            guard parts.count >= 2, parts[0] == "GET" || parts[0] == "HEAD", host == "127.0.0.1:\(self.port)" else { return self.send(c, 400, "text/plain", Data(), head: false) }
            self.serve(c, path: String(parts[1]), head: parts[0] == "HEAD")
        }
    }

    private func serve(_ c: NWConnection, path raw: String, head: Bool) {
        var path = (raw.split(separator: "?").first.map(String.init) ?? raw).removingPercentEncoding ?? ""
        if path.contains("..") || path.contains("\0") { return send(c, 400, "text/plain", Data(), head: head) }
        if path.hasSuffix("/") { path += "index.html" }
        let rel = path.hasPrefix("/FlashDrop/") ? String(path.dropFirst("/FlashDrop/".count)) : String(path.dropFirst())
        let file = root.appendingPathComponent(rel).standardizedFileURL
        guard file.path.hasPrefix(root.path), let body = try? Data(contentsOf: file) else { return send(c, 404, "text/plain", Data(), head: head) }
        let mime = UTType(filenameExtension: file.pathExtension)?.preferredMIMEType ?? "application/octet-stream"
        send(c, 200, mime, body, head: head)
    }

    private func send(_ c: NWConnection, _ code: Int, _ mime: String, _ body: Data, head: Bool) {
        let header = "HTTP/1.1 \(code) \(code == 200 ? "OK" : "Error")\r\nContent-Type: \(mime)\r\nContent-Length: \(body.count)\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n"
        var out = Data(header.utf8)
        if !head { out.append(body) }
        c.send(content: out, completion: .contentProcessed { _ in c.cancel() })
    }
}

/// Native saving for the web app (counterpart of src/core/native-fs.ts). The user picks a destination FOLDER in the Files
/// picker; the page only ever sees integer handles. Files are written as `<name>.flashdrop-part` and renamed when complete; nothing
/// is overwritten (a number is added instead).
final class IosFs: NSObject, WKScriptMessageHandlerWithReply, UIDocumentPickerDelegate {
    private enum Dest { case folder(URL), single(folder: URL, name: String) }
    private struct Writer { let handle: FileHandle; let tmp: URL; let target: URL }
    private var dests: [Int: Dest] = [:]
    private var writers: [Int: Writer] = [:]
    private var scoped: [URL] = []
    private var next = 1
    private var reply: ((Any?, String?) -> Void)?
    private var pendingSave: String?

    static func validSegment(_ s: String) -> Bool {
        if s.isEmpty || s.count > 180 || s == "." || s == ".." || s.hasSuffix(".") || s.hasSuffix(" ") { return false }
        if s.unicodeScalars.contains(where: { CharacterSet.controlCharacters.contains($0) || "<>:\"/\\|?*".unicodeScalars.contains($0) }) { return false }
        let stem = s.split(separator: ".", omittingEmptySubsequences: false).first.map { $0.uppercased() } ?? ""
        return !["CON", "PRN", "AUX", "NUL"].contains(stem) && !(stem.count == 4 && (stem.hasPrefix("COM") || stem.hasPrefix("LPT")) && stem.last!.isNumber && stem.last! != "0")
    }

    func userContentController(_ c: WKUserContentController, didReceive message: WKScriptMessage, replyHandler: @escaping (Any?, String?) -> Void) {
        guard let b = message.body as? [String: Any], let op = b["op"] as? String else { return replyHandler(nil, "bad request") }
        switch op {
        case "pickSave", "pickFolder":
            guard reply == nil, dests.count < 64 else { return replyHandler(nil, nil) }
            reply = replyHandler
            pendingSave = op == "pickSave" ? WebHost.Coordinator.safeName((b["suggestedName"] as? String) ?? "") : nil
            DispatchQueue.main.async {
                let picker = UIDocumentPickerViewController(forOpeningContentTypes: [.folder])
                picker.delegate = self
                picker.allowsMultipleSelection = false
                self.topController()?.present(picker, animated: true)
            }
        case "exists":
            guard let h = b["folder"] as? Int, case .folder(let root)? = dests[h], let dirs = b["dirs"] as? [String], let name = b["name"] as? String, let url = resolve(root, dirs, name) else { return replyHandler(false, nil) }
            replyHandler(FileManager.default.fileExists(atPath: url.path), nil)
        case "open":
            replyHandler(open(b), nil)
        case "write":
            guard let id = b["writer"] as? Int, let w = writers[id], let s = b["data"] as? String, let d = Data(base64Encoded: s) else { return replyHandler(false, nil) }
            do { try w.handle.write(contentsOf: d); replyHandler(true, nil) } catch { replyHandler(false, nil) }
        case "close":
            guard let id = b["writer"] as? Int, let w = writers.removeValue(forKey: id) else { return replyHandler("", nil) }
            try? w.handle.close()
            do { try FileManager.default.moveItem(at: w.tmp, to: w.target); replyHandler(w.target.lastPathComponent, nil) }
            catch { try? FileManager.default.removeItem(at: w.tmp); replyHandler("", nil) }
        case "abort":
            if let id = b["writer"] as? Int, let w = writers.removeValue(forKey: id) { try? w.handle.close(); try? FileManager.default.removeItem(at: w.tmp) }
            replyHandler(nil, nil)
        default:
            replyHandler(nil, "unknown op")
        }
    }

    private func resolve(_ root: URL, _ dirs: [String], _ name: String) -> URL? {
        guard dirs.count <= 32, dirs.allSatisfy(IosFs.validSegment), IosFs.validSegment(name) else { return nil }
        return dirs.reduce(root) { $0.appendingPathComponent($1, isDirectory: true) }.appendingPathComponent(name)
    }

    private func uniqueName(_ folder: URL, _ name: String) -> String {
        let ext = (name as NSString).pathExtension, base = (name as NSString).deletingPathExtension
        var n = name, i = 0
        while FileManager.default.fileExists(atPath: folder.appendingPathComponent(n).path) {
            i += 1; n = ext.isEmpty ? "\(base) (\(i))" : "\(base) (\(i)).\(ext)"
        }
        return n
    }

    private func open(_ b: [String: Any]) -> Int {
        guard writers.count < 16, let h = b["handle"] as? Int, let dest = dests[h] else { return -1 }
        let target: URL
        switch dest {
        case .single(let folder, let name): target = folder.appendingPathComponent(uniqueName(folder, name))
        case .folder(let root):
            guard let dirs = b["dirs"] as? [String], let name = b["name"] as? String, let t = resolve(root, dirs, name), !FileManager.default.fileExists(atPath: t.path) else { return -1 }
            target = t
        }
        let tmp = target.appendingPathExtension("flashdrop-part")
        do {
            try FileManager.default.createDirectory(at: target.deletingLastPathComponent(), withIntermediateDirectories: true)
            guard FileManager.default.createFile(atPath: tmp.path, contents: nil), let fh = try? FileHandle(forWritingTo: tmp) else { return -1 }
            next += 1
            writers[next] = Writer(handle: fh, tmp: tmp, target: target)
            return next
        } catch { return -1 }
    }

    func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
        guard let url = urls.first, url.startAccessingSecurityScopedResource() else { return finish(nil) }
        scoped.append(url)
        next += 1
        if let suggested = pendingSave {
            dests[next] = .single(folder: url, name: suggested)
            finish(["handle": next, "name": uniqueName(url, suggested)])
        } else {
            dests[next] = .folder(url)
            finish(["handle": next, "name": url.lastPathComponent])
        }
    }

    func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) { finish(nil) }

    private func finish(_ value: Any?) {
        let r = reply
        reply = nil
        pendingSave = nil
        r?(value, nil)
    }

    private func topController() -> UIViewController? {
        var top = UIApplication.shared.connectedScenes.compactMap { ($0 as? UIWindowScene)?.keyWindow?.rootViewController }.first
        while let p = top?.presentedViewController { top = p }
        return top
    }

    deinit { scoped.forEach { $0.stopAccessingSecurityScopedResource() } }
}
