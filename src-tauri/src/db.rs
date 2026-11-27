// Persistencia en SQLite (un solo archivo lumenmx.db en la carpeta de
// datos de la app, sin servidor ni nada que abrir). Guarda, como JSON:
//   profiles -> perfiles de la libreria (FixtureProfile)
//   fixtures -> patch (PatchFixture, con su universo, direccion y x/y)
//   cues     -> secuencias / cues del show
// El frontend carga todo al arrancar con db_load y guarda en cada
// cambio con db_save_* (reemplazo completo de la tabla, a esta escala
// es instantaneo y no hay riesgo de medias escrituras).
use rusqlite::{params, Connection};
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::State;

pub struct DbState {
    pub path: PathBuf,
    pub conn: Mutex<Connection>,
}

impl DbState {
    pub fn open(path: &Path) -> Result<Self, String> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        let conn = Connection::open(path).map_err(|e| e.to_string())?;
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS profiles (id TEXT PRIMARY KEY, data TEXT NOT NULL);
             CREATE TABLE IF NOT EXISTS fixtures (id TEXT PRIMARY KEY, data TEXT NOT NULL);
             CREATE TABLE IF NOT EXISTS cues (num INTEGER PRIMARY KEY, data TEXT NOT NULL);",
        )
        .map_err(|e| e.to_string())?;
        Ok(Self { path: path.to_path_buf(), conn: Mutex::new(conn) })
    }
}

fn read_table(conn: &Connection, table: &str, order: &str) -> Result<Vec<Value>, String> {
    let mut stmt = conn
        .prepare(&format!("SELECT data FROM {} ORDER BY {}", table, order))
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |row| row.get::<_, String>(0))
        .map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    for r in rows {
        let s = r.map_err(|e| e.to_string())?;
        if let Ok(v) = serde_json::from_str::<Value>(&s) {
            out.push(v);
        }
    }
    Ok(out)
}

fn save_table(conn: &mut Connection, table: &str, key_col: &str, items: &[Value], key: fn(&Value) -> String) -> Result<(), String> {
    let tx = conn.transaction().map_err(|e| e.to_string())?;
    tx.execute(&format!("DELETE FROM {}", table), [])
        .map_err(|e| e.to_string())?;
    for item in items {
        let data = serde_json::to_string(item).map_err(|e| e.to_string())?;
        tx.execute(
            &format!("INSERT INTO {} ({}, data) VALUES (?1, ?2)", table, key_col),
            params![key(item), data],
        )
        .map_err(|e| e.to_string())?;
    }
    tx.commit().map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn db_status(state: State<'_, DbState>) -> String {
    format!("SQLite: {}", state.path.display())
}

/// Backup: hace una COPIA NUEVA de la base de datos, no guarda encima
/// de la actual. Usa VACUUM INTO, que copia la base en un estado
/// consistente aunque la conexion este abierta. Destino: la misma
/// carpeta de lumenmx.db, con fecha y hora en el nombre, o la carpeta
/// que se le pase (dest_dir). Devuelve la ruta de la copia.
#[tauri::command]
pub fn db_backup(state: State<'_, DbState>, dest_dir: Option<String>) -> Result<String, String> {
    let dir = match dest_dir {
        Some(d) if !d.trim().is_empty() => PathBuf::from(d),
        _ => state.path.parent().map(|p| p.to_path_buf()).unwrap_or_else(|| PathBuf::from(".")),
    };
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let dest = dir.join(format!("lumenmx-backup-{}.db", secs));
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    conn.execute("VACUUM INTO ?1", params![dest.to_string_lossy().to_string()])
        .map_err(|e| e.to_string())?;
    Ok(dest.to_string_lossy().to_string())
}

#[tauri::command]
pub fn db_load(state: State<'_, DbState>) -> Result<Value, String> {
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    Ok(serde_json::json!({
        "profiles": read_table(&conn, "profiles", "id")?,
        "fixtures": read_table(&conn, "fixtures", "id")?,
        "cues": read_table(&conn, "cues", "num")?,
    }))
}

#[tauri::command]
pub fn db_save_profiles(state: State<'_, DbState>, profiles: Vec<Value>) -> Result<(), String> {
    let mut conn = state.conn.lock().map_err(|e| e.to_string())?;
    save_table(&mut conn, "profiles", "id", &profiles, |v| {
        v.get("id").and_then(|x| x.as_str()).unwrap_or("").to_string()
    })
}

#[tauri::command]
pub fn db_save_fixtures(state: State<'_, DbState>, fixtures: Vec<Value>) -> Result<(), String> {
    let mut conn = state.conn.lock().map_err(|e| e.to_string())?;
    save_table(&mut conn, "fixtures", "id", &fixtures, |v| {
        v.get("id").and_then(|x| x.as_str()).unwrap_or("").to_string()
    })
}

#[tauri::command]
pub fn db_save_cues(state: State<'_, DbState>, cues: Vec<Value>) -> Result<(), String> {
    let mut conn = state.conn.lock().map_err(|e| e.to_string())?;
    save_table(&mut conn, "cues", "num", &cues, |v| {
        v.get("num").and_then(|x| x.as_i64()).unwrap_or(0).to_string()
    })
}
