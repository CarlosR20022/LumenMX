#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod dmx;

use dmx::DmxState;

fn main() {
    let dmx_state = DmxState::new();
    dmx::start_artnet_thread(dmx_state.clone());
    tauri::Builder::default()
        .manage(dmx_state)
        .invoke_handler(tauri::generate_handler![
            dmx::dmx_set_channel,
            dmx::dmx_get_universe,
            dmx::dmx_blackout,
            dmx::dmx_artnet_status
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
