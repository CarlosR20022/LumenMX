use std::net::UdpSocket;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;
use tauri::State;

/// Estado compartido del universo DMX (512 canales, 0-255).
/// Ligero por diseno: solo 512 bytes de valores + un hilo que envia
/// Art-Net 40 veces por segundo. Sin dependencias pesadas.
#[derive(Clone)]
pub struct DmxState {
    pub values: Arc<Mutex<[u8; 512]>>,
}

impl DmxState {
    pub fn new() -> Self {
        Self {
            values: Arc::new(Mutex::new([0u8; 512])),
        }
    }
}

#[tauri::command]
pub fn dmx_set_channel(state: State<'_, DmxState>, channel: u16, value: u8) -> Result<(), String> {
    if !(1..=512).contains(&channel) {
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
    "Art-Net universo 0 -> 127.0.0.1:6454 y broadcast :6454, 40 Hz".to_string()
}

fn build_artnet_packet(values: &[u8; 512]) -> Vec<u8> {
    let mut packet = Vec::with_capacity(18 + 512);
    packet.extend_from_slice(b"Art-Net\0");
    packet.extend_from_slice(&[0x50, 0x00]); // OpCode ArtDMX
    packet.extend_from_slice(&[0x00, 0x0e]); // Protocolo v14
    packet.extend_from_slice(&[0x00, 0x00]); // Secuencia + fisico
    packet.extend_from_slice(&[0x00, 0x00]); // SubUni + Net (universo 0)
    packet.extend_from_slice(&[0x02, 0x00]); // Largo 512 (big-endian)
    packet.extend_from_slice(values);
    packet
}

/// Hilo del motor: envia el universo completo por Art-Net cada 25 ms (40 Hz).
/// No necesitas el convertidor USB para probar: cualquier receptor Art-Net
/// en tu red (o en 127.0.0.1) vera los valores, por ejemplo QLC+ o un
/// visualizador. Sin receptor, el hilo solo envia y no bloquea la interfaz.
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
                    Err(_) => [0u8; 512],
                }
            };
            let packet = build_artnet_packet(&snapshot);
            let _ = socket.send_to(&packet, "127.0.0.1:6454");
            let _ = socket.send_to(&packet, "255.255.255.255:6454");
            thread::sleep(Duration::from_millis(25));
        }
    });
}
