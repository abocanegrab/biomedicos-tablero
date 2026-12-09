"use strict";

/* ------------------------------------------------------------------
   Configuración
------------------------------------------------------------------ */
const meta = n => document.querySelector(`meta[name="${n}"]`)?.content || "";
const FUENTE = meta("fuente-datos") || "data/estado.json";
const FUENTE_HIST = meta("fuente-historial");
const REFRESCO_MS = 60_000;      // cada cuánto se vuelve a leer la fuente
const VIGENCIA_MIN = 45;         // pasado este tiempo se avisa que el dato es antiguo
const ZONA = "America/Lima";

/* Código de equipo / modalidad DICOM -> servicio que entiende cualquiera.
   Radiografía junta DX, CR y DR, igual que el tablero original. */
const GRUPO = { DX: "RX", CR: "RX", DR: "RX", CT: "CT", MR: "MR", US: "US", MG: "MG",
                XA: "XA", RF: "RF", NM: "NM", PT: "PT", ES: "ES", OP: "OP" };
const SERVICIO = { RX: "Radiografía", CT: "Tomografía", MR: "Resonancia", US: "Ecografía",
                   MG: "Mamografía", XA: "Angiografía", RF: "Fluoroscopía", NM: "Medicina nuclear",
                   PT: "PET", ES: "Endoscopía", OP: "Oftalmología", OT: "Otros" };
const ORDEN = ["RX", "CT", "MR", "US", "MG", "XA", "RF", "NM", "PT", "ES", "OP", "OT"];
const grupoDe = c => GRUPO[c] || "OT";

const NIVEL = { ok: "Operando", obs: "Con observación", ver: "Por verificar", fuera: "Fuera del monitoreo" };
const NIVEL_HOSP = { ok: "Operando", obs: "Con observación", ver: "Por verificar" };
const PESO = { ok: 0, fuera: 0, obs: 1, ver: 2 };
const ETIQUETA = { ver: "Verificar", obs: "Observación", fuera: "Informativo" };

/* ------------------------------------------------------------------
   Utilidades
------------------------------------------------------------------ */
const $ = s => document.querySelector(s);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const num = v => (v == null ? "—" : Number(v).toLocaleString("es-PE"));
const pl = (n, uno, varios) => `${num(n)} ${n === 1 ? uno : varios}`;
const listar = xs => new Intl.ListFormat("es", { type: "conjunction" }).format(xs);

/* La fuente trae los nombres sin tildes; se reponen solo para mostrarlos. */
const TILDES = { Maria: "María", Hipolito: "Hipólito", Huaycan: "Huaycán", Bartolome: "Bartolomé",
                 Nino: "Niño", Neoplasicas: "Neoplásicas" };
const conTildes = n => String(n ?? "").replace(/[A-Za-zñÑ]+/g, p => TILDES[p] || p);
const corto = n => {
  const t = conTildes(n);
  if (/^Instituto Nacional de Enfermedades Neopl/i.test(t)) return "INEN";
  return t.replace(/^Hospital\s+(Nacional\s+)?(Docente\s+)?(Madre\s+Niño\s+)?(de\s+)?/i, "").trim() || t;
};

const GLIFO = {
  ok:    '<path d="M4.4 8.4l2.4 2.4 4.8-5.2"/>',
  obs:   '<path d="M8 4.3v4.4M8 11.4v.2"/>',
  ver:   '<path d="M5.3 5.3l5.4 5.4M10.7 5.3l-5.4 5.4"/>',
  fuera: '<path d="M5.4 8h5.2"/>',
};
const svgGlifo = n => `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${GLIFO[n] || GLIFO.fuera}</svg>`;
const ico = n => `<span class="ico i-${n}" aria-hidden="true">${svgGlifo(n)}</span>`;
/* puntitos: uno por equipo, lleno si tiene señal */
const puntitos = (con, total) => `<span class="pp" aria-hidden="true">${
  Array.from({ length: total }, (_, k) => `<i${k < con ? ' class="on"' : ""}></i>`).join("")}</span>`;

/* fechas, siempre en hora de Lima */
const aFecha = s => new Date(String(s).replace(/([+-]\d{2})(\d{2})$/, "$1:$2"));
const hora = d => d.toLocaleTimeString("es-PE", { timeZone: ZONA, hour: "2-digit", minute: "2-digit", hour12: false });
const diaLargo = d => d.toLocaleDateString("es-PE", { timeZone: ZONA, weekday: "long", day: "numeric", month: "long" });
const diaClave = d => new Intl.DateTimeFormat("en-CA", { timeZone: ZONA }).format(d);
function haceCuanto(d) {
  const min = Math.max(0, Math.round((Date.now() - d.getTime()) / 60000));
  if (min < 1) return "hace un momento";
  if (min < 60) return `hace ${min} min`;
  const h = Math.floor(min / 60), m = min % 60;
  if (h < 24) return `hace ${h} h${m ? ` ${m} min` : ""}`;
  return `hace ${pl(Math.floor(h / 24), "día", "días")}`;
}

