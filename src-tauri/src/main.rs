#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod db;
mod dmx;
mod udmx;

use db::DbState;
use dmx::{DmxState, OutputState};
use tauri::Manager;

fn main() {
    let dmx_state = DmxState::new();
    let output_state = OutputState::new();
    dmx::start_artnet_thread(dmx_state.clone());
    udmx::start_udmx_thread(
        dmx_state.values.clone(),
        output_state.udmx_enabled.clone(),
        output_state.udmx_status.clone(),
    );
    tauri::Builder::default()
        .manage(dmx_state)
        .manage(output_state)
        .setup(|app| {
            // SQLite: un solo archivo lumenmx.db en la carpeta de datos
            // de la app (~/Library/Application Support/mx.lumen.app en
            // macOS). Si no se puede abrir ahi, se usa la carpeta del
            // usuario como respaldo para no dejar la app sin guardar.
            let dir = app.path().app_data_dir().unwrap_or_else(|_| {
                std::env::temp_dir().join("lumenmx")
            });
            let path = dir.join("lumenmx.db");
            let db = DbState::open(&path).map_err(|e| e.to_string())?;
            app.manage(db);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            dmx::dmx_set_channel,
            dmx::dmx_get_universe,
            dmx::dmx_blackout,
            dmx::dmx_artnet_status,
            dmx::dmx_set_output,
            dmx::dmx_udmx_status,
            db::db_status,
            db::db_backup,
            db::db_load,
            db::db_save_profiles,
            db::db_save_fixtures,
            db::db_save_cues
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
