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

const NIVEL = {
  ok:    { txt: "Operando",            peso: 0 },
  fuera: { txt: "Fuera del monitoreo", peso: 0 },
  obs:   { txt: "Con observación",     peso: 1 },
  ver:   { txt: "Por verificar",       peso: 2 },
};
const NIVEL_HOSP = { ok: "Operando", obs: "Con observaciones", ver: "Por verificar" };

/* ------------------------------------------------------------------
   Utilidades de texto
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
const ico = n => `<span class="ico i-${n}" aria-hidden="true"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${GLIFO[n] || GLIFO.fuera}</svg></span>`;

/* ------------------------------------------------------------------
   Fechas (siempre en hora de Lima)
------------------------------------------------------------------ */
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
    case "ok":      return `Operando con normalidad: ${est} hoy y ${c.equipos === 1 ? "su equipo envía señal" : `sus ${num(c.equipos)} equipos envían señal`}.`;
    case "parcial": return `Está atendiendo (${est} hoy), pero solo ${num(c.senal)} de ${eq} ${c.senal === 1 ? "envía" : "envían"} señal.`;
    case "ciego":   return `Está atendiendo (${est} hoy), pero ${c.equipos === 1 ? "su equipo no envía" : `ninguno de sus ${num(c.equipos)} equipos envía`} señal. El problema es de conexión del monitoreo, no del servicio.`;
    case "sinuso":  return `${c.senal === c.equipos ? "Sus equipos tienen señal" : `${num(c.senal)} de ${eq} con señal`}, pero no registra estudios hoy.`;
    case "apagado": return `Sin señal (${eq}) y sin estudios hoy. Conviene confirmar si el servicio está detenido o si el equipo aún no está conectado al monitoreo.`;
    case "fuera":   return `${est} hoy, hechos con equipos que no están registrados en el monitoreo.`;
    default:        return "";
  }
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
    for (const c of h.mapa.values()) {
      const e = evaluar(c, hayDesglose);
      if (!e) { h.mapa.delete(c.g); continue; }
      Object.assign(c, e, { hosp: h });
      c.frase = fraseServicio(c);
    }
    h.servicios = ORDEN.map(g => h.mapa.get(g)).filter(Boolean);
    const peor = Math.max(0, ...h.servicios.map(c => NIVEL[c.nivel].peso));
    h.nivel = (!h.pacs || h.estudios === 0 || peor === 2) ? "ver" : peor === 1 ? "obs" : "ok";
    h.motivo = motivoHospital(h);
  }

  // totales por servicio (para el gráfico de producción)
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
    hosp: [...hosp].sort((a, b) => NIVEL_PESO[b.nivel] - NIVEL_PESO[a.nivel] || b.estudios - a.estudios),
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
  };
  m.pctSenal = m.equipos ? Math.round(m.senal / m.equipos * 100) : 0;
  m.tono = (m.atendiendo < m.nHosp || m.sinPacs.length) ? "ver"
         : (m.porVerificar.length || m.pctSenal < 80) ? "obs" : "ok";
  return m;
}
const NIVEL_PESO = { ok: 0, obs: 1, ver: 2 };

function motivoHospital(h) {
  if (!h.pacs) return "Sin comunicación con su servidor de imágenes (PACS)";
  if (h.estudios === 0) return "No registra estudios hoy";
  const ver = h.servicios.filter(c => c.nivel === "ver");
  if (ver.length) return `Por verificar: ${listar(ver.map(c => c.nombre.toLowerCase()))}`;
  const sinSenal = h.equipos - h.senal;
  if (h.nivel === "obs") {
    if (sinSenal > 0) return `Atiende; ${pl(sinSenal, "equipo sin señal", "equipos sin señal")}`;
    const quieto = h.servicios.filter(c => c.motivo === "sinuso");
    return `Atiende; ${listar(quieto.map(c => c.nombre.toLowerCase()))} sin estudios hoy`;
  }
  return "Atiende y todos sus equipos monitoreados envían señal";
}

/* ------------------------------------------------------------------
   Pintado
------------------------------------------------------------------ */
let M = null;          // modelo vigente
let HIST = [];         // capturas anteriores (para la tendencia del día)