/* ------------------------------------------------------------------
   Modelo: de la respuesta del servicio a algo que se pueda leer.

   La fuente da dos hechos por servicio de cada hospital:
     - señal: cuántos equipos del inventario se están comunicando
     - estudios: cuántos exámenes registró hoy el servidor de imágenes
   Cruzarlos dice mucho más que cada uno por separado.
------------------------------------------------------------------ */
function evaluar(c, hayDesglose) {
  if (c.equipos === 0) return c.estudios > 0 ? { nivel: "fuera", motivo: "fuera" } : null;
  if (!hayDesglose) {                       // sin producción por hospital: solo se juzga la señal
    if (c.senal === c.equipos) return { nivel: "ok", motivo: "ok" };
    return { nivel: "obs", motivo: c.senal === 0 ? "ciego" : "parcial" };
  }
  if (c.senal === 0) return c.estudios > 0 ? { nivel: "obs", motivo: "ciego" } : { nivel: "ver", motivo: "apagado" };
  if (c.estudios === 0) return { nivel: "obs", motivo: "sinuso" };
  return c.senal < c.equipos ? { nivel: "obs", motivo: "parcial" } : { nivel: "ok", motivo: "ok" };
}

function fraseServicio(c) {
  const eq = pl(c.equipos, "equipo", "equipos");
  const est = pl(c.estudios, "estudio", "estudios");
  switch (c.motivo) {
    case "ok":      return `${est} hoy y ${c.equipos === 1 ? "su equipo envía señal" : `sus ${num(c.equipos)} equipos envían señal`}.`;
    case "parcial": return `Atiende (${est} hoy), pero solo ${num(c.senal)} de ${eq} ${c.senal === 1 ? "envía" : "envían"} señal.`;
    case "ciego":   return `Atiende (${est} hoy), pero ${c.equipos === 1 ? "su equipo no envía" : `ninguno de sus ${num(c.equipos)} equipos envía`} señal. Falla la conexión del monitoreo, no el servicio.`;
    case "sinuso":  return `${num(c.senal)} de ${eq} con señal, pero sin estudios hoy.`;
    case "apagado": return `Sin señal (${eq}) y sin estudios hoy. Confirmar si el servicio está detenido o si el equipo aún no está conectado al monitoreo.`;
    case "fuera":   return `${est} hoy, hechos con equipos que no están registrados en el monitoreo.`;
    default:        return "";
  }
}

function motivoHospital(h) {
  if (!h.pacs) return "Sin comunicación con su servidor de imágenes (PACS)";
  if (h.estudios === 0) return "No registra estudios hoy";
  const ver = h.servicios.filter(c => c.nivel === "ver");
  if (ver.length) return `Por verificar: ${listar(ver.map(c => c.nombre.toLowerCase()))}`;
  const sinSenal = h.equipos - h.senal;
  if (h.nivel === "obs") {
    if (sinSenal > 0) return `Atiende; ${pl(sinSenal, "equipo sin señal", "equipos sin señal")}`;
    return `Atiende; ${listar(h.servicios.filter(c => c.motivo === "sinuso").map(c => c.nombre.toLowerCase()))} sin estudios hoy`;
  }
  return "Atiende y todos sus equipos monitoreados envían señal";
}

function construir(d) {
  const hayDesglose = (d.modalidades || []).some(m => m.renipress != null);
  const hosp = (d.hospitales || []).map(h => ({
    id: String(h.renipress), nombre: conTildes(h.nombre), corto: corto(h.nombre),
    lat: h.lat, lon: h.lon, equipos: h.equipos || 0, senal: h.operativos || 0,
    pacs: Boolean(h.pacs_ok), estudios: h.estudios_hoy ?? 0, imagenes: h.imagenes_hoy ?? 0,
    mapa: new Map(), servicios: [],
  }));
  const porId = new Map(hosp.map(h => [h.id, h]));
  const celda = (id, g) => {
    const h = porId.get(String(id));
    if (!h) return null;
    if (!h.mapa.has(g)) h.mapa.set(g, { g, nombre: SERVICIO[g] || g, equipos: 0, senal: 0, estudios: 0 });
    return h.mapa.get(g);
  };
  for (const t of d.tipos || []) {
    const c = celda(t.renipress, grupoDe(t.tipo));
    if (c) { c.equipos += t.equipos || 0; c.senal += t.operativos || 0; }
  }
  for (const m of d.modalidades || []) {
    const c = celda(m.renipress, grupoDe(m.modalidad));
    if (c) c.estudios += m.estudios || 0;
  }

  for (const h of hosp) {
    for (const c of [...h.mapa.values()]) {
      const e = evaluar(c, hayDesglose);
      if (!e) { h.mapa.delete(c.g); continue; }
      Object.assign(c, e, { hosp: h });
      c.frase = fraseServicio(c);
    }
    h.servicios = ORDEN.map(g => h.mapa.get(g)).filter(Boolean);
    const peor = Math.max(0, ...h.servicios.map(c => PESO[c.nivel]));
    h.nivel = (!h.pacs || h.estudios === 0 || peor === 2) ? "ver" : peor === 1 ? "obs" : "ok";
    h.motivo = motivoHospital(h);
  }

  // totales por servicio
  const servicios = new Map();
  const tot = g => {
    if (!servicios.has(g)) servicios.set(g, { g, nombre: SERVICIO[g] || g, equipos: 0, senal: 0, estudios: 0 });
    return servicios.get(g);
  };
  for (const t of d.tipos || []) { const s = tot(grupoDe(t.tipo)); s.equipos += t.equipos || 0; s.senal += t.operativos || 0; }
  for (const m of d.modalidades || []) tot(grupoDe(m.modalidad)).estudios += m.estudios || 0;

  const celdas = hosp.flatMap(h => h.servicios);
  const porVerificar = celdas.filter(c => c.nivel === "ver");
  const m = {
    fecha: aFecha(d.actualizado), aviso: d.aviso, hayDesglose,
    hosp: [...hosp].sort((a, b) => PESO[b.nivel] - PESO[a.nivel] || b.estudios - a.estudios),
    porId, celdas, porVerificar,
    columnas: ORDEN.filter(g => hosp.some(h => h.mapa.has(g))),
    servicios: [...servicios.values()].sort((a, b) => b.estudios - a.estudios || b.equipos - a.equipos),
    nHosp: hosp.length,
    atendiendo: hosp.filter(h => h.estudios > 0).length,
    sinPacs: hosp.filter(h => !h.pacs),
    equipos: hosp.reduce((s, h) => s + h.equipos, 0),
    senal: hosp.reduce((s, h) => s + h.senal, 0),
    estudios: hosp.reduce((s, h) => s + h.estudios, 0),
    imagenes: hosp.reduce((s, h) => s + h.imagenes, 0),
    hospVerificar: new Set(porVerificar.map(c => c.hosp.id)).size,
    cuenta: { ver: 0, obs: 0, ok: 0 },
  };
  for (const h of hosp) m.cuenta[h.nivel]++;
  m.pctSenal = m.equipos ? Math.round(m.senal / m.equipos * 100) : 0;
  m.tono = (m.atendiendo < m.nHosp || m.sinPacs.length) ? "ver"
         : (m.porVerificar.length || m.pctSenal < 80) ? "obs" : "ok";
  m.asuntos = asuntosDe(m);
  return m;
}

