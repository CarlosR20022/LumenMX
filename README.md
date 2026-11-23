# LumenMX

Sistema de iluminacion DMX para macOS y Windows, en espanol.
Tipo Freestyler, pero con mas funciones: libreria automatica por foto al manual,
audio de la mezcladora (BPM / audiorritmico), escenas por posicion y mapeo MIDI.

## Stack

- Tauri 2 + Rust (ejecutable de escritorio, motor DMX)
- React + TypeScript + Vite (interfaz)

## Fase 0 - Esqueleto

1. Verificar Rust: `rustc --version; cargo --version; cargo tauri --version`
2. Instalar dependencias: `npm install`
3. Correr en desarrollo: `npm run tauri dev`

La ventana de prueba muestra un universo DMX de 512 canales y un dimmer
de prueba en el canal 1 (solo en memoria, todavia no sale por USB/Art-Net).

## Etapa Rust - Motor DMX (hecha)

- `src-tauri/src/dmx.rs`: universo de 512 canales en Rust, comandos
  `dmx_set_channel`, `dmx_get_universe`, `dmx_blackout` y `dmx_artnet_status`.
- Hilo Art-Net a 40 Hz (cada 25 ms) a 127.0.0.1:6454 y broadcast :6454,
  universo 0. Sin convertidor USB se puede probar con cualquier receptor
  Art-Net (QLC+, visualizador, app de monitoreo Art-Net).
- Interfaz estilo grandMA2: pestanas Dimmer/Position/Gobo/Color/Beam/Focus/
  Control/Shapers, Stage View con 5-8 arriba y 1-4 en piso, 8 ejecutores
  y linea de comandos (`blackout`, `dimmer 200`).

## Rendimiento (meta)

- App instalada: menos de 200 MB (no 50 GB), RAM en reposo menos de 300 MB.
- Tauri usa el WebView nativo, no Electron: funciona en Celeron / 8 GB RAM /
  graficos integrados si el 3D se mantiene opcional y ligero.
- Motor Rust sin dependencias pesadas: solo 512 bytes de estado + 1 hilo.

## Siguiente fase

Libreria de luminarias (OFL/GDTF + foto al manual) y mapeo MIDI AKAI APC MINI MK2.