function pintarFrescura() {
  if (!M) return;
  const edadMin = (Date.now() - M.fecha.getTime()) / 60000;
  const viejo = edadMin > VIGENCIA_MIN;
  const mismoDia = diaClave(M.fecha) === diaClave(new Date());
  $("#fresco-t").textContent = mismoDia
    ? `Datos de las ${hora(M.fecha)} · ${haceCuanto(M.fecha)}`
    : `Datos del ${diaLargo(M.fecha)}, ${hora(M.fecha)}`;
  $("#pulso").className = "pulso" + (viejo ? " viejo" : "");

  const avisos = [];
  if (M.aviso) avisos.push(esc(M.aviso));
  if (viejo) avisos.push(`<strong>Estos datos no son de este momento:</strong> corresponden al ${esc(diaLargo(M.fecha))} a las ${esc(hora(M.fecha))} (${esc(haceCuanto(M.fecha))}). Donde dice «hoy», léase ese día.`);
  $("#aviso").innerHTML = avisos.map(a => `<div class="aviso">${a}</div>`).join("");
}

function pintarHero(m) {
  const a = m.atendiendo === m.nHosp
    ? `Los ${num(m.nHosp)} hospitales están atendiendo`
    : `${num(m.atendiendo)} de ${num(m.nHosp)} hospitales están atendiendo`;
  const b = m.pctSenal < 80
    ? `, pero el monitoreo solo recibe señal de ${num(m.senal)} de sus ${num(m.equipos)} equipos.`
    : ` y ${num(m.senal)} de sus ${num(m.equipos)} equipos envían señal.`;
  $("#hero").dataset.tono = m.tono;
  $("#hero-ceja").textContent = `Resumen · ${diaLargo(m.fecha)}, ${hora(m.fecha)}`;
  $("#hero-t").textContent = a + b;

  const partes = [`Hoy van <strong>${pl(m.estudios, "estudio", "estudios")} de imágenes</strong>.`];
  if (m.sinPacs.length) {
    partes.push(`<strong>${esc(listar(m.sinPacs.map(h => h.corto)))}</strong> no ${m.sinPacs.length === 1 ? "responde" : "responden"} desde su servidor de imágenes.`);
  }
  partes.push(m.porVerificar.length
    ? `<strong>${pl(m.porVerificar.length, "servicio necesita", "servicios necesitan")} verificación</strong> en ${pl(m.hospVerificar, "hospital", "hospitales")}: no tienen señal ni estudios hoy.`
    : "Ningún servicio monitoreado está sin señal y sin estudios.");
  $("#hero-s").innerHTML = partes.join(" ");

  // los hospitales repartidos por estado, de lo más urgente a lo que está bien
  $("#hero-estados").innerHTML = ["ver", "obs", "ok"].map(n => {
    const k = m.hosp.filter(h => h.nivel === n).length;
    return `<li${k ? "" : ' class="cero"'}>${ico(n)}<b>${num(k)}</b><span>${NIVEL_HOSP[n].toLowerCase()}</span></li>`;
  }).join("");
}

function chispa(clave, etiqueta) {
  const dia = diaClave(M.fecha);
  const pts = HIST.filter(p => diaClave(p.fecha) === dia && Number.isFinite(p[clave]));
  if (pts.length < 3) return "";
  const W = 120, H = 28, P = 4;
  const vs = pts.map(p => p[clave]), min = Math.min(...vs), max = Math.max(...vs);
  const t0 = pts[0].fecha.getTime(), t1 = pts.at(-1).fecha.getTime();
  const x = p => P + (W - 2 * P) * (t1 === t0 ? 1 : (p.fecha.getTime() - t0) / (t1 - t0));
  const y = v => (max === min ? H / 2 : H - P - (H - 2 * P) * (v - min) / (max - min));
  const linea = pts.map(p => `${x(p).toFixed(1)},${y(p[clave]).toFixed(1)}`).join(" ");
  const u = pts.at(-1);
  const tip = `${etiqueta} hoy: de ${num(pts[0][clave])} (${hora(pts[0].fecha)}) a ${num(u[clave])} (${hora(u.fecha)}). Mínimo ${num(min)}, máximo ${num(max)}.`;
  return `<div class="chispa" tabindex="0" data-tip="${esc(tip)}">
    <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(tip)}">
      <polyline points="${linea}" fill="none" stroke="var(--linea-2)" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>
      <circle cx="${x(u).toFixed(1)}" cy="${y(u[clave]).toFixed(1)}" r="4" fill="var(--serie)" stroke="var(--sup)" stroke-width="2"/>
    </svg><span>desde las ${esc(hora(pts[0].fecha))}</span></div>`;
}

