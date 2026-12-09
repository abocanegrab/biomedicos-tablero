// Toma una captura del servicio del tablero y la guarda en data/.
// El navegador no puede leer ese servicio desde otro dominio (no envía cabeceras
// CORS), así que GitHub Pages sirve esta copia. De paso se acumula un historial,
// que el servicio original no ofrece.
//
// Uso:  node scripts/snapshot.mjs
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const API = process.env.API_URL || "https://dyaku.minsa.gob.pe/monitoreo-biomedico/api/estado";
const DIAS_HISTORIAL = 14;
const DIAS_DIARIO = 100;          // alcanza para comparar el mes en curso con el anterior
const raiz = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const rutaEstado = resolve(raiz, "data/estado.json");
const rutaHistorial = resolve(raiz, "data/historial.json");
const rutaDiario = resolve(raiz, "data/diario.json");

const r = await fetch(API, {
  headers: { accept: "application/json", "user-agent": "tablero-biomedicos-prototipo/0.1 (captura periodica)" },
  signal: AbortSignal.timeout(20_000),
});
if (!r.ok) throw new Error(`El servicio respondió HTTP ${r.status}`);
const d = await r.json();
if (d.error) throw new Error(`El servicio informó un error: ${d.error}`);
if (!Array.isArray(d.hospitales) || !d.hospitales.length || !d.actualizado) {
  throw new Error("La respuesta no tiene la forma esperada; no se guarda nada.");
}

await mkdir(dirname(rutaEstado), { recursive: true });
await writeFile(rutaEstado, JSON.stringify(d, null, 1) + "\n");

// Un renglón compacto por captura: lo justo para dibujar tendencias.
const hs = d.hospitales;
const suma = k => hs.reduce((s, h) => s + (h[k] || 0), 0);
const punto = {
  t: d.actualizado,
  eq: suma("equipos"),
  op: suma("operativos"),
  est: suma("estudios_hoy"),
  img: suma("imagenes_hoy"),
  at: hs.filter(h => (h.estudios_hoy || 0) > 0).length,
  pacs: hs.filter(h => h.pacs_ok).length,
};

let historial = [];
try { historial = JSON.parse(await readFile(rutaHistorial, "utf8")); } catch { /* primera captura */ }
if (!Array.isArray(historial)) historial = [];
const ms = s => new Date(String(s).replace(/([+-]\d{2})(\d{2})$/, "$1:$2")).getTime();
const desde = Date.now() - DIAS_HISTORIAL * 86_400_000;
historial = historial.filter(p => p.t !== punto.t && ms(p.t) >= desde);
historial.push(punto);
historial.sort((a, b) => ms(a.t) - ms(b.t));
await writeFile(rutaHistorial, "[\n" + historial.map(p => JSON.stringify(p)).join(",\n") + "\n]\n");

// Un renglón por día y por tipo de equipo, para la comparación entre meses:
//   eq  = equipos registrados (última captura del día)
//   op  = suma de equipos en línea de todas las capturas del día (op / n = promedio)
//   est = estudios del día (la fuente los acumula; se guarda el mayor valor visto)
const GRUPO = { DX: "RX", CR: "RX", DR: "RX", CT: "CT", MR: "MR", US: "US", MG: "MG" };
const grupoDe = c => GRUPO[c] || "OT";
const ahora = {};
const celda = g => (ahora[g] ??= { eq: 0, op: 0, est: 0 });
for (const t of d.tipos || []) { const c = celda(grupoDe(t.tipo)); c.eq += t.equipos || 0; c.op += t.operativos || 0; }
for (const m of d.modalidades || []) celda(grupoDe(m.modalidad)).est += m.estudios || 0;
ahora.TODO = { eq: punto.eq, op: punto.op, est: punto.est };   // total, con las mismas sumas que usa la pantalla

const dia = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Lima" }).format(new Date(ms(d.actualizado)));
let diario = [];
try { diario = JSON.parse(await readFile(rutaDiario, "utf8")); } catch { /* primer día */ }
if (!Array.isArray(diario)) diario = [];
let reg = diario.find(x => x.d === dia);
if (!reg) { reg = { d: dia, n: 0, ult: null, tipos: {} }; diario.push(reg); }
if (reg.ult !== d.actualizado) {          // la misma captura no se cuenta dos veces
  reg.n += 1; reg.ult = d.actualizado;
  for (const [g, c] of Object.entries(ahora)) {
    const a = (reg.tipos[g] ??= { eq: 0, op: 0, est: 0 });
    a.eq = c.eq; a.op += c.op; a.est = Math.max(a.est, c.est);
  }
}
diario.sort((a, b) => a.d.localeCompare(b.d));
diario = diario.slice(-DIAS_DIARIO);
await writeFile(rutaDiario, "[\n" + diario.map(x => JSON.stringify(x)).join(",\n") + "\n]\n");

console.log(`Captura ${d.actualizado}: ${punto.op}/${punto.eq} equipos con señal, ${punto.est} estudios. Historial: ${historial.length} puntos.`);
