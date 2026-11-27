import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { emit, listen } from "@tauri-apps/api/event";
import { WebviewWindow, getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { availableMonitors, currentMonitor } from "@tauri-apps/api/window";
import { PhysicalPosition, PhysicalSize } from "@tauri-apps/api/dpi";
import { FIXTURE_KINDS, ZONE_LABELS, exampleHeadsTemplate } from "./lib/fixtureTypes";
import { extractPdfText, parseManualText, guessKindFromProfile } from "./lib/library";
import { DEFAULT_LIBRARY } from "./lib/defaultLibrary";
import type { FixtureProfile, LibraryChannel } from "./lib/library";
import type { FixtureKind, FixtureZone, PatchFixture } from "./lib/fixtureTypes";

/* LumenMX - interfaz igual a la replica de grandMA2 onPC Screen 2
   (manual v3.9) que esta en Interfaz_grafica_de_grandMA2.html: mismas
   clases CSS (.console, .presetbar, .enctool, .viewbar, .viewarea,
   .masterbar, .execbar, .cmdline, .cmd-col), mismo orden y tamano de
   botones. Solo dos diferencias: los botones de salida (Art-Net /
   uDMX USB / Ambas) arriba en el console-head, y la pestana Libreria.
   No es una copia de MA Lighting: nombres en espanol, diseno propio,
   pero con su misma logica: Screen 2 de programacion, Preset Control
   Bar 1-9, Encoder Toolbar, Command Line [Funcion] [Objeto], Sheets,
   Stage View / Layout View, Sequence Sheet, Pools, Executors 1-15,
   Master Section, Grand Master y B.O. Colores semanticos MA2:
   amarillo=seleccionado, rojo=valor activo en programador,
   gris=no seleccionado, cian=preset, rosa=efecto, verde=fade,
   naranja=delay. El patch arranca vacio: es generico, para cualquier
   usuario, no solo para el rig de Carlos. */

const PRESET_TYPES = [
  { n: 1, key: "Dimmer", es: "Dimmer" },
  { n: 2, key: "Position", es: "Posicion" },
  { n: 3, key: "Gobo", es: "Gobo" },
  { n: 4, key: "Color", es: "Color" },
  { n: 5, key: "Beam", es: "Haz" },
  { n: 6, key: "Focus", es: "Foco" },
  { n: 7, key: "Control", es: "Control" },
  { n: 8, key: "Shapers", es: "Shapers" },
  { n: 9, key: "Video", es: "Video" },
];
const ENCODERS: Record<number, string[]> = {
  1: ["Dimmer", "-", "-", "-"],
  2: ["Pan", "Tilt", "Pan Fine", "Tilt Fine"],
  3: ["Gobo 1", "Gobo 2", "Gobo Rot.", "Gobo Pos."],
  4: ["Rojo", "Verde", "Azul", "Blanco"],
  5: ["Zoom", "Iris", "Frost", "Prisma"],
  6: ["Foco", "-", "-", "-"],
  7: ["Lampara", "Reset", "-", "-"],
  8: ["Blade 1", "Blade 2", "-", "-"],
  9: ["Video 1", "Video 2", "-", "-"],
};
const VIEWS = ["Stage View", "Fixture Sheet", "Channel Sheet", "Layout View", "Sequence", "Presets", "Groups", "Effects", "Librería"] as const;
type ViewName = (typeof VIEWS)[number];
const ZONES: FixtureZone[] = ["top", "bottom", "left", "right", "front", "back"];
interface Cue { num: number; name: string; trig: string; delay: number; fade: number; outFade: number; cmd: string; fixtures: string[]; }
interface Group { num: number; name: string; fixtures: string[]; }

async function setCh(channel: number, value: number) {
  try { await invoke("dmx_set_channel", { channel, value }); } catch (e) { console.error(e); }
}
// 3 universos x 512 canales. El canal absoluto que se le manda a Rust
// es (universo-1)*512 + direccion. U1-365 = 365, U2-1 = 513, U3-1 = 1025.
function absDmx(universe: number, address: number) { return (Math.max(1, Math.min(3, universe || 1)) - 1) * 512 + Math.max(1, Math.min(512, address || 1)); }
function dmxLabel(universe: number, address: number) { return `U${Math.max(1, Math.min(3, universe || 1))}-${Math.max(1, Math.min(512, address || 1))}`; }
function zoneFromY(y: number): FixtureZone { return y < 33 ? "top" : y > 66 ? "bottom" : "front"; }

// ---- Dos ventanas (dos monitores) ----
// Mismo bundle, sin segundo entry point: la ventana se distingue por
// la URL. ?screen=2 = solo Screen 2 (columna principal, monitor 1),
// ?screen=1 = solo Screen 1 (columna de comandos, monitor 2), sin
// parametro = todo junto como antes (una ventana, fallback).
const SCREEN: 0 | 1 | 2 = (() => { try { const p = new URLSearchParams(window.location.search); return p.get("screen") === "1" ? 1 : p.get("screen") === "2" ? 2 : 0; } catch { return 0; } })();
// Acciones que la ventana de comandos manda a la principal: la ventana
// de comandos NO ejecuta logica local, solo emite; la principal escucha
// y ejecuta la funcion real. El motor DMX y SQLite viven en Rust y son
// compartidos por ambas ventanas, asi que la salida no depende del foco.
type LumenAction =
  | { type: "cmdKey"; word: string }
  | { type: "runCommand"; raw: string }
  | { type: "storeCue"; num?: number; fadeSec?: number }
  | { type: "clearProgrammer" }
  | { type: "goNext"; dir: 1 | -1 }
  | { type: "gotoCue"; n: number }
  | { type: "blackout" }
  | { type: "setOutput"; mode: "artnet" | "udmx" | "both" }
  | { type: "executor"; n: number }
  | { type: "backupStart" }
  | { type: "backupCancel" }
  | { type: "setView"; view: ViewName }
  | { type: "grandMaster"; value: number }
  | { type: "blind"; value: boolean }
  | { type: "freeze"; value: boolean }
  | { type: "say"; msg: string; fb?: string }
  | { type: "info"; label: string; text: string };
// Foto del estado que la principal emite a la ventana de comandos para
// que se vea igual (solo lectura: sus botones emiten acciones, no
// cambian el estado local).
interface LumenSnapshot {
  fixtures: PatchFixture[]; selected: string[]; dimmerById: Record<string, number>;
  cues: Cue[]; activeCue: number | null; groups: Group[]; execPage: number;
  selectedExec: number; execLevel: Record<number, number>; grandMaster: number;
  programTime: number; execTime: number; blind: boolean; freeze: boolean;
  outputMode: "artnet" | "udmx" | "both"; udmxStatus: string; artnet: string;
  cmd: string; feedback: string; log: string; dbStatus: string; view: ViewName;
  presetType: number; encoders: number[]; backupHold: number | null;
}

export default function App() {
  const [view, setViewState] = useState<ViewName>("Stage View");
  // En la ventana de comandos, cambiar de vista no es local: se le pide
  // a la principal. En la principal (o en una ventana) es un setState.
  function setView(v: ViewName) { if (SCREEN === 1) emitAction({ type: "setView", view: v }); else setViewState(v); }
  const [presetType, setPresetType] = useState(1);
  const [encoders, setEncoders] = useState<number[]>([0, 128, 128, 0]);
  const [layer, setLayer] = useState<"Value" | "Effect">("Value");
  const [fade, setFade] = useState(0);
  const [delay, setDelay] = useState(0);
  const [align, setAlign] = useState(0);
  const [artnet, setArtnet] = useState("Art-Net: iniciando...");
  const [outputMode, setOutputMode] = useState<"artnet" | "udmx" | "both">("artnet");
  const [udmxStatus, setUdmxStatus] = useState("uDMX apagado.");
  const [cmd, setCmd] = useState("");
  const [feedback, setFeedback] = useState("[Fixture]> listo. Escribe un comando o usa los botones.");
  const [log, setLog] = useState("Patch vacio. Agrega luminarias o carga la plantilla de ejemplo.");
  const [fixtures, setFixtures] = useState<PatchFixture[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [dimmerById, setDimmerById] = useState<Record<string, number>>({});
  const [newKind, setNewKind] = useState<FixtureKind>("moving_head");
  const [newAddress, setNewAddress] = useState(1);
  const [newZone, setNewZone] = useState<FixtureZone>("top");
  const [newName, setNewName] = useState("");
  const [menu, setMenu] = useState<{ x: number; y: number; id: string } | null>(null);
  const [movingId, setMovingId] = useState<string | null>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  // Modo Mover del Stage View / Layout View: con el boton "Mover" activo
  // (amarillo) se puede mover una o varias luminarias a la vez: clic en
  // una la anade/quita del grupo a mover, arrastrar sobre el plano vacio
  // encierra varias en un rectangulo, y arrastrar una seleccionada mueve
  // a todas juntas manteniendo sus posiciones relativas. Clic de nuevo
  // en "Mover" sale del modo.
  const [moveMode, setMoveMode] = useState(false);
  const [marquee, setMarquee] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  const marqueeStart = useRef<{ x: number; y: number } | null>(null);
  const dragMove = useRef<{ startX: number; startY: number; moved: boolean; pendingId: string; orig: Record<string, { x: number; y: number }> } | null>(null);
  const [cues, setCues] = useState<Cue[]>([]);
  const [activeCue, setActiveCue] = useState<number | null>(null);
  const [groups, setGroups] = useState<Group[]>([]);
  const [execPage, setExecPage] = useState(1);
  const [selectedExec, setSelectedExec] = useState(1);
  const [execLevel, setExecLevel] = useState<Record<number, number>>({});
  const [grandMaster, setGrandMasterState] = useState(100);
  function setGrandMaster(v: number) { if (SCREEN === 1) emitAction({ type: "grandMaster", value: v }); else setGrandMasterState(v); }
  const [programTime, setProgramTime] = useState(0);
  const [execTime, setExecTime] = useState(0);
  const [blind, setBlindState] = useState(false);
  const [freeze, setFreezeState] = useState(false);
  function setBlind(v: boolean) { if (SCREEN === 1) emitAction({ type: "blind", value: v }); else setBlindState(v); }
  function setFreeze(v: boolean) { if (SCREEN === 1) emitAction({ type: "freeze", value: v }); else setFreezeState(v); }
  const [onlySelected, setOnlySelected] = useState(false);
  const [profiles, setProfiles] = useState<FixtureProfile[]>(() => { try { const saved: FixtureProfile[] = JSON.parse(localStorage.getItem("lumenmx-library") || "[]"); const ids = new Set(saved.map((p) => p.id)); return [...saved, ...DEFAULT_LIBRARY.filter((p) => !ids.has(p.id))]; } catch { return DEFAULT_LIBRARY; } });
  const [libMode, setLibMode] = useState<"pdf" | "foto" | "manual">("pdf");
  const [manualCount, setManualCount] = useState(8);
  const [testAddress, setTestAddress] = useState(1);
  const [testUniverse, setTestUniverse] = useState(1);
  const [bulkCount, setBulkCount] = useState(1);
  const [bulkMode, setBulkMode] = useState<"seq" | "same">("seq");
  const [newUniverse, setNewUniverse] = useState(1);
  const [dbStatus, setDbStatus] = useState("SQLite: cargando...");
  const [dbLoaded, setDbLoaded] = useState(false);
  const [backupHold, setBackupHold] = useState<number | null>(null);
  const backupTimer = useRef<ReturnType<typeof setInterval> | null>(null);
  function startBackupHoldLocal() {
    if (backupTimer.current) return;
    let left = 5;
    setBackupHold(left);
    say("Backup: manten presionado 5 s para hacer una copia nueva de la base de datos.");
    backupTimer.current = setInterval(() => {
      left -= 1;
      if (left <= 0) {
        if (backupTimer.current) { clearInterval(backupTimer.current); backupTimer.current = null; }
        setBackupHold(null);
        invoke<string>("db_backup", { destDir: null }).then((path) => say(`Backup listo: copia nueva en ${path}`)).catch((e) => say(`No se pudo hacer el backup: ${String(e)}`));
      } else { setBackupHold(left); }
    }, 1000);
  }
  function cancelBackupHoldLocal() {
    if (backupTimer.current) { clearInterval(backupTimer.current); backupTimer.current = null; }
    if (backupHold !== null) { setBackupHold(null); say("Backup cancelado: suelta antes de los 5 s y no se hace la copia."); }
  }
  const [liveLevels, setLiveLevels] = useState<Record<number, number>>({});
  async function setLiveLevel(ch: LibraryChannel, value: number) {
    const base = Math.max(1, Math.min(512, testAddress || 1));
    const dmxCh = absDmx(testUniverse, base + ch.channel - 1);
    setLiveLevels((prev) => ({ ...prev, [ch.channel]: value }));
    await setCh(dmxCh, value);
  }
  async function allOff() {
    // Apagar todo de verdad: antes se bajaba canal por canal con un
    // invoke por canal, y si uno se perdia o llegaba tarde, la luz se
    // quedaba prendida. Ahora es un solo comando en Rust que pone los
    // 512 canales en 0 de golpe, y el hilo uDMX manda ese frame
    // completo de ceros por el cable.
    try { await invoke("dmx_blackout"); } catch (e) { console.error(e); }
    setLiveLevels({});
  }
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [draft, setDraft] = useState<FixtureProfile | null>(null);
  const [pdfText, setPdfText] = useState("");
  const [libBusy, setLibBusy] = useState(false);
  const [libNote, setLibNote] = useState("Sube el PDF del manual: se extrae la tabla DMX y se genera un perfil borrador.");
  const [effectForm, setEffectForm] = useState("Sine");
  const [effectSpeed, setEffectSpeed] = useState(30);
  const [effectPhase, setEffectPhase] = useState(0);
  const [effectWidth, setEffectWidth] = useState(100);
  const stageRef = useRef<HTMLDivElement>(null);
  const [clock, setClock] = useState("");
  useEffect(() => { const tick = () => setClock(new Date().toLocaleTimeString("es-MX", { hour12: false })); tick(); const t = setInterval(tick, 1000); return () => clearInterval(t); }, []);
  // Tecla informativa del panel derecho: explica en espanol que hace
  // esa tecla en MA2, sin ejecutar nada nuevo.
  function keyInfoLocal(label: string, text: string) { say(`${label}: ${text}`); }

  // ---- Envoltorios de dos ventanas ----
  // En la ventana principal ejecutan la funcion real; en la ventana de
  // comandos solo emiten la accion y la principal la ejecuta. Asi todos
  // los onClick del JSX siguen llamando al mismo nombre de siempre.
  function emitAction(a: LumenAction) { emit("lumenmx:action", a).catch(() => {}); }
  function say(msg: string, fb?: string) { if (SCREEN === 1) emitAction({ type: "say", msg, fb }); else sayLocal(msg, fb); }
  function cmdKey(word: string) { if (SCREEN === 1) emitAction({ type: "cmdKey", word }); else cmdKeyLocal(word); }
  function runCommand(raw: string) { if (SCREEN === 1) emitAction({ type: "runCommand", raw }); else runCommandLocal(raw); }
  function storeCue(num?: number, fadeSec?: number) { if (SCREEN === 1) emitAction({ type: "storeCue", num, fadeSec }); else storeCueLocal(num, fadeSec); }
  function clearProgrammer() { if (SCREEN === 1) emitAction({ type: "clearProgrammer" }); else clearProgrammerLocal(); }
  function goNext(dir: 1 | -1) { if (SCREEN === 1) emitAction({ type: "goNext", dir }); else goNextLocal(dir); }
  function gotoCue(n: number) { if (SCREEN === 1) emitAction({ type: "gotoCue", n }); else gotoCueLocal(n); }
  async function blackout() { if (SCREEN === 1) { emitAction({ type: "blackout" }); return; } await blackoutLocal(); }
  async function setOutput(mode: "artnet" | "udmx" | "both") { if (SCREEN === 1) { emitAction({ type: "setOutput", mode }); return; } await setOutputLocal(mode); }
  async function executor(n: number) { if (SCREEN === 1) { emitAction({ type: "executor", n }); return; } await executorLocal(n); }
  function startBackupHold() { if (SCREEN === 1) { emitAction({ type: "backupStart" }); return; } startBackupHoldLocal(); }
  function cancelBackupHold() { if (SCREEN === 1) { emitAction({ type: "backupCancel" }); return; } cancelBackupHoldLocal(); }
  function keyInfo(label: string, text: string) { if (SCREEN === 1) emitAction({ type: "info", label, text }); else keyInfoLocal(label, text); }

  // ---- Segunda ventana: Screen 1 en el monitor 2 ----
  const [screen1Open, setScreen1Open] = useState(false);
  const screen1WinRef = useRef<WebviewWindow | null>(null);
  // El monitor que NO es el de la ventana actual (posicion distinta).
  // Los monitores vienen en pixeles fisicos; las opciones de ventana
  // (x, y, width, height) van en pixeles logicos: se convierte con
  // scaleFactor (en Retina 2x, si no, la ventana cae fuera de pantalla).
  async function findSecondMonitor() {
    const monitors = await availableMonitors().catch(() => []);
    const cur = await currentMonitor().catch(() => null);
    return monitors.find((m) => !cur || m.name !== cur.name || m.position.x !== cur.position.x || m.position.y !== cur.position.y) ?? null;
  }
  async function openScreen1() {
    try {
      const existing = await WebviewWindow.getByLabel("screen1").catch(() => null);
      if (existing) { await existing.setFocus().catch(() => {}); screen1WinRef.current = existing; setScreen1Open(true); return; }
    } catch { /* no existe: se crea abajo */ }
    try {
      const url = new URL(window.location.href); url.searchParams.set("screen", "1");
      const second = await findSecondMonitor();
      const win = new WebviewWindow("screen1", {
        url: url.toString(),
        title: "LumenMX — Screen 1 · Comandos",
        acceptFirstMouse: true,
        resizable: true,
        minWidth: 360,
        minHeight: 600,
        ...(second
          ? { x: second.position.toLogical(second.scaleFactor).x, y: second.position.toLogical(second.scaleFactor).y, width: second.size.toLogical(second.scaleFactor).width, height: second.size.toLogical(second.scaleFactor).height }
          : { width: 400, height: 900, center: true }),
      });
      screen1WinRef.current = win;
      win.once("tauri://created", () => { setScreen1Open(true); if (second) win.setFullscreen(true).catch(() => {}); });
      win.once("tauri://error", (e) => { say(`No se pudo abrir la ventana de comandos: ${String((e as { payload?: unknown })?.payload ?? e)}`); setScreen1Open(false); });
      win.once("tauri://destroyed", () => { setScreen1Open(false); screen1WinRef.current = null; });
    } catch (e) { say(`No se pudo abrir la ventana de comandos: ${String(e)}`); }
  }
  async function closeScreen1() {
    try {
      const win = screen1WinRef.current ?? (await WebviewWindow.getByLabel("screen1").catch(() => null));
      if (win) await win.close();
    } catch { /* ya estaba cerrada */ }
    setScreen1Open(false); screen1WinRef.current = null;
  }
  async function moveScreen1ToMonitor2() {
    try {
      const win = screen1WinRef.current ?? (await WebviewWindow.getByLabel("screen1").catch(() => null));
      if (!win) { say("Primero abre la ventana de comandos con Screen 1 ↗."); return; }
      const second = await findSecondMonitor();
      if (!second) { say("Solo hay un monitor conectado."); return; }
      await win.setFullscreen(false).catch(() => {});
      await win.setPosition(new PhysicalPosition(second.position.x, second.position.y)).catch(() => {});
      await win.setSize(new PhysicalSize(second.size.width, second.size.height)).catch(() => {});
      await win.setFullscreen(true).catch(() => {});
      await win.setFocus().catch(() => {});
      say("Ventana de comandos en el monitor 2.");
    } catch (e) { say(`No se pudo mover la ventana: ${String(e)}`); }
  }

  // ---- Sincronizacion principal <-> comandos ----
  // La principal emite una foto del estado (con debounce de 100 ms: no
  // mas de 1 vez cada 100 ms tras cada cambio); la ventana de comandos
  // la aplica con los setters directos (sin re-emitir). Si no hay
  // segunda ventana, el emit no falla y no pasa nada.
  const snapTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (SCREEN === 1) return;
    if (snapTimer.current) clearTimeout(snapTimer.current);
    snapTimer.current = setTimeout(() => {
      const snap: LumenSnapshot = { fixtures, selected, dimmerById, cues, activeCue, groups, execPage, selectedExec, execLevel, grandMaster, programTime, execTime, blind, freeze, outputMode, udmxStatus, artnet, cmd, feedback, log, dbStatus, view, presetType, encoders, backupHold };
      emit("lumenmx:snapshot", snap).catch(() => {});
    }, 100);
    return () => { if (snapTimer.current) clearTimeout(snapTimer.current); };
  }, [fixtures, selected, dimmerById, cues, activeCue, groups, execPage, selectedExec, execLevel, grandMaster, programTime, execTime, blind, freeze, outputMode, udmxStatus, artnet, cmd, feedback, log, dbStatus, view, presetType, encoders, backupHold]);
  useEffect(() => {
    if (SCREEN !== 1) return;
    let unlisten: (() => void) | undefined;
    listen<LumenSnapshot>("lumenmx:snapshot", (e) => {
      const s = e.payload;
      setFixtures(s.fixtures); setSelected(s.selected); setDimmerById(s.dimmerById);
      setCues(s.cues); setActiveCue(s.activeCue); setGroups(s.groups); setExecPage(s.execPage);
      setSelectedExec(s.selectedExec); setExecLevel(s.execLevel); setGrandMasterState(s.grandMaster);
      setProgramTime(s.programTime); setExecTime(s.execTime); setBlindState(s.blind); setFreezeState(s.freeze);
      setOutputMode(s.outputMode); setUdmxStatus(s.udmxStatus); setArtnet(s.artnet);
      setCmd(s.cmd); setFeedback(s.feedback); setLog(s.log); setDbStatus(s.dbStatus);
      setViewState(s.view); setPresetType(s.presetType); setEncoders(s.encoders); setBackupHold(s.backupHold);
    }).then((f) => { unlisten = f; }).catch(() => {});
    return () => { unlisten?.(); };
  }, []);
  // Acciones de la ventana de comandos: se escuchan solo en la
  // principal. El ref guarda siempre las funciones mas recientes para
  // que el listener (registrado una sola vez) no use estado viejo.
  const handlersRef = useRef<Record<string, (...args: never[]) => unknown>>({});
  useEffect(() => {
    handlersRef.current = {
      cmdKey: (word: string) => cmdKeyLocal(word),
      runCommand: (raw: string) => runCommandLocal(raw),
      storeCue: (num?: number, fadeSec?: number) => storeCueLocal(num, fadeSec),
      clearProgrammer: () => clearProgrammerLocal(),
      goNext: (dir: 1 | -1) => goNextLocal(dir),
      gotoCue: (n: number) => gotoCueLocal(n),
      blackout: () => blackoutLocal(),
      setOutput: (mode: "artnet" | "udmx" | "both") => setOutputLocal(mode),
      executor: (n: number) => executorLocal(n),
      backupStart: () => startBackupHoldLocal(),
      backupCancel: () => cancelBackupHoldLocal(),
      setView: (v: ViewName) => setViewState(v),
      grandMaster: (v: number) => setGrandMasterState(v),
      blind: (v: boolean) => setBlindState(v),
      freeze: (v: boolean) => setFreezeState(v),
      say: (msg: string, fb?: string) => sayLocal(msg, fb),
      info: (label: string, text: string) => keyInfoLocal(label, text),
    };
  });
  useEffect(() => {
    if (SCREEN === 1) return;
    let unlisten: (() => void) | undefined;
    listen<LumenAction>("lumenmx:action", (e) => {
      const a = e.payload; const h = handlersRef.current as Record<string, (...args: unknown[]) => unknown>;
      switch (a.type) {
        case "cmdKey": h.cmdKey(a.word); break;
        case "runCommand": h.runCommand(a.raw); break;
        case "storeCue": h.storeCue(a.num, a.fadeSec); break;
        case "clearProgrammer": h.clearProgrammer(); break;
        case "goNext": h.goNext(a.dir); break;
        case "gotoCue": h.gotoCue(a.n); break;
        case "blackout": h.blackout(); break;
        case "setOutput": h.setOutput(a.mode); break;
        case "executor": h.executor(a.n); break;
        case "backupStart": h.backupStart(); break;
        case "backupCancel": h.backupCancel(); break;
        case "setView": h.setView(a.view); break;
        case "grandMaster": h.grandMaster(a.value); break;
        case "blind": h.blind(a.value); break;
        case "freeze": h.freeze(a.value); break;
        case "say": h.say(a.msg, a.fb); break;
        case "info": h.info(a.label, a.text); break;
      }
    }).then((f) => { unlisten = f; }).catch(() => {});
    return () => { unlisten?.(); };
  }, []);

  useEffect(() => { invoke<string>("dmx_artnet_status").then(setArtnet).catch(() => setArtnet("Art-Net no disponible")); }, []);
  // SQLite: cargar todo al arrancar (perfiles, patch, cues) y guardar
  // en cada cambio. Migracion una sola vez: si la base esta vacia y hay
  // perfiles en localStorage (los de antes), se suben a SQLite.
  useEffect(() => {
    invoke<string>("db_status").then(setDbStatus).catch(() => setDbStatus("SQLite: no disponible, usando localStorage"));
    invoke<{ profiles: FixtureProfile[]; fixtures: PatchFixture[]; cues: Cue[] }>("db_load").then((data) => {
      const savedLocal: FixtureProfile[] = (() => { try { return JSON.parse(localStorage.getItem("lumenmx-library") || "[]"); } catch { return []; } })();
      let profs = data.profiles?.length ? data.profiles : [];
      if (!profs.length && savedLocal.length) { profs = savedLocal; invoke("db_save_profiles", { profiles: profs }).catch(() => {}); }
      if (profs.length) { const ids = new Set(profs.map((p) => p.id)); setProfiles((prev) => [...profs, ...prev.filter((p) => !ids.has(p.id))]); }
      if (data.fixtures?.length) setFixtures(data.fixtures.map((f) => ({ ...f, universe: f.universe || 1 })));
      if (data.cues?.length) setCues(data.cues);
      setDbLoaded(true);
    }).catch(() => setDbLoaded(true));
  }, []);
  // Al entrar a Libreria el formulario arranca limpio: no aparece
  // cargado el ultimo perfil creado/editado (canales, funciones, etc.).
  // Los perfiles guardados siguen en la lista de abajo; para editar
  // uno se usa su boton Editar, que carga el borrador a proposito.
  useEffect(() => { if (view === "Librería") { setDraft(null); setPdfText(""); setLiveLevels({}); } }, [view]);
  useEffect(() => { if (dbLoaded) invoke("db_save_profiles", { profiles }).catch(() => {}); }, [profiles, dbLoaded]);
  useEffect(() => { if (dbLoaded) invoke("db_save_fixtures", { fixtures }).catch(() => {}); }, [fixtures, dbLoaded]);
  useEffect(() => { if (dbLoaded) invoke("db_save_cues", { cues }).catch(() => {}); }, [cues, dbLoaded]);
  useEffect(() => {
    if (outputMode === "artnet") return;
    const t = setInterval(() => { invoke<string>("dmx_udmx_status").then(setUdmxStatus).catch(() => {}); }, 2000);
    return () => clearInterval(t);
  }, [outputMode]);
  async function setOutputLocal(mode: "artnet" | "udmx" | "both") {
    setOutputMode(mode);
    try { const msg = await invoke<string>("dmx_set_output", { mode }); say(msg); setUdmxStatus(msg); } catch (e) { say(`No se pudo cambiar la salida: ${String(e)}`); }
  }

  function sayLocal(msg: string, fb?: string) { setLog(msg); if (fb) setFeedback(fb); }
  function toggleFixture(id: string) { setSelected((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id])); }
  function defaultXY(zone: FixtureZone, count: number) {
    if (zone === "top") return { x: 20 + (count % 4) * 20, y: 15 };
    if (zone === "bottom") return { x: 20 + (count % 4) * 20, y: 80 };
    if (zone === "left") return { x: 10, y: 50 };
    if (zone === "right") return { x: 90, y: 50 };
    return { x: 50, y: 50 };
  }
  function addFixture() {
    const info = FIXTURE_KINDS.find((k) => k.kind === newKind)!;
    const pos = defaultXY(newZone, fixtures.length);
    const f: PatchFixture = { id: `f-${Date.now()}`, name: newName.trim() || `${info.label} ${fixtures.length + 1}`, kind: newKind, universe: newUniverse, dmxAddress: newAddress, channels: info.defaultChannels, zone: newZone, order: fixtures.filter((x) => x.zone === newZone).length + 1, x: pos.x, y: pos.y };
    setFixtures((p) => [...p, f]); setNewName("");
    say(`Agregada: ${f.name} - ${info.label}, dir. ${f.dmxAddress}, ${ZONE_LABELS[newZone]}. Arrastrala en el panel 2D.`);
  }
  function moveFixtureTo(id: string, clientX: number, clientY: number) {
    const rect = stageRef.current?.getBoundingClientRect(); if (!rect) return;
    const x = Math.max(4, Math.min(96, ((clientX - rect.left) / rect.width) * 100));
    const y = Math.max(6, Math.min(94, ((clientY - rect.top) / rect.height) * 100));
    setFixtures((p) => p.map((f) => (f.id === id ? { ...f, x, y, zone: zoneFromY(y) } : f)));
  }
  function deleteFixture(id: string) {
    const name = fixtures.find((f) => f.id === id)?.name ?? id;
    setFixtures((p) => p.filter((f) => f.id !== id)); setSelected((p) => p.filter((x) => x !== id)); setMenu(null);
    say(`Eliminada del panel: ${name}`);
  }
  // ---- Modo Mover (Stage View / Layout View) ----
  // Posicion en % dentro del plano a partir de un evento de raton.
  function planePos(clientX: number, clientY: number) {
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect) return { x: 50, y: 50 };
    return {
      x: Math.max(0, Math.min(100, ((clientX - rect.left) / rect.width) * 100)),
      y: Math.max(0, Math.min(100, ((clientY - rect.top) / rect.height) * 100)),
    };
  }
  function toggleMoveMode() {
    const next = !moveMode;
    setMoveMode(next);
    marqueeStart.current = null; setMarquee(null); dragMove.current = null;
    say(next ? "Modo Mover: clic en una luz para anadirla/quitarla, encierra varias con un rectangulo, o arrastra una seleccionada para moverlas todas juntas. Clic en Mover otra vez para salir." : "Modo Mover apagado.");
  }
  // Mousedown en el plano vacio (no sobre una luminaria): empieza el
  // rectangulo de seleccion (marquee) del modo Mover.
  function planeMouseDown(e: React.MouseEvent) {
    if (e.button !== 0 || !moveMode) return;
    if ((e.target as HTMLElement).closest(".fixture2d")) return;
    const p = planePos(e.clientX, e.clientY);
    marqueeStart.current = p;
    setMarquee({ x0: p.x, y0: p.y, x1: p.x, y1: p.y });
  }
  function planeMouseMove(e: React.MouseEvent) {
    if (draggingId) moveFixtureTo(draggingId, e.clientX, e.clientY);
    if (marqueeStart.current) {
      const p = planePos(e.clientX, e.clientY);
      setMarquee((m) => (m ? { ...m, x1: p.x, y1: p.y } : null));
    }
    const dm = dragMove.current;
    if (dm) {
      const p = planePos(e.clientX, e.clientY);
      const dx = p.x - dm.startX, dy = p.y - dm.startY;
      if (!dm.moved && Math.abs(dx) + Math.abs(dy) > 1) {
        dm.moved = true;
        // Al empezar a arrastrar, la luminaria agarrada se suma al grupo.
        setSelected((prev) => (prev.includes(dm.pendingId) ? prev : [...prev, dm.pendingId]));
      }
      if (dm.moved) {
        setFixtures((prev) => prev.map((f) => {
          const o = dm.orig[f.id];
          if (!o) return f;
          const nx = Math.max(4, Math.min(96, o.x + dx));
          const ny = Math.max(6, Math.min(94, o.y + dy));
          return { ...f, x: nx, y: ny, zone: zoneFromY(ny) };
        }));
      }
    }
  }
  function planeMouseUp() {
    if (draggingId) { setDraggingId(null); setMovingId(null); say("Luminaria colocada en su nueva posicion."); }
    if (marqueeStart.current && marquee) {
      const x0 = Math.min(marquee.x0, marquee.x1), x1 = Math.max(marquee.x0, marquee.x1);
      const y0 = Math.min(marquee.y0, marquee.y1), y1 = Math.max(marquee.y0, marquee.y1);
      const inside = fixtures.filter((f) => f.x >= x0 && f.x <= x1 && f.y >= y0 && f.y <= y1).map((f) => f.id);
      if (inside.length) {
        setSelected((prev) => [...prev, ...inside.filter((id) => !prev.includes(id))]);
        say(`${inside.length} luminaria(s) encerradas en el rectangulo: ya se pueden mover juntas.`);
      }
      marqueeStart.current = null; setMarquee(null);
    }
    const dm = dragMove.current;
    if (dm) {
      if (!dm.moved) toggleFixture(dm.pendingId); // clic sin arrastrar: anade/quita
      else say("Luminarias movidas juntas, manteniendo sus posiciones relativas.");
      dragMove.current = null;
    }
  }
  // Mousedown sobre una luminaria en modo Mover: prepara el arrastre
  // en grupo (las seleccionadas + esta) sin cambiar aun la seleccion;
  // si no se arrastra, el mouseup lo convierte en un clic (anade/quita).
  function fixtureMoveMouseDown(e: React.MouseEvent, f: PatchFixture) {
    if (!moveMode) return;
    e.preventDefault();
    const p = planePos(e.clientX, e.clientY);
    const ids = selected.includes(f.id) ? selected : [...selected, f.id];
    const orig: Record<string, { x: number; y: number }> = {};
    fixtures.forEach((fx) => { if (ids.includes(fx.id)) orig[fx.id] = { x: fx.x, y: fx.y }; });
    dragMove.current = { startX: p.x, startY: p.y, moved: false, pendingId: f.id, orig };
  }
  async function applyDimmerToSelected(value: number) {
    const targets = selected.length ? selected : fixtures.map((f) => f.id);
    const scaled = Math.round((value * grandMaster) / 100);
    setDimmerById((p) => { const n = { ...p }; targets.forEach((id) => { n[id] = value; }); return n; });
    for (const id of targets) { const f = fixtures.find((x) => x.id === id); if (f && !blind) await setCh(absDmx(f.universe || 1, f.dmxAddress), scaled); }
    setEncoders((p) => [value, p[1], p[2], p[3]]);
    say(`${targets.length} luminaria(s) a ${value} / 255${blind ? " (Blind: sin salida DMX)" : ""} - Art-Net 40 Hz`, `[Time]: Executing: Fixture At ${Math.round((value / 255) * 100)}`);
  }
  function storeCueLocal(num?: number, fadeSec?: number) {
    const n = num ?? (cues.length ? Math.max(...cues.map((c) => c.num)) + 1 : 1);
    if (cues.some((c) => c.num === n)) { say(`El cue ${n} ya existe. Usa Update para cambiarlo.`); return; }
    const cue: Cue = { num: n, name: `Cue ${n}`, trig: "Go", delay, fade: fadeSec ?? fade, outFade: 0, cmd: "", fixtures: selected.length ? [...selected] : fixtures.map((f) => f.id) };
    setCues((p) => [...p, cue].sort((a, b) => a.num - b.num)); setActiveCue(n);
    say(`Cue ${n} guardado (fade ${cue.fade}s) con ${cue.fixtures.length} luminaria(s).`, `[Time]: Executing: Store Cue ${n} Time ${cue.fade}`);
  }
  function gotoCueLocal(n: number) {
    const cue = cues.find((c) => c.num === n); if (!cue) { say(`No existe el cue ${n}.`); return; }
    setActiveCue(n); setSelected(cue.fixtures);
    say(`Goto cue ${n}: ${cue.name} (fade ${cue.fade}s).`, `[Time]: Executing: Goto Cue ${n}`);
  }
  function goNextLocal(dir: 1 | -1) {
    if (!cues.length) { say("No hay cues. Crea uno con Store."); return; }
    const sorted = [...cues].sort((a, b) => a.num - b.num);
    const idx = activeCue === null ? -1 : sorted.findIndex((c) => c.num === activeCue);
    const next = sorted[Math.max(0, Math.min(sorted.length - 1, idx + dir))];
    gotoCue(next.num);
  }
  async function blackoutLocal() { await invoke("dmx_blackout"); setDimmerById({}); setEncoders([0, 128, 128, 0]); say("B.O. - dimmers a cero.", "[Time]: Executing: Blackout"); }
  async function handlePdf(file: File) {
    setLibBusy(true); setLibNote(`Leyendo ${file.name}...`);
    try {
      const text = await extractPdfText(file);
      setPdfText(text);
      const channels = parseManualText(text);
      const base = file.name.replace(/\.pdf$/i, "").replace(/[-_]/g, " ");
      setDraft({ id: `lib-${Date.now()}`, manufacturer: "", model: base, mode: "Modo 1", channels, source: "pdf", verified: false, createdAt: new Date().toISOString().slice(0, 10) });
      setLibNote(channels.length ? `Se detectaron ${channels.length} canales. Revisa cada fila, corrigela si hace falta y pruebala en vivo antes de guardar.` : "No se detecto una tabla DMX clara. Pega el texto de la tabla abajo o edita los canales a mano.");
    } catch (e) { setLibNote(`No pude leer el PDF (${String(e)}). Pega el texto de la tabla DMX abajo.`); }
    setLibBusy(false);
  }
  function startManualProfile(count: number) {
    const n = Math.max(1, Math.min(512, count || 1));
    const channels: LibraryChannel[] = Array.from({ length: n }, (_, i) => {
      const prev = draft?.channels[i];
      return prev ?? { channel: i + 1, name: i === 0 ? "Dimmer" : `Canal ${i + 1}`, attribute: i === 0 ? "dimmer" : "other", description: "" };
    });
    setDraft({ id: draft?.id || `lib-${Date.now()}`, manufacturer: draft?.manufacturer || "", model: draft?.model || "", mode: draft?.mode || "Modo 1", channels, source: "manual", verified: draft?.verified || false, createdAt: draft?.createdAt || new Date().toISOString().slice(0, 10) });
    setLibNote(`Perfil manual con ${n} canales: ponle nombre y descripcion a cada canal, pruebalos en vivo y guarda.`);
  }
  function deleteProfile(id: string) {
    const next = profiles.filter((p) => p.id !== id);
    setProfiles(next); localStorage.setItem("lumenmx-library", JSON.stringify(next));
    setConfirmDelete(null);
    setLibNote("Perfil eliminado de la libreria.");
  }
  async function saveProfile() {
    if (!draft || !draft.channels.length) { setLibNote("El borrador no tiene canales todavia."); return; }
    const next = [...profiles.filter((p) => p.id !== draft.id), draft];
    setProfiles(next); localStorage.setItem("lumenmx-library", JSON.stringify(next));
    // Guardado directo a SQLite (ademas del guardado automatico por
    // cambio de estado): asi queda en la base antes de cambiar de vista.
    try { await invoke("db_save_profiles", { profiles: next }); } catch (e) { console.error(e); }
    const name = `${draft.model} (${draft.channels.length} canales)`;
    setLibNote(`Perfil guardado en SQLite: ${name}${draft.verified ? " - verificado en vivo" : " - pendiente de verificar"}.`);
    // Limpieza: el formulario queda vacio y se va a Stage View. Al
    // volver a Libreria no aparece el perfil recien creado cargado en
    // el editor (sus canales, funciones, etc.); solo queda en la lista
    // de perfiles guardados de abajo, de donde se puede Editar.
    setDraft(null); setPdfText(""); setLiveLevels({});
    setView("Stage View");
    say(`Perfil guardado en SQLite: ${name}.`);
  }
  async function testLibraryChannel(ch: LibraryChannel) {
    // Prueba en vivo, corregida: el canal del perfil NO es el canal DMX
    // directo, es (direccion base + canal - 1). Y el Dimmer tiene que
    // estar a 255 a la vez: si solo subes el color con el dimmer en 0,
    // la luz no prende. Por eso antes no funcionaba ni uno.
    const base = Math.max(1, Math.min(512, testAddress || 1));
    const dmxCh = absDmx(testUniverse, base + ch.channel - 1);
    const dimmerCh = draft?.channels.find((c) => c.attribute === "dimmer");
    const dimmerDmx = dimmerCh ? absDmx(testUniverse, base + dimmerCh.channel - 1) : null;
    if (dimmerDmx && dimmerDmx !== dmxCh) await setCh(dimmerDmx, 255);
    await setCh(dmxCh, 255);
    say(`Probando canal ${ch.channel} (${ch.name}) = DMX ${dmxCh} a 255 por 2 s, con Dimmer a 255. ¿Reacciono la blinder?`, "[Time]: Executing: Test Channel " + dmxCh);
    setTimeout(() => { setCh(dmxCh, 0); if (dimmerDmx && dimmerDmx !== dmxCh) setCh(dimmerDmx, 0); }, 2000);
  }
  function addProfileToPatch(p: FixtureProfile) {
    // La direccion que manda es la de la Libreria (testAddress), no la
    // del formulario del Patch: la blinder no siempre esta en 001,
    // puede estar en 365 o en cualquier otra. Si la agregas en 1
    // estando en 365, ni los potenciometros ni el Fixture At le llegan.
    // Una libreria = un modelo: se puede agregar N veces. En modo
    // "seguidas" cada copia toma la siguiente direccion libre
    // (base, base+canales, base+2*canales...); en modo "misma" todas
    // comparten la direccion y actuan como una sola (espejo).
    const base = Math.max(1, Math.min(512, testAddress || 1));
    const kind = guessKindFromProfile(p) as FixtureKind;
    const ch = p.channels.length || 1;
    const count = Math.max(1, Math.min(64, bulkCount || 1));
    const made: PatchFixture[] = [];
    for (let i = 0; i < count; i++) {
      const addr = bulkMode === "same" ? base : base + i * ch;
      if (addr + ch - 1 > 512) { say(`Ya no caben mas en este universo: la copia ${i + 1} necesitaria hasta ${addr + ch - 1}. Se agregaron ${made.length}.`); break; }
      const pos = defaultXY("bottom", fixtures.length + i);
      made.push({ id: `f-${Date.now()}-${i}`, name: count > 1 ? `${p.model || "Luminaria"} ${i + 1}` : (p.model || "Blinder"), kind, universe: testUniverse, dmxAddress: addr, channels: ch, zone: "bottom", order: fixtures.length + i + 1, x: 12 + (i % 6) * 15, y: pos.y });
    }
    if (!made.length) return;
    setFixtures((prev) => [...prev, ...made]); setView("Layout View");
    const nextAddr = bulkMode === "same" ? base : base + made.length * ch;
    if (bulkMode === "seq" && nextAddr <= 512) { setTestAddress(nextAddr); setNewAddress(nextAddr); }
    const first = made[0], last = made[made.length - 1];
    say(`Agregadas ${made.length} x ${p.model || "luminaria"} desde la libreria: ${dmxLabel(first.universe, first.dmxAddress)} a ${dmxLabel(last.universe, last.dmxAddress + last.channels - 1)} (${made.length * ch} canales en total)${bulkMode === "same" ? " - misma direccion, actuan como una sola" : `. Siguiente direccion sugerida: ${nextAddr}`}.`);
  }
  function clearProgrammerLocal() { setSelected([]); setDimmerById({}); say("Programador limpio (Clear).", "[Time]: Executing: Clear"); }
  function runCommandLocal(raw: string) {
    const c = raw.trim().toLowerCase(); if (!c) return;
    setFeedback(`[Time]: Executing: ${raw.trim()}`);
    const nums = (c.match(/\d+/g) || []).map(Number);
    if (c === "blackout" || c === "b.o." || c === "bo") { blackout(); setCmd(""); return; }
    if (c === "clear") { clearProgrammer(); setCmd(""); return; }
    if (c === "backup backup") { invoke<string>("db_backup", { destDir: null }).then((path) => say(`Backup listo: copia nueva en ${path}`, "[Time]: Executing: Backup Backup")).catch((e) => say(`No se pudo hacer el backup: ${String(e)}`)); setCmd(""); return; }
    if (c === "store" || c === "store please") { storeCue(); setCmd(""); return; }
    if (c.startsWith("store cue")) { storeCue(nums[0], nums[1]); setCmd(""); return; }
    if (c.startsWith("goto")) { gotoCue(nums[0] ?? 1); setCmd(""); return; }
    if (c.startsWith("delete cue")) { setCues((p) => p.filter((x) => x.num !== nums[0])); say(`Cue ${nums[0]} borrado.`); setCmd(""); return; }
    if (c.startsWith("page")) { setExecPage((p) => Math.max(1, p + (c.includes("+") ? 1 : -1))); say(`Pagina de ejecutores ${execPage}.`); setCmd(""); return; }
    if (c.startsWith("assign sequ")) { say(`Secuencia ${nums[0]} asignada al ejecutor ${nums[1]}.`, `[Time]: Executing: Assign Sequ ${nums[0]} Exec ${nums[1]}`); setCmd(""); return; }
    if (c.startsWith("group")) { const g = groups.find((x) => x.num === nums[0]); if (g) { setSelected(g.fixtures); say(`Grupo ${g.num} (${g.name}) seleccionado.`); } else say(`No existe el grupo ${nums[0]}.`); setCmd(""); return; }
    if (c.startsWith("select exec")) { setSelectedExec(nums[0] ?? 1); say(`Ejecutor ${nums[0]} seleccionado.`); setCmd(""); return; }
    if (c.startsWith("dimmer")) { applyDimmerToSelected(Math.max(0, Math.min(255, nums[0] ?? 0))); setCmd(""); return; }
    // Fixture / canal: "fixture 111 thru 119 at 100", "1 thru 10 at 20", "5 at 100", "at 50"
    if (c.includes("thru") || c.includes(" at ") || c.startsWith("fixture") || /^\d/.test(c)) {
      const at = c.split(" at ")[1]; const val = at ? Number(at.trim()) : 100;
      const before = c.split(" at ")[0].replace("fixture", "").trim();
      let ids: string[] = [];
      if (before.includes("thru")) { const [a, b] = before.split("thru").map((s) => Number(s.trim())); const all = fixtures.filter((f) => { const n = Number(f.name.replace(/\D/g, "")) || f.dmxAddress; return n >= Math.min(a, b) && n <= Math.max(a, b); }); ids = all.map((f) => f.id); if (!ids.length) ids = fixtures.slice(a - 1, b).map((f) => f.id); }
      else if (before) { const n = Number(before); const f = fixtures.find((x) => Number(x.name.replace(/\D/g, "")) === n) || fixtures[n - 1]; if (f) ids = [f.id]; }
      else ids = selected;
      if (ids.length) { setSelected(ids); applyDimmerToSelected(Math.round((val / 100) * 255)); } else say("No encontre esas luminarias en el patch.");
      setCmd(""); return;
    }
    if (c === "update") { say("Cue actualizado con los valores del programador (Update).", "[Time]: Executing: Update"); setCmd(""); return; }
    say(`Comando no reconocido: ${raw} - prueba: Fixture 1 At 100, Store, Goto 2, Clear`);
    setCmd("");
  }
  function cmdKeyLocal(word: string) { setCmd((p) => (p ? `${p} ${word}` : word)); }
  async function executorLocal(n: number) {
    setSelectedExec(n);
    const scenes: Array<[number, number][]> = [[[1, 255], [2, 255], [3, 0], [4, 0]], [[1, 255], [2, 0], [3, 255], [4, 0]], [[1, 255], [2, 0], [3, 0], [4, 255]], [[1, 200], [2, 255], [3, 255], [4, 0]], [[1, 255], [2, 255], [3, 0], [4, 255]], [[1, 180], [2, 0], [3, 255], [4, 255]], [[1, 255], [2, 255], [3, 255], [4, 255]], [[1, 0], [2, 0], [3, 0], [4, 0]]];
    const scene = scenes[(n - 1) % scenes.length];
    for (const [ch, v] of scene) await setCh(ch, v);
    say(`Ejecutor ${n} disparado (pagina ${execPage}).`, `[Time]: Executing: Go Executor ${n}`);
  }
  const shownFixtures = onlySelected && selected.length ? fixtures.filter((f) => selected.includes(f.id)) : fixtures;
  // El boton de salida indica el estado con color: uDMX verde = conectado,
  // rojo = no detectado / apagado. Art-Net siempre corre (40 Hz, 3 universos).
  const udmxConnected = udmxStatus.toLowerCase().includes("conectado");
  const presetPools = ["All", "Dimmer", "Position", "Gobo", "Color", "Beam", "Focus", "Control", "Shapers", "Video"];
  // Rotacion de la rueda del encoder: 0 = -135 grados, 255 = +135.
  const wheelDeg = (v: number) => (v / 255) * 270 - 135;

  return (
    <main className={SCREEN === 1 ? "console console-s1" : "console"} onClick={() => setMenu(null)}>
      <div className="console-head">
        <span className="yball" title="Bola amarilla: menu especial de onPC (Clear Screen, Options…, About, Quit)"></span>
        {SCREEN === 1 ? (<>
          <span className="ttl">LumenMX — Screen 1 · Comandos</span>
          <span className="sp"></span>
          <span className="clk">{clock}</span>
          <button className="hbtn" onClick={() => getCurrentWebviewWindow().close()}>Cerrar ✕</button>
        </>) : (<>
          <span className="ttl">LumenMX — grandMA2 onPC — Command Screen / Screen 2</span>
          <span className="sp"></span>
          <button className="hbtn" onClick={() => keyInfo("Screen 1", "Pantalla de comandos: teclas X-Key, linea de comandos y area de usuario.")}>Screen 1</button>
          <button className="hbtn on">Screen 2</button>
          <button className="hbtn" onClick={() => keyInfo("Screen 3", "Mini Executor Bar y area de usuario.")}>Screen 3</button>
          <button className="hbtn" onClick={() => keyInfo("Screen 4", "Mini Executor Bar y area de usuario.")}>Screen 4</button>
          <button className={screen1Open ? "hbtn on" : "hbtn"} title="Abre la Screen 1 (comandos) en una segunda ventana: en el monitor 2 si hay uno, si no al lado de esta" onClick={() => (screen1Open ? closeScreen1() : openScreen1())}>{screen1Open ? "Screen 1 ✓" : "Screen 1 ↗"}</button>
          <button className="hbtn" title="Lleva la ventana de comandos al monitor 2" onClick={moveScreen1ToMonitor2}>Monitor 2</button>
        </>)}
        {SCREEN !== 1 && (<span className="out-group" title="Salida DMX: el color del boton indica el estado">
          <span className="out-label">Salida:</span>
          <button className={outputMode === "artnet" || outputMode === "both" ? "out-btn out-ok" : "out-btn"} title={artnet} onClick={() => setOutput("artnet")}>Art-Net</button>
          <button className={udmxConnected ? "out-btn out-ok" : "out-btn out-bad"} title={outputMode === "artnet" ? "uDMX apagado." : udmxStatus} onClick={() => setOutput("udmx")}>uDMX USB</button>
          <button className={outputMode === "both" ? "out-btn out-ok" : "out-btn"} title="Art-Net + uDMX USB a la vez" onClick={() => setOutput("both")}>Ambas</button>
        </span>)}
        {SCREEN !== 1 && <span className="clk">{clock}</span>}
      </div>

      <div className={SCREEN === 1 ? "console-body solo cmd-only" : SCREEN === 2 || screen1Open ? "console-body solo" : "console-body"}>
        {SCREEN !== 1 && (<div className="main-col">
          <div className="presetbar">
            {PRESET_TYPES.map((t) => (
              <button key={t.n} className={presetType === t.n ? "ptab sel avail" : "ptab avail"} onClick={() => { setPresetType(t.n); say(`Preset ${t.n} ${t.es}: encoders listos para ${ENCODERS[t.n].join(", ")}.`); }}>
                <span className="n">{t.n}</span>{t.es}<span className="dot"></span>
              </button>
            ))}
            <button className="encset" onClick={() => keyInfo("Encoder Settings", "Ajustes de los encoders: velocidad, resolucion y que atributo controla cada rueda.")}>Encoder Settings</button>
          </div>

          <div className="enctool">
            <div className="featrow">
              <button className="fbtn sel">Dimmer</button>
              <button className="fbtn" onClick={() => keyInfo("Value", "Capa de valores: el valor fijo que se guarda en el programador.")}>Value</button>
              <button className={layer === "Value" ? "fbtn layer-v sel" : "fbtn layer-v"} onClick={() => setLayer("Value")}>Capa Valor</button>
              <button className={layer === "Effect" ? "fbtn layer-e sel" : "fbtn layer-e"} onClick={() => setLayer("Effect")}>Capa Efecto</button>
              <button className="fbtn" onClick={() => keyInfo("Eff. Layer", "Capa de efectos: el movimiento que se suma encima del valor fijo.")}>Eff. Layer</button>
              <button className="fbtn green" onClick={() => keyInfo("Fade", "Fade: cuanto tarda una luz en llegar al valor nuevo. Fade 0 es de golpe.")}>Fade {fade}s</button>
              <button className="fbtn" onClick={() => keyInfo("Delay", "Delay: cuanto espera una luz antes de empezar a cambiar.")}>Delay {delay}s</button>
              <span className="sp"></span>
              <button className="fbtn" onClick={() => setAlign((a) => (a + 1) % 5)}>Align {["Off", "<", ">", "><", "<>"][align]}</button>
              <button className="fbtn" onClick={() => say("MAtricks: Interleave / Blocks / Wings / Groups - se abre desde la Encoder Toolbar en MA2; aqui se aplica con el efecto.")}>MAtricks</button>
            </div>
            <div className="encoders">
              {ENCODERS[presetType].map((label, i) => (
                <div key={label + i} className="enc">
                  <div className="aname">{i === 0 ? `${presetType} · ${PRESET_TYPES[presetType - 1].es}` : label === "-" ? "—" : label}</div>
                  <div className="aval">{encoders[i]} · {Math.round((encoders[i] / 255) * 100)} %</div>
                  <div className="wheel" style={{ transform: `rotate(${wheelDeg(encoders[i])}deg)` }}><span className="tri">▲</span></div>
                  <div className="res">Normal</div>
                  <input type="range" min={0} max={255} value={encoders[i]} onChange={(e) => { const v = Number(e.target.value); const n = [...encoders]; n[i] = v; setEncoders(n); if (presetType === 1 && i === 0) applyDimmerToSelected(v); }} aria-label={label} />
                </div>
              ))}
            </div>
            <div className="ma-layer">
              <label>Fade <input type="number" min={0} max={60} value={fade} onChange={(e) => setFade(Number(e.target.value))} />s</label>
              <label>Delay <input type="number" min={0} max={60} value={delay} onChange={(e) => setDelay(Number(e.target.value))} />s</label>
            </div>
          </div>

          <div className="viewbar">
            <span className="lbl">View:</span>
            {VIEWS.map((v) => (<button key={v} className={view === v ? "vbtn sel" : "vbtn"} onClick={() => setView(v)}>{v === "Stage View" ? "Stage View" : v === "Fixture Sheet" ? "Fixture Sheet" : v === "Channel Sheet" ? "Channel Sheet" : v === "Layout View" ? "Layout View" : v === "Sequence" ? "Sequence Sheet" : v === "Presets" ? "Preset Pools" : v === "Groups" ? "Groups / Macros" : v === "Effects" ? "Effect Editor" : "Librería"}</button>))}
            <span className="lbl" style={{ marginLeft: "auto" }}>V1–V10 · página de vistas <b style={{ color: "var(--yellow)" }}>1</b></span>
          </div>

          <div className="viewarea">
            {view === "Stage View" && (
              <section className="view on">
                <div className="vtitle"><span className="yball"></span> Stage View
                  <span className="sp"></span>
                  <button className={moveMode ? "tb on" : "tb"} onClick={(e) => { e.stopPropagation(); toggleMoveMode(); }}>Mover</button>
                  <button className="tb" onClick={() => setOnlySelected(!onlySelected)}>{onlySelected ? "only Selected ✓" : "only Selected"}</button>
                  <button className="tb" onClick={() => keyInfo("Seq+", "Siguiente secuencia: avanza a la siguiente secuencia del ejecutor seleccionado.")}>Seq+</button>
                  <button className="tb" onClick={() => keyInfo("Follow Z-offset", "Seguir con desfase en Z: la camara sigue a la luminaria seleccionada con un desfase de altura.")}>Follow <span style={{ opacity: .75 }}>Z-offset=+0.0</span></button>
                  <button className="tb" onClick={() => keyInfo("Setup", "Ajustes de la vista: patch, camara y opciones del Stage View.")}>Setup</button>
                  <button className="tb on" onClick={() => say("Vincular seleccionadas: se usa la camara seleccionada.")}>Link Selected</button>
                  <button className="tb" onClick={() => say("Ajustar vista: camara restablecida.")}>Zoom to Fit</button>
                </div>
                <div ref={stageRef} className="stage-plane" onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); const id = e.dataTransfer.getData("text/plain"); if (id) moveFixtureTo(id, e.clientX, e.clientY); }} onMouseDown={planeMouseDown} onMouseMove={planeMouseMove} onMouseUp={planeMouseUp} onMouseLeave={planeMouseUp} onContextMenu={(e) => e.preventDefault()}>
                  {!shownFixtures.length && <p className="stage-empty">Arrastra aqui tus luminarias desde la lista (Layout View) o carga la plantilla.</p>}
                  {shownFixtures.map((f) => { const d = dimmerById[f.id] ?? 0; return (<button key={f.id} className={selected.includes(f.id) ? "fixture2d sel" : "fixture2d"} style={{ left: `${f.x}%`, top: `${f.y}%`, opacity: d ? 0.55 + (d / 255) * 0.45 : 1, boxShadow: d ? `0 0 ${8 + (d / 255) * 16}px #ffd81a` : "none" }} onClick={(e) => { e.stopPropagation(); if (!moveMode) toggleFixture(f.id); }} onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); setMenu({ x: e.clientX, y: e.clientY, id: f.id }); }} onMouseDown={(e) => { if (moveMode) { fixtureMoveMouseDown(e, f); } else if (movingId === f.id) { setDraggingId(f.id); e.preventDefault(); } }} title={`${f.name} - clic derecho: Mover / Eliminar`}>{f.name}<span>{d ? `${Math.round((d / 255) * 100)}%` : ""}</span></button>); })}
                  {marquee && (<div className="marquee" style={{ left: `${Math.min(marquee.x0, marquee.x1)}%`, top: `${Math.min(marquee.y0, marquee.y1)}%`, width: `${Math.abs(marquee.x1 - marquee.x0)}%`, height: `${Math.abs(marquee.y1 - marquee.y0)}%` }} />)}
                  {menu && (<div className="ctx-menu" style={{ left: menu.x, top: menu.y }} onClick={(e) => e.stopPropagation()}><button onClick={() => { setMovingId(menu.id); setMenu(null); say("Modo Mover: arrastra la luminaria por el plano y suelta con clic."); }}>Mover</button><button onClick={() => deleteFixture(menu.id)}>Eliminar</button><button onClick={() => setMenu(null)}>Cancelar</button></div>)}
                </div>
                <div className="stage-hint">{moveMode ? "MODO MOVER: clic en una luz para anadirla/quitarla del grupo · encierra varias con un rectangulo · arrastra una seleccionada para moverlas todas juntas · clic en Mover otra vez para salir." : "Clic en un fixture para seleccionarlo (amarillo = seleccionado). Clic derecho → Mover / Eliminar."} Seleccionadas: {selected.length ? `${selected.length} luminaria(s)` : "ninguna"} — la posicion en el plano es la que usan los efectos.</div>
              </section>
            )}
            {view === "Layout View" && (
              <section className="view on">
                <div className="vtitle"><span className="yball"></span> Layout View
                  <span className="sp"></span>
                  <button className="tb on" onClick={() => keyInfo("Setup", "Ajustes del layout: rejilla, colores y opciones de los objetos.")}>Setup</button>
                  <button className="tb" onClick={() => keyInfo("Select", "Modo Select: clic para seleccionar objetos del plano.")}>Select</button>
                  <button className={moveMode ? "tb on" : "tb"} onClick={(e) => { e.stopPropagation(); toggleMoveMode(); }}>Move</button>
                </div>
                <div className="layout-flex">
                  <div className="layout-list"><h4>TODAS LAS LUMINARIAS (patch)</h4>
                    {fixtures.map((f) => (<button key={f.id} className="litem" draggable onDragStart={(e) => e.dataTransfer.setData("text/plain", f.id)} onClick={() => toggleFixture(f.id)}>{f.name}<small>{FIXTURE_KINDS.find((k) => k.kind === f.kind)?.label} - {dmxLabel(f.universe || 1, f.dmxAddress)} · {ZONE_LABELS[f.zone]} · x {Math.round(f.x)}%, y {Math.round(f.y)}%</small></button>))}
                    <p style={{ fontSize: 11, color: "var(--faint)", lineHeight: 1.5, margin: "8px 0 0" }}>Arrastra una luminaria al plano 2D para posicionarla. Dentro del plano: <b style={{ color: "var(--muted)" }}>clic derecho → Mover</b> para arrastrarla y <b style={{ color: "var(--muted)" }}>clic derecho → Eliminar</b> para quitarla. Con el boton Move activo puedes mover varias a la vez.</p>
                  </div>
                  <div ref={stageRef} className="plane" onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); const id = e.dataTransfer.getData("text/plain"); if (id) moveFixtureTo(id, e.clientX, e.clientY); }} onMouseDown={planeMouseDown} onMouseMove={planeMouseMove} onMouseUp={planeMouseUp} onMouseLeave={planeMouseUp} onContextMenu={(e) => e.preventDefault()}>
                    {!shownFixtures.length && <p className="stage-empty">Arrastra aqui tus luminarias desde la lista o carga la plantilla.</p>}
                    {shownFixtures.map((f) => { const d = dimmerById[f.id] ?? 0; return (<button key={f.id} className={selected.includes(f.id) ? "fixture2d sel" : "fixture2d"} style={{ left: `${f.x}%`, top: `${f.y}%`, opacity: d ? 0.55 + (d / 255) * 0.45 : 1, boxShadow: d ? `0 0 ${8 + (d / 255) * 16}px #ffd81a` : "none" }} onClick={(e) => { e.stopPropagation(); if (!moveMode) toggleFixture(f.id); }} onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); setMenu({ x: e.clientX, y: e.clientY, id: f.id }); }} onMouseDown={(e) => { if (moveMode) { fixtureMoveMouseDown(e, f); } else if (movingId === f.id) { setDraggingId(f.id); e.preventDefault(); } }} title={`${f.name} - clic derecho: Mover / Eliminar`}>{f.name}<span>{d ? `${Math.round((d / 255) * 100)}%` : ""}</span></button>); })}
                    {marquee && (<div className="marquee" style={{ left: `${Math.min(marquee.x0, marquee.x1)}%`, top: `${Math.min(marquee.y0, marquee.y1)}%`, width: `${Math.abs(marquee.x1 - marquee.x0)}%`, height: `${Math.abs(marquee.y1 - marquee.y0)}%` }} />)}
                    {menu && (<div className="ctx-menu" style={{ left: menu.x, top: menu.y }} onClick={(e) => e.stopPropagation()}><button onClick={() => { setMovingId(menu.id); setMenu(null); say("Modo Mover: arrastra la luminaria por el plano y suelta con clic."); }}>Mover</button><button onClick={() => deleteFixture(menu.id)}>Eliminar</button><button onClick={() => setMenu(null)}>Cancelar</button></div>)}
                  </div>
                </div>
              </section>
            )}
            {view === "Fixture Sheet" && (
              <section className="view on">
                <div className="vtitle"><span className="yball"></span> Fixture Sheet <span className="sp"></span><span style={{ fontWeight: 400, fontSize: 11.5 }}>Filas = fixtures · Columnas = atributos · fondo rojo = valor en el programador (almacenable) · cian = valor de preset</span></div>
                <div className="sheetwrap"><table className="sheet"><thead><tr><th>ID</th><th>Nombre</th><th>Tipo</th><th>Dir.</th><th>Dimmer</th><th>Pan</th><th>Tilt</th><th>Color</th><th>Zona</th></tr></thead>
                  <tbody>{fixtures.map((f) => (<tr key={f.id} className={selected.includes(f.id) ? "sel" : ""} onClick={() => toggleFixture(f.id)}><td className={selected.includes(f.id) ? "idsel" : ""}>{f.order}</td><td>{f.name}</td><td>{FIXTURE_KINDS.find((k) => k.kind === f.kind)?.label}</td><td>{dmxLabel(f.universe || 1, f.dmxAddress)}</td><td className={dimmerById[f.id] ? "prog" : ""}>{dimmerById[f.id] ?? 0}</td><td>{encoders[0]}</td><td>{encoders[1]}</td><td>—</td><td>{ZONE_LABELS[f.zone]}</td></tr>))}</tbody></table></div>
                {!fixtures.length && <p className="stage-note">Sin luminarias todavia. Agrega abajo o carga la plantilla.</p>}
                <p className="stage-note">Amarillo = seleccionado · fondo rojo = valor activo en el programador (se guarda con Store) · gris = por defecto.</p>
              </section>
            )}
            {view === "Channel Sheet" && (
              <section className="view on">
                <div className="vtitle"><span className="yball"></span> Channel Sheet <span className="sp"></span><span style={{ fontWeight: 400, fontSize: 11.5 }}>Solo el atributo Dimmer · ID amarillo = seleccionado</span></div>
                <div className="chanGrid">{fixtures.map((f) => (<div key={f.id} className={selected.includes(f.id) ? "chan sel" : dimmerById[f.id] ? "chan prog" : "chan"} onClick={() => toggleFixture(f.id)}><div className="cid">{f.order} · {f.name}</div><div className="cval">{dimmerById[f.id] ?? 0}</div><div className="bar"><i style={{ width: `${((dimmerById[f.id] ?? 0) / 255) * 100}%` }} /></div></div>))}</div>
                <p className="stage-note">Channel Sheet: solo dimmer, como en MA2.</p>
              </section>
            )}
            {view === "Sequence" && (
              <section className="view on">
                <div className="vtitle"><span className="yball"></span> Sequence Executor Sheet — Sequ {selectedExec} <span className="sp"></span><span style={{ fontWeight: 400, fontSize: 11.5 }}>Marco amarillo = cue activo · Trig Go = espera la tecla Go</span></div>
                <div className="sheetwrap"><table className="sheet"><thead><tr><th>Número</th><th>Nombre</th><th>Disparo</th><th>Delay</th><th>Fade</th><th>Out Fade</th><th>CMD</th></tr></thead>
                  <tbody>{cues.map((c) => (<tr key={c.num} className={activeCue === c.num ? "activecue" : ""} onClick={() => gotoCue(c.num)}><td>{c.num}</td><td>{c.name}</td><td>{c.trig}</td><td>{c.delay}s</td><td>{c.fade}s</td><td>{c.outFade}s</td><td>{c.cmd || "—"}</td></tr>))}</tbody></table></div>
                {!cues.length && <p className="stage-note">Sin cues. Ajusta valores y pulsa Store: se crea el cue 1 en la secuencia 1 del ejecutor 1.</p>}
                <div className="seq-actions"><button className="btn" onClick={() => storeCue()}>Store Cue</button><button className="btn" onClick={() => goNext(-1)}>GoBack</button><button className="btn" onClick={() => goNext(1)}>Go</button><button className="btn" onClick={() => { if (activeCue) say(`Cue ${activeCue} actualizado (Update).`); }}>Update</button></div>
                <div className="stage-hint">Prueba: ajusta valores, escribe <code style={{ color: "#ffe98a" }}>Store Cue 2 Time 15</code> en la línea de comandos y pulsa PLEASE. <b style={{ color: "var(--txt)" }}>Update</b> guarda los cambios del programador en el cue activo.</div>
              </section>
            )}
            {view === "Presets" && (
              <section className="view on">
                <div className="vtitle"><span className="yball"></span> Preset Pool — {presetType} {PRESET_TYPES[presetType - 1].es} <span className="sp"></span><span style={{ fontWeight: 400, fontSize: 11.5 }}>S roja = Selective · G naranja = Global · nº cian = asignado/usado · sin selección, un preset primero selecciona y al segundo toque aplica el enlace</span></div>
                <div className="featrow" style={{ padding: 6, background: "#101010" }}>{presetPools.map((p, i) => (<button key={p} className={i === presetType ? "fbtn sel" : "fbtn"} onClick={() => { if (i > 0) setPresetType(i); }}>{p}</button>))}</div>
                <div className="poolgrid">
                  {presetPools.map((p, i) => (<div key={p} className="pool"><h4>{p}</h4><div className="pool-grid">{[1, 2, 3, 4, 5, 6].map((n) => (<button key={n} className="pool-btn" onClick={() => { if (i > 0) setPresetType(i); say(`Preset ${p} ${n} aplicado${selected.length ? ` a ${selected.length} luminaria(s)` : " - selecciona luminarias primero"} (enlace, no copia).`, `[Time]: Executing: Preset ${i}.${n}`); }}><b>{i}.{n}</b><span>{p === "Color" && n === 1 ? "Rojo" : p === "Color" && n === 2 ? "Azul" : p === "Position" && n === 1 ? "Centro" : "—"}</span></button>))}</div></div>))}
                </div>
                <p className="stage-note">Sin seleccion, pulsar un preset selecciona los fixtures que pueden usarlo; la segunda pulsacion aplica el enlace. Ambito: S = selective, G = global, U = universal.</p>
              </section>
            )}
            {view === "Groups" && (
              <section className="view on">
                <div className="vtitle"><span className="yball"></span> Group Pool <span className="sp"></span><span style={{ fontWeight: 400, fontSize: 11.5 }}>Store + botón vacío guarda la selección actual como grupo</span></div>
                <div className="poolgrid">
                  {groups.map((g) => (<button key={g.num} className="pool" onClick={() => { setSelected(g.fixtures); say(`Grupo ${g.num} (${g.name}) seleccionado.`); }}><span className="pn">{g.num}</span>{g.name}<span className="markers"><i style={{ background: "var(--yellow)" }} /></span></button>))}
                  <button className="pool" onClick={() => { if (!selected.length) { say("Selecciona luminarias primero para guardar un grupo."); return; } const n = groups.length + 1; setGroups((p) => [...p, { num: n, name: `Grupo ${n}`, fixtures: [...selected] }]); say(`Grupo ${n} guardado con ${selected.length} luminaria(s) (Store + grupo).`); }}>+ Guardar seleccion</button>
                </div>
                <div className="vtitle" style={{ background: "#5a4a12" }}><span className="yball"></span> Macro Pool <span className="sp"></span><span style={{ fontWeight: 400, fontSize: 11.5 }}>Macros de ejemplo del show de demostración</span></div>
                <div className="poolgrid">
                  <button className="pool" onClick={() => keyInfo("Macro", "Macro: lista de comandos que se corre sola con un boton.")}>Apagar todo<span className="pn">M1</span></button>
                  <button className="pool" onClick={() => keyInfo("Macro", "Macro: lista de comandos que se corre sola con un boton.")}>Full blanco<span className="pn">M2</span></button>
                </div>
                <p className="stage-note">Ejemplo MA2: grupos 1-12 (FOH Warm, LX1 Warm...). Aqui los creas tu desde la seleccion.</p>
              </section>
            )}
            {view === "Effects" && (
              <section className="view on">
                <div className="vtitle"><span className="yball"></span> Effect Editor — Effect 1 «Dim Chase» <span className="sp"></span><button className="tb" onClick={() => say(`Efecto ${effectForm} aplicado: Speed ${effectSpeed} BPM, Phase ${effectPhase}°, Width ${effectWidth}% - Low/High, Groups, Blocks y Wings se reparten entre los fixtures seleccionados.`, "[Time]: Executing: Effect " + effectForm)}>▶ Ejecutar en selección</button><button className="tb" onClick={() => keyInfo("Stomp", "Stomp: detiene el efecto en los fixtures seleccionados.")}>Stomp</button></div>
                <div className="sheetwrap"><table className="sheet"><thead><tr><th>Forma</th><th>Velocidad (BPM)</th><th>Fase</th><th>Ancho</th></tr></thead>
                  <tbody><tr><td><select value={effectForm} onChange={(e) => setEffectForm(e.target.value)}><option>Sine</option><option>PWM</option><option>Chase</option><option>Random</option><option>Circle</option></select></td><td><input type="number" value={effectSpeed} onChange={(e) => setEffectSpeed(Number(e.target.value))} /></td><td><input type="number" value={effectPhase} onChange={(e) => setEffectPhase(Number(e.target.value))} />°</td><td><input type="number" value={effectWidth} onChange={(e) => setEffectWidth(Number(e.target.value))} />%</td></tr></tbody></table></div>
                <div className="effnote">La <b style={{ color: "var(--txt)" }}>Form</b> dicta cómo se mueve el atributo entre <b style={{ color: "var(--txt)" }}>Low Value</b> y <b style={{ color: "var(--txt)" }}>High Value</b> en cada ciclo; <b style={{ color: "var(--txt)" }}>Speed/Rate</b> fija la velocidad (60 BPM + Rate 1 = 1 s por ciclo); <b style={{ color: "var(--txt)" }}>Phase</b> (0–360°) reparte los fixtures por el ciclo; <b style={{ color: "var(--txt)" }}>Width</b> es cuánto del ciclo ocupa la forma; <b style={{ color: "var(--txt)" }}>Groups / Blocks / Wings</b> agrupan la fase.</div>
              </section>
            )}
            {view === "Librería" && (
              <section className="view on">
                <div className="vtitle"><span className="yball"></span> Librería — Creador de perfiles <span className="sp"></span><span style={{ fontWeight: 400, fontSize: 11.5 }}>PDF · Foto · Manual · se guarda en SQLite</span></div>
                <div className="sheet">
                  <p className="stage-note">Elige cómo crear el perfil: desde el PDF del manual, desde una foto de la tabla, o a mano canal por canal.</p>
                  <div className="effect-form">
                    <button className={libMode === "pdf" ? "btn on" : "btn"} onClick={() => setLibMode("pdf")}>PDF</button>
                    <button className={libMode === "foto" ? "btn on" : "btn"} onClick={() => setLibMode("foto")}>Foto</button>
                    <button className={libMode === "manual" ? "btn on" : "btn"} onClick={() => { setLibMode("manual"); startManualProfile(manualCount); }}>Manual</button>
                  </div>
                  <p className="stage-note">{libNote}</p>
                  <p className="stage-note">Antes de probar: la pantalla de tu blinder tiene que decir el MISMO modo que tu perfil (A001 o d001). Si no coincide, los canales se cruzan: en A001 el canal 3 es Mode effect, no Verde, y al subirlo la blinder se pone a cambiar colores sola. Y arriba en Salida tiene que estar en uDMX USB, si no, la prueba solo va por Art-Net y la blinder no recibe nada.</p>
                  <p className="stage-note">Estrobo en A001: el estrobo es el canal 2, NO el 3. El canal 3 es Modo (programa interno: gradual, pulso, salto, sonido). Para que el estrobo funcione sobre un color, deja el Modo en 0, sube el Dimmer a 255, el color a 255 y el Estrobo a 10-255. Si el Modo esta arriba de 0, la blinder corre su programa interno y manda sobre el color y el estrobo.</p>
                  <div className="effect-form"><label>Universo <select value={testUniverse} onChange={(e) => { const v = Number(e.target.value); setTestUniverse(v); setNewUniverse(v); }}>{[1, 2, 3].map((u) => (<option key={u} value={u}>Universo {u}</option>))}</select></label><label>Dirección DMX de tu blinder <input type="number" min={1} max={512} value={testAddress} onChange={(e) => { const v = Number(e.target.value); setTestAddress(v); setNewAddress(v); }} /></label><span className="stage-note">La que dice su pantalla: A001 = 1, A365 = 365, etc. Los potenciometros mandan a esa direccion en ese universo (ej. U1-365 a U1-372), y al agregarla al patch queda ahi mismo. El uDMX USB solo saca el universo 1; los universos 2 y 3 salen por Art-Net.</span></div>
                  {libMode === "pdf" && (
                  <div className="effect-form">
                    <label>PDF del manual <input type="file" accept=".pdf,application/pdf" onChange={(e) => { const f = e.target.files?.[0]; if (f) handlePdf(f); }} /></label>
                    <button className="btn" disabled={libBusy} onClick={() => { const ch = parseManualText(pdfText); if (draft) setDraft({ ...draft, channels: ch }); setLibNote(ch.length ? `Se detectaron ${ch.length} canales.` : "No se detectaron canales en el texto."); }}>{libBusy ? "Leyendo PDF..." : "Extraer tabla DMX"}</button>
                  </div>
                  )}
                  {libMode === "foto" && (
                  <div className="effect-form">
                    <label>Foto del manual <input type="file" accept="image/*" onChange={() => setLibNote("La foto todavía no se procesa (falta OCR): súbelo como PDF por ahora, o crea el perfil en modo Manual.")} /></label>
                  </div>
                  )}
                  {libMode === "manual" && (
                  <div className="effect-form">
                    <label>Número de canales <input type="number" min={1} max={512} value={manualCount} onChange={(e) => setManualCount(Number(e.target.value))} /></label>
                    <button className="btn" onClick={() => startManualProfile(manualCount)}>Crear canales</button>
                    <button className="btn" onClick={() => { if (draft) setDraft({ ...draft, channels: [...draft.channels, { channel: draft.channels.length + 1, name: `Canal ${draft.channels.length + 1}`, attribute: "other", description: "" }] }); }}>+ Agregar canal</button>
                  </div>
                  )}
                  <div className="effect-form">
                    <label>Fabricante <input value={draft?.manufacturer || ""} onChange={(e) => draft && setDraft({ ...draft, manufacturer: e.target.value })} placeholder="Ej. marca de tu blinder" /></label>
                    <label>Modelo <input value={draft?.model || ""} onChange={(e) => draft && setDraft({ ...draft, model: e.target.value })} placeholder="Ej. Blinder 2x100W" /></label>
                    <label>Modo <input value={draft?.mode || ""} onChange={(e) => draft && setDraft({ ...draft, mode: e.target.value })} /></label>
                    <label><input type="checkbox" checked={draft?.verified || false} onChange={(e) => draft && setDraft({ ...draft, verified: e.target.checked })} /> Verificado en vivo</label>
                  </div>
                  {draft && draft.channels.length > 0 && (<>
                    <p className="stage-note">Esta luminaria ocupará {dmxLabel(testUniverse, Math.max(1, Math.min(512, testAddress || 1)))} - {dmxLabel(testUniverse, Math.max(1, Math.min(512, testAddress || 1)) + draft.channels.length - 1)} ({draft.channels.length} canales). {Math.max(1, Math.min(512, testAddress || 1)) + draft.channels.length - 1 > 512 ? "¡Se pasa del universo 512! Baja la dirección." : ""}</p>
                    <table><thead><tr><th>Canal</th><th>DMX</th><th>Función</th><th>Atributo</th><th>Descripción del manual</th><th>Nivel 0-255</th></tr></thead>
                    <tbody>{draft.channels.map((c, i) => (<tr key={c.channel}><td>{c.channel}</td><td><b>{dmxLabel(testUniverse, Math.max(1, Math.min(512, testAddress || 1)) + c.channel - 1)}</b></td><td><input value={c.name} onChange={(e) => { const n = [...draft.channels]; n[i] = { ...n[i], name: e.target.value }; setDraft({ ...draft, channels: n }); }} placeholder="Nombre" /></td><td><select value={c.attribute} onChange={(e) => { const n = [...draft.channels]; n[i] = { ...n[i], attribute: e.target.value as LibraryChannel["attribute"] }; setDraft({ ...draft, channels: n }); }}>{["dimmer", "strobe", "color", "red", "green", "blue", "white", "pan", "tilt", "gobo", "zoom", "iris", "focus", "speed", "mode", "control", "other"].map((a) => (<option key={a} value={a}>{a}</option>))}</select></td><td><input value={c.description} onChange={(e) => { const n = [...draft.channels]; n[i] = { ...n[i], description: e.target.value }; setDraft({ ...draft, channels: n }); }} placeholder="Descripción / rango, ej. 0-9 sin estrobo" /></td><td><input type="range" min={0} max={255} value={liveLevels[c.channel] ?? 0} onChange={(e) => setLiveLevel(c, Number(e.target.value))} style={{ width: 110 }} /> <b>{liveLevels[c.channel] ?? 0}</b> <button className="btn small" onClick={() => { const n = draft.channels.filter((_, j) => j !== i).map((x, j) => ({ ...x, channel: j + 1 })); setDraft({ ...draft, channels: n }); }}>Quitar</button></td></tr>))}</tbody></table></>
                  )}
                  <div className="seq-actions">
                    <button className="btn" onClick={() => { const ch = parseManualText(pdfText); if (draft) setDraft({ ...draft, channels: ch }); else setDraft({ id: `lib-${Date.now()}`, manufacturer: "", model: "Sin nombre", mode: "Modo 1", channels: ch, source: "manual", verified: false, createdAt: new Date().toISOString().slice(0, 10) }); setLibNote(ch.length ? `Se detectaron ${ch.length} canales del texto pegado.` : "No se detectaron canales en el texto."); }}>Extraer del texto pegado</button>
                    <button className="btn" onClick={() => { setDraft(null); setPdfText(""); setLiveLevels({}); setLibNote("Formulario limpio: crea un perfil nuevo."); }}>Limpiar formulario</button>
                    <button className="btn" onClick={allOff}>Apagar todo (0)</button>
                    <button className="btn" disabled={libBusy} onClick={saveProfile}>Guardar perfil en librería</button>
                    {draft && <><label>Cantidad <input type="number" min={1} max={64} value={bulkCount} onChange={(e) => setBulkCount(Number(e.target.value))} /></label><label>Direcciones <select value={bulkMode} onChange={(e) => setBulkMode(e.target.value as "seq" | "same")}><option value="seq">Seguidas (una tras otra)</option><option value="same">Misma (espejo, todas juntas)</option></select></label><button className="btn" onClick={() => addProfileToPatch(draft)}>Agregar al patch</button></>}
                  </div>
                  <textarea value={pdfText} onChange={(e) => setPdfText(e.target.value)} placeholder="Si el PDF no se lee bien, pega aquí el texto de la página con la tabla DMX (canal, función, rango)." rows={6} style={{ width: "100%", background: "#111", color: "#ddd", border: "1px solid #444", borderRadius: 6, padding: 8, marginTop: 10 }} />
                  <h4 style={{ color: "#ffd81a" }}>Librería guardada ({profiles.length})</h4>
                  {profiles.map((p) => (<p key={p.id} className="stage-note">{p.manufacturer || "—"} {p.model} · {p.mode} · {p.channels.length} canales · {p.verified ? "verificado" : "sin verificar"} <button className="btn small" onClick={() => addProfileToPatch(p)}>Agregar al patch</button> <button className="btn small" onClick={() => setDraft(p)}>Editar</button> {confirmDelete === p.id ? (<><span>¿Eliminar {p.model}? </span><button className="btn small danger" onClick={() => deleteProfile(p.id)}>Sí, eliminar</button> <button className="btn small" onClick={() => setConfirmDelete(null)}>Cancelar</button></>) : (<button className="btn small danger" onClick={() => setConfirmDelete(p.id)}>Eliminar</button>)}</p>))}
                  {!profiles.length && <p className="stage-note">Aún no hay perfiles guardados.</p>}
                </div>
              </section>
            )}
          </div>

          <section className="ma-patch">
            <h2>Patch - tu rig, no el mio</h2>
            <div className="patch-form">
              <select value={newKind} onChange={(e) => setNewKind(e.target.value as FixtureKind)}>{FIXTURE_KINDS.map((k) => (<option key={k.kind} value={k.kind}>{k.label} ({k.defaultChannels} ch)</option>))}</select>
              <input value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="Nombre (opcional)" />
              <label>Univ. <select value={newUniverse} onChange={(e) => setNewUniverse(Number(e.target.value))}>{[1, 2, 3].map((u) => (<option key={u} value={u}>{u}</option>))}</select></label>
              <label>Dir. <input type="number" min={1} max={512} value={newAddress} onChange={(e) => setNewAddress(Number(e.target.value))} /></label>
              <select value={newZone} onChange={(e) => setNewZone(e.target.value as FixtureZone)}>{ZONES.map((z) => (<option key={z} value={z}>{ZONE_LABELS[z]}</option>))}</select>
              <button className="btn" onClick={addFixture}>+ Agregar</button>
              <button className="btn" onClick={() => { setFixtures(exampleHeadsTemplate()); say("Plantilla de ejemplo cargada: 8 cabezas, 5-8 arriba y 1-4 en piso."); }}>Cargar plantilla 8 cabezas</button>
              <button className="btn" onClick={() => { setFixtures([]); setSelected([]); say("Patch vacio."); }}>Limpiar patch</button>
            </div>
          </section>

          <div className="masterbar">
            <div className="selExec">
              <div className="t">SELECTED EXECUTOR · Master Section</div>
              <div className="n">Exec {selectedExec} · Sequ {selectedExec}</div>
              <div className="c">Cue {activeCue ?? "—"} : {activeCue ? `Cue ${activeCue}` : "sin cue activo"} · Fade {fade}s</div>
            </div>
            <div className="gobtns">
              <button className="gobig back" onClick={() => goNext(-1)} title="Go− : retrocede un cue">◀◀ Go−</button>
              <button className="gobig pause" onClick={() => say("Pausa: fade/delay en pausa.")} title="Pause: pausa el fade/delay activo">❚❚ Pause</button>
              <button className="gobig go" onClick={() => goNext(1)} title="Go+ : avanza un cue con sus tiempos">Go+ ▶</button>
            </div>
            <div className="timebox">Program Time <b>{programTime.toFixed(1)} s</b><br /><input type="range" min={0} max={10} step={0.5} value={programTime} onChange={(e) => setProgramTime(Number(e.target.value))} aria-label="Program Time" /></div>
            <div className="timebox">Exec Time <b>{execTime.toFixed(1)} s</b><br /><input type="range" min={0} max={10} step={0.5} value={execTime} onChange={(e) => setExecTime(Number(e.target.value))} aria-label="Exec Time" /></div>
            <div className="timebox" style={{ marginLeft: "auto", textAlign: "right" }}>Fader A/B 100 mm<br /><b>Master · Rate</b><br /><span style={{ fontSize: 10.5 }}>del ejecutor seleccionado</span></div>
          </div>

          <div className="execbar">
            {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15].map((n) => (
              <div key={n} className={selectedExec === n ? "exec sel on" : "exec"}>
                <div className="etop">{n} · Sequ {n}</div>
                <div className="efader"><input type="range" min={0} max={100} value={execLevel[n] ?? 100} onChange={(e) => setExecLevel((p) => ({ ...p, [n]: Number(e.target.value) }))} aria-label={`Fader ejecutor ${n}`} /></div>
                <button className="ego" onClick={() => executor(n)}>Go</button>
                <button className="eoff" onClick={() => keyInfo(`Off Exec ${n}`, "Off: apaga el ejecutor o quita valores del programador.")}>Off</button>
                <div className="epage">Pág. {execPage}</div>
              </div>
            ))}
          </div>

          <div className="cmdline">
            <span className="prompt">[Fixture]&gt;</span>
            <input value={cmd} onChange={(e) => setCmd(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") runCommand(cmd); }} placeholder="Fixture 1 At 100  |  Store Cue 2 Time 15  |  Goto 3  |  Assign Sequ 3 Exec 5" aria-label="Command Line: línea de comandos" />
            <button className="please" onClick={() => runCommand(cmd)}>PLEASE</button>
          </div>
          <div className="feedback">
            <div>{feedback}</div>
            <div>{log}</div>
            <div className="dim">{dbStatus} · Motor Rust 40 Hz · 3 universos (1536 ch) · pensado para Celeron / 8 GB / graficos integrados · menos de 200 MB instalado.</div>
          </div>
        </div>)}

        {SCREEN !== 2 && !screen1Open && (<div className="cmd-col">
          <div className="cmdcol-group">
          <div className="ckeyrow">
            <button className="ckey" onClick={() => keyInfo("CMD", "Pantalla de comandos: abre la ventana de comandos de MA2.")}>CMD<small>Scr</small></button>
            <button className="ckey" onClick={() => keyInfo("Masters", "Maestros: los faders maestros de la consola, como el Grand Master.")}>Masters</button>
            <button className="ckey" onClick={() => keyInfo("Shortcut", "Atajo: acceso rapido a las funciones mas usadas.")}>Shortcut<small>Ins</small></button>
          </div>
          <div className="ckeyrow">
            <button className="ckey" onClick={() => keyInfo("Tools", "Herramientas: utilidades de la consola.")}>Tools</button>
            <button className="ckey" onClick={() => say("Setup: Patch & Fixture Schedule, MA Network, User Settings.")}>Setup</button>
            <button className="ckey" title="Manten presionado 5 s: copia nueva de la base de datos" onMouseDown={startBackupHold} onMouseUp={cancelBackupHold} onMouseLeave={cancelBackupHold} onTouchStart={startBackupHold} onTouchEnd={cancelBackupHold}>{backupHold !== null ? `Backup ${backupHold}s...` : "Backup"}</button>
          </div>
          <div className="ckeyrow">
            <button className="ckey" onClick={() => cmdKey("Assign")}>Assign</button>
            <button className="ckey" onClick={() => cmdKey("Align")}>Align</button>
            <button className="ckey" onClick={() => keyInfo("Help", "Ayuda: muestra la ayuda del manual de MA2 para la funcion actual.")}>Help</button>
          </div>
          <div className="ckeyrow">
            <button className={blind ? "ckey warn on" : "ckey warn"} onClick={() => { setBlind(!blind); say(blind ? "Blind apagado: la salida DMX vuelve." : "Blind: valores sin salida DMX."); }}>Blind</button>
            <button className={freeze ? "ckey warn on" : "ckey warn"} onClick={() => { setFreeze(!freeze); say(freeze ? "Freeze apagado." : "Freeze: salida congelada."); }}>Freeze</button>
            <button className="ckey" onClick={() => keyInfo("Prvw", "Preview: previsualiza el cue sin sacarlo a las luces.")}>Prvw</button>
          </div>
          <div className="ckeyrow">
            <button className="ckey" onClick={() => keyInfo("Fix", "Fijar: fija una luminaria en su estado actual para que los siguientes cues no la cambien.")}>Fix</button>
            <button className="ckey" onClick={() => keyInfo("Select", "Seleccionar: selecciona el objeto que le indiques en la linea de comandos.")}>Select</button>
            <button className="ckey" onClick={() => say("Off: apaga el ejecutor o quita valores del programador.")}>Off</button>
          </div>
          <div className="ckeyrow">
            <button className="ckey" onClick={() => keyInfo("Temp", "Temporal: activa un ejecutor solo mientras lo mantienes presionado.")}>Temp</button>
            <button className="ckey" onClick={() => keyInfo("Top", "Inicio: va al primer cue de la secuencia.")}>Top</button>
            <button className="ckey" onClick={() => keyInfo("On", "Encender: enciende o activa un ejecutor.")}>On</button>
          </div>
          <div className="ckeyrow">
            <button className="ckey" onClick={() => keyInfo("<<<", "Atras: retrocede una pagina o un paso en la lista.")}>{"<<<"}</button>
            <button className="ckey" onClick={() => keyInfo("Learn", "Aprender: aprende el tempo pulsando al ritmo de la musica.")}>Learn</button>
            <button className="ckey" onClick={() => keyInfo(">>>", "Adelante: avanza una pagina o un paso en la lista.")}>{">>>"}</button>
          </div>
          <div className="ckeyrow">
            <button className="ckey" onClick={() => goNext(-1)}>Go −</button>
            <button className="ckey" onClick={() => say("Pausa: fade/delay en pausa.")}>Pause</button>
            <button className="ckey" onClick={() => goNext(1)}>Go +</button>
          </div>
          </div>
          <div className="cmdcol-group">
          <p className="secttl">Objetos y vistas</p>
          <div className="ckeyrow">
            <button className="ckey" onClick={() => { setView("Stage View"); say("Vista: Stage View."); }}>View</button>
            <button className="ckey" onClick={() => setView("Effects")}>Effect</button>
            <button className="ckey" onClick={() => cmdKey("Goto")}>Goto</button>
          </div>
          <div className="ckeyrow">
            <button className="ckey" onClick={() => keyInfo("Page", "Pagina: cambia la pagina de ejecutores.")}>Page</button>
            <button className="ckey" onClick={() => setView("Groups")}>Macro</button>
            <button className="ckey" onClick={() => setView("Presets")}>Preset</button>
          </div>
          <div className="ckeyrow">
            <button className="ckey" onClick={() => setView("Sequence")}>Sequ</button>
            <button className="ckey" onClick={() => cmdKey("Cue")}>Cue</button>
            <button className="ckey" onClick={() => cmdKey("Exec")}>Exec</button>
          </div>
          <div className="ckeyrow">
            <button className="ckey" onClick={() => cmdKey("Channel")}>Channel</button>
            <button className="ckey" onClick={() => cmdKey("Fixture")}>Fixture</button>
            <button className="ckey" onClick={() => setView("Groups")}>Group</button>
          </div>
          <p className="secttl">Edición</p>
          <div className="ckeyrow">
            <button className="ckey" onClick={() => cmdKey("Delete")}>Delete</button>
            <button className="ckey" onClick={() => cmdKey("Copy")}>Copy</button>
            <button className="ckey" onClick={() => cmdKey("Move")}>Move</button>
          </div>
          <div className="ckeyrow">
            <button className="ckey" onClick={() => cmdKey("Time")}>Time</button>
            <button className="ckey" onClick={() => keyInfo("Esc", "Escape: cancela la entrada actual sin ejecutar.")}>Esc</button>
            <button className="ckey" onClick={() => cmdKey("Edit")}>Edit</button>
          </div>
          <div className="ckeyrow">
            <button className="ckey" onClick={() => keyInfo("Oops", "Deshacer: deshace el ultimo paso.")}>Oops</button>
            <button className="ckey" onClick={() => say("Cue actualizado (Update).")}>Update</button>
            <button className="ckey" onClick={() => clearProgrammer()}>Clear</button>
          </div>
          <button className="ckey" onClick={() => storeCue()} style={{ background: "#57531f", borderColor: "var(--gold)", color: "var(--yellow)", fontWeight: 700 }}>Store</button>

          </div>
          <div className="cmdcol-group">
          <p className="secttl">Teclado numérico</p>
          <div className="keypad">
            {["7", "8", "9", "+", "4", "5", "6", "Thru", "1", "2", "3", "-", "0", ".", "IF", "AT"].map((k) => (<button key={k} className="ckey" onClick={() => cmdKey(k === "Thru" ? " Thru " : k === "IF" ? " If " : k === "AT" ? " At " : k)}>{k}</button>))}
            <button className="ckey ma" onClick={() => cmdKey("MA")}>MA</button>
            <button className="ckey please" onClick={() => runCommand(cmd)}>PLEASE</button>
            <button className="ckey" onClick={() => cmdKey("Full")}>Full</button>
            <button className="ckey" onClick={() => keyInfo("Highlight", "Resaltar: pone la luminaria seleccionada a full para encontrarla y enfocarla.")}>Highlight</button>
            <button className="ckey" onClick={() => keyInfo("Solo", "Solo: deja solo la seleccion prendida y apaga el resto.")}>Solo</button>
            <button className="ckey" onClick={() => keyInfo("Prev", "Anterior: vuelve a la seleccion o al cue anterior.")}>Prev</button>
            <button className="ckey" onClick={() => keyInfo("Set", "Fijar valor: aplica el valor escrito a la seleccion.")}>Set</button>
            <button className="ckey" onClick={() => keyInfo("Next", "Siguiente: selecciona la siguiente luminaria.")}>Next</button>
          </div>
          <div className="ckeyrow">
            <button className="ckey" onClick={() => keyInfo("Up", "Arriba: sube en la lista o en la pagina.")}>Up</button>
            <button className="ckey" onClick={() => keyInfo("Down", "Abajo: baja en la lista o en la pagina.")}>Down</button>
            <button className="ckey" onClick={() => keyInfo("List", "Lista: muestra la lista de objetos (X-Keys).")}>List<small>X-Keys</small></button>
          </div>

          </div>
          <div className="cmdcol-group">
          <p className="secttl">Grand Master</p>
          <div className="gmrow">
            <div className="gm">
              <div className="gv">{grandMaster}%</div>
              <input type="range" min={0} max={100} value={grandMaster} onChange={(e) => setGrandMaster(Number(e.target.value))} aria-label="Grand Master" />
              <div className="gl">Grand Master</div>
            </div>
            <button className="bo" onClick={blackout} title="Blackout: lleva todos los dimmers a cero">B.O.</button>
          </div>
          <div className="track">
            <div className="trackball" aria-hidden="true"></div>
            <span><b style={{ color: "var(--txt)" }}>Trackball / bola amarilla.</b> En consola mueve la cámara del Stage View y Pan/Tilt; en onPC la sustituyen el ratón y los encoders virtuales.</span>
          </div>
          <div className="ckeyrow">
            <button className="ckey" onClick={() => keyInfo("Extern 1", "Extern 1: pantalla externa (Ctrl+Alt+F5).")}>Extern 1<small>Ctrl+Alt+F5</small></button>
            <button className="ckey" onClick={() => keyInfo("Extern 2", "Extern 2: pantalla externa (Ctrl+Alt+F6).")}>Extern 2<small>Ctrl+Alt+F6</small></button>
            <button className="ckey" onClick={() => keyInfo("Command", "Command: abre la pantalla de comandos (Screen 1).")}>Command</button>
          </div>
          </div>
          {SCREEN === 1 && (<div className="s1-foot">
            <div className="selExec"><div className="t">SELECTED EXECUTOR · Master Section</div><div className="n">Exec {selectedExec} · Sequ {selectedExec}</div><div className="c">Cue {activeCue ?? "—"} · Tiempo prog. {programTime}s · Tiempo ejec. {execTime}s</div></div>
            <div className="s1-cmd"><span className="prompt">[Fixture]&gt;</span><input value={cmd} readOnly placeholder="Fixture 1 At 100" aria-label="Comando actual" /><button className="please" onClick={() => runCommand(cmd)}>PLEASE</button></div>
            <div className="s1-log"><div>{feedback}</div><div className="dim">{log}</div><div className="dim">{dbStatus}</div></div>
            <div className="s1-out"><span className="out-label">Salida:</span><button className={outputMode === "artnet" || outputMode === "both" ? "out-btn out-ok" : "out-btn"} title={artnet} onClick={() => setOutput("artnet")}>Art-Net</button><button className={udmxConnected ? "out-btn out-ok" : "out-btn out-bad"} title={outputMode === "artnet" ? "uDMX apagado." : udmxStatus} onClick={() => setOutput("udmx")}>uDMX USB</button><button className={outputMode === "both" ? "out-btn out-ok" : "out-btn"} title="Art-Net + uDMX USB a la vez" onClick={() => setOutput("both")}>Ambas</button></div>
          </div>)}
        </div>)}
      </div>
    </main>
  );
}
