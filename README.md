# Carta por voz

Generador de la carta del día por voz para restaurante. Dictas los platos y precios y la carta se arma al momento con la plantilla del local (crema y marrón, segundos agrupados por precio, fotos en círculo y nota del táper). Se descarga como imagen A4 o se comparte directo a WhatsApp.

## Cómo se usa
1. Toca el micrófono y habla de corrido: “Entradas: sopa de casa y gelatina. A ocho: pachamanca de pollo y arroz a la cubana…”.
2. Cada frase entra a la carta en el momento. Puedes dictar por partes; lo anterior se conserva.
3. Órdenes: “quita la gelatina”, “el lomo sube a dieciséis”, “carta nueva”.
4. “Descargar imagen” para guardar o compartir.

Para instalarla como app: en Chrome (Android) menú ⋮ → *Agregar a pantalla principal*; en Safari (iPhone) Compartir → *Agregar a inicio*.

## Arquitectura
- Una sola página estática (HTML + CSS + JS, sin build), alojada en GitHub Pages.
- Voz: Web Speech API (`es-PE`, resultados en tiempo real).
- Interpretación: traductor local de frases → operaciones (agregar, quitar, cambiar precio). Opcional: API de Claude con la clave del usuario, guardada solo en su dispositivo.
- Datos: una carta por día en `localStorage` del dispositivo; historial para reutilizar cartas anteriores.
- Imagen: `html2canvas` a 2262 × 3200 px.
- PWA: `manifest.json` + `sw.js` para instalarla y abrirla sin señal.