function pintarKpis(m) {
  const colorSenal = m.pctSenal >= 80 ? "var(--ok)" : m.pctSenal >= 50 ? "var(--obs)" : "var(--ver)";
  const nivelSenal = m.pctSenal >= 80 ? "ok" : m.pctSenal >= 50 ? "obs" : "ver";
  const todos = m.atendiendo === m.nHosp;
  const nVer = m.porVerificar.length;
  $("#kpis").innerHTML = `
    <article class="kpi">
      <div class="kpi-r">Hospitales atendiendo</div>
      <div class="kpi-v">${num(m.atendiendo)} <small>de ${num(m.nHosp)}</small></div>
      <div class="kpi-n">${ico(todos ? "ok" : "ver")}<span>${todos ? "Todos registran estudios hoy" : `${pl(m.nHosp - m.atendiendo, "hospital", "hospitales")} sin estudios hoy`}</span></div>
    </article>
    <article class="kpi">
      <div class="kpi-r">Estudios realizados hoy</div>
      <div class="kpi-v">${num(m.estudios)}</div>
      <div class="kpi-n">${num(m.imagenes)} imágenes generadas</div>
      <div class="kpi-pie">${chispa("est", "Estudios")}</div>
    </article>
    <article class="kpi">
      <div class="kpi-r">Equipos con señal</div>
      <div class="kpi-v">${num(m.senal)} <small>de ${num(m.equipos)}</small></div>
      <div class="kpi-n">${ico(nivelSenal)}<span>${num(m.pctSenal)}% · ${pl(m.equipos - m.senal, "equipo", "equipos")} sin señal</span></div>
      <div class="kpi-pie"><div class="medidor" style="--m:${colorSenal}" role="img" aria-label="${num(m.pctSenal)}% de equipos con señal"><i style="width:${m.pctSenal}%"></i></div>${chispa("op", "Equipos con señal")}</div>
    </article>
    <article class="kpi">
      <div class="kpi-r">Servicios por verificar</div>
      <div class="kpi-v">${num(nVer)}</div>
      <div class="kpi-n">${ico(nVer ? "ver" : "ok")}<span>${nVer ? `Sin señal ni estudios hoy, en ${pl(m.hospVerificar, "hospital", "hospitales")}` : "Ninguno sin señal y sin estudios"}</span></div>
    </article>`;
}

const pildoras = hs => `<div class="pildoras">${hs.map(h =>
  `<button class="pildora" type="button" data-id="${esc(h.id)}">${esc(h.corto)}</button>`).join("")}</div>`;
const itemsDe = (cs, texto) => `<ul class="items">${cs.map(c =>
  `<li><span>${esc(c.nombre)} · <button class="enlace" type="button" data-id="${esc(c.hosp.id)}">${esc(c.hosp.corto)}</button></span><span>${esc(texto(c))}</span></li>`).join("")}</ul>`;

