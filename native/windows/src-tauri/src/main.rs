// FlashDrop desktop shell (Windows WebView2, Linux WebKitGTK, macOS WKWebView). All transfer logic (WebRTC, hashing,
// recovery, pairing) stays in the bundled web app. This program adds what a plain window lacks:
//  - one running copy at a time (a second launch just focuses the first),
//  - a navigation guard: the window can only show the bundled app; http(s) links open in the user's default browser,
//    everything else (file:, javascript:, custom schemes) is blocked,
//  - the only native commands are the file commands in fs.rs: the page may ask the user for a save location or folder
//    through the OS dialog and stream bytes into what the user picked. It never learns or supplies a real path.
// NOT BUILT OR TESTED here: see native/README.md.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod fs;

use tauri::{Manager, Url, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_opener::OpenerExt;

#[derive(Debug, PartialEq, Eq)]
enum Nav {
    /// The bundled app itself (the custom `tauri:` scheme, or `tauri.localhost` on Windows/Android, or `localhost` in dev).
    Internal,
    /// A web link: open it in the default browser, never inside the app.
    External,
    /// Anything else.
    Blocked,
}

fn classify(url: &Url) -> Nav {
    match url.scheme() {
        "tauri" => Nav::Internal,
        "about" | "blob" => Nav::Internal, // same-document content the app itself creates (blob downloads)
        "http" | "https" => {
            let host = url.host_str().unwrap_or("");
            if host == "tauri.localhost" || (cfg!(debug_assertions) && (host == "localhost" || host == "127.0.0.1")) {
                Nav::Internal
            } else {
                Nav::External
            }
        }
        _ => Nav::Blocked,
    }
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .manage(fs::Fs::default())
        .invoke_handler(tauri::generate_handler![
            fs::fs_pick_save,
            fs::fs_pick_folder,
            fs::fs_exists,
            fs::fs_open,
            fs::fs_write,
            fs::fs_close,
            fs::fs_abort
        ])
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.show();
                let _ = w.set_focus();
            }
        }))
        .setup(|app| {
            let handle = app.handle().clone();
            WebviewWindowBuilder::new(app, "main", WebviewUrl::default())
                .title("FlashDrop")
                .inner_size(1100.0, 760.0)
                .min_inner_size(380.0, 520.0)
                .on_navigation(move |url| match classify(url) {
                    Nav::Internal => true,
                    Nav::External => {
                        let _ = handle.opener().open_url(url.as_str(), None::<&str>);
                        false
                    }
                    Nav::Blocked => false,
                })
                .build()?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running FlashDrop");
}

#[cfg(test)]
mod tests {
    use super::*;

    fn c(s: &str) -> Nav { classify(&Url::parse(s).unwrap()) }

    #[test]
    fn app_pages_stay_inside() {
        assert_eq!(c("tauri://localhost/index.html"), Nav::Internal);
        assert_eq!(c("http://tauri.localhost/"), Nav::Internal);
        assert_eq!(c("https://tauri.localhost/#join=abc"), Nav::Internal);
    }

    #[test]
    fn web_links_open_externally() {
        assert_eq!(c("https://example.org/"), Nav::External);
        assert_eq!(c("http://evil.example/tauri.localhost"), Nav::External);
        assert_eq!(c("https://tauri.localhost.evil.example/"), Nav::External);
    }

    #[test]
    fn dangerous_schemes_are_blocked() {
        assert_eq!(c("file:///C:/Windows/system.ini"), Nav::Blocked);
        assert_eq!(c("javascript:alert(1)"), Nav::Blocked);
        assert_eq!(c("ms-msdt:/id"), Nav::Blocked);
        assert_eq!(c("ftp://example.org/"), Nav::Blocked);
    }
}
