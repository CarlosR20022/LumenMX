use std::net::UdpSocket;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;
use tauri::State;

/// Estado compartido de los universos DMX: 3 universos x 512 canales
/// = 1536 canales, 0-255. Ligero por diseno: solo 1536 bytes de
/// valores + un hilo que envia Art-Net 40 veces por segundo.
/// El canal absoluto es (universo-1)*512 + direccion (1-512).
/// El adaptador uDMX USB solo maneja el universo 1; los universos
/// 2 y 3 salen solo por Art-Net.
pub const UNIVERSES: usize = 3;
pub const CHANNELS_PER_UNIVERSE: usize = 512;
pub const TOTAL_CHANNELS: usize = UNIVERSES * CHANNELS_PER_UNIVERSE;
#[derive(Clone)]
pub struct DmxState {
    pub values: Arc<Mutex<[u8; TOTAL_CHANNELS]>>,
}

impl DmxState {
    pub fn new() -> Self {
        Self {
            values: Arc::new(Mutex::new([0u8; TOTAL_CHANNELS])),
        }
    }
}

#[tauri::command]
pub fn dmx_set_channel(state: State<'_, DmxState>, channel: u16, value: u8) -> Result<(), String> {
    if !(1..=TOTAL_CHANNELS as u16).contains(&channel) {
        return Err(format!("Canal fuera de rango: {}", channel));
    }
    let mut values = state.values.lock().map_err(|e| e.to_string())?;
    values[(channel - 1) as usize] = value;
    Ok(())
}

#[tauri::command]
pub fn dmx_get_universe(state: State<'_, DmxState>) -> Result<Vec<u8>, String> {
    let values = state.values.lock().map_err(|e| e.to_string())?;
    Ok(values.to_vec())
}

#[tauri::command]
pub fn dmx_blackout(state: State<'_, DmxState>) -> Result<(), String> {
    let mut values = state.values.lock().map_err(|e| e.to_string())?;
    values.fill(0);
    Ok(())
}

#[tauri::command]
pub fn dmx_artnet_status() -> String {
    "Art-Net 3 universos (0, 1, 2) -> 127.0.0.1:6454 y broadcast :6454, 40 Hz".to_string()
}

/// Estado de la salida USB-DMX (uDMX / Lixada HK-WDMX03C).
#[derive(Clone)]
pub struct OutputState {
    pub udmx_enabled: Arc<Mutex<bool>>,
    pub udmx_status: Arc<Mutex<String>>,
}

impl OutputState {
    pub fn new() -> Self {
        Self {
            udmx_enabled: Arc::new(Mutex::new(false)),
            udmx_status: Arc::new(Mutex::new(
                "uDMX apagado. Activa la salida uDMX con el adaptador conectado.".to_string(),
            )),
        }
    }
}

/// Cambia la salida: "artnet" (solo Art-Net), "udmx" (solo USB-DMX) o
/// "both" (las dos a la vez, util para probar sin desconectar nada).
#[tauri::command]
pub fn dmx_set_output(state: State<'_, OutputState>, mode: String) -> Result<String, String> {
    let mut enabled = state.udmx_enabled.lock().map_err(|e| e.to_string())?;
    *enabled = mode == "udmx" || mode == "both";
    Ok(if *enabled {
        "Salida uDMX activada: buscando Lixada HK-WDMX03C...".to_string()
    } else {
        "Salida uDMX apagada (solo Art-Net).".to_string()
    })
}

#[tauri::command]
pub fn dmx_udmx_status(state: State<'_, OutputState>) -> Result<String, String> {
    let status = state.udmx_status.lock().map_err(|e| e.to_string())?;
    Ok(status.clone())
}

fn build_artnet_packet(values: &[u8], universe: u8) -> Vec<u8> {
    let mut packet = Vec::with_capacity(18 + 512);
    packet.extend_from_slice(b"Art-Net\0");
    packet.extend_from_slice(&[0x50, 0x00]); // OpCode ArtDMX
    packet.extend_from_slice(&[0x00, 0x0e]); // Protocolo v14
    packet.extend_from_slice(&[0x00, 0x00]); // Secuencia + fisico
    packet.extend_from_slice(&[universe, 0x00]); // SubUni + Net
    packet.extend_from_slice(&[0x02, 0x00]); // Largo 512 (big-endian)
    packet.extend_from_slice(values);
    packet
}

/// Hilo del motor: envia los 3 universos por Art-Net cada 25 ms (40 Hz),
/// un paquete por universo (0, 1 y 2). No necesitas el convertidor USB
/// para probar: cualquier receptor Art-Net en tu red (o en 127.0.0.1)
/// vera los valores, por ejemplo QLC+ o un visualizador.
pub fn start_artnet_thread(state: DmxState) {
    thread::spawn(move || {
        let socket = match UdpSocket::bind("0.0.0.0:0") {
            Ok(s) => s,
            Err(_) => return,
        };
        let _ = socket.set_broadcast(true);
        loop {
            let snapshot = {
                match state.values.lock() {
                    Ok(v) => *v,
                    Err(_) => [0u8; TOTAL_CHANNELS],
                }
            };
            for u in 0..UNIVERSES {
                let start = u * CHANNELS_PER_UNIVERSE;
                let packet = build_artnet_packet(&snapshot[start..start + CHANNELS_PER_UNIVERSE], u as u8);
                let _ = socket.send_to(&packet, "127.0.0.1:6454");
                let _ = socket.send_to(&packet, "255.255.255.255:6454");
            }
            thread::sleep(Duration::from_millis(25));
        }
    });
}