function gruposDeAtencion(m) {
  const gs = [];

  if (m.sinPacs.length) gs.push({
    nivel: "ver",
    titulo: `${pl(m.sinPacs.length, "hospital", "hospitales")} sin comunicación con su servidor de imágenes`,
    cuerpo: `<p>No se puede confirmar su producción en este momento; sus cifras pueden estar desactualizadas.</p>${pildoras(m.sinPacs)}`,
    hacer: "Coordinar con el soporte informático del hospital.",
  });

  const sinProd = m.hosp.filter(h => h.estudios === 0 && h.pacs);
  if (sinProd.length) gs.push({
    nivel: "ver",
    titulo: `${pl(sinProd.length, "hospital no registra", "hospitales no registran")} estudios hoy`,
    cuerpo: pildoras(sinProd),
    hacer: "Confirmar con el hospital si el servicio de imágenes está atendiendo.",
  });

  // servicios sin señal y sin estudios, agrupados por tipo de servicio
  const porServicio = m.columnas.map(g => m.porVerificar.filter(c => c.g === g))
    .filter(cs => cs.length).sort((a, b) => b.length - a.length);
  for (const cs of porServicio) {
    const g = cs[0].g;
    const conServicio = m.celdas.filter(c => c.g === g && c.equipos > 0);
    const general = cs.length >= 2 && cs.length === conServicio.length;
    const eq = cs.reduce((s, c) => s + c.equipos, 0);
    gs.push({
      nivel: "ver",
      titulo: `${cs[0].nombre}: sin señal ni estudios hoy en ${pl(cs.length, "hospital", "hospitales")}`,
      cuerpo: `<p>${pl(eq, "equipo", "equipos")} en total.${general
        ? " Ocurre en <strong>todos</strong> los hospitales que tienen este servicio. Cuando pasa en todos a la vez, lo más probable es que estos equipos aún no estén conectados al monitoreo, más que una falla simultánea."
        : ""}</p>${pildoras(cs.map(c => c.hosp))}`,
      hacer: general
        ? "Confirmar con el equipo técnico si estos equipos ya fueron integrados al monitoreo."
        : "Confirmar con el hospital si el servicio está atendiendo.",
    });
  }

  const ciegos = m.celdas.filter(c => c.motivo === "ciego" || c.motivo === "parcial")
    .sort((a, b) => (a.senal / a.equipos) - (b.senal / b.equipos) || b.estudios - a.estudios);
  if (ciegos.length) gs.push({
    nivel: "obs",
    titulo: `${pl(ciegos.length, "servicio atiende", "servicios atienden")}, pero con equipos sin señal`,
    cuerpo: `<p>El servicio no está interrumpido: hay estudios hoy. Lo que falla es la comunicación del dispositivo de monitoreo.</p>${
      itemsDe(ciegos, c => `${num(c.senal)} de ${num(c.equipos)} con señal${m.hayDesglose ? ` · ${num(c.estudios)} est.` : ""}`)}`,
    hacer: "Revisar la conexión de los dispositivos de monitoreo.",
  });

  const quietos = m.celdas.filter(c => c.motivo === "sinuso");
  if (quietos.length) gs.push({
    nivel: "obs",
    titulo: `${pl(quietos.length, "servicio tiene", "servicios tienen")} señal, pero ningún estudio hoy`,
    cuerpo: itemsDe(quietos, c => `${num(c.senal)} de ${num(c.equipos)} con señal · 0 est.`),
    hacer: "Consultar si el servicio tuvo atención programada hoy.",
  });

  const fuera = m.celdas.filter(c => c.motivo === "fuera").sort((a, b) => b.estudios - a.estudios);
  if (fuera.length) {
    const est = fuera.reduce((s, c) => s + c.estudios, 0);
    const pct = m.estudios ? Math.round(est / m.estudios * 100) : 0;
    gs.push({
      nivel: "fuera",
      titulo: `${pl(est, "estudio", "estudios")} de hoy (${pct}%) se hicieron con equipos que no están en el monitoreo`,
      cuerpo: `<p>Estos servicios producen, pero sus equipos no figuran en el inventario monitoreado, así que no se puede saber su estado.</p>${
        itemsDe(fuera, c => `${num(c.estudios)} est.`)}`,
      hacer: "Evaluar la incorporación de estos equipos al monitoreo.",
    });
  }
  return gs;
}

function pintarAtencion(m) {
  const gs = gruposDeAtencion(m);
  const abiertos = new Set([...document.querySelectorAll("#atencion details[open]")].map(d => d.dataset.k));
  const primera = !document.querySelector("#atencion details");
  $("#atencion").innerHTML = gs.length ? gs.map((g, i) => {
    const k = g.titulo.replace(/\d+/g, "#");
    const abierto = primera ? i === 0 : abiertos.has(k);
    return `<details class="grupo" data-k="${esc(k)}"${abierto ? " open" : ""}>
      <summary>${ico(g.nivel)}<span class="grupo-t">${esc(g.titulo)}</span></summary>
      <div class="grupo-c">${g.cuerpo}<p class="hacer"><b>Qué hacer:</b> ${esc(g.hacer)}</p></div>
    </details>`;
  }).join("") : `<div class="vacio">${ico("ok")} Sin novedades: todos los servicios monitoreados tienen señal y producción.</div>`;
}