/* Lo que requiere atención, de lo más urgente a lo informativo. */
function asuntosDe(m) {
  const as = [];
  const ids = hs => [...new Set(hs.map(h => h.id))];

  if (m.sinPacs.length) as.push({
    nivel: "ver", corto: "Servidor de imágenes sin comunicación", sub: listar(m.sinPacs.map(h => h.corto)),
    n: num(m.sinPacs.length), unidad: m.sinPacs.length === 1 ? "hospital" : "hospitales",
    titulo: `${pl(m.sinPacs.length, "hospital", "hospitales")} sin comunicación con su servidor de imágenes`,
    texto: "No se puede confirmar su producción en este momento; sus cifras pueden estar desactualizadas.",
    hosp: m.sinPacs, ids: ids(m.sinPacs), hacer: "Coordinar con el soporte informático del hospital.",
  });

  const sinProd = m.hosp.filter(h => h.estudios === 0 && h.pacs);
  if (sinProd.length) as.push({
    nivel: "ver", corto: "Sin estudios registrados hoy", sub: listar(sinProd.map(h => h.corto)),
    n: num(sinProd.length), unidad: sinProd.length === 1 ? "hospital" : "hospitales",
    titulo: `${pl(sinProd.length, "hospital no registra", "hospitales no registran")} estudios hoy`,
    texto: "Su servidor de imágenes responde, pero no ha registrado ningún estudio en el día.",
    hosp: sinProd, ids: ids(sinProd), hacer: "Confirmar con el hospital si el servicio de imágenes está atendiendo.",
  });

  // servicios sin señal y sin estudios, agrupados por tipo; primero el que afecta a más hospitales
  const porServicio = m.columnas.map(g => m.porVerificar.filter(c => c.g === g))
    .filter(cs => cs.length).sort((a, b) => b.length - a.length);
  for (const cs of porServicio) {
    const conServicio = m.celdas.filter(c => c.g === cs[0].g && c.equipos > 0);
    const general = cs.length >= 2 && cs.length === conServicio.length;
    const eq = cs.reduce((s, c) => s + c.equipos, 0);
    const hs = cs.map(c => c.hosp);
    as.push({
      nivel: "ver", corto: `${cs[0].nombre}: sin señal ni estudios hoy`,
      sub: general ? "En todos los hospitales que lo tienen · posible integración pendiente" : listar(hs.map(h => h.corto)),
      n: num(cs.length), unidad: cs.length === 1 ? "hospital" : "hospitales",
      titulo: `${cs[0].nombre}: sin señal ni estudios hoy en ${pl(cs.length, "hospital", "hospitales")}`,
      texto: `${pl(eq, "equipo", "equipos")} en total.${general
        ? " Ocurre en <strong>todos</strong> los hospitales que tienen este servicio. Cuando pasa en todos a la vez, lo más probable es que estos equipos aún no estén conectados al monitoreo, más que una falla simultánea."
        : ""}`,
      hosp: hs, ids: ids(hs),
      hacer: general
        ? "Confirmar con el equipo técnico si estos equipos ya fueron integrados al monitoreo."
        : "Confirmar con el hospital si el servicio está atendiendo.",
    });
  }

  const ciegos = m.celdas.filter(c => c.motivo === "ciego" || c.motivo === "parcial")
    .sort((a, b) => (a.senal / a.equipos) - (b.senal / b.equipos) || b.estudios - a.estudios);
  if (ciegos.length) as.push({
    nivel: "obs", corto: "Atienden, pero con equipos sin señal", sub: "El servicio funciona; falla la conexión del monitoreo",
    n: num(ciegos.length), unidad: ciegos.length === 1 ? "servicio" : "servicios",
    titulo: `${pl(ciegos.length, "servicio atiende", "servicios atienden")}, pero con equipos sin señal`,
    texto: "El servicio no está interrumpido: hay estudios hoy. Lo que falla es la comunicación del dispositivo de monitoreo.",
    items: ciegos.map(c => ({ c, txt: `${num(c.senal)} de ${num(c.equipos)} con señal${m.hayDesglose ? ` · ${pl(c.estudios, "estudio", "estudios")}` : ""}` })),
    ids: ids(ciegos.map(c => c.hosp)), hacer: "Revisar la conexión de los dispositivos de monitoreo.",
  });

  const quietos = m.celdas.filter(c => c.motivo === "sinuso");
  if (quietos.length) as.push({
    nivel: "obs", corto: "Con señal, pero sin estudios hoy", sub: listar(quietos.map(c => `${c.nombre} en ${c.hosp.corto}`)),
    n: num(quietos.length), unidad: quietos.length === 1 ? "servicio" : "servicios",
    titulo: `${pl(quietos.length, "servicio tiene", "servicios tienen")} señal, pero ningún estudio hoy`,
    texto: "El equipo está encendido y comunicando, pero no ha registrado estudios en el día.",
    items: quietos.map(c => ({ c, txt: `${num(c.senal)} de ${num(c.equipos)} con señal · 0 estudios` })),
    ids: ids(quietos.map(c => c.hosp)), hacer: "Consultar si el servicio tuvo atención programada hoy.",
  });

  const fuera = m.celdas.filter(c => c.motivo === "fuera").sort((a, b) => b.estudios - a.estudios);
  if (fuera.length) {
    const est = fuera.reduce((s, c) => s + c.estudios, 0);
    const pct = m.estudios ? Math.round(est / m.estudios * 100) : 0;
    as.push({
      nivel: "fuera", corto: "Estudios con equipos fuera del monitoreo", sub: `${pl(est, "estudio", "estudios")} · no se conoce el estado de esos equipos`,
      n: `${pct}%`, unidad: "de los estudios",
      titulo: `${pl(est, "estudio", "estudios")} de hoy (${pct}%) se hicieron con equipos que no están en el monitoreo`,
      texto: "Estos servicios producen, pero sus equipos no figuran en el inventario monitoreado, así que no se puede saber su estado.",
      items: fuera.map(c => ({ c, txt: pl(c.estudios, "estudio", "estudios") })),
      ids: ids(fuera.map(c => c.hosp)), hacer: "Evaluar la incorporación de estos equipos al monitoreo.",
    });
  }
  return as;
}

