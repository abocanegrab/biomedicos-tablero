"use strict";

/* ------------------------------------------------------------------
   Configuración
------------------------------------------------------------------ */
const meta = n => document.querySelector(`meta[name="${n}"]`)?.content || "";
const FUENTE = meta("fuente-datos") || "data/estado.json";
const FUENTE_DIARIO = meta("fuente-diario");
const FUENTE_EJEMPLO = meta("fuente-mes-ejemplo");
const REFRESCO_MS = 60_000;      // cada cuánto se vuelve a leer la fuente
const VIGENCIA_MIN = 45;         // pasado este tiempo se avisa que el dato es antiguo
const ZONA = "America/Lima";

/* Código de equipo / modalidad DICOM -> tipo de equipo que entiende cualquiera.
   Radiografía junta DX, CR y DR, igual que el tablero original. */
const GRUPO = { DX: "RX", CR: "RX", DR: "RX", CT: "CT", MR: "MR", US: "US", MG: "MG" };
const TIPO = { RX: "Radiografía", CT: "Tomografía", MR: "Resonancia", US: "Ecografía", MG: "Mamografía", OT: "Otros" };
const ORDEN = ["RX", "CT", "MR", "US", "MG", "OT"];
const grupoDe = c => GRUPO[c] || "OT";

/* ------------------------------------------------------------------
   Utilidades
------------------------------------------------------------------ */
const $ = s => document.querySelector(s);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const num = v => (v == null ? "—" : Number(v).toLocaleString("es-PE"));
const pl = (n, uno, varios) => `${num(n)} ${n === 1 ? uno : varios}`;
const listar = xs => new Intl.ListFormat("es", { type: "conjunction" }).format(xs);
const suma = (xs, f) => xs.reduce((a, x) => a + f(x), 0);

/* La fuente trae los nombres sin tildes; se reponen solo para mostrarlos. */
const TILDES = { Maria: "María", Hipolito: "Hipólito", Huaycan: "Huaycán", Bartolome: "Bartolomé",
                 Nino: "Niño", Neoplasicas: "Neoplásicas" };
const conTildes = n => String(n ?? "").replace(/[A-Za-zñÑ]+/g, p => TILDES[p] || p);
const corto = n => {
  const t = conTildes(n);
  if (/^Instituto Nacional de Enfermedades Neopl/i.test(t)) return "INEN";
  return t.replace(/^Hospital\s+(Nacional\s+)?(Docente\s+)?(Madre\s+Niño\s+)?(de\s+)?/i, "").trim() || t;
};

