// Salida USB-DMX para el adaptador Lixada HK-WDMX03C (clon uDMX).
// Protocolo verificado (Anyma uDMX, QLC+, crate `udmx` en docs.rs,
// udmx-artnet.c): dispositivo USB VID 0x16C0 / PID 0x05DC, sin driver
// de kernel en macOS/Linux (libusb directo). En Windows hace falta el
// driver libusb-win32 (Zadig), pero en el Mac de Carlos no.
// Comandos por control transfer vendor OUT:
//   1 = SetSingleChannel: value = valor DMX, index = canal (base 0)
//   2 = SetChannelRange:  value = nº de canales, index = canal inicial
//                          (base 0), datos = valores de los canales
//   0xF8 = StartBootloader (no se usa aqui)
// Los foros de QLC+ avisan: los clones se atascan si se les manda
// demasiado rapido; por eso este hilo manda a ~30 Hz (33 ms) y solo
// hasta el canal mas alto usado, no los 512 siempre.
// CORRECCION 2026-11-24: antes se mandaba solo hasta el ultimo canal
// distinto de cero. Al bajar un canal alto a 0 (ej. Verde en 6) con el
// Dimmer en 1 todavia en 255, ese 0 nunca se enviaba y la blinder se
// quedaba con el ultimo color/efecto. Ahora se guarda el canal mas alto
// que se ha usado (max_seen) y siempre se envia hasta ahi, ceros
// incluidos, asi el 0 si llega a la luminaria.
use crate::dmx::{CHANNELS_PER_UNIVERSE, TOTAL_CHANNELS};
use rusb::{DeviceHandle, Direction, GlobalContext, Recipient, RequestType};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

pub const UDMX_VID: u16 = 0x16C0;
pub const UDMX_PID: u16 = 0x05DC;
const CMD_SET_SINGLE_CHANNEL: u8 = 1;
const CMD_SET_CHANNEL_RANGE: u8 = 2;

pub struct UDmx {
    handle: DeviceHandle<GlobalContext>,
}

impl UDmx {
    pub fn open() -> Result<Self, String> {
        rusb::open_device_with_vid_pid(UDMX_VID, UDMX_PID)
            .map(|handle| Self { handle })
            .ok_or_else(|| {
                "uDMX no detectado (VID 16C0 / PID 05DC). Conecta el Lixada HK-WDMX03C por USB y vuelve a intentarlo.".to_string()
            })
    }

    pub fn set_channel(&self, channel: u16, value: u8) -> Result<(), String> {
        self.handle
            .write_control(
                rusb::request_type(Direction::Out, RequestType::Vendor, Recipient::Device),
                CMD_SET_SINGLE_CHANNEL,
                u16::from(value),
                channel,
                &[],
                Duration::from_millis(1000),
            )
            .map(|_| ())
            .map_err(|e| e.to_string())
    }

    pub fn set_channels(&self, starting_channel: u16, values: &[u8]) -> Result<(), String> {
        if values.is_empty() {
            return Ok(());
        }
        self.handle
            .write_control(
                rusb::request_type(Direction::Out, RequestType::Vendor, Recipient::Device),
                CMD_SET_CHANNEL_RANGE,
                values.len() as u16,
                starting_channel,
                values,
                Duration::from_millis(1000),
            )
            .map(|_| ())
            .map_err(|e| e.to_string())
    }
}

/// Hilo uDMX: cuando la salida esta activada, abre el adaptador una vez
/// y reenvia el universo 1 a ~30 Hz. Si se desconecta, reintenta cada 2 s
/// y actualiza el estado que muestra la interfaz. El Lixada solo maneja
/// un universo: los universos 2 y 3 salen solo por Art-Net.
pub fn start_udmx_thread(
    values: Arc<Mutex<[u8; TOTAL_CHANNELS]>>,
    enabled: Arc<Mutex<bool>>,
    status: Arc<Mutex<String>>,
) {
    thread::spawn(move || loop {
        let on = *enabled.lock().unwrap_or_else(|e| e.into_inner());
        if !on {
            thread::sleep(Duration::from_millis(500));
            continue;
        }
        let dev = match UDmx::open() {
            Ok(d) => d,
            Err(e) => {
                if let Ok(mut s) = status.lock() {
                    *s = e;
                }
                thread::sleep(Duration::from_secs(2));
                continue;
            }
        };
        if let Ok(mut s) = status.lock() {
            *s = "uDMX conectado: Lixada HK-WDMX03C (16C0:05DC), ~30 Hz".to_string();
        }
        let mut max_seen = 1usize;
        loop {
            let on = *enabled.lock().unwrap_or_else(|e| e.into_inner());
            if !on {
                break;
            }
            let snapshot = *values.lock().unwrap_or_else(|e| e.into_inner());
            // Solo el universo 1 (primeros 512 canales) sale por USB.
            let u1 = &snapshot[..CHANNELS_PER_UNIVERSE];
            let mut len = 1usize;
            for (i, v) in u1.iter().enumerate() {
                if *v != 0 {
                    len = i + 1;
                }
            }
            if len > max_seen { max_seen = len; }
            if max_seen > CHANNELS_PER_UNIVERSE { max_seen = CHANNELS_PER_UNIVERSE; }
            // Enviar hasta max_seen, no solo hasta el ultimo no-cero:
            // asi los ceros de los canales altos si llegan a la luz.
            // Y si el universo 1 esta en 0 (Apagar todo / blackout),
            // mandar los 512 canales en 0: asi se apaga cualquier canal
            // que se haya usado antes, aunque max_seen se haya reiniciado
            // al reconectar el adaptador.
            let len = if u1.iter().all(|v| *v == 0) { CHANNELS_PER_UNIVERSE } else { max_seen };
            if let Err(e) = dev.set_channels(0, &snapshot[..len]) {
                if let Ok(mut s) = status.lock() {
                    *s = format!("uDMX error al enviar: {} - se reintentara", e);
                }
                break;
            }
            thread::sleep(Duration::from_millis(33));
        }
    });
}
