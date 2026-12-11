//! Native save and folder access for the web app (see src/core/native-fs.ts).
//!
//! The page never learns a real path. It gets small integer handles for what the USER picked in the operating system's
//! own dialog, and every later call is "handle + relative path". Relative paths are validated here (no `..`, no separators,
//! no reserved Windows names) so they can never leave the chosen folder. Inside a chosen folder nothing is overwritten.
//! Data is written to `<name>.part` and renamed when the transfer finishes, so a half-written file never looks complete.
//! NOT COMPILED OR RUN in the environment that wrote it. Unit tests below need `cargo test`.

use std::collections::HashMap;
use std::fs::{self, File, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::Serialize;
use tauri::ipc::{InvokeBody, Request};
use tauri::{AppHandle, State};
use tauri_plugin_dialog::DialogExt;

const MAX_WRITERS: usize = 16;
const MAX_HANDLES: usize = 64;
const MAX_WRITE: usize = 8 * 1024 * 1024;
const MAX_DEPTH: usize = 32;

enum Dest {
    /// A file the user named in the save dialog (the dialog already asked about overwriting).
    File(PathBuf),
    Folder(PathBuf),
}

struct Writer {
    file: File,
    tmp: PathBuf,
    target: PathBuf,
    /// true: the user agreed to replace an existing file in the save dialog
    replace: bool,
}

#[derive(Default)]
struct Inner {
    next: u32,
    dests: HashMap<u32, Dest>,
    writers: HashMap<u32, Writer>,
}

#[derive(Default)]
pub struct Fs(Mutex<Inner>);

#[derive(Serialize)]
pub struct Picked {
    handle: u32,
    name: String,
}

/// True when `s` is safe as ONE path segment on every supported OS.
pub fn valid_segment(s: &str) -> bool {
    if s.is_empty() || s.len() > 180 || s == "." || s == ".." || s.ends_with('.') || s.ends_with(' ') {
        return false;
    }
    if s.chars().any(|c| c.is_control() || "<>:\"/\\|?*".contains(c)) {
        return false;
    }
    let stem = s.split('.').next().unwrap_or("").to_ascii_uppercase();
    let reserved = ["CON", "PRN", "AUX", "NUL"];
    if reserved.contains(&stem.as_str()) {
        return false;
    }
    for p in ["COM", "LPT"] {
        if let Some(d) = stem.strip_prefix(p) {
            if d.len() == 1 && d.chars().all(|c| ('1'..='9').contains(&c)) {
                return false;
            }
        }
    }
    true
}

/// Turn a suggested name into something the dialog can show: invalid characters become `_`.
pub fn suggest_name(s: &str) -> String {
    let base = s.rsplit(['/', '\\']).next().unwrap_or("");
    let cleaned: String = base.chars().map(|c| if c.is_control() || "<>:\"|?*".contains(c) { '_' } else { c }).collect();
    let cleaned = cleaned.trim().trim_start_matches('.').trim_end_matches(['.', ' ']).to_string();
    let cleaned: String = cleaned.chars().take(180).collect();
    if valid_segment(&cleaned) { cleaned } else { "FlashDrop-file".to_string() }
}

fn resolve(root: &Path, dirs: &[String], name: &str) -> Result<PathBuf, String> {
    if dirs.len() > MAX_DEPTH || !dirs.iter().all(|d| valid_segment(d)) || !valid_segment(name) {
        return Err("invalid path".into());
    }
    let mut p = root.to_path_buf();
    for d in dirs {
        p.push(d);
    }
    p.push(name);
    Ok(p)
}

fn part_path(target: &Path) -> PathBuf {
    let mut s = target.as_os_str().to_owned();
    s.push(".flashdrop-part");
    PathBuf::from(s)
}

fn file_name(p: &Path) -> String {
    p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default()
}

impl Inner {
    fn add(&mut self, d: Dest) -> Result<u32, String> {
        if self.dests.len() >= MAX_HANDLES {
            return Err("too many open locations".into());
        }
        self.next += 1;
        let id = self.next;
        self.dests.insert(id, d);
        Ok(id)
    }
}

#[tauri::command]
pub async fn fs_pick_save(app: AppHandle, state: State<'_, Fs>, suggested_name: String) -> Result<Option<Picked>, String> {
    let picked = app.dialog().file().set_file_name(suggest_name(&suggested_name)).blocking_save_file();
    let Some(fp) = picked else { return Ok(None) };
    let path = fp.into_path().map_err(|e| e.to_string())?;
    let name = file_name(&path);
    let handle = state.0.lock().map_err(|_| "state")?.add(Dest::File(path))?;
    Ok(Some(Picked { handle, name }))
}

#[tauri::command]
pub async fn fs_pick_folder(app: AppHandle, state: State<'_, Fs>) -> Result<Option<Picked>, String> {
    let picked = app.dialog().file().blocking_pick_folder();
    let Some(fp) = picked else { return Ok(None) };
    let path = fp.into_path().map_err(|e| e.to_string())?;
    let name = file_name(&path);
    let handle = state.0.lock().map_err(|_| "state")?.add(Dest::Folder(path))?;
    Ok(Some(Picked { handle, name }))
}

#[tauri::command]
pub fn fs_exists(state: State<'_, Fs>, folder: u32, dirs: Vec<String>, name: String) -> Result<bool, String> {
    let g = state.0.lock().map_err(|_| "state")?;
    match g.dests.get(&folder) {
        Some(Dest::Folder(root)) => Ok(resolve(root, &dirs, &name)?.exists()),
        _ => Err("unknown folder".into()),
    }
}

#[tauri::command]
pub fn fs_open(state: State<'_, Fs>, handle: u32, dirs: Vec<String>, name: String) -> Result<u32, String> {
    let mut g = state.0.lock().map_err(|_| "state")?;
    if g.writers.len() >= MAX_WRITERS {
        return Err("too many files open".into());
    }
    let (target, replace) = match g.dests.get(&handle) {
        Some(Dest::File(p)) => (p.clone(), true),
        Some(Dest::Folder(root)) => (resolve(root, &dirs, &name)?, false),
        None => return Err("unknown location".into()),
    };
    if !replace && target.exists() {
        return Err("file exists".into());
    }
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let tmp = part_path(&target);
    let mut opts = OpenOptions::new();
    opts.write(true);
    if replace { opts.create(true).truncate(true); } else { opts.create_new(true); }
    let file = opts.open(&tmp).map_err(|e| e.to_string())?;
    g.next += 1;
    let id = g.next;
    g.writers.insert(id, Writer { file, tmp, target, replace });
    Ok(id)
}

/// Raw bytes arrive as the request body; the writer id is in the `x-writer` header (no base64, no JSON number arrays).
#[tauri::command]
pub fn fs_write(state: State<'_, Fs>, request: Request<'_>) -> Result<(), String> {
    let InvokeBody::Raw(data) = request.body() else { return Err("expected raw bytes".into()) };
    if data.len() > MAX_WRITE {
        return Err("write too large".into());
    }
    let id = request
        .headers()
        .get("x-writer")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.parse::<u32>().ok())
        .ok_or("missing writer")?;
    let mut g = state.0.lock().map_err(|_| "state")?;
    let w = g.writers.get_mut(&id).ok_or("unknown writer")?;
    w.file.write_all(data).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn fs_close(state: State<'_, Fs>, writer: u32) -> Result<String, String> {
    let mut g = state.0.lock().map_err(|_| "state")?;
    let mut w = g.writers.remove(&writer).ok_or("unknown writer")?;
    let finish = (|| -> std::io::Result<()> {
        w.file.flush()?;
        w.file.sync_data()?;
        Ok(())
    })();
    if let Err(e) = finish {
        let _ = fs::remove_file(&w.tmp);
        return Err(e.to_string());
    }
    if !w.replace && w.target.exists() {
        let _ = fs::remove_file(&w.tmp);
        return Err("file appeared during transfer".into());
    }
    drop(w.file);
    fs::rename(&w.tmp, &w.target).map_err(|e| {
        let _ = fs::remove_file(&w.tmp);
        e.to_string()
    })?;
    Ok(file_name(&w.target))
}

#[tauri::command]
pub fn fs_abort(state: State<'_, Fs>, writer: u32) -> Result<(), String> {
    let mut g = state.0.lock().map_err(|_| "state")?;
    if let Some(w) = g.writers.remove(&writer) {
        drop(w.file);
        let _ = fs::remove_file(&w.tmp);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn segments_cannot_escape_or_name_devices() {
        for bad in ["", ".", "..", "a/b", "a\\b", "C:x", "con", "NUL.txt", "com1", "LPT9.log", "x.", "x ", "a\u{0}b", "a*b", &"x".repeat(181)] {
            assert!(!valid_segment(bad), "{bad:?} must be rejected");
        }
        for ok in ["photo.jpg", "My file (1).txt", "résumé.pdf", "com10", "console.log"] {
            assert!(valid_segment(ok), "{ok:?} must be accepted");
        }
    }

    #[test]
    fn resolve_stays_inside_the_folder() {
        let root = Path::new("/tmp/dest");
        assert!(resolve(root, &["a".into(), "b".into()], "f.txt").unwrap().starts_with(root));
        assert!(resolve(root, &["..".into()], "f.txt").is_err());
        assert!(resolve(root, &[], "../f.txt").is_err());
        assert!(resolve(root, &vec!["d".to_string(); 40], "f.txt").is_err());
    }

    #[test]
    fn suggested_names_are_cleaned() {
        assert_eq!(suggest_name("../../etc/passwd"), "passwd");
        assert_eq!(suggest_name("a<b>.txt"), "a_b_.txt");
        assert_eq!(suggest_name(""), "FlashDrop-file");
        assert_eq!(suggest_name("..."), "FlashDrop-file");
    }
}