function pintarProduccion(m) {
  const filas = m.servicios.filter(s => s.estudios > 0 || s.equipos > 0);
  const max = Math.max(1, ...filas.map(s => s.estudios));
  $("#pr-sub").textContent = `${pl(m.estudios, "estudio", "estudios")} en total · ${num(m.imagenes)} imágenes`;
  $("#produccion").innerHTML = `<div class="barras">${filas.map(s => {
    const nota = s.equipos
      ? `${num(s.senal)} de ${pl(s.equipos, "equipo monitoreado", "equipos monitoreados")} con señal`
      : "Sin equipos en el monitoreo";
    const tip = `${s.nombre}: ${pl(s.estudios, "estudio", "estudios")} hoy. ${nota}.`;
    return `<div class="fila-b" tabindex="0" data-tip="${esc(tip)}">
      <span class="nom">${esc(s.nombre)}</span>
      <span class="pista"><i style="width:${(s.estudios / max * 82).toFixed(1)}%"></i><b>${num(s.estudios)}</b></span>
      <span class="nota">${esc(nota)}</span>
    </div>`;
  }).join("")}</div>`;
}

function htmlCelda(c, m) {
  const principal = c.motivo === "apagado" ? "Sin estudios"
                  : m.hayDesglose ? `${num(c.estudios)} est.` : NIVEL[c.nivel].txt;
  const menor = c.motivo === "fuera" ? "sin monitoreo" : `${num(c.senal)} de ${num(c.equipos)} con señal`;
  return `<span class="celda c-${c.nivel}" tabindex="0" data-tip="${esc(`${c.nombre} — ${NIVEL[c.nivel].txt}. ${c.frase}`)}">${ico(c.nivel)}<span><b>${esc(principal)}</b><small>${esc(menor)}</small></span></span>`;
}

function pintarMatriz(m) {
  $("#leyenda").innerHTML = ["ok", "obs", "ver", "fuera"].map(n => `<li>${ico(n)} ${NIVEL[n].txt}</li>`).join("");
  const max = Math.max(1, ...m.hosp.map(h => h.estudios));
  $("#matriz").innerHTML = `<table class="matriz">
    <thead><tr><th scope="col">Hospital</th>${m.columnas.map(g => `<th scope="col">${esc(SERVICIO[g])}</th>`).join("")}<th scope="col" class="num">Estudios hoy</th></tr></thead>
    <tbody>${m.hosp.map(h => `<tr>
      <th scope="row"><button class="hosp" type="button" data-id="${esc(h.id)}" aria-label="${esc(`${h.nombre}: ${NIVEL_HOSP[h.nivel]}. Ver detalle`)}">
        ${ico(h.nivel)}<span><span class="hosp-n">${esc(h.corto)}</span><span class="hosp-m">${esc(h.motivo)}<span class="solo-movil"> · ${pl(h.estudios, "estudio", "estudios")} hoy</span></span></span></button></th>
      ${m.columnas.map(g => {
        const c = h.mapa.get(g);
        return c ? `<td><span class="td-label">${esc(SERVICIO[g])}</span>${htmlCelda(c, m)}</td>`
                 : `<td class="vacia"><span class="sin" aria-label="No aplica">—</span></td>`;
      }).join("")}
      <td class="num total"><b>${num(h.estudios)}</b><i class="mini" style="width:${(h.estudios / max * 100).toFixed(0)}%"></i></td>
    </tr>`).join("")}</tbody></table>`;
}

/* ---------- detalle de un hospital ---------- */
function abrirDetalle(id) {
  const h = M?.porId.get(String(id));
  if (!h) return;
  const frase = h.nivel === "ok" ? "Atiende con normalidad y todos sus equipos monitoreados envían señal."
              : `${h.motivo}.`;
  const dlg = $("#detalle");
  dlg.innerHTML = `<div class="det">
    <div class="det-cab">
      <div>
        <span class="chip c-${h.nivel}">${ico(h.nivel)} ${NIVEL_HOSP[h.nivel]}</span><span class="det-ren">RENIPRESS ${esc(h.id)}</span>
        <h2 id="det-t">${esc(h.nombre)}</h2>
      </div>
      <button class="cerrar" type="button" data-cerrar aria-label="Cerrar">×</button>
    </div>
    <p class="det-frase">${esc(frase)}</p>
    <div class="det-datos">
      <div class="dato"><div class="k">Estudios hoy</div><div class="v">${num(h.estudios)}</div></div>
      <div class="dato"><div class="k">Equipos con señal</div><div class="v">${num(h.senal)} <small>de ${num(h.equipos)}</small></div></div>
      <div class="dato"><div class="k">Servidor de imágenes</div><div class="v"><small>${h.pacs ? "Comunicando" : "Sin comunicación"}</small></div></div>
    </div>
    <h3>Servicio por servicio</h3>
    <ul class="serv">${h.servicios.length ? h.servicios.map(c =>
      `<li>${ico(c.nivel)}<b>${esc(c.nombre)} · ${NIVEL[c.nivel].txt}</b><p>${esc(c.frase)}</p></li>`).join("")
      : "<li><span></span><p>Sin servicios registrados.</p></li>"}</ul>
  </div>`;
  if (!dlg.open) dlg.showModal();
}