/* ------------------------------------------------------------------
   Pintado
------------------------------------------------------------------ */
let M = null;          // modelo vigente
let HIST = [];         // capturas anteriores (evolución del día)

function pintarFrescura() {
  $("#reloj").textContent = hora(new Date());
  if (!M) return;
  const viejo = (Date.now() - M.fecha.getTime()) / 60000 > VIGENCIA_MIN;
  const mismoDia = diaClave(M.fecha) === diaClave(new Date());
  $("#fresco-t").textContent = mismoDia
    ? `Datos de las ${hora(M.fecha)} · ${haceCuanto(M.fecha)}`
    : `Datos del ${diaLargo(M.fecha)}, ${hora(M.fecha)}`;
  $("#pulso").className = "pulso" + (viejo ? " viejo" : "");

  const avisos = [];
  if (M.aviso) avisos.push(esc(M.aviso));
  if (viejo) avisos.push(`<b>Estos datos no son de este momento:</b> corresponden al ${esc(diaLargo(M.fecha))} a las ${esc(hora(M.fecha))} (${esc(haceCuanto(M.fecha))}). Donde dice «hoy», léase ese día.`);
  $("#aviso").innerHTML = avisos.map(a => `<div class="aviso">${a}</div>`).join("");
}

function pintarSituacion(m) {
  const a = m.atendiendo === m.nHosp
    ? `Los ${num(m.nHosp)} hospitales están atendiendo`
    : `${num(m.atendiendo)} de ${num(m.nHosp)} hospitales están atendiendo`;
  const b = m.pctSenal < 80
    ? `, pero el monitoreo solo ve ${num(m.senal)} de sus ${num(m.equipos)} equipos`
    : ` y el monitoreo ve ${num(m.senal)} de sus ${num(m.equipos)} equipos`;
  const extra = [];
  if (m.sinPacs.length) extra.push(`${esc(listar(m.sinPacs.map(h => h.corto)))} sin comunicación con su servidor de imágenes`);
  extra.push(m.porVerificar.length
    ? `${pl(m.porVerificar.length, "servicio", "servicios")} por verificar en ${pl(m.hospVerificar, "hospital", "hospitales")}`
    : "ningún servicio por verificar");
  $("#sit").dataset.tono = m.tono;
  $("#sit").innerHTML = `${ico(m.tono)}<span><b>${esc(a)}</b>${esc(b)}${extra.map(x => `<span class="sep"> · </span>${x}`).join("")}</span>`;
  $("#sub-t").textContent = `Ministerio de Salud · ${pl(m.nHosp, "hospital priorizado", "hospitales priorizados")} · Diagnóstico por imágenes`;
}

const delDia = () => {
  const dia = diaClave(M.fecha);
  return HIST.filter(p => diaClave(p.fecha) === dia);
};

