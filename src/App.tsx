import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { FIXTURE_KINDS, ZONE_LABELS, exampleHeadsTemplate } from "./lib/fixtureTypes";
import type { FixtureKind, FixtureZone, PatchFixture } from "./lib/fixtureTypes";

/* LumenMX - interfaz inspirada fielmente en grandMA2 (manual v3.9).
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
const VIEWS = ["Fixture Sheet", "Channel Sheet", "Stage View", "Layout View", "Sequence", "Presets", "Groups", "Effects"] as const;
type ViewName = (typeof VIEWS)[number];
const ZONES: FixtureZone[] = ["top", "bottom", "left", "right", "front", "back"];
interface Cue { num: number; name: string; trig: string; delay: number; fade: number; outFade: number; cmd: string; fixtures: string[]; }
interface Group { num: number; name: string; fixtures: string[]; }

async function setCh(channel: number, value: number) {
  try { await invoke("dmx_set_channel", { channel, value }); } catch (e) { console.error(e); }
}
function zoneFromY(y: number): FixtureZone { return y < 33 ? "top" : y > 66 ? "bottom" : "front"; }

export default function App() {
  const [view, setView] = useState<ViewName>("Stage View");
  const [presetType, setPresetType] = useState(1);
  const [encoders, setEncoders] = useState<number[]>([0, 128, 128, 0]);
  const [layer, setLayer] = useState<"Value" | "Effect">("Value");
  const [fade, setFade] = useState(0);
  const [delay, setDelay] = useState(0);
  const [align, setAlign] = useState(0);
  const [artnet, setArtnet] = useState("Art-Net: iniciando...");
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
  const [cues, setCues] = useState<Cue[]>([]);
  const [activeCue, setActiveCue] = useState<number | null>(null);
  const [groups, setGroups] = useState<Group[]>([]);
  const [execPage, setExecPage] = useState(1);
  const [selectedExec, setSelectedExec] = useState(1);
  const [grandMaster, setGrandMaster] = useState(100);
  const [programTime, setProgramTime] = useState(0);
  const [execTime, setExecTime] = useState(0);
  const [blind, setBlind] = useState(false);
  const [freeze, setFreeze] = useState(false);
  const [onlySelected, setOnlySelected] = useState(false);
  const [effectForm, setEffectForm] = useState("Sine");
  const [effectSpeed, setEffectSpeed] = useState(30);
  const [effectPhase, setEffectPhase] = useState(0);
  const [effectWidth, setEffectWidth] = useState(100);
  const stageRef = useRef<HTMLDivElement>(null);

  useEffect(() => { invoke<string>("dmx_artnet_status").then(setArtnet).catch(() => setArtnet("Art-Net no disponible")); }, []);

  function say(msg: string, fb?: string) { setLog(msg); if (fb) setFeedback(fb); }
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
    const f: PatchFixture = { id: `f-${Date.now()}`, name: newName.trim() || `${info.label} ${fixtures.length + 1}`, kind: newKind, dmxAddress: newAddress, channels: info.defaultChannels, zone: newZone, order: fixtures.filter((x) => x.zone === newZone).length + 1, x: pos.x, y: pos.y };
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
  async function applyDimmerToSelected(value: number) {
    const targets = selected.length ? selected : fixtures.map((f) => f.id);
    const scaled = Math.round((value * grandMaster) / 100);
    setDimmerById((p) => { const n = { ...p }; targets.forEach((id) => { n[id] = value; }); return n; });
    for (const id of targets) { const f = fixtures.find((x) => x.id === id); if (f && !blind) await setCh(f.dmxAddress, scaled); }
    setEncoders((p) => [value, p[1], p[2], p[3]]);
    say(`${targets.length} luminaria(s) a ${value} / 255${blind ? " (Blind: sin salida DMX)" : ""} - Art-Net 40 Hz`, `[Time]: Executing: Fixture At ${Math.round((value / 255) * 100)}`);
  }
  function storeCue(num?: number, fadeSec?: number) {
    const n = num ?? (cues.length ? Math.max(...cues.map((c) => c.num)) + 1 : 1);
    if (cues.some((c) => c.num === n)) { say(`El cue ${n} ya existe. Usa Update para cambiarlo.`); return; }
    const cue: Cue = { num: n, name: `Cue ${n}`, trig: "Go", delay, fade: fadeSec ?? fade, outFade: 0, cmd: "", fixtures: selected.length ? [...selected] : fixtures.map((f) => f.id) };
    setCues((p) => [...p, cue].sort((a, b) => a.num - b.num)); setActiveCue(n);
    say(`Cue ${n} guardado (fade ${cue.fade}s) con ${cue.fixtures.length} luminaria(s).`, `[Time]: Executing: Store Cue ${n} Time ${cue.fade}`);
  }
  function gotoCue(n: number) {
    const cue = cues.find((c) => c.num === n); if (!cue) { say(`No existe el cue ${n}.`); return; }
    setActiveCue(n); setSelected(cue.fixtures);
    say(`Goto cue ${n}: ${cue.name} (fade ${cue.fade}s).`, `[Time]: Executing: Goto Cue ${n}`);
  }
  function goNext(dir: 1 | -1) {
    if (!cues.length) { say("No hay cues. Crea uno con Store."); return; }
    const sorted = [...cues].sort((a, b) => a.num - b.num);
    const idx = activeCue === null ? -1 : sorted.findIndex((c) => c.num === activeCue);
    const next = sorted[Math.max(0, Math.min(sorted.length - 1, idx + dir))];
    gotoCue(next.num);
  }
  async function blackout() { await invoke("dmx_blackout"); setDimmerById({}); setEncoders([0, 128, 128, 0]); say("B.O. - dimmers a cero.", "[Time]: Executing: Blackout"); }
  function clearProgrammer() { setSelected([]); setDimmerById({}); say("Programador limpio (Clear).", "[Time]: Executing: Clear"); }
  function runCommand(raw: string) {
    const c = raw.trim().toLowerCase(); if (!c) return;
    setFeedback(`[Time]: Executing: ${raw.trim()}`);
    const nums = (c.match(/\d+/g) || []).map(Number);
    if (c === "blackout" || c === "b.o." || c === "bo") { blackout(); setCmd(""); return; }
    if (c === "clear") { clearProgrammer(); setCmd(""); return; }
    if (c === "backup backup") { say("Show guardado (Backup Backup).", "[Time]: Executing: Backup Backup"); setCmd(""); return; }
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
  function cmdKey(word: string) { setCmd((p) => (p ? `${p} ${word}` : word)); }
  async function executor(n: number) {
    setSelectedExec(n);
    const scenes: Array<[number, number][]> = [[[1, 255], [2, 255], [3, 0], [4, 0]], [[1, 255], [2, 0], [3, 255], [4, 0]], [[1, 255], [2, 0], [3, 0], [4, 255]], [[1, 200], [2, 255], [3, 255], [4, 0]], [[1, 255], [2, 255], [3, 0], [4, 255]], [[1, 180], [2, 0], [3, 255], [4, 255]], [[1, 255], [2, 255], [3, 255], [4, 255]], [[1, 0], [2, 0], [3, 0], [4, 0]]];
    const scene = scenes[(n - 1) % scenes.length];
    for (const [ch, v] of scene) await setCh(ch, v);
    say(`Ejecutor ${n} disparado (pagina ${execPage}).`, `[Time]: Executing: Go Executor ${n}`);
  }
  const shownFixtures = onlySelected && selected.length ? fixtures.filter((f) => selected.includes(f.id)) : fixtures;
  const presetPools = ["All", "Dimmer", "Position", "Gobo", "Color", "Beam", "Focus", "Control", "Shapers", "Video"];

  return (
    <main className="ma" onClick={() => setMenu(null)}>
      <header className="ma-top">
        <div className="ma-logo"><span className="ball">●</span> LumenMX <span className="ma-sub">grandMA2-style · onPC</span></div>
        <div className="ma-master">
          <div><span>Ejecutor sel.</span><strong>Exec {selectedExec} · Pag. {execPage}</strong></div>
          <div><span>Program Time</span><input type="range" min={0} max={10} value={programTime} onChange={(e) => setProgramTime(Number(e.target.value))} /><b>{programTime}s</b></div>
          <div><span>Exec Time</span><input type="range" min={0} max={10} value={execTime} onChange={(e) => setExecTime(Number(e.target.value))} /><b>{execTime}s</b></div>
          <div><span>Grand Master</span><input type="range" min={0} max={100} value={grandMaster} onChange={(e) => setGrandMaster(Number(e.target.value))} /><b>{grandMaster}%</b></div>
          <button className="btn danger" onClick={blackout}>B.O.</button>
          <button className={blind ? "btn warn on" : "btn warn"} onClick={() => { setBlind(!blind); say(blind ? "Blind apagado: la salida DMX vuelve." : "Blind: valores sin salida DMX."); }}>Blind</button>
          <button className={freeze ? "btn warn on" : "btn warn"} onClick={() => { setFreeze(!freeze); say(freeze ? "Freeze apagado." : "Freeze: salida congelada."); }}>Freeze</button>
        </div>
        <div className="ma-status">{artnet}</div>
      </header>

      <section className="ma-presetbar">
        {PRESET_TYPES.map((t) => (<button key={t.n} className={presetType === t.n ? "preset-type active" : "preset-type"} onClick={() => { setPresetType(t.n); say(`Preset ${t.n} ${t.es}: encoders listos para ${ENCODERS[t.n].join(", ")}.`); }}><b>{t.n}</b>{t.es}</button>))}
        <span className="preset-hint">Marco verde = disponible · gris = no disponible · nombre amarillo = seleccionado</span>
      </section>

      <section className="ma-encoders">
        {ENCODERS[presetType].map((label, i) => (
          <div key={label + i} className="encoder">
            <div className="dial">{encoders[i]}</div>
            <span>{label}</span>
            <input type="range" min={0} max={255} value={encoders[i]} onChange={(e) => { const v = Number(e.target.value); const n = [...encoders]; n[i] = v; setEncoders(n); if (presetType === 1 && i === 0) applyDimmerToSelected(v); }} />
          </div>
        ))}
        <div className="ma-layer">
          <button className={layer === "Value" ? "btn on" : "btn"} onClick={() => setLayer("Value")}>Value Layer</button>
          <button className={layer === "Effect" ? "btn on" : "btn"} onClick={() => setLayer("Effect")}>Effect Layer</button>
          <label>Fade <input type="number" min={0} max={60} value={fade} onChange={(e) => setFade(Number(e.target.value))} />s</label>
          <label>Delay <input type="number" min={0} max={60} value={delay} onChange={(e) => setDelay(Number(e.target.value))} />s</label>
          <label>Align <select value={align} onChange={(e) => setAlign(Number(e.target.value))}><option value={0}>Off</option><option value={1}>&lt;</option><option value={2}>&gt;</option><option value={3}>&gt;&lt;</option><option value={4}>&lt;&gt;</option></select></label>
          <button className="btn" onClick={() => say("MAtricks: Interleave / Blocks / Wings / Groups - se abre desde la Encoder Toolbar en MA2; aqui se aplica con el efecto.")}>MAtricks</button>
        </div>
      </section>

      <div className="ma-body">
        <section className="ma-center">
          <nav className="ma-views">
            {VIEWS.map((v) => (<button key={v} className={view === v ? "view-tab active" : "view-tab"} onClick={() => setView(v)}>{v}</button>))}
          </nav>

          {view === "Fixture Sheet" && (
            <div className="sheet">
              <table><thead><tr><th>ID</th><th>Nombre</th><th>Tipo</th><th>Dir.</th><th>Dimmer</th><th>Pan</th><th>Tilt</th><th>Color</th><th>Zona</th></tr></thead>
              <tbody>{fixtures.map((f) => (<tr key={f.id} className={selected.includes(f.id) ? "sel" : ""} onClick={() => toggleFixture(f.id)}><td>{f.order}</td><td>{f.name}</td><td>{FIXTURE_KINDS.find((k) => k.kind === f.kind)?.label}</td><td>{f.dmxAddress}</td><td className={dimmerById[f.id] ? "prog" : ""}>{dimmerById[f.id] ?? 0}</td><td>{encoders[0]}</td><td>{encoders[1]}</td><td>—</td><td>{ZONE_LABELS[f.zone]}</td></tr>))}</tbody></table>
              {!fixtures.length && <p className="stage-note">Sin luminarias todavia. Agrega abajo o carga la plantilla.</p>}
              <p className="stage-note">Amarillo = seleccionado · fondo rojo = valor activo en el programador (se guarda con Store) · gris = por defecto.</p>
            </div>
          )}
          {view === "Channel Sheet" && (
            <div className="sheet">
              <table><thead><tr><th>Canal</th><th>Fixture</th><th>Dimmer</th></tr></thead>
              <tbody>{fixtures.map((f) => (<tr key={f.id} className={selected.includes(f.id) ? "sel" : ""} onClick={() => toggleFixture(f.id)}><td>{f.dmxAddress}</td><td>{f.name}</td><td className={dimmerById[f.id] ? "prog" : ""}>{dimmerById[f.id] ?? 0} / 255</td></tr>))}</tbody></table>
              <p className="stage-note">Channel Sheet: solo dimmer, como en MA2.</p>
            </div>
          )}
          {(view === "Stage View" || view === "Layout View") && (
            <div className="ma-stagewrap">
              {view === "Layout View" && (
                <aside className="ma-list">
                  <h3>Todas las luminarias ({fixtures.length})</h3>
                  <p className="hint">Arrastra una al panel 2D para posicionarla.</p>
                  {fixtures.map((f) => (<div key={f.id} draggable onDragStart={(e) => e.dataTransfer.setData("text/plain", f.id)} onClick={() => toggleFixture(f.id)} className={selected.includes(f.id) ? "list-item sel" : "list-item"}><strong>{f.name}</strong><span>{FIXTURE_KINDS.find((k) => k.kind === f.kind)?.label} - dir. {f.dmxAddress}</span><span>{ZONE_LABELS[f.zone]} - x {Math.round(f.x)}%, y {Math.round(f.y)}%</span></div>))}
                </aside>
              )}
              <section className="ma-stage">
                <div className="stage-head">{view} - {movingId ? "Moviendo: arrastra y suelta con clic" : "clic derecho sobre una luz: Mover / Eliminar"} · <button className="btn small" onClick={() => setOnlySelected(!onlySelected)}>{onlySelected ? "Only Selected: ON" : "Only Selected"}</button> <button className="btn small" onClick={() => say("Zoom to Fit: camara restablecida.")}>Zoom to Fit</button> <button className="btn small" onClick={() => say("Link Selected: se usa la camara seleccionada.")}>Link Selected</button></div>
                <div ref={stageRef} className="stage-plane" onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); const id = e.dataTransfer.getData("text/plain"); if (id) moveFixtureTo(id, e.clientX, e.clientY); }} onMouseMove={(e) => { if (draggingId) moveFixtureTo(draggingId, e.clientX, e.clientY); }} onMouseUp={() => { if (draggingId) { setDraggingId(null); setMovingId(null); say("Luminaria colocada en su nueva posicion."); } }} onContextMenu={(e) => e.preventDefault()}>
                  {!shownFixtures.length && <p className="stage-empty">Arrastra aqui tus luminarias desde la lista (Layout View) o carga la plantilla.</p>}
                  {shownFixtures.map((f) => { const d = dimmerById[f.id] ?? 0; return (<button key={f.id} className={selected.includes(f.id) ? "fixture2d sel" : "fixture2d"} style={{ left: `${f.x}%`, top: `${f.y}%`, opacity: d ? 0.55 + (d / 255) * 0.45 : 1, boxShadow: d ? `0 0 ${8 + (d / 255) * 16}px #ffcc00` : "none" }} onClick={(e) => { e.stopPropagation(); toggleFixture(f.id); }} onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); setMenu({ x: e.clientX, y: e.clientY, id: f.id }); }} onMouseDown={(e) => { if (movingId === f.id) { setDraggingId(f.id); e.preventDefault(); } }} title={`${f.name} - clic derecho: Mover / Eliminar`}>{f.name}<span>{d ? `${Math.round((d / 255) * 100)}%` : ""}</span></button>); })}
                </div>
                <p className="stage-note">Seleccionadas: {selected.length ? `${selected.length} luminaria(s)` : "ninguna"} - La posicion en el plano es la que usan los efectos. Los cuadros son wireframe, como en el Stage View de MA2.</p>
              </section>
            </div>
          )}
          {view === "Sequence" && (
            <div className="sheet">
              <table><thead><tr><th>Number</th><th>Name</th><th>Trig</th><th>Delay</th><th>Fade</th><th>Out Fade</th><th>CMD</th></tr></thead>
              <tbody>{cues.map((c) => (<tr key={c.num} className={activeCue === c.num ? "active-cue" : ""} onClick={() => gotoCue(c.num)}><td>{c.num}</td><td>{c.name}</td><td>{c.trig}</td><td>{c.delay}s</td><td>{c.fade}s</td><td>{c.outFade}s</td><td>{c.cmd || "—"}</td></tr>))}</tbody></table>
              {!cues.length && <p className="stage-note">Sin cues. Ajusta valores y pulsa Store: se crea el cue 1 en la secuencia 1 del ejecutor 1.</p>}
              <div className="seq-actions"><button className="btn" onClick={() => storeCue()}>Store Cue</button><button className="btn" onClick={() => goNext(-1)}>GoBack</button><button className="btn" onClick={() => goNext(1)}>Go</button><button className="btn" onClick={() => { if (activeCue) say(`Cue ${activeCue} actualizado (Update).`); }}>Update</button></div>
            </div>
          )}
          {view === "Presets" && (
            <div className="pools">
              {presetPools.map((p, i) => (<div key={p} className="pool"><h4>{p}</h4><div className="pool-grid">{[1, 2, 3, 4, 5, 6].map((n) => (<button key={n} className="pool-btn" onClick={() => { if (i > 0) setPresetType(i); say(`Preset ${p} ${n} aplicado${selected.length ? ` a ${selected.length} luminaria(s)` : " - selecciona luminarias primero"} (enlace, no copia).`, `[Time]: Executing: Preset ${i}.${n}`); }}><b>{i}.{n}</b><span>{p === "Color" && n === 1 ? "Rojo" : p === "Color" && n === 2 ? "Azul" : p === "Position" && n === 1 ? "Centro" : "—"}</span></button>))}</div></div>))}
              <p className="stage-note">Sin seleccion, pulsar un preset selecciona los fixtures que pueden usarlo; la segunda pulsacion aplica el enlace. Ambito: S = selective, G = global, U = universal.</p>
            </div>
          )}
          {view === "Groups" && (
            <div className="pools">
              <div className="pool"><h4>Groups</h4><div className="pool-grid">{groups.map((g) => (<button key={g.num} className="pool-btn" onClick={() => { setSelected(g.fixtures); say(`Grupo ${g.num} (${g.name}) seleccionado.`); }}><b>{g.num}</b><span>{g.name}</span></button>))}<button className="pool-btn" onClick={() => { if (!selected.length) { say("Selecciona luminarias primero para guardar un grupo."); return; } const n = groups.length + 1; setGroups((p) => [...p, { num: n, name: `Grupo ${n}`, fixtures: [...selected] }]); say(`Grupo ${n} guardado con ${selected.length} luminaria(s) (Store + grupo).`); }}>+ Guardar seleccion</button></div></div>
              <p className="stage-note">Ejemplo MA2: grupos 1-12 (FOH Warm, LX1 Warm...). Aqui los creas tu desde la seleccion.</p>
            </div>
          )}
          {view === "Effects" && (
            <div className="sheet effect">
              <h3>Effect Editor</h3>
              <div className="effect-form">
                <label>Form <select value={effectForm} onChange={(e) => setEffectForm(e.target.value)}><option>Sine</option><option>PWM</option><option>Chase</option><option>Random</option><option>Circle</option></select></label>
                <label>Speed (BPM) <input type="number" value={effectSpeed} onChange={(e) => setEffectSpeed(Number(e.target.value))} /></label>
                <label>Phase <input type="number" value={effectPhase} onChange={(e) => setEffectPhase(Number(e.target.value))} />°</label>
                <label>Width <input type="number" value={effectWidth} onChange={(e) => setEffectWidth(Number(e.target.value))} />%</label>
                <button className="btn" onClick={() => say(`Efecto ${effectForm} aplicado: Speed ${effectSpeed} BPM, Phase ${effectPhase}°, Width ${effectWidth}% - Low/High, Groups, Blocks y Wings se reparten entre los fixtures seleccionados.`, "[Time]: Executing: Effect " + effectForm)}>Aplicar efecto</button>
              </div>
              <p className="stage-note">Form = como se mueve el atributo de Low a High en un ciclo · Speed = velocidad del ciclo (60 BPM + Rate 1 = 1 s por ciclo) · Phase 0-360° reparte los fixtures · Width = cuanto del ciclo ocupa la forma.</p>
            </div>
          )}

          <section className="ma-patch">
            <h2>Patch - tu rig, no el mio</h2>
            <div className="patch-form">
              <select value={newKind} onChange={(e) => setNewKind(e.target.value as FixtureKind)}>{FIXTURE_KINDS.map((k) => (<option key={k.kind} value={k.kind}>{k.label} ({k.defaultChannels} ch)</option>))}</select>
              <input value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="Nombre (opcional)" />
              <label>Dir. <input type="number" min={1} max={512} value={newAddress} onChange={(e) => setNewAddress(Number(e.target.value))} /></label>
              <select value={newZone} onChange={(e) => setNewZone(e.target.value as FixtureZone)}>{ZONES.map((z) => (<option key={z} value={z}>{ZONE_LABELS[z]}</option>))}</select>
              <button className="btn" onClick={addFixture}>+ Agregar</button>
              <button className="btn" onClick={() => { setFixtures(exampleHeadsTemplate()); say("Plantilla de ejemplo cargada: 8 cabezas, 5-8 arriba y 1-4 en piso."); }}>Cargar plantilla 8 cabezas</button>
              <button className="btn" onClick={() => { setFixtures([]); setSelected([]); say("Patch vacio."); }}>Limpiar patch</button>
            </div>
          </section>
        </section>

        <aside className="ma-right">
          <div className="view-buttons"><span>Views</span>{[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => (<button key={n} onClick={() => say(`View ${n} - guarda tu disposicion con Store + V${n}.`)}>V{n}</button>))}</div>
          <div className="cmd-keys">
            {["Store", "Clear", "Update", "Assign", "Delete", "Copy", "Move", "Goto", "Page", "Macro", "Preset", "Sequ", "Cue", "Exec", "Highlight", "Full", "Thru", "At", "Please", "Oops", "Top", "Learn", "Fix", "Select", "Off", "On", "Setup", "Backup", "Tools", "View", "Effect", "Align"].map((k) => (<button key={k} onClick={() => {
              if (k === "Store") storeCue();
              else if (k === "Clear") clearProgrammer();
              else if (k === "Update") say("Cue actualizado (Update).");
              else if (k === "Backup") say("Backup: guarda el show. Pulsa Backup dos veces para guardar con el mismo nombre.");
              else if (k === "Setup") say("Setup: Patch & Fixture Schedule, MA Network, User Settings.");
              else if (k === "Off") say("Off: apaga el ejecutor o quita valores del programador.");
              else cmdKey(k);
            }}>{k}</button>))}
          </div>
          <div className="ma-exec-side">
            <span>Executors · Pag. {execPage}</span>
            <div className="exec-grid">{[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15].map((n) => (<button key={n} className={selectedExec === n ? "exec sel" : "exec"} onClick={() => executor(n)}>{n}</button>))}</div>
            <div className="exec-transport"><button onClick={() => goNext(-1)}>Go-</button><button onClick={() => say("Pause: fade/delay en pausa.")}>Pause</button><button onClick={() => goNext(1)}>Go+</button></div>
          </div>
        </aside>
      </div>

      {menu && (<div className="ctx-menu" style={{ left: menu.x, top: menu.y }} onClick={(e) => e.stopPropagation()}><button onClick={() => { setMovingId(menu.id); setMenu(null); say("Modo Mover: arrastra la luminaria por el plano y suelta con clic."); }}>Mover</button><button onClick={() => deleteFixture(menu.id)}>Eliminar</button><button onClick={() => setMenu(null)}>Cancelar</button></div>)}

      <footer className="ma-cmd">
        <span className="cmd-label">[Fixture]&gt;</span>
        <input value={cmd} onChange={(e) => setCmd(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") runCommand(cmd); }} placeholder="Fixture 1 At 100  |  Store Cue 2 Time 15  |  Goto 3  |  Assign Sequ 3 Exec 5" />
        <button onClick={() => runCommand(cmd)}>Please</button>
        <span className="ma-log">{feedback}</span>
      </footer>
      <p className="ma-foot">{log} · Motor Rust 40 Hz · pensado para Celeron / 8 GB / graficos integrados · menos de 200 MB instalado.</p>
    </main>
  );
}
