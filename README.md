# Equipos biomédicos — resumen ejecutivo (prototipo)

Prototipo de rediseño del tablero «Torre de Control» de monitoreo de equipos biomédicos.
**No es el tablero oficial.** Usa los mismos datos, presentados para quien dirige y no para quien opera.

## Qué cambia respecto del tablero actual

- Sigue siendo un tablero de **una sola pantalla**, sin desplazamiento en escritorio ni en pantallas de sala.
- Una **línea de situación** dice en una frase cómo están las cosas.
- Separa dos preguntas que el tablero actual mezcla: *¿se está atendiendo?* (estudios del día)
  y *¿el monitoreo ve los equipos?* (señal). Un equipo «alertado» no es un equipo malogrado.
- La pieza central es la **matriz hospital × servicio**: estudios de hoy y equipos con señal
  (un punto por equipo), reducido a cuatro estados: operando, con observación, por verificar
  y fuera del monitoreo.
- **Requiere atención**: lista priorizada; al pasar por un asunto se resaltan sus hospitales
  en la matriz y en el mapa, y al tocarlo se ve qué hacer.
- Tema oscuro (sala) y claro; se adapta a celular.

## Cómo obtiene los datos

El servicio original (`/monitoreo-biomedico/api/estado`) no envía cabeceras CORS, así que una
página en otro dominio no puede leerlo desde el navegador. Por eso:

- `scripts/snapshot.mjs` toma una captura y la guarda en `data/estado.json`, y agrega un renglón a
  `data/historial.json` (el servicio original no tiene historial; aquí se va acumulando).
- `.github/workflows/captura.yml` ejecuta ese script cada 15 minutos y guarda los cambios.
- La página lee `data/estado.json` y se refresca sola cada minuto.

Alojada junto al servicio real, basta cambiar en `index.html`
`<meta name="fuente-datos" content="api/estado">` para leerlo en vivo.

## Verlo en local

```
node scripts/snapshot.mjs        # trae datos frescos
python -m http.server 8765       # y abrir http://127.0.0.1:8765
```

## Reglas con las que se clasifica cada servicio

| Señal de los equipos | Estudios hoy | Estado |
|---|---|---|
| Todos | Sí | Operando |
| Algunos o ninguno | Sí | Con observación (atiende; falla la conexión del monitoreo) |
| Alguno | No | Con observación (con señal, sin uso hoy) |
| Ninguno | No | Por verificar |
| Sin equipos en el inventario | Sí | Fuera del monitoreo |

Un hospital queda «por verificar» si no responde su servidor de imágenes, si no registra
estudios o si tiene algún servicio por verificar. Las reglas están en `assets/app.js` (`evaluar`).