function chispa(clave, etiqueta) {
  const pts = delDia().filter(p => Number.isFinite(p[clave]));
  if (pts.length < 3) return "";
  const W = 104, H = 32, P = 4;
  const vs = pts.map(p => p[clave]), min = Math.min(...vs), max = Math.max(...vs);
  const t0 = pts[0].fecha.getTime(), t1 = pts.at(-1).fecha.getTime();
  const x = p => P + (W - 2 * P) * (t1 === t0 ? 1 : (p.fecha.getTime() - t0) / (t1 - t0));
  const y = v => (max === min ? H / 2 : H - P - (H - 2 * P) * (v - min) / (max - min));
  const u = pts.at(-1);
  const tip = `${etiqueta} hoy: de ${num(pts[0][clave])} (${hora(pts[0].fecha)}) a ${num(u[clave])} (${hora(u.fecha)}).`;
  return `<svg class="chispa" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(tip)}" data-tip="${esc(tip)}">
    <polyline points="${pts.map(p => `${x(p).toFixed(1)},${y(p[clave]).toFixed(1)}`).join(" ")}" fill="none" stroke="var(--tinta-3)" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>
    <circle cx="${x(u).toFixed(1)}" cy="${y(u[clave]).toFixed(1)}" r="4" fill="var(--serie)" stroke="var(--panel)" stroke-width="2"/></svg>`;
}

function pintarKpis(m) {
  const nivelSenal = m.pctSenal >= 80 ? "ok" : m.pctSenal >= 50 ? "obs" : "ver";
  const todos = m.atendiendo === m.nHosp;
  const nVer = m.porVerificar.length;
  const seg = ["ver", "obs", "ok"].filter(n => m.cuenta[n]);
  $("#kpis").innerHTML = `
    <div class="kpi estado">
      <div class="k-r">Estado de los ${num(m.nHosp)} hospitales</div>
      <div class="seg" role="img" aria-label="${esc(seg.map(n => `${m.cuenta[n]} ${NIVEL_HOSP[n].toLowerCase()}`).join(", "))}">
        ${seg.map(n => `<span class="s-${n}" style="flex:${m.cuenta[n]}">${num(m.cuenta[n])}</span>`).join("")}
      </div>
      <ul class="seg-l">${seg.map(n => `<li>${ico(n)} ${NIVEL_HOSP[n]}</li>`).join("")}</ul>
    </div>
    <div class="kpi">
      <div class="k-r">Hospitales atendiendo</div>
      <div class="k-v">${num(m.atendiendo)}<small>de ${num(m.nHosp)}</small></div><div class="k-x"></div>
      <div class="k-n">${ico(todos ? "ok" : "ver")}<span>${todos ? "Todos registran estudios hoy" : `${pl(m.nHosp - m.atendiendo, "hospital", "hospitales")} sin estudios hoy`}</span></div>
    </div>
    <div class="kpi">
      <div class="k-r">Estudios hoy</div>
      <div class="k-v">${num(m.estudios)}</div><div class="k-x">${chispa("est", "Estudios")}</div>
      <div class="k-n"><span>${num(m.imagenes)} imágenes generadas</span></div>
    </div>
    <div class="kpi">
      <div class="k-r">Equipos con señal</div>
      <div class="k-v">${num(m.senal)}<small>de ${num(m.equipos)}</small></div>
      <div class="k-x"><div class="medidor" style="--m:var(--${nivelSenal})" role="img" aria-label="${num(m.pctSenal)}% de equipos con señal"><i style="width:${m.pctSenal}%"></i></div></div>
      <div class="k-n">${ico(nivelSenal)}<span>${num(m.pctSenal)}% · ${pl(m.equipos - m.senal, "equipo", "equipos")} sin señal</span></div>
    </div>
    <div class="kpi">
      <div class="k-r">Servicios por verificar</div>
      <div class="k-v">${num(nVer)}</div><div class="k-x"></div>
      <div class="k-n">${ico(nVer ? "ver" : "ok")}<span>${nVer ? `Sin señal ni estudios · ${pl(m.hospVerificar, "hospital", "hospitales")}` : "Ninguno sin señal y sin estudios"}</span></div>
    </div>`;
}

function htmlCelda(c, m) {
  const principal = m.hayDesglose ? num(c.estudios) : "·";
  const menor = c.motivo === "fuera" ? "<small>sin monit.</small>" : puntitos(c.senal, c.equipos);
  const tip = `${c.nombre} · ${NIVEL[c.nivel]}. ${c.frase}`;
  return `<span class="cel c-${c.nivel}" tabindex="0" data-tip="${esc(tip)}" aria-label="${esc(tip)}">${ico(c.nivel)}<span><b>${principal}</b>${menor}</span></span>`;
}

function pintarMatriz(m) {
  const max = Math.max(1, ...m.hosp.map(h => h.estudios));
  $("#matriz").innerHTML = `<table class="mx" id="mx">
    <thead><tr><th scope="col">Hospital</th>${m.columnas.map(g => `<th scope="col">${esc(SERVICIO[g])}</th>`).join("")}
      <th scope="col" class="num">Con señal</th><th scope="col" class="num">Estudios</th></tr></thead>
    <tbody>${m.hosp.map(h => {
      const pct = h.equipos ? h.senal / h.equipos * 100 : 0;
      const nv = pct >= 80 ? "ok" : pct >= 50 ? "obs" : "ver";
      return `<tr data-id="${esc(h.id)}">
      <th scope="row"><button class="hosp" type="button" data-id="${esc(h.id)}" data-tip="${esc(`${h.nombre} · ${NIVEL_HOSP[h.nivel]}. ${h.motivo}.`)}" aria-label="${esc(`${h.nombre}: ${NIVEL_HOSP[h.nivel]}. Ver detalle`)}">${ico(h.nivel)}<span>${esc(h.corto)}</span></button></th>
      ${m.columnas.map(g => {
        const c = h.mapa.get(g);
        return c ? `<td>${htmlCelda(c, m)}</td>` : `<td><span class="nada" aria-label="No aplica">–</span></td>`;
      }).join("")}
      <td class="num"><span class="senal">${num(h.senal)}/${num(h.equipos)}<span class="medidor" style="--m:var(--${nv})"><i style="width:${pct.toFixed(0)}%"></i></span></span></td>
      <td class="num est"><b>${num(h.estudios)}</b><i style="width:${(h.estudios / max * 100).toFixed(0)}%"></i></td>
    </tr>`; }).join("")}</tbody></table>`;
}

