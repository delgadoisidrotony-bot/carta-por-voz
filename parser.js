/* =====================================================================
   Carta por voz · Intérprete de dictado
   Convierte una frase hablada (sin puntuación) en operaciones sobre la carta:
     {op:'add', seccion, nombre, precio, sub}
     {op:'remove', nombre}
     {op:'update', nombre, precio?, nuevo_nombre?}
     {op:'taper', precio} · {op:'clear'}
   Sabe cuándo varias palabras son UN plato ("lomo saltado",
   "pollo a la parrilla con menestra") y cuándo son VARIOS ("sopa gelatina").
   Funciona sin internet y sin clave.
   ===================================================================== */
(function (root) {
  'use strict';

  /* ---------- utilidades de texto ---------- */
  const plain = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/ñ/g, 'n');

  /* ---------- 1. Correcciones de lo que el reconocimiento de voz escucha mal ---------- */
  const FIX = [
    [/\blomo salteado\b/g, 'lomo saltado'], [/\bsalteado\b/g, 'saltado'],
    [/\b(?:igado|ygado|hijado)\b/g, 'higado'],
    [/\bfrijol(es|itos)?\b/g, 'frejol$1'], [/\bfrejolito\b/g, 'frejolitos'],
    [/\b(?:broaster|brosted|brostel|brooster|bros ter)\b/g, 'broster'],
    [/\bchicharron(?:es)? de bota\b/g, 'chicharron de pota'],
    [/\bpacha manca\b/g, 'pachamanca'], [/\bpachamanga\b/g, 'pachamanca'],
    [/\bcuvana\b/g, 'cubana'],
    [/\b(?:chau fa|chaupa|chaufan|chofa|chau ufa)\b/g, 'chaufa'],
    [/\b(?:seviche|cebiche|sebiche)\b/g, 'ceviche'],
    [/\b(?:guancaina|wancaina|huankaina|wankaina|guankaina)\b/g, 'huancaina'],
    [/\bescaveche\b/g, 'escabeche'], [/\bmilaneza\b/g, 'milanesa'],
    [/\bchurasco\b/g, 'churrasco'], [/\bbrocolis?\b/g, 'brocoli'],
    [/\bgayina\b/g, 'gallina'], [/\bajies? de gallina\b/g, 'aji de gallina'],
    [/\btequenos?\b/g, 'tequenos'], [/\bcau ?cau\b/g, 'cau cau'], [/\btacu ?tacu\b/g, 'tacu tacu'],
    [/\btallarin(?:es)? rojo(s)?\b/g, 'tallarines rojos'], [/\btallarin(?:es)? verde(s)?\b/g, 'tallarines verdes'],
    [/\bolluquito\b/g, 'olluquito'], [/\bmenestras\b/g, 'menestra'],
    [/\b(?:tapper|taper|tapers|tapa|tupper|taperes|taperss)\b/g, 'taper'],
    [/\bgelatinas\b/g, 'gelatina'], [/\bsopas\b/g, 'sopa'],
    [/\bs\s*\/\s*/g, ' '], [/\bsoles?\b/g, ' soles '],
  ];

  /* ---------- 2. Conocimiento de platos peruanos ---------- */
  // Nombres de varias palabras que SIEMPRE van juntos (aunque una palabra parezca otro plato).
  const LEX = `lomo saltado|pollo saltado|tallarin saltado|tallarines saltados|saltado de pollo|saltado de verduras|saltado de brocoli
arroz chaufa|chaufa de pollo|chaufa de carne|chaufa de mariscos|aeropuerto|arroz con pollo|arroz con mariscos|arroz a la cubana|arroz tapado|arroz con pato|arroz con leche
aji de gallina|papa a la huancaina|papa rellena|causa rellena|causa limena|ocopa|sopa de casa|sopa criolla|sopa de verduras|sopa seca|sopa de pollo|sopa de fideos|sopa de quinua|sopa de trigo|sopa de morón|sopa de moron
caldo de gallina|caldo de cabeza|caldo de mote|chupe de camarones|aguadito de pollo|crema de verduras|crema de zapallo
pollo a la brasa|pollo a la plancha|pollo a la parrilla|pollo broster|pollo frito|pollo al horno|pollo al sillao|pollo enrollado|pollo a la olla
lomo a lo pobre|churrasco a lo pobre|bistec a lo pobre|pollo a lo pobre|tacu tacu|cau cau|seco de res|seco de pollo|seco de cordero|seco de cabrito
chicharron de pota|chicharron de pescado|chicharron de pollo|chicharron de chancho|jalea mixta|ceviche mixto|ceviche de pescado|sudado de pescado|parihuela
pescado frito|pescado a lo macho|trucha frita|trucha a la plancha|filete de pescado|filete de pollo
pachamanca de pollo|pachamanca de chancho|pachamanca a la olla|escabeche de pollo|escabeche de pescado|estofado de pollo|estofado de res|adobo de chancho|picante de cuy|cuy frito|cuy chactado|puca picante
higado frito|higado encebollado|bistec encebollado|olluquito con charqui|carapulcra|tallarines rojos|tallarines verdes|tallarines a la huancaina|rocoto relleno
tortilla de verduras|tortilla de huevo|milanesa de pollo|milanesa de res|frejolitos al montado|frejoles con seco|lentejas con|pure de papa|papas fritas|ensalada rusa|ensalada fresca|ensalada mixta
mazamorra morada|arroz zambito|crema volteada|chicha morada|inca kola|coca cola|agua mineral|jugo de papaya|jugo de naranja|refresco de cebada|emoliente|maracuya|limonada frozen`
    .split(/[|\n]/).map(s => s.trim()).filter(Boolean).map(s => s.split(' '));

  // Palabras con las que suele EMPEZAR un plato: si aparecen sin conector, empiezan uno nuevo.
  const HEAD = new Set(('sopa caldo chupe aguadito crema gelatina mazamorra flan ensalada papa causa tequenos ocopa ceviche ' +
    'arroz chaufa aeropuerto aji pollo lomo bistec churrasco milanesa higado chicharron pachamanca escabeche estofado adobo ' +
    'seco cau tacu trucha pescado filete jalea sudado parihuela tallarin tallarines tortilla frejoles frejolitos lentejas ' +
    'olluquito carapulcra picante cuy cabrito cordero pure rocoto saltado tamal humita juane anticuchos anticucho ' +
    'chicha limonada refresco gaseosa jugo emoliente cafe te agua inca coca cerveza maracuya ' +
    'keke torta pie helado arroz_con_leche postre').split(' '));
  // Conectores que pegan la palabra siguiente al mismo plato.
  const BIND = new Set(['con', 'de', 'del', 'a', 'al', 'la', 'lo', 'en', 'sin', 'y_con']);

  const ENTRADA = new Set(['sopa', 'caldo', 'chupe', 'aguadito', 'crema', 'gelatina', 'mazamorra', 'flan', 'ensalada', 'papa', 'causa', 'tequenos', 'ocopa', 'tamal', 'humita']);
  const BEBIDA = new Set(['chicha', 'limonada', 'refresco', 'gaseosa', 'jugo', 'emoliente', 'cafe', 'te', 'agua', 'inca', 'coca', 'cerveza', 'maracuya']);
  const STOP = new Set(['el', 'la', 'los', 'las', 'un', 'una', 'unos', 'unas', 'de', 'del', 'con', 'a', 'al', 'lo', 'y', 'e', 'en', 'para', 'por', 'sin', 'plato', 'platos']);
  const FILL = new Set(['el', 'la', 'los', 'las', 'un', 'unos', 'unas', 'tambien', 'ahora', 'hoy', 'tenemos', 'hay', 'tengo', 'este', 'esta', 'eh', 'em', 'mm', 'bueno', 'ya', 'luego', 'despues', 'ademas', 'otro', 'otra', 'plato', 'platos', 'de', 'con', 'que', 'pues', 'ok', 'listo', 'entonces', 'mas', 'y']);

  /* ---------- 3. Acentos y forma bonita ---------- */
  const ACC = {
    higado: 'hígado', aji: 'ají', chicharron: 'chicharrón', brocoli: 'brócoli', huancaina: 'huancaína', tequenos: 'tequeños',
    pure: 'puré', cafe: 'café', te: 'té', salmon: 'salmón', maiz: 'maíz', camaron: 'camarón', limon: 'limón', platano: 'plátano',
    jamon: 'jamón', champinones: 'champiñones', corazon: 'corazón', limena: 'limeña', moron: 'morón', maracuya: 'maracuyá',
    pina: 'piña', cebolla: 'cebolla', frances: 'francés', melon: 'melón', pinon: 'piñón', menu: 'menú', alverjita: 'alverjita',
    quinua: 'quinua', durazno: 'durazno', pejerrey: 'pejerrey', chancho: 'chancho', ano: 'año'
  };
  const PROPER = { inca: 'Inca', kola: 'Kola', coca: 'Coca', cola: 'Cola' };
  function pretty(words) {
    const out = words.map((w, i) => PROPER[w] || ACC[w] || w).join(' ');
    return out ? out[0].toUpperCase() + out.slice(1) : '';
  }

  /* ---------- 4. Números hablados ---------- */
  const NUM = {
    cero: 0, un: 1, uno: 1, una: 1, dos: 2, tres: 3, cuatro: 4, cinco: 5, seis: 6, siete: 7, ocho: 8, nueve: 9, diez: 10,
    once: 11, doce: 12, trece: 13, catorce: 14, quince: 15, dieciseis: 16, diecisiete: 17, dieciocho: 18, diecinueve: 19,
    veinte: 20, veintiuno: 21, veintiun: 21, veintidos: 22, veintitres: 23, veinticuatro: 24, veinticinco: 25, veintiseis: 26,
    veintisiete: 27, veintiocho: 28, veintinueve: 29, treinta: 30, cuarenta: 40, cincuenta: 50, sesenta: 60, setenta: 70,
    ochenta: 80, noventa: 90, medio: 0.5
  };
  const isNumTok = t => /^\d+(?:[.,:]\d{1,2})?$/.test(t) || (t in NUM && t !== 'un' && t !== 'una' && t !== 'medio');
  // Lee un precio desde tokens[i]. Devuelve {v, n} (n = tokens consumidos) o null.
  function readPrice(T, i) {
    let j = i;
    const val = t => /^\d/.test(t) ? parseFloat(t.replace(/[,:]/, '.')) : NUM[t];
    if (j >= T.length || !(isNumTok(T[j]) || ((T[j] === 'un' || T[j] === 'una') && T[j + 1] === 'sol'))) return null;
    let v = val(T[j]); j++;
    // "treinta y cinco" (entero compuesto)
    if (v >= 30 && v % 10 === 0 && T[j] === 'y' && T[j + 1] in NUM && NUM[T[j + 1]] < 10) { v += NUM[T[j + 1]]; j += 2; }
    // decimales: "nueve cincuenta", "nueve con cincuenta", "nueve y cincuenta", "9 50"
    let k = j; if (T[k] === 'con' || T[k] === 'y') k++;
    if (k < T.length) {
      const d = /^\d{2}$/.test(T[k]) ? +T[k] : NUM[T[k]];
      if (d != null && d >= 10 && d < 100 && d % 10 === 0 && Number.isInteger(v) && v < 100) { v += d / 100; j = k + 1; }
      else if (T[k] === 'medio' && Number.isInteger(v)) { v += 0.5; j = k + 1; }
    }
    if (T[j] === 'soles' || T[j] === 'sol') j++;
    // "y cincuenta centimos"
    if (T[j] === 'con' && T[j + 1] in NUM && NUM[T[j + 1]] < 100 && T[j + 2] === 'centimos') { v += NUM[T[j + 1]] / 100; j += 3; }
    return { v: Math.round(v * 100) / 100, n: j - i };
  }

  /* ---------- 5. Parecido entre nombres (para quitar o cambiar sin decir el nombre exacto) ---------- */
  const content = s => plain(s).replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter(w => w && !STOP.has(w));
  function score(a, b) {
    const A = content(a), B = content(b);
    if (!A.length || !B.length) return 0;
    const sa = A.join(' '), sb = B.join(' ');
    if (sa === sb) return 1;
    let hit = 0; for (const w of A) if (B.includes(w) || B.some(x => x.length > 4 && w.length > 4 && (x.startsWith(w.slice(0, 5)) || w.startsWith(x.slice(0, 5))))) hit++;
    const s = hit / Math.max(A.length, B.length);
    // Todo lo dicho está en el nombre ("la gelatina" → "Gelatina de fresa")
    const cover = hit / A.length;
    return Math.max(s, cover * 0.85);
  }
  function best(name, items) {
    let b = null, bs = 0;
    items.forEach((it, i) => { const s = score(name, it); if (s > bs) { bs = s; b = i; } });
    return bs >= 0.5 ? { i: b, s: bs } : null;
  }

  /* ---------- 6. Separar una frase en platos ---------- */
  // ¿El final del plato que se está armando + la palabra nueva es el comienzo de un nombre conocido?
  function lexContinues(cur, w) {
    for (const L of LEX) for (let t = 1; t <= cur.length && t < L.length; t++) {
      const tail = cur.slice(cur.length - t).concat(w);
      let ok = true; for (let k = 0; k < tail.length; k++) if (L[k] !== tail[k]) { ok = false; break; }
      if (ok) return true;
    }
    return false;
  }
  function headIndex(words) { return words.find(w => !STOP.has(w)) || ''; }

  /* Interpreta la frase. ctx = {precio, seccion, sub}. names = nombres ya en la carta. */
  function parse(text, ctx, names) {
    ctx = Object.assign({ precio: null, seccion: 'segundos', sub: 'Bebidas' }, ctx || {});
    names = names || [];
    let t = ' ' + plain(text).replace(/(\d)[.,:](\d)/g, '$1§$2').replace(/[.;,!?¿¡:()"“”]+/g, ' | ').replace(/§/g, '.') + ' ';
    for (const [re, to] of FIX) t = t.replace(re, to);
    t = t.replace(/\s+/g, ' ').trim();
    const ops = [];
    if (!t) return { ops, ctx };

    // --- Órdenes globales ---
    if (/\b(carta nueva|nueva carta|borra todo|borrar todo|limpia todo|empez\w* de (cero|nuevo)|desde cero|reinicia\w*)\b/.test(t)) {
      ops.push({ op: 'clear' }); ctx = { precio: null, seccion: 'segundos', sub: 'Bebidas' };
      t = t.replace(/.*\b(carta nueva|nueva carta|borra todo|borrar todo|limpia todo|empez\w* de (cero|nuevo)|desde cero|reinicia\w*)\b/, '').trim();
      if (!t) return { ops, ctx };
    }
    // Táper
    const tp = t.match(/\btaper\b(?:\s+(?:a|de|cuesta|es|vale|esta|en|sube a|baja a|adicional))*\s+(.+)$/);
    if (tp) {
      const T = tp[1].split(' ').filter(x => x !== '|'); const pr = readPrice(T, 0);
      if (pr) { ops.push({ op: 'taper', precio: pr.v }); t = t.replace(/\b(?:el |adicional (?:del?|por el) )?taper\b.*$/, '').trim(); if (!t) return { ops, ctx }; }
    }

    // --- Quitar ---  "quita la gelatina y el escabeche", "ya no hay pachamanca", "la trucha se acabó"
    const RM = /^(?:y\s+)?(?:quita(?:le|r|me)?|saca(?:le|r)?|borra(?:le|r)?|elimina(?:r)?|retira(?:r)?|suprime|ya no (?:hay|tenemos|va|sale)|no hay|no tenemos|se (?:acabo|termino|agoto)|fuera)\s+(.+)$/;
    const RM2 = /^(.+?)\s+(?:ya no hay|ya no va|ya no sale|se (?:acabo|termino|agoto)|esta agotad[oa]|agotad[oa]s?|fuera|no hay)$/;
    let m = t.match(RM) || t.match(RM2);
    if (m) {
      for (const d of splitDishes(m[1].split(' ')).dishes) ops.push({ op: 'remove', nombre: pretty(d.words) });
      return { ops, ctx };
    }

    // --- Cambiar precio / nombre ---
    // "cambia el lomo saltado a dieciséis", "el lomo sube a 16", "pon la trucha en doce", "lomo saltado ahora cuesta 16"
    // Separa "nombre del plato" + "a/en/por N" probando desde el final, para no cortar "pollo a la brasa".
    const targetPrice = str => {
      const T = str.split(' ');
      for (let k = T.length - 2; k >= 1; k--) {
        if (!['a', 'en', 'por', 'de', 'cuesta', 'vale'].includes(T[k])) continue;
        const pr = readPrice(T, k + 1);
        if (pr && k + 1 + pr.n === T.length) return { nombre: T.slice(0, k).join(' ').replace(/^(?:el|la|los|las|precio de|precio del|precio)\s+/, ''), precio: pr.v };
      }
      return null;
    };
    const UPD = /^(?:y\s+)?(?:cambia(?:r|le)?|sube(?:le)?|baja(?:le)?|pon(?:le)?|actualiza(?:r)?|corrige|deja)\s+(?:el precio (?:de |del )?)?(.+)$/;
    m = t.match(UPD);
    if (m) {
      const tp2 = targetPrice(m[1]);
      if (tp2) { ops.push({ op: 'update', nombre: pretty(tp2.nombre.split(' ')), precio: tp2.precio }); return { ops, ctx }; }
      const r = t.match(/^cambia\w*\s+(?:el |la |los |las )?(.+?)\s+por\s+(?:el |la |los |las )?(.+)$/);
      if (r) { ops.push({ op: 'update', nombre: pretty(r[1].split(' ')), nuevo_nombre: pretty(r[2].split(' ')) }); return { ops, ctx }; }
    }
    m = t.match(/^(?:el |la |los |las )?(.+?)\s+(?:ahora )?(?:sube a|baja a|cuesta|vale|esta a|pasa a|ahora a|ahora es|ahora cuesta)\s+(.+)$/);
    if (m) { const pr = readPrice(m[2].split(' '), 0); if (pr && pr.n === m[2].split(' ').length) { ops.push({ op: 'update', nombre: pretty(m[1].split(' ')), precio: pr.v }); return { ops, ctx }; } }

    // --- Agregar (por defecto) ---
    t = t.replace(/^(?:y\s+)?(?:agrega(?:le|r|me)?|anade|anadir|aumenta|suma|pon(?:le)?|incluye|mete|tambien (?:hay|tenemos|va)|hoy (?:hay|tenemos)|tenemos|hay)\s+/, '');
    const res = splitDishes(t.split(' '), ctx);
    ctx = res.ctx;
    for (const d of res.dishes) {
      const nombre = pretty(d.words);
      if (!nombre || content(nombre).length === 0) continue;
      // Si ya existe un plato casi igual, solo se actualiza su precio (no se duplica)
      const ex = best(nombre, names);
      if (ex && ex.s >= 0.85) { if (d.precio != null) ops.push({ op: 'update', nombre: names[ex.i], precio: d.precio }); continue; }
      if (d.seccion === 'entradas') ops.push({ op: 'add', seccion: 'entradas', nombre });
      else if (d.seccion === 'otros') ops.push({ op: 'add', seccion: 'otros', sub: d.sub, nombre, precio: d.precio });
      else ops.push({ op: 'add', seccion: 'segundos', nombre, precio: d.precio });
    }
    return { ops, ctx };
  }

  /* Recorre las palabras y arma los platos con su precio y sección. */
  function splitDishes(T, ctx0) {
    const ctx = Object.assign({ precio: null, seccion: 'segundos', sub: 'Bebidas' }, ctx0 || {});
    T = T.filter(Boolean);
    const dishes = []; let cur = [];
    let secExplicit = null;          // sección dicha en esta frase
    let pendFrom = 0;                // platos sin precio aún, esperando un precio al final
    let leadPrice = null;            // precio dicho ANTES de los platos ("a ocho: ...")
    let leadSoft = false;            // true si ese precio vino de un precio dicho al final ("chicha a ocho limonada a seis")

    const close = () => {
      while (cur.length && STOP.has(cur[cur.length - 1])) cur.pop();
      while (cur.length && FILL.has(cur[0])) cur.shift();
      if (!cur.length) { cur = []; return; }
      const h = headIndex(cur);
      const d = { words: cur, precio: leadPrice, soft: leadSoft, sec: secExplicit, head: h };
      dishes.push(d); cur = [];
    };
    for (let i = 0; i < T.length; i++) {
      const w = T[i];
      if (w === '|') { close(); continue; }
      // Secciones
      if (/^entradas?$/.test(w)) { close(); secExplicit = 'entradas'; leadPrice = null; leadSoft = false; pendFrom = dishes.length; continue; }
      if (/^(segundos?|fondos?|menus?)$/.test(w) || (w === 'platos' && T[i + 1] === 'de' && T[i + 2] === 'fondo')) {
        close(); secExplicit = 'segundos'; if (w === 'platos') i += 2; pendFrom = dishes.length; continue;
      }
      if (/^(bebidas?|refrescos?)$/.test(w) && !cur.length) { close(); secExplicit = 'otros'; ctx.sub = 'Bebidas'; continue; }
      if (/^postres?$/.test(w) && !cur.length) { close(); secExplicit = 'otros'; ctx.sub = 'Postres'; continue; }
      // Precio: "a ocho", "de nueve", "los de quince", "ocho soles", "9.50"
      let j = i; while (['a', 'de', 'los', 'las', 'por', 'cuesta', 'vale', 'en', 'esta', 'son', 'ahora'].includes(T[j]) && j < i + 3) j++;
      const pr = readPrice(T, j);
      const prefixed = j > i;
      // Un número suelto dentro de un nombre se acepta como precio solo si va con "a/de/soles" o al final o antes de otro plato
      if (pr && (prefixed || /^\d/.test(T[j]) || T[j + pr.n - 1] === 'soles' || j + pr.n >= T.length || !cur.length)) {
        // No confundir "a la", "a lo" (conectores) con precio: readPrice ya exige número
        close();
        const unpriced = dishes.slice(pendFrom).filter(d => d.precio == null || d.soft);
        if (unpriced.length) unpriced.forEach(d => { d.precio = pr.v; d.soft = false });  // precio dicho DESPUÉS de los platos
        leadSoft = unpriced.length > 0;                                // si fue "al final", el siguiente plato puede traer el suyo
        leadPrice = pr.v;                                              // y vale para los siguientes
        ctx.precio = pr.v;
        if (secExplicit === 'entradas') secExplicit = 'segundos';      // con precio ya son segundos
        pendFrom = dishes.length;
        i = j + pr.n - 1; continue;
      }
      // Separador "y" / "e" entre platos (pero "y" dentro de "arroz con leche y ..." también separa)
      if ((w === 'y' || w === 'e' || w === 'mas') && cur.length) { close(); continue; }
      if (!cur.length) { if (FILL.has(w) && !HEAD.has(w)) continue; cur.push(w); continue; }
      const prev = cur[cur.length - 1];
      // ¿Empieza un plato nuevo?
      if (HEAD.has(w) && !BIND.has(prev) && !lexContinues(cur, w)) { close(); cur.push(w); continue; }
      cur.push(w);
    }
    close();

    // Asignar sección y precio final a cada plato
    for (const d of dishes) {
      let sec = d.sec;
      if (!sec) {
        if (BEBIDA.has(d.head)) sec = 'otros';
        else if (d.precio != null) sec = 'segundos';
        else if (ENTRADA.has(d.head)) sec = 'entradas';
        else sec = (ctx.seccion === 'otros' && d.precio == null) ? 'otros' : 'segundos';
      }
      if (sec === 'otros' && !d.sec && BEBIDA.has(d.head)) d.sub = 'Bebidas'; else d.sub = ctx.sub;
      if (sec === 'segundos' && d.precio == null) d.precio = ctx.precio;
      d.seccion = sec;
      if (sec !== 'otros') ctx.seccion = sec; else ctx.seccion = 'otros';
    }
    if (dishes.length && dishes[dishes.length - 1].seccion === 'entradas' && dishes.some(d => d.sec === 'entradas')) ctx.seccion = 'entradas';
    return { dishes, ctx };
  }

  const api = { parse, score, best, pretty, plain, readPrice };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.CartaParser = api;
})(typeof window !== 'undefined' ? window : globalThis);