/* Un dibujo por tipo de equipo */
const DIBUJO = {
  RX: '<rect x="5" y="3.5" width="14" height="17" rx="2.5"/><path d="M12 7v10M8.5 9.6c2 1.1 5 1.1 7 0M8.5 13.4c2 1.1 5 1.1 7 0"/>',
  CT: '<circle cx="12" cy="10.5" r="7.2"/><circle cx="12" cy="10.5" r="2.9"/><path d="M4 20.5h16"/>',
  MR: '<rect x="3.5" y="3.5" width="17" height="14" rx="5"/><circle cx="12" cy="10.5" r="3.1"/><path d="M6.5 20.5h11"/>',
  US: '<path d="M12 4L4.6 16.8a15 15 0 0 0 14.8 0z"/><path d="M8.4 12.6a8 8 0 0 0 7.2 0"/>',
  MG: '<path d="M8 3.5v17M5 20.5h8.5M8 7h8.5v3.4H8M8 14.2h8.5"/>',
  OT: '<rect x="5" y="5" width="14" height="14" rx="3"/>',
  TODO: '<rect x="4" y="4" width="6.5" height="6.5" rx="1.6"/><rect x="13.5" y="4" width="6.5" height="6.5" rx="1.6"/><rect x="4" y="13.5" width="6.5" height="6.5" rx="1.6"/><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.6"/>',
};
const dibujo = g => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${DIBUJO[g] || DIBUJO.OT}</svg>`;
const puntos = (con, total) => `<span class="pts" aria-hidden="true">${
  Array.from({ length: total }, (_, k) => `<i class="pt${k < con ? " on" : ""}"></i>`).join("")}</span>`;

/* fechas, siempre en hora de Lima */
const aFecha = s => new Date(String(s).replace(/([+-]\d{2})(\d{2})$/, "$1:$2"));
const hora = d => d.toLocaleTimeString("es-PE", { timeZone: ZONA, hour: "2-digit", minute: "2-digit", hour12: false });
const diaLargo = d => d.toLocaleDateString("es-PE", { timeZone: ZONA, weekday: "long", day: "numeric", month: "long" });
function haceCuanto(d) {
  const min = Math.max(0, Math.round((Date.now() - d.getTime()) / 60000));
  if (min < 1) return "hace un momento";
  if (min < 60) return `hace ${min} min`;
  const h = Math.floor(min / 60), m = min % 60;
  if (h < 24) return `hace ${h} h${m ? ` ${m} min` : ""}`;
  return `hace ${pl(Math.floor(h / 24), "día", "días")}`;
}

/* ------------------------------------------------------------------
   Modelo. Solo dos hechos por hospital y por tipo de equipo:
     - cuántos equipos están en línea (transmiten al sistema)
     - cuántos estudios se hicieron hoy
------------------------------------------------------------------ */
const PESO = { rojo: 2, ambar: 1, verde: 0 };

function construir(d) {
  const hosp = (d.hospitales || []).map(h => ({
    id: String(h.renipress), nombre: conTildes(h.nombre), corto: corto(h.nombre),
    lat: Number(h.lat), lon: Number(h.lon),
    equipos: h.equipos | 0, senal: h.operativos | 0,
    pacs: h.pacs_ok !== false, estudios: h.estudios_hoy | 0, imagenes: h.imagenes_hoy | 0,
    porTipo: new Map(),
  }));
  const porId = new Map(hosp.map(h => [h.id, h]));
  const celda = (h, g) => {
    if (!h.porTipo.has(g)) h.porTipo.set(g, { g, nombre: TIPO[g], equipos: 0, senal: 0, estudios: 0 });
    return h.porTipo.get(g);
  };
  (d.tipos || []).forEach(t => {
    const h = porId.get(String(t.renipress)); if (!h) return;
    const c = celda(h, grupoDe(t.tipo)); c.equipos += t.equipos | 0; c.senal += t.operativos | 0;
  });
  (d.modalidades || []).forEach(x => {
    const h = porId.get(String(x.renipress)); if (!h) return;
    celda(h, grupoDe(x.modalidad)).estudios += x.estudios | 0;
  });

  hosp.forEach(h => {
    h.tipos = ORDEN.filter(g => h.porTipo.has(g)).map(g => h.porTipo.get(g));
    h.sin = Math.max(0, h.equipos - h.senal);
    h.atiende = h.estudios > 0;              // registró estudios hoy
    h.nivel = (!h.pacs || !h.atiende || (h.equipos > 0 && h.senal === 0)) ? "rojo" : h.sin > 0 ? "ambar" : "verde";
    h.estado = !h.pacs ? "Sin conexión con su servidor de imágenes"
      : h.estudios === 0 ? "Sin estudios hoy"
      : h.equipos > 0 && h.senal === 0 ? "Ningún equipo en línea"
      : h.sin > 0 ? pl(h.sin, "equipo sin señal", "equipos sin señal")
      : "Todos los equipos en línea";
  });
  hosp.sort((a, b) => PESO[b.nivel] - PESO[a.nivel] || b.sin - a.sin || b.estudios - a.estudios);

  const tipos = ORDEN.map(g => {
    const con = hosp.filter(h => h.porTipo.get(g)?.equipos > 0);
    const unidades = [];
    con.forEach(h => { const c = h.porTipo.get(g); for (let k = 0; k < c.equipos; k++) unidades.push({ h, g, on: k < c.senal }); });
    unidades.sort((a, b) => b.on - a.on);
    return { g, nombre: TIPO[g], unidades,
             equipos: unidades.length, senal: unidades.filter(u => u.on).length,
             estudios: suma(hosp, h => h.porTipo.get(g)?.estudios || 0),
             hospitales: con };
  }).filter(t => t.equipos > 0);

  const m = {
    hosp, porId, tipos,
    fecha: d.actualizado ? aFecha(d.actualizado) : null,
    equipos: suma(hosp, h => h.equipos), senal: suma(hosp, h => h.senal),
    estudios: suma(hosp, h => h.estudios), imagenes: suma(hosp, h => h.imagenes),
    atienden: hosp.filter(h => h.atiende).length,
  };
  m.revisar = paraRevisar(m);
  return m;
}

/* Lo que alguien tendría que mirar hoy. Tres cosas como máximo. */
function paraRevisar(m) {
  const xs = [];
  const sinPacs = m.hosp.filter(h => !h.pacs);
  if (sinPacs.length) xs.push({
    nivel: "rojo", t: listar(sinPacs.map(h => h.corto)),
    s: `Sin conexión con su servidor de imágenes · ${pl(suma(sinPacs, h => h.estudios), "estudio", "estudios")} hasta el corte`,
    ids: sinPacs.map(h => h.id) });

  const sinEstudios = m.hosp.filter(h => h.pacs && !h.atiende);
  if (sinEstudios.length) xs.push({
    nivel: "rojo", t: listar(sinEstudios.map(h => h.corto)),
    s: sinEstudios.length === 1 ? "No registra estudios hoy" : "No registran estudios hoy",
    ids: sinEstudios.map(h => h.id) });

  const tiposCero = m.tipos.filter(t => t.senal === 0);
  if (tiposCero.length) {
    const hs = new Set(tiposCero.flatMap(t => t.hospitales.map(h => h.id)));
    xs.push({ nivel: "rojo", t: listar(tiposCero.map(t => t.nombre)),
      s: `Ningún equipo en línea · ${pl(suma(tiposCero, t => t.equipos), "equipo", "equipos")} en ${pl(hs.size, "hospital", "hospitales")}`,
      ids: [...hs] });
  }

  const hospCero = m.hosp.filter(h => h.pacs && h.atiende && h.equipos > 0 && h.senal === 0);
  if (hospCero.length) xs.push({
    nivel: "rojo", t: listar(hospCero.map(h => h.corto)),
    s: `${hospCero.length === 1 ? "Atiende" : "Atienden"}, pero ningún equipo en línea · ${pl(suma(hospCero, h => h.equipos), "equipo", "equipos")}`,
    ids: hospCero.map(h => h.id) });

  const peor = m.hosp.filter(h => h.pacs && h.atiende && h.senal > 0 && h.sin > 0).sort((a, b) => b.sin - a.sin)[0];
  if (peor) xs.push({ nivel: "ambar", t: peor.corto,
    s: `${num(peor.sin)} de ${pl(peor.equipos, "equipo", "equipos")} sin señal`, ids: [peor.id] });

  return xs.slice(0, 3);
}

/* ------------------------------------------------------------------
   Pintado
------------------------------------------------------------------ */
let M = null;

function pintarVivo() {
  const el = $("#vivo"), t = $("#vivo-t");
  if (!M?.fecha) return;
  const min = (Date.now() - M.fecha.getTime()) / 60000;
  const viejo = min > VIGENCIA_MIN;
  el.className = "vivo" + (viejo ? " viejo" : "");
  t.textContent = viejo
    ? `Datos de las ${hora(M.fecha)} · sin actualizar ${haceCuanto(M.fecha)}`
    : `Datos de las ${hora(M.fecha)} · ${haceCuanto(M.fecha)}`;
  $("#sub").textContent = ` · ${diaLargo(M.fecha)}`;
}

function pintarHoy(m) {
  const n = m.hosp.length;
  const barras = m.hosp.map(h =>
    `<i class="${h.atiende ? "on" : "no"}" data-h="${esc(h.id)}" data-tip="${esc(h.corto)}: ${h.atiende ? `${num(h.estudios)} estudios hoy` : "sin estudios hoy"}"></i>`).join("");
  const segs = Array.from({ length: m.equipos }, (_, k) => `<i${k < m.senal ? ' class="on"' : ""}></i>`).join("");
  const rev = m.revisar.length
    ? `<div class="rv">${m.revisar.map((r, i) => `
        <button class="rv-i n-${r.nivel}" data-rev="${i}">
          <span class="rv-m" aria-hidden="true">!</span>
          <span class="rv-t">${esc(r.t)}</span>
          <span class="rv-s">${esc(r.s)}</span>
        </button>`).join("")}</div>`
    : `<div class="rv-ok"><i class="pt on"></i>Sin novedades: todo en línea</div>`;

  $("#hoy").innerHTML = `
    <div class="h-c">
      <div class="h-e">Hospitales atendiendo</div>
      <div class="h-n">${num(m.atienden)}<small>de ${num(n)}</small></div>
      <div class="h-g">${barras}</div>
    </div>
    <div class="h-c">
      <div class="h-e">Estudios hoy</div>
      <div class="h-n">${num(m.estudios)}</div>
      <div class="h-s">${num(m.imagenes)} imágenes</div>
    </div>
    <div class="h-c">
      <div class="h-e">Equipos en línea</div>
      <div class="h-n">${num(m.senal)}<small>de ${num(m.equipos)}</small></div>
      <div class="h-g" data-tip="${pl(m.equipos - m.senal, "equipo sin señal", "equipos sin señal")}">${segs}</div>
    </div>
    <div class="h-c revisar">
      <div class="h-e">Para revisar</div>
      ${rev}
    </div>`;
}

function pintarLista(m) {
  const max = Math.max(1, ...m.hosp.map(h => h.estudios));
  $("#lista").innerHTML = `
    <div class="l-cab"><span>Hospital</span><span>Equipos en línea</span><span></span><span>Estudios hoy</span></div>
    ${m.hosp.map(h => `
      <button class="fila n-${h.nivel}" data-h="${esc(h.id)}" data-hosp="${esc(h.id)}" aria-label="${esc(h.nombre)}: ${esc(h.estado)}, ${num(h.estudios)} estudios hoy">
        <span class="f-n"><i class="sem"></i><span>${esc(h.corto)}</span></span>
        ${puntos(h.senal, h.equipos)}
        <span class="f-c"><b>${num(h.senal)}</b> de ${num(h.equipos)}</span>
        <span class="f-e"><b>${num(h.estudios)}</b><span class="bar"><i style="width:${(h.estudios / max * 100).toFixed(1)}%"></i></span></span>
      </button>`).join("")}`;
}

/* Dos columnas gruesas: mes anterior y este mes. `tope` es el valor que llena la columna. */
function columnas(clase, titulo, antes, ahora, tope, c) {
  const f = v => (tope > 0 ? Math.max(0, Math.min(1, v / tope)) * 100 : 0).toFixed(1);
  const dif = ahora - antes, pct = clase === "es" && antes > 0;
  const pildora = dif === 0 ? '<span class="g-d igual">igual</span>'
    : `<span class="g-d${clase === "eq" ? (dif > 0 ? " sube" : " baja") : ""}">${dif > 0 ? "+" : "−"}${pct ? `${Math.abs(Math.round(dif / antes * 100))} %` : num(Math.abs(dif))}</span>`;
  const detalle = clase === "eq" ? ` de ${num(tope)} equipos en línea, en promedio` : " estudios por día, en promedio";
  const col = (cls, corto, largo, v) => `
    <div class="col ${cls}" data-tip="${esc(largo)}: ${num(v)}${detalle}">
      <div class="col-p${clase === "eq" ? " pista" : ""}"><b style="bottom:calc(${f(v)}% + .35rem)">${num(v)}</b><i style="height:${f(v)}%"></i></div>
      <span>${esc(corto)}</span>
    </div>`;
  return `<div class="g ${clase}">
      <div class="g-t"><span>${titulo}</span>${pildora}</div>
      <div class="g-c">${col("ant", c.nAnt, c.lAnt, antes)}${col("act", c.nAct, c.lAct, ahora)}</div>
    </div>`;
}

function pintarTipos(m) {
  const c = comparacion();
  const r = v => Math.round(v || 0);
  const todos = { g: "TODO", nombre: "Todos los equipos", equipos: m.equipos, senal: m.senal, estudios: m.estudios,
                  unidades: m.tipos.flatMap(t => t.unidades).sort((a, b) => b.on - a.on) };
  const meses = t => {
    if (!c) return null;
    if (t.g === "TODO") {
      const gs = Object.keys(c.act.tipos).filter(g => g !== "TODO");
      const tot = (mes, k) => mes.tipos.TODO ? mes.tipos.TODO[k] : suma(gs, g => mes.tipos[g]?.[k] || 0);
      return { eq: tot(c.act, "eq"), eA: r(tot(c.ant, "enLinea")), eC: r(tot(c.act, "enLinea")), sA: r(tot(c.ant, "estDia")), sC: r(tot(c.act, "estDia")) };
    }
    const a = c.ant.tipos[t.g], x = c.act.tipos[t.g];
    if (!a || !x) return null;
    return { eq: x.eq, eA: r(a.enLinea), eC: r(x.enLinea), sA: r(a.estDia), sC: r(x.estDia) };
  };

  const tarjeta = t => {
    const k = meses(t);
    return `
    <article class="tipo${t.senal === 0 ? " cero" : ""}${k ? "" : " solo"}">
      <div class="t-dat">
        <div class="t-cab"><span class="t-i">${dibujo(t.g)}</span><h3>${esc(t.nombre)}</h3></div>
        <div class="t-n">${num(t.senal)}<small>de ${num(t.equipos)} en línea</small></div>
        <div class="t-u${t.g === "TODO" ? " chicos" : ""}">${t.unidades.map(u =>
          `<i class="${t.g === "TODO" ? "pt" : "u"}${u.on ? " on" : ""}" data-h="${esc(u.h.id)}" data-tip="${esc(u.h.corto)} · ${esc(TIPO[u.g])} · ${u.on ? "en línea" : "sin señal"}">${t.g === "TODO" ? "" : dibujo(u.g)}</i>`).join("")}</div>
        <div class="t-e"><b>${num(t.estudios)}</b>${t.estudios === 1 ? "estudio" : "estudios"} hoy</div>
      </div>
      ${k ? `<div class="t-gra">
        ${columnas("eq", "Equipos en línea", k.eA, k.eC, k.eq, c)}
        ${columnas("es", "Estudios por día", k.sA, k.sC, Math.max(k.sA, k.sC), c)}
      </div>` : ""}
    </article>`;
  };

  const sub = c
    ? `<span class="t-sub">Hoy, y promedio de ${esc(c.lAnt)} frente a ${esc(c.lAct)}${c.alcance ? ` (${c.alcance})` : ""}</span>
       ${c.simulado ? `<span class="m-ej">Ejemplo: los datos de ${esc(c.lAnt)} son simulados. El registro real empezó el ${c.act.desde} de ${esc(c.lAct)}.</span>` : ""}`
    : "";
  $("#tipos").innerHTML = `
    <div class="t-top"><h2>Equipos por tipo</h2>${sub}</div>
    <div class="t-g">${[...m.tipos, todos].map(tarjeta).join("")}</div>`;
}

/* ---------- Mapa ---------- */
let MAPA = null, CAPA = null, ENCUADRADO = false;
const MARCAS = new Map();
const tamPin = () => Math.round(parseFloat(getComputedStyle(document.documentElement).fontSize) * 2.6);

function htmlPin(h) {
  const C = 2 * Math.PI * 17, f = h.equipos ? h.senal / h.equipos : 0;
  const arco = f > 0
    ? `<circle class="aro-v" cx="23" cy="23" r="17" stroke-dasharray="${(f * C).toFixed(1)} ${C.toFixed(1)}" transform="rotate(-90 23 23)"/>` : "";
  const latido = h.nivel === "rojo" ? '<circle class="latido" cx="23" cy="23" r="21"/>' : "";
  return `<svg class="n-${h.nivel}" viewBox="0 0 46 46" aria-hidden="true">${latido}<circle class="aro-f" cx="23" cy="23" r="21"/><circle class="aro-p" cx="23" cy="23" r="17"/>${arco}<text x="23" y="27.2" text-anchor="middle">${h.senal}/${h.equipos}</text></svg><span class="pin-n">${esc(h.corto)}</span>`;
}

function encuadrar() {
  if (!MAPA || !M?.hosp.length) return;
  MAPA.invalidateSize();
  const ancho = MAPA.getSize().x;
  MAPA.fitBounds(L.latLngBounds(M.hosp.map(h => [h.lat, h.lon])),
    { paddingTopLeft: [ancho < 600 ? 48 : 60, 50], paddingBottomRight: [ancho < 600 ? 110 : Math.max(90, ancho * 0.19), 50], maxZoom: 13.5, animate: false });
  separarPuntos(); ubicarEtiquetas();
}

/* Dos hospitales muy cercanos se taparían: se separan lo justo para que ambos se vean. */
function separarPuntos() {
  if (!MAPA) return;
  const dmin = tamPin() * 1.04;
  const ps = [...MARCAS.values()].map(mk => ({ mk, o: MAPA.latLngToContainerPoint(mk.origen) }));
  ps.forEach(p => { p.x = p.o.x; p.y = p.o.y; });
  for (let vuelta = 0; vuelta < 12; vuelta++) {
    let movio = false;
    for (let a = 0; a < ps.length; a++) for (let b = a + 1; b < ps.length; b++) {
      let dx = ps[b].x - ps[a].x, dy = ps[b].y - ps[a].y, dist = Math.hypot(dx, dy);
      if (dist >= dmin) continue;
      if (dist < 0.01) { dx = 1; dy = 0; dist = 1; }
      const e = (dmin - dist) / 2 / dist;
      ps[a].x -= dx * e; ps[a].y -= dy * e; ps[b].x += dx * e; ps[b].y += dy * e; movio = true;
    }
    if (!movio) break;
  }
  ps.forEach(p => p.mk.setLatLng(MAPA.containerPointToLatLng([p.x, p.y])));
}

/* Cada nombre va al lado del punto donde no tape a otro punto ni a otro nombre. */
function ubicarEtiquetas() {
  if (!MAPA) return;
  const r = tamPin() / 2, g = 4;
  const items = [...MARCAS.values()].map(mk => {
    const el = mk.getElement(); if (!el) return null;
    const et = el.querySelector(".pin-n");
    return { el, p: MAPA.latLngToContainerPoint(mk.getLatLng()), w: et.offsetWidth, h: et.offsetHeight };
  }).filter(Boolean);
  const cajas = items.map(i => ({ x0: i.p.x - r, y0: i.p.y - r, x1: i.p.x + r, y1: i.p.y + r, de: i }));
  const lienzo = MAPA.getSize();
  const choca = (c, de) => c.x0 < 6 || c.y0 < 6 || c.x1 > lienzo.x - 6 || c.y1 > lienzo.y - 6 ||
    cajas.some(k => k.de !== de && c.x0 < k.x1 && c.x1 > k.x0 && c.y0 < k.y1 && c.y1 > k.y0);
  items.forEach(i => {
    const { p, w, h } = i;
    const cand = {
      d: { x0: p.x + r + g, y0: p.y - h / 2, x1: p.x + r + g + w, y1: p.y + h / 2 },
      i: { x0: p.x - r - g - w, y0: p.y - h / 2, x1: p.x - r - g, y1: p.y + h / 2 },
      b: { x0: p.x - w / 2, y0: p.y + r + 2, x1: p.x + w / 2, y1: p.y + r + 2 + h },
      a: { x0: p.x - w / 2, y0: p.y - r - 2 - h, x1: p.x + w / 2, y1: p.y - r - 2 },
    };
    const q = r * 0.76;                       // esquina del punto, para las diagonales
    cand.da = { x0: p.x + q, y0: p.y - q - h, x1: p.x + q + w, y1: p.y - q };
    cand.db = { x0: p.x + q, y0: p.y + q, x1: p.x + q + w, y1: p.y + q + h };
    cand.ia = { x0: p.x - q - w, y0: p.y - q - h, x1: p.x - q, y1: p.y - q };
    cand.ib = { x0: p.x - q - w, y0: p.y + q, x1: p.x - q, y1: p.y + q + h };
    const dir = ["d", "i", "b", "a", "da", "db", "ia", "ib"].find(k => !choca(cand[k], i)) || "x";
    i.el.dataset.dir = dir;                   // "x": no cabe; el nombre aparece al señalar el punto
    if (dir !== "x") cajas.push({ ...cand[dir], de: null });
  });
}

function pintarMapa(m) {
  const cont = $("#mapa");
  if (!window.L) { cont.innerHTML = '<p class="vacio">No se pudo cargar el mapa.</p>'; return; }
  if (!MAPA) {
    MAPA = L.map(cont, { zoomControl: false, scrollWheelZoom: false, zoomSnap: 0.25, zoomDelta: 0.5 });
    L.control.zoom({ position: "bottomleft" }).addTo(MAPA);
    const esri = "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/";
    L.tileLayer(`${esri}World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}`,
      { maxZoom: 16, attribution: "Esri · HERE · Garmin · © OpenStreetMap" }).addTo(MAPA);
    L.tileLayer(`${esri}World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}`, { maxZoom: 16, opacity: 0.55 }).addTo(MAPA);
    CAPA = L.layerGroup().addTo(MAPA);
    MAPA.on("zoomend", () => { separarPuntos(); ubicarEtiquetas(); });
    MAPA.on("moveend", ubicarEtiquetas);
    let espera = 0;
    new ResizeObserver(() => { clearTimeout(espera); espera = setTimeout(encuadrar, 120); }).observe(cont);
  }
  CAPA.clearLayers(); MARCAS.clear();
  const t = tamPin();
  m.hosp.forEach(h => {
    if (!Number.isFinite(h.lat) || !Number.isFinite(h.lon)) return;
    const mk = L.marker([h.lat, h.lon], {
      icon: L.divIcon({ className: "pin", html: htmlPin(h), iconSize: [t, t], iconAnchor: [t / 2, t / 2] }),
      alt: `${h.nombre}: ${h.estado}`, riseOnHover: true, zIndexOffset: PESO[h.nivel] * 100,
    }).addTo(CAPA);
    mk.origen = L.latLng(h.lat, h.lon);
    mk.on("click", () => abrirHospital(h.id));
    mk.on("mouseover", () => enfocar([h.id]));
    mk.on("mouseout", () => enfocar(null));
    const el = mk.getElement();
    if (el) { el.dataset.h = h.id; el.dataset.dir = "d"; }
    MARCAS.set(h.id, mk);
  });
  if (!ENCUADRADO) { ENCUADRADO = true; encuadrar(); } else { separarPuntos(); ubicarEtiquetas(); }
  aplicarFoco();
}

/* ------------------------------------------------------------------
   Mes anterior y este mes, por tipo de equipo.
   Sale del resumen diario que va guardando scripts/snapshot.mjs:
     - equipos en línea: promedio de todas las capturas del mes
     - estudios por día: promedio de los días del mes (el día en curso
       solo cuenta si todavía no hay ningún día completo)
------------------------------------------------------------------ */
let DIARIO = null, EJEMPLO = null;
const claveDia = d => new Intl.DateTimeFormat("en-CA", { timeZone: ZONA }).format(d);
const mesPrevio = clave => { const [a, m] = clave.split("-").map(Number); return m === 1 ? `${a - 1}-12` : `${a}-${String(m - 1).padStart(2, "0")}`; };
const nombreMes = (clave, largo) => { const [a, m] = clave.split("-").map(Number);
  return new Date(Date.UTC(a, m - 1, 15)).toLocaleDateString("es-PE", { month: largo ? "long" : "short", timeZone: "UTC" }).replace(".", "").toLowerCase(); };

function resumenMes(clave, hoy) {
  const dias = (DIARIO || []).filter(x => String(x.d).startsWith(clave) && x.n > 0).sort((a, b) => a.d.localeCompare(b.d));
  if (!dias.length) return null;
  const completos = dias.filter(x => x.d !== hoy);
  const paraEstudios = completos.length ? completos : dias;
  const tipos = {};
  [...ORDEN, "TODO"].forEach(g => {
    const con = dias.filter(x => x.tipos?.[g]);
    if (!con.length) return;
    const ce = paraEstudios.filter(x => x.tipos?.[g]);
    tipos[g] = { eq: con.at(-1).tipos[g].eq,
                 enLinea: suma(con, x => x.tipos[g].op) / suma(con, x => x.n),
                 estDia: ce.length ? suma(ce, x => x.tipos[g].est) / ce.length : 0 };
  });
  return { clave, tipos, dias: dias.length, desde: Number(dias[0].d.slice(8)), hasta: Number(dias.at(-1).d.slice(8)) };
}

/* Los dos meses a comparar, o null si todavía no hay con qué. */
function comparacion() {
  if (!M?.fecha || !DIARIO) return null;
  const hoy = claveDia(M.fecha), cAct = hoy.slice(0, 7), cAnt = mesPrevio(cAct);
  const act = resumenMes(cAct, hoy);
  if (!act) return null;
  let ant = resumenMes(cAnt, hoy), simulado = false;
  if (!ant && EJEMPLO?.mes === cAnt && EJEMPLO.tipos) { ant = { clave: cAnt, tipos: EJEMPLO.tipos }; simulado = true; }
  if (!ant) return null;
  return { act, ant, simulado,
           nAnt: nombreMes(cAnt), nAct: nombreMes(cAct), lAnt: nombreMes(cAnt, true), lAct: nombreMes(cAct, true),
           alcance: act.dias === 1 ? `solo el día ${act.desde}` : act.desde > 1 ? `desde el día ${act.desde}` : "" };
}

async function leerOpcional(url) {
  if (!url) return null;
  try { const r = await fetch(`${url}?t=${Date.now()}`, { cache: "no-store" }); return r.ok ? await r.json() : null; }
  catch { return null; }
}

function pintar(d) {
  M = construir(d);
  FIJO = null; PASO = null;
  if (!M.hosp.length) { $("#hoy").innerHTML = '<p class="vacio">La fuente no trae hospitales.</p>'; return; }
  pintarVivo(); pintarHoy(M); pintarLista(M); pintarTipos(M); pintarMapa(M);
}

/* ------------------------------------------------------------------
   Detalle de un hospital
------------------------------------------------------------------ */
function abrirHospital(id) {
  const h = M?.porId.get(String(id)); if (!h) return;
  const filas = h.tipos.map(c => {
    const sinEq = c.equipos === 0;
    return `
      <div class="c-f${sinEq ? " sin-eq" : c.senal === 0 ? " cero" : ""}">
        <span class="t-i">${dibujo(c.g)}</span>
        <h3>${esc(c.nombre)}</h3>
        <span class="c-es"><b>${num(c.estudios)}</b>${c.estudios === 1 ? "estudio" : "estudios"} hoy</span>
        <span class="c-u">${sinEq ? "Sin equipos registrados en el monitoreo"
          : `${puntos(c.senal, c.equipos)}${num(c.senal)} de ${num(c.equipos)} en línea`}</span>
      </div>`;
  }).join("");
  const dlg = $("#detalle");
  dlg.innerHTML = `
    <div class="c-in">
      <button class="c-x" data-cerrar aria-label="Cerrar">×</button>
      <span class="c-est n-${h.nivel}"><i></i>${esc(h.estado)}</span>
      <h2>${esc(h.nombre)}</h2>
      <div class="c-d">
        <div><div class="h-e">Estudios hoy</div><div class="h-n">${num(h.estudios)}</div><div class="h-s">${num(h.imagenes)} imágenes</div></div>
        <div><div class="h-e">Equipos en línea</div><div class="h-n">${num(h.senal)}<small>de ${num(h.equipos)}</small></div></div>
      </div>
      <div class="c-t">${filas || '<p class="c-nota">La fuente no trae el desglose por tipo de equipo.</p>'}</div>
      <p class="c-nota">Servidor de imágenes (PACS): ${h.pacs ? "conectado" : "sin conexión"}.</p>
    </div>`;
  if (!dlg.open) dlg.showModal();
  dlg.scrollTop = 0;
}

/* ------------------------------------------------------------------
   Interacción
------------------------------------------------------------------ */
let FIJO = null, PASO = null;   // foco fijado con un clic / foco de paso con el cursor

function aplicarFoco() {
  const ids = PASO || FIJO;
  const set = ids ? new Set(ids.map(String)) : null;
  $("#app").classList.toggle("foco", !!set);
  document.querySelectorAll("[data-h]").forEach(el => el.classList.toggle("en-foco", !!set && set.has(el.dataset.h)));
}
function enfocar(ids) { PASO = ids; aplicarFoco(); }

document.addEventListener("click", e => {
  if (e.target.closest("[data-cerrar]")) { $("#detalle").close(); return; }
  if (e.target === $("#detalle")) { $("#detalle").close(); return; }      // clic fuera del panel
  const rev = e.target.closest("[data-rev]");
  if (rev) {
    const r = M?.revisar[Number(rev.dataset.rev)];
    const ya = rev.classList.contains("fijo");
    document.querySelectorAll(".rv-i.fijo").forEach(x => x.classList.remove("fijo"));
    FIJO = ya || !r ? null : r.ids; rev.classList.toggle("fijo", !ya && !!r);
    aplicarFoco(); return;
  }
  const fila = e.target.closest("[data-hosp]");
  if (fila) { abrirHospital(fila.dataset.hosp); return; }
  const unidad = e.target.closest(".u[data-h]");
  if (unidad) abrirHospital(unidad.dataset.h);
});

document.addEventListener("mouseover", e => {
  const rev = e.target.closest("[data-rev]");
  if (rev) { enfocar(M?.revisar[Number(rev.dataset.rev)]?.ids || null); return; }
  const el = e.target.closest(".fila[data-h], .u[data-h], .h-g i[data-h]");
  if (el) enfocar([el.dataset.h]);
});
document.addEventListener("mouseout", e => {
  if (e.target.closest("[data-rev], .fila[data-h], .u[data-h], .h-g i[data-h]")) enfocar(null);
});

/* etiqueta flotante */
const TIP = $("#tip");
document.addEventListener("mousemove", e => {
  const el = e.target.closest?.("[data-tip]");
  if (!el) { TIP.hidden = true; return; }
  TIP.textContent = el.dataset.tip; TIP.hidden = false;
  const w = TIP.offsetWidth, h = TIP.offsetHeight;
  TIP.style.left = Math.min(window.innerWidth - w - 8, Math.max(8, e.clientX + 14)) + "px";
  TIP.style.top = (e.clientY + h + 24 > window.innerHeight ? e.clientY - h - 12 : e.clientY + 18) + "px";
});

/* ------------------------------------------------------------------
   Lectura periódica. Si falla, se conserva lo último que se vio.
------------------------------------------------------------------ */
async function refrescar() {
  try {
    const r = await fetch(`${FUENTE}${FUENTE.includes("?") ? "&" : "?"}t=${Date.now()}`, { cache: "no-store" });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const [diario, ejemplo] = await Promise.all([leerOpcional(FUENTE_DIARIO), EJEMPLO ? EJEMPLO : leerOpcional(FUENTE_EJEMPLO)]);
    if (Array.isArray(diario)) DIARIO = diario;
    if (ejemplo) EJEMPLO = ejemplo;
    pintar(await r.json());
  } catch (err) {
    console.error("No se pudo leer la fuente:", err);
    if (!M) {
      $("#vivo").className = "vivo error";
      $("#vivo-t").textContent = "No se pudieron leer los datos";
    }
  }
}

refrescar();
setInterval(refrescar, REFRESCO_MS);
setInterval(pintarVivo, 30_000);