function pintarAtencion(m) {
  const as = m.asuntos;
  $("#al-n").textContent = as.length ? pl(as.length, "asunto", "asuntos") : "";
  $("#atencion").innerHTML = as.length ? as.map((a, i) =>
    `<button class="al" type="button" data-asunto="${i}" aria-label="${esc(`${ETIQUETA[a.nivel]}: ${a.titulo}. Ver detalle`)}">
      ${ico(a.nivel)}<span class="al-t">${esc(a.corto)}</span><span class="al-m">${esc(a.n)}<small>${esc(a.unidad)}</small></span>
      <span class="al-s">${esc(a.sub)}</span>
    </button>`).join("")
    : `<div class="vacio">${ico("ok")} Sin novedades: todos los servicios monitoreados tienen señal y producción.</div>`;
}

function pintarProduccion(m) {
  const filas = m.servicios.filter(s => s.estudios > 0 || s.equipos > 0);
  const max = Math.max(1, ...filas.map(s => s.estudios));
  $("#pr-n").textContent = `${pl(m.estudios, "estudio", "estudios")} · ${num(m.imagenes)} imágenes`;
  $("#produccion").innerHTML = filas.map(s => {
    const nota = s.equipos ? `${num(s.senal)} de ${num(s.equipos)} eq. con señal` : "sin equipos en monitoreo";
    const tip = `${s.nombre}: ${pl(s.estudios, "estudio", "estudios")} hoy. ${s.equipos ? `${num(s.senal)} de ${pl(s.equipos, "equipo", "equipos")} con señal` : "Sin equipos en el monitoreo"}.`;
    return `<div class="pr" tabindex="0" data-tip="${esc(tip)}">
      <span class="pr-n">${esc(s.nombre)}<small>${esc(nota)}</small></span>
      <span class="pr-b"><i style="width:${(s.estudios / max * 100).toFixed(1)}%"></i></span>
      <span class="pr-v">${num(s.estudios)}</span>
    </div>`;
  }).join("");
}

/* Una serie del día. El eje vertical parte de cero para no exagerar cambios. */
function grafico(pts, clave, titulo, unidad, tope) {
  const max = Math.max(1, tope ?? Math.max(...pts.map(p => p[clave])));
  const t0 = pts[0].fecha.getTime(), t1 = pts.at(-1).fecha.getTime();
  const X = p => (t1 === t0 ? 100 : (p.fecha.getTime() - t0) / (t1 - t0) * 100);
  const Y = p => 100 - p[clave] / max * 100;
  const linea = pts.map(p => `${X(p).toFixed(2)},${Y(p).toFixed(2)}`).join(" ");
  const u = pts.at(-1);
  const resumen = `${titulo}: de ${num(pts[0][clave])} (${hora(pts[0].fecha)}) a ${num(u[clave])} (${hora(u.fecha)})`;
  return `<div class="graf">
    <div class="graf-c"><span>${esc(titulo)}</span><span><b>${num(u[clave])}</b>${tope ? ` de ${num(tope)}` : ""} ${esc(unidad)}</span></div>
    <div class="graf-p" role="img" aria-label="${esc(resumen)}">
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
        <polygon points="0,100 ${linea} 100,100" fill="var(--serie)" opacity=".12"/>
        <line x1="0" y1="100" x2="100" y2="100" stroke="var(--linea)" stroke-width="1" vector-effect="non-scaling-stroke"/>
        <polyline points="${linea}" fill="none" stroke="var(--serie)" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke"/>
      </svg>
      <span class="fin" style="left:${X(u).toFixed(2)}%;top:${Y(u).toFixed(2)}%"></span>
      ${pts.map(p => `<span class="toque" style="left:${X(p).toFixed(2)}%" data-tip="${esc(`${hora(p.fecha)} · ${num(p[clave])}${tope ? ` de ${num(tope)}` : ""} ${unidad}`)}"></span>`).join("")}
    </div>
    <div class="graf-x"><span>${esc(hora(pts[0].fecha))}</span><span>${esc(hora(u.fecha))}</span></div>
  </div>`;
}

function pintarTendencia(m) {
  const pts = delDia().filter(p => Number.isFinite(p.est) && Number.isFinite(p.op));
  if (pts.length < 2) {
    $("#te-n").textContent = "";
    $("#tendencia").innerHTML = `<div class="vacio">Se dibuja a medida que se acumulan capturas del día.</div>`;
    return;
  }
  $("#te-n").textContent = `${pl(pts.length, "captura", "capturas")} desde las ${hora(pts[0].fecha)}`;
  $("#tendencia").innerHTML =
    grafico(pts, "est", "Estudios acumulados", "estudios") +
    grafico(pts, "op", "Equipos con señal", "equipos", m.equipos);
}