/* ---------- mapa ---------- */
let MAPA = null, CAPA = null, ENCUADRADO = false;
function pintarMapa(m) {
  if (!window.L) { $("#mapa-sec").hidden = true; return; }
  if (!MAPA) {
    MAPA = L.map("mapa", { scrollWheelZoom: false, zoomSnap: 0.25 }).setView([-12.06, -77.0], 11);
    L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}",
      { maxZoom: 16, attribution: "Esri · HERE · Garmin · &copy; OpenStreetMap" }).addTo(MAPA);
    CAPA = L.layerGroup().addTo(MAPA);
  }
  CAPA.clearLayers();
  const ubicados = m.hosp.filter(h => Number.isFinite(h.lat) && Number.isFinite(h.lon));
  for (const h of ubicados) {
    const svg = `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${GLIFO[h.nivel]}</svg>`;
    L.marker([h.lat, h.lon], {
      icon: L.divIcon({ className: "", html: `<span class="pin p-${h.nivel}">${svg}</span>`, iconSize: [28, 28], iconAnchor: [14, 14] }),
      zIndexOffset: NIVEL_PESO[h.nivel] * 100, title: h.nombre, alt: `${h.nombre}: ${NIVEL_HOSP[h.nivel]}`,
    }).bindTooltip(`${esc(h.corto)}<span>${esc(NIVEL_HOSP[h.nivel])} · ${esc(pl(h.estudios, "estudio", "estudios"))} hoy</span>`,
      { direction: "top", offset: [0, -14], className: "globo" })
      .on("click", () => abrirDetalle(h.id)).addTo(CAPA);
  }
  if (!ENCUADRADO && ubicados.length) {
    MAPA.fitBounds(L.latLngBounds(ubicados.map(h => [h.lat, h.lon])), { padding: [36, 36], maxZoom: 13, animate: false });
    ENCUADRADO = true;
  }
}

function pintar(m) {
  M = m;
  pintarFrescura(); pintarHero(m); pintarKpis(m); pintarAtencion(m);
  pintarProduccion(m); pintarMatriz(m); pintarMapa(m);
  $("#pie-fuente").textContent = `Fuente: servidores de imágenes (PACS) de los establecimientos. Última captura: ${diaLargo(m.fecha)}, ${hora(m.fecha)} (hora de Lima).`;
}

/* ------------------------------------------------------------------
   Interacción
------------------------------------------------------------------ */
document.addEventListener("click", ev => {
  if (ev.target.closest("[data-cerrar]") || ev.target === $("#detalle")) { $("#detalle").close(); return; }
  const b = ev.target.closest("button[data-id]");
  if (b) abrirDetalle(b.dataset.id);
});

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
addEventListener("scroll", () => { TIP.hidden = true; }, { passive: true });

/* tema claro / oscuro: sigue al sistema hasta que la persona elige */
$("#tema").addEventListener("click", () => {
  const raiz = document.documentElement;
  const actual = raiz.dataset.tema || (matchMedia("(prefers-color-scheme: dark)").matches ? "oscuro" : "claro");
  raiz.dataset.tema = actual === "oscuro" ? "claro" : "oscuro";
  try { localStorage.setItem("tema", raiz.dataset.tema); } catch { /* sin almacenamiento */ }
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
    if (!M) {
      $("#hero-t").textContent = "No se pudo leer el estado de los hospitales.";
      $("#hero-s").textContent = "Se volverá a intentar en un minuto.";
    }
    $("#fresco-t").textContent = M ? `Sin conexión · últimos datos de las ${hora(M.fecha)}` : "Sin conexión";
    console.error("No se pudo leer la fuente de datos:", e);
  }
}

refrescar();
setInterval(refrescar, REFRESCO_MS);
setInterval(pintarFrescura, 30_000);
