# Equipos biomédicos — resumen ejecutivo (prototipo)

Prototipo de rediseño del tablero «Torre de Control» de monitoreo de equipos biomédicos.
**No es el tablero oficial.** Usa los mismos datos, presentados para quien dirige y no para quien opera.

## Qué cambia respecto del tablero actual

Mantiene la estructura del tablero oficial (cifras, mapa, hospitales y equipos por tipo), con menos datos y más directos:

- **Tres cifras**: hospitales atendiendo, estudios de hoy y equipos en línea.
- **Para revisar**: como máximo tres asuntos, los que alguien tendría que mirar hoy.
- **Mapa**: cada hospital es un aro que muestra cuántos de sus equipos están en línea.
- **Hospitales**: un punto por equipo (encendido si está en línea) y los estudios del día; primero los que tienen más problemas.
- **Equipos por tipo**: una tarjeta por tipo (y una del total), mitad datos de hoy (cada equipo dibujado como un ícono encendido o apagado) y mitad gráfico que compara el mes anterior con el actual.
- Al tocar un hospital se abre su detalle por tipo de equipo.
- La comparación entre meses muestra, por tipo, cuántos equipos estuvieron en línea en promedio y cuántos estudios se hicieron por día.
- Solo dos estados por equipo: **en línea** (transmite al sistema) y **sin señal** (no transmite).

## Cómo obtiene los datos

El servicio original (`/monitoreo-biomedico/api/estado`) no envía cabeceras CORS, así que una
página en otro dominio no puede leerlo desde el navegador. Por eso:

- `scripts/snapshot.mjs` toma una captura y la guarda en `data/estado.json`, y agrega un renglón a
  `data/historial.json` (el servicio original no tiene historial; aquí se va acumulando).
- El mismo script guarda en `data/diario.json` un renglón por día y por tipo de equipo; de ahí sale la
  comparación entre meses. Mientras no haya capturas reales del mes anterior se usa
  `data/mes-anterior-ejemplo.json`, y la pantalla lo indica como ejemplo.
- `.github/workflows/captura.yml` ejecuta ese script cada 15 minutos y guarda los cambios.
- La página lee `data/estado.json` y se refresca sola cada minuto.

Alojada junto al servicio real, basta cambiar en `index.html`
`<meta name="fuente-datos" content="api/estado">` para leerlo en vivo.

## Verlo en local

```
node scripts/snapshot.mjs        # trae datos frescos
python -m http.server 8765       # y abrir http://127.0.0.1:8765
```

## Cómo se colorea cada hospital

| Color | Condición |
|---|---|
| Rojo | No registra estudios hoy, no responde su servidor de imágenes o ningún equipo está en línea |
| Ámbar | Atiende, con algunos equipos sin señal |
| Verde | Atiende y todos sus equipos están en línea |

Las reglas están en `assets/app.js` (`construir`).