function pintarLeyenda() {
  $("#leyenda").innerHTML = `
    <li>${ico("ok")}<span><b>Operando</b>: atiende y con señal</span></li>
    <li>${ico("obs")}<span><b>Con observación</b>: atiende, pero falla la señal</span></li>
    <li>${ico("ver")}<span><b>Por verificar</b>: sin señal ni estudios hoy</span></li>
    <li>${ico("fuera")}<span><b>Fuera del monitoreo</b>: equipo no registrado</span></li>
    <li>${puntitos(1, 2)}<span>equipo con / sin señal</span></li>`;
}

/* ---------- mapa ---------- */
let MAPA = null, CAPA = null, BASE = [], ENCUADRADO = false;
const temaActual = () => document.documentElement.dataset.tema === "claro" ? "claro" : "oscuro";
function ponerBase() {
  if (!MAPA) return;
  BASE.forEach(c => MAPA.removeLayer(c));
  const esri = "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/";
  const estilo = temaActual() === "claro" ? "World_Light_Gray" : "World_Dark_Gray";
  BASE = [
    L.tileLayer(`${esri}${estilo}_Base/MapServer/tile/{z}/{y}/{x}`, { maxZoom: 16, attribution: "Esri · HERE · Garmin · &copy; OpenStreetMap" }),
    L.tileLayer(`${esri}${estilo}_Reference/MapServer/tile/{z}/{y}/{x}`, { maxZoom: 16, opacity: 0.6 }),
  ];
  BASE.forEach(c => c.addTo(MAPA).bringToBack());
  BASE[0].bringToBack();
}

function pintarMapa(m) {
  if (!window.L) { $("#mapa-sec").hidden = true; return; }
  if (!MAPA) {
    MAPA = L.map("mapa", { scrollWheelZoom: false, zoomSnap: 0.5 }).setView([-12.06, -77.0], 11);
    CAPA = L.layerGroup().addTo(MAPA);
    ponerBase();
    new ResizeObserver(() => MAPA.invalidateSize()).observe($("#mapa"));
  }
  CAPA.clearLayers();
  const lado = Math.round(parseFloat(getComputedStyle(document.documentElement).fontSize) * 1.65);
  const ubicados = m.hosp.filter(h => Number.isFinite(h.lat) && Number.isFinite(h.lon));
  for (const h of ubicados) {
    L.marker([h.lat, h.lon], {
      icon: L.divIcon({ className: "", html: `<span class="pin p-${h.nivel}" data-id="${esc(h.id)}">${svgGlifo(h.nivel)}</span>`, iconSize: [lado, lado], iconAnchor: [lado / 2, lado / 2] }),
      zIndexOffset: PESO[h.nivel] * 100, alt: `${h.nombre}: ${NIVEL_HOSP[h.nivel]}`,
    }).bindTooltip(`${esc(h.corto)}<span>${esc(NIVEL_HOSP[h.nivel])} · ${esc(pl(h.estudios, "estudio", "estudios"))} · ${num(h.senal)}/${num(h.equipos)} con señal</span>`,
      { direction: "top", offset: [0, -lado / 2], className: "globo" })
      .on("click", () => abrirHospital(h.id)).addTo(CAPA);
  }
  $("#ma-n").textContent = "Toque un punto para ver el detalle";
  if (!ENCUADRADO && ubicados.length) {
    MAPA.fitBounds(L.latLngBounds(ubicados.map(h => [h.lat, h.lon])), { padding: [lado, lado], maxZoom: 13, animate: false });
    ENCUADRADO = true;
  }
}

function pintar(m) {
  M = m;
  pintarFrescura(); pintarSituacion(m); pintarKpis(m); pintarMatriz(m); pintarAtencion(m);
  pintarProduccion(m); pintarTendencia(m); pintarMapa(m);
}

/* ------------------------------------------------------------------
   Detalle: hospital o asunto
------------------------------------------------------------------ */
function mostrar(html) {
  const dlg = $("#detalle");
  dlg.innerHTML = html;
  if (!dlg.open) dlg.showModal();
}
const cabecera = (nivel, etiqueta, titulo) => `<div class="det-cab">
  <div><div class="det-e">${ico(nivel)}<span>${esc(etiqueta)}</span></div><h2 id="det-t">${esc(titulo)}</h2></div>
  <button class="cerrar" type="button" data-cerrar aria-label="Cerrar">×</button></div>`;

function abrirHospital(id) {
  const h = M?.porId.get(String(id));
  if (!h) return;
  mostrar(`<div class="det">
    ${cabecera(h.nivel, `${NIVEL_HOSP[h.nivel]} · RENIPRESS ${h.id}`, h.nombre)}
    <p class="det-frase">${esc(h.motivo)}.</p>
    <div class="det-datos">
      <div class="dato"><div class="k">Estudios hoy</div><div class="v">${num(h.estudios)}</div></div>
      <div class="dato"><div class="k">Equipos con señal</div><div class="v">${num(h.senal)} <small>de ${num(h.equipos)}</small></div></div>
      <div class="dato"><div class="k">Servidor de imágenes</div><div class="v txt">${h.pacs ? "Comunicando" : "Sin comunicación"}</div></div>
    </div>
    <h3>Servicio por servicio</h3>
    <ul class="serv">${h.servicios.length ? h.servicios.map(c =>
      `<li>${ico(c.nivel)}<b>${esc(c.nombre)} · ${NIVEL[c.nivel]}</b>${c.equipos ? puntitos(c.senal, c.equipos) : "<span></span>"}<p>${esc(c.frase)}</p></li>`).join("")
      : "<li><span></span><p>Sin servicios registrados.</p></li>"}</ul>
  </div>`);
}

