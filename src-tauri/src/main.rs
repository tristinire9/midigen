// The window around the page, and the one thing the page can't do itself:
// save a file where the person chooses.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use tauri::AppHandle;
use tauri_plugin_dialog::DialogExt;

/// Asks where to save, then writes the file. Gives back the name it was saved
/// under, or nothing if the person cancelled.
#[tauri::command]
async fn save_file(app: AppHandle, name: String, data: Vec<u8>) -> Result<Option<String>, String> {
    let (kind, ext) = if name.ends_with(".zip") { ("Zip archive", "zip") } else { ("MIDI file", "mid") };
    let Some(chosen) = app.dialog().file().set_file_name(&name).add_filter(kind, &[ext]).blocking_save_file() else {
        return Ok(None);
    };
    let path = chosen.into_path().map_err(|e| e.to_string())?;
    std::fs::write(&path, data).map_err(|e| e.to_string())?;
    Ok(path.file_name().map(|n| n.to_string_lossy().into_owned()))
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![save_file])
        .run(tauri::generate_context!())
        .expect("Midigen couldn't start");
}