function abrirAsunto(i) {
  const a = M?.asuntos[i];
  if (!a) return;
  const lista = a.items
    ? `<ul class="filas">${a.items.map(({ c, txt }) =>
        `<li><span>${esc(c.nombre)} · <button class="enlace" type="button" data-id="${esc(c.hosp.id)}">${esc(c.hosp.corto)}</button></span><span>${esc(txt)}</span></li>`).join("")}</ul>`
    : `<div class="pildoras">${a.hosp.map(h => `<button class="pildora" type="button" data-id="${esc(h.id)}">${esc(h.corto)}</button>`).join("")}</div>`;
  mostrar(`<div class="det">
    ${cabecera(a.nivel, ETIQUETA[a.nivel], a.titulo)}
    <p class="det-frase">${a.texto}</p>
    ${lista}
    <div class="hacer"><b>Qué hacer</b>${esc(a.hacer)}</div>
  </div>`);
}

/* ------------------------------------------------------------------
   Interacción
------------------------------------------------------------------ */
document.addEventListener("click", ev => {
  if (ev.target.closest("[data-cerrar]") || ev.target === $("#detalle")) { $("#detalle").close(); return; }
  const a = ev.target.closest("[data-asunto]");
  if (a) { abrirAsunto(Number(a.dataset.asunto)); return; }
  const b = ev.target.closest("button[data-id]");
  if (b) abrirHospital(b.dataset.id);
});

/* al pasar por un asunto se resaltan sus hospitales en la matriz y en el mapa */
function resaltar(ids) {
  const mx = $("#mx");
  if (!mx) return;
  mx.classList.toggle("filtrada", Boolean(ids));
  mx.querySelectorAll("tbody tr").forEach(tr => tr.classList.toggle("resalta", Boolean(ids?.includes(tr.dataset.id))));
  document.querySelectorAll(".pin").forEach(p => {
    p.classList.toggle("tenue", Boolean(ids && !ids.includes(p.dataset.id)));
    p.classList.toggle("resalta", Boolean(ids?.includes(p.dataset.id)));
  });
}
const asuntoEn = ev => ev.target.closest?.("[data-asunto]");
for (const [entra, sale] of [["mouseover", "mouseout"], ["focusin", "focusout"]]) {
  $("#atencion").addEventListener(entra, ev => { const a = asuntoEn(ev); if (a) resaltar(M?.asuntos[Number(a.dataset.asunto)]?.ids); });
  $("#atencion").addEventListener(sale, ev => { if (asuntoEn(ev)) resaltar(null); });
}

const TIP = $("#tip");
function mostrarTip(el) {
  TIP.textContent = el.dataset.tip;
  TIP.hidden = false;
  const r = el.getBoundingClientRect(), t = TIP.getBoundingClientRect();
  const x = Math.min(Math.max(8, r.left + r.width / 2 - t.width / 2), innerWidth - t.width - 8);
  const arriba = r.top - t.height - 8;
  TIP.style.left = x + "px";
  TIP.style.top = (arriba < 8 ? r.bottom + 8 : arriba) + "px";
}
const conTip = ev => ev.target.closest?.("[data-tip]");
document.addEventListener("mouseover", ev => { const el = conTip(ev); if (el) mostrarTip(el); });
document.addEventListener("mouseout", ev => { if (conTip(ev)) TIP.hidden = true; });
document.addEventListener("focusin", ev => { const el = conTip(ev); if (el) mostrarTip(el); });
document.addEventListener("focusout", () => { TIP.hidden = true; });
addEventListener("scroll", () => { TIP.hidden = true; }, { passive: true, capture: true });

/* tema oscuro (sala) / claro */
$("#tema").addEventListener("click", () => {
  const nuevo = temaActual() === "claro" ? "oscuro" : "claro";
  document.documentElement.dataset.tema = nuevo;
  try { localStorage.setItem("tema", nuevo); } catch { /* sin almacenamiento */ }
  ponerBase();
});

/* ------------------------------------------------------------------
   Carga y refresco. Si una lectura falla se conserva lo último pintado.
------------------------------------------------------------------ */
async function leer(url) {
  const r = await fetch(url, { cache: "no-store" });
  if (!r.ok) throw new Error("HTTP " + r.status);
  return r.json();
}

async function refrescar() {
  try {
    const [d, hist] = await Promise.all([
      leer(FUENTE),
      FUENTE_HIST ? leer(FUENTE_HIST).catch(() => []) : [],
    ]);
    if (d.error) throw new Error(d.error);
    HIST = (Array.isArray(hist) ? hist : []).map(p => ({ ...p, fecha: aFecha(p.t) }))
      .filter(p => !Number.isNaN(p.fecha.getTime())).sort((a, b) => a.fecha - b.fecha);
    pintar(construir(d));
  } catch (e) {
    $("#pulso").className = "pulso malo";
    if (!M) $("#sit-t") && ($("#sit").textContent = "No se pudo leer el estado de los hospitales. Se volverá a intentar en un minuto.");
    $("#fresco-t").textContent = M ? `Sin conexión · últimos datos de las ${hora(M.fecha)}` : "Sin conexión";
    console.error("No se pudo leer la fuente de datos:", e);
  }
}

pintarLeyenda();
refrescar();
setInterval(refrescar, REFRESCO_MS);
setInterval(pintarFrescura, 20_000);
