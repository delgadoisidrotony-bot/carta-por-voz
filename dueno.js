/* =====================================================================
   Carta por voz · Módulo del dueño
   - Entrar con enlace al correo (Supabase Auth).
   - Publicar la carta de hoy para las mesas (tabla menus).
   - Recibir pedidos en tiempo real por mesa y marcarlos.
   - Ventas por día: cantidad y precio de cada plato.
   - Historial de cartas y códigos QR de las 15 mesas.
   Las reglas de seguridad viven en la base de datos (supabase/esquema.sql).
   ===================================================================== */
(() => {
  'use strict';
  const B = window.CartaBridge, CFG = window.CARTA_CONFIG;
  if (!B || !CFG || !window.supabase) return;
  const $ = id => document.getElementById(id), esc = B.esc, f2 = n => (+n || 0).toFixed(2);
  const sb = supabase.createClient(CFG.url, CFG.key, { auth: { persistSession: true, detectSessionInUrl: true } });
  let user = null, owner = false, orders = [], filter = 'abiertos', canal = 'todos', vcanal = 'todos', channel = null;

  /* ---------- Navegación por pestañas ---------- */
  const VIEWS = ['carta', 'pedidos', 'ventas', 'mesas'];
  function route() {
    let v = (location.hash || '#carta').slice(1); if (!VIEWS.includes(v)) v = 'carta';
    document.querySelectorAll('.tabs a').forEach(a => a.setAttribute('aria-current', a.dataset.v === v ? 'page' : 'false'));
    const needAuth = v !== 'carta' && !owner;
    $('v-carta').hidden = v !== 'carta'; $('pubBar').style.display = v === 'carta' ? '' : 'none';
    ['pedidos', 'ventas', 'mesas'].forEach(x => $('v-' + x).hidden = v !== x || needAuth);
    $('v-login').hidden = !needAuth;
    if (!needAuth) { if (v === 'ventas') loadSales(); if (v === 'mesas') loadQR(); if (v === 'pedidos') seen(); }
    if (v !== 'carta') scrollTo({ top: 0 });
  }
  addEventListener('hashchange', route);

  /* ---------- Sesión ---------- */
  function pubBar(state) {
    const el = $('pubBar'); el.hidden = false;
    if (state === 'out') el.innerHTML = '<div class="box" style="display:flex;align-items:center;gap:12px;flex-wrap:wrap;padding:14px 18px"><span style="flex:1">La carta solo está en este celular. <b>Entra como dueño</b> para publicarla en las mesas y recibir pedidos.</span><a class="btn pri" href="#pedidos" style="display:inline-flex;align-items:center;text-decoration:none;flex:none">Entrar</a></div>';
    else if (state === 'noowner') el.innerHTML = '<div class="box" style="padding:14px 18px">Este correo no está autorizado como dueño. Pide que lo agreguen o entra con el correo del restaurante.</div>';
    else el.innerHTML = `<div class="box" style="display:flex;align-items:center;gap:10px;padding:12px 18px"><span style="width:10px;height:10px;border-radius:50%;background:#2f8f57;flex:none"></span><span id="pubTxt" style="flex:1">${esc(state)}</span></div>`;
  }
  let lastUid;
  async function onSession(session) {
    const uid = session?.user?.id || null; if (uid === lastUid) return; lastUid = uid;
    user = session?.user || null;
    $('acct').hidden = false; $('acct').textContent = user ? 'Salir' : 'Entrar';
    if (!user) { owner = false; pubBar('out'); B.remoteHistory = null; stopLive(); route(); return; }
    const { data } = await sb.rpc('es_dueno'); owner = !!data;
    if (!owner) { pubBar('noowner'); route(); return; }
    pubBar('Conectado. Las mesas ven la carta de hoy.');
    await syncToday(); startLive(); B.remoteHistory = renderHistory; renderHistory(); route();
  }
  $('acct').onclick = async () => { if (user) { await sb.auth.signOut(); } else location.hash = '#pedidos'; };
  $('lgBtn').onclick = async () => {
    const email = $('lgMail').value.trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) { $('lgMsg').textContent = 'Escribe un correo válido.'; return; }
    $('lgBtn').disabled = true; $('lgMsg').textContent = 'Enviando…';
    const { error } = await sb.auth.signInWithOtp({ email, options: { emailRedirectTo: location.origin + location.pathname, shouldCreateUser: true } });
    $('lgBtn').disabled = false;
    $('lgMsg').textContent = error ? (/rate|seconds/i.test(error.message) ? 'Espera un minuto antes de pedir otro enlace.' : 'No se pudo enviar: ' + error.message)
      : `Listo. Revisa ${email} (también en Spam) y toca el enlace desde este celular.`;
  };
  sb.auth.onAuthStateChange((_e, session) => { setTimeout(() => onSession(session), 0); });

  /* ---------- Publicar la carta para las mesas ---------- */
  let pubT = null, lastPub = '';
  async function publish() {
    if (!owner) return; const st = B.get(); if (st.isSample) return;
    const body = JSON.stringify(st.carta); if (body === lastPub) return;
    const { error } = await sb.from('menus').upsert({ fecha: B.KEY, carta: st.carta, actualizado: new Date().toISOString() });
    if (error) { $('pubTxt') && ($('pubTxt').textContent = 'No se pudo publicar. Revisa tu internet; se reintentará.'); clearTimeout(pubT); pubT = setTimeout(publish, 8000); return; }
    lastPub = body;
    $('pubTxt') && ($('pubTxt').textContent = 'Carta publicada en las mesas · ' + new Date().toLocaleTimeString('es-PE', { hour: '2-digit', minute: '2-digit' }));
  }
  B.onSave = () => { clearTimeout(pubT); pubT = setTimeout(publish, 700); };
  async function syncToday() {
    const { data } = await sb.from('menus').select('carta,actualizado').eq('fecha', B.KEY).maybeSingle();
    const local = B.get(), localT = B.localUpdated(), remoteT = data ? Date.parse(data.actualizado) : 0;
    // Gana la versión más reciente: la de la nube (otro celular) o la de este celular
    if (data?.carta && (local.isSample || remoteT >= localT) && B.setCarta(data.carta)) { lastPub = JSON.stringify(B.get().carta); return; }
    publish();   // lo de este celular es más nuevo: pasa a ser la carta de hoy
  }

  /* ---------- Pedidos en tiempo real ---------- */
  let audio = null;
  const unlock = () => { try { audio = audio || new (window.AudioContext || window.webkitAudioContext)(); audio.resume(); } catch {} };
  addEventListener('pointerdown', unlock, { once: true });
  function ding() {
    try { unlock(); const t = audio.currentTime;[880, 1175].forEach((f, i) => { const o = audio.createOscillator(), g = audio.createGain(); o.frequency.value = f; o.connect(g); g.connect(audio.destination); g.gain.setValueAtTime(.0001, t + i * .18); g.gain.exponentialRampToValueAtTime(.35, t + i * .18 + .02); g.gain.exponentialRampToValueAtTime(.0001, t + i * .18 + .3); o.start(t + i * .18); o.stop(t + i * .18 + .32); }); } catch {}
    navigator.vibrate?.([200, 100, 200]);
  }
  async function loadOrders() {
    const { data, error } = await sb.from('pedidos').select('*').eq('fecha', B.KEY).order('creado', { ascending: false });
    if (!error) { orders = data || []; renderOrders(); }
  }
  function startLive() {
    loadOrders(); stopLive();
    channel = sb.channel('pedidos-' + B.KEY)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'pedidos' }, p => {
        const r = p.new; if (r.fecha !== B.KEY || orders.some(o => o.id === r.id)) return;
        orders.unshift(r); renderOrders(true); ding();
        B.say(`Nuevo pedido · ${r.tipo === 'llevar' ? 'Para llevar · ' + r.cliente : 'Mesa ' + r.mesa} · S/ ${f2(r.total)}`);
      })
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'pedidos' }, p => {
        const i = orders.findIndex(o => o.id === p.new.id); if (i >= 0) { orders[i] = p.new; renderOrders(); }
      })
      .subscribe(s => { if (s === 'CHANNEL_ERROR' || s === 'TIMED_OUT') setTimeout(startLive, 5000); });
    clearInterval(startLive._i); startLive._i = setInterval(() => { renderOrders(); }, 30000);
    document.addEventListener('visibilitychange', () => { if (!document.hidden && owner) loadOrders(); });
  }
  function stopLive() { if (channel) { sb.removeChannel(channel); channel = null; } }
  const ago = t => { const m = Math.round((Date.now() - new Date(t)) / 60000); return m < 1 ? 'ahora' : m < 60 ? `hace ${m} min` : new Date(t).toLocaleTimeString('es-PE', { hour: '2-digit', minute: '2-digit' }); };
  const NEXT = { nuevo: ['preparando', 'A cocina'], preparando: ['entregado', 'Servido'] };
  function renderOrders(fresh) {
    const nuevos = orders.filter(o => o.estado === 'nuevo').length;
    $('bdgNew').hidden = !nuevos; $('bdgNew').textContent = nuevos;
    document.title = (nuevos ? `(${nuevos}) ` : '') + 'Carta por voz';
    const list = orders.filter(o => (canal === 'todos' || (o.tipo || 'mesa') === canal) && (filter === 'todos' ? true : filter === 'entregado' ? o.estado === 'entregado' : (o.estado === 'nuevo' || o.estado === 'preparando')));
    const total = orders.filter(o => o.estado !== 'cancelado').reduce((a, o) => a + +o.total, 0);
    $('pdSub').textContent = `${orders.length} ${orders.length === 1 ? 'pedido' : 'pedidos'} hoy · S/ ${f2(total)} vendidos`;
    $('orders').innerHTML = list.length ? list.map(o => {
      const it = (o.items || []).map(i => `<li><b>${+i.cant}×</b><span>${esc(i.nombre)}</span><i>${+i.precio ? 'S/ ' + f2(i.subtotal) : 'incl.'}</i></li>`).join('');
      const nx = NEXT[o.estado];
      const ext = o.tipo === 'llevar', tel = String(o.telefono || '').replace(/[^0-9+]/g, '');
      return `<article class="oc ${esc(o.estado)}${ext ? ' ext' : ''}"><div class="t"><div class="m"><small>Pedido #${+o.id}</small>${ext ? 'Para llevar' : `Mesa ${+o.mesa}${o.para_llevar ? '<span class="tag">Para llevar</span>' : ''}`}${ext ? `<div class="cli">${esc(o.cliente)} · <a href="tel:${esc(tel)}">${esc(tel)}</a>${o.recojo ? ` · recoge: ${esc(o.recojo)}` : ''}</div>` : ''}</div><div class="h">${esc(ago(o.creado))}<br>${esc({ nuevo: 'Nuevo', preparando: 'En cocina', entregado: 'Servido', cancelado: 'Cancelado' }[o.estado] || o.estado)}</div></div>
        <ul>${it}</ul>${o.nota ? `<p class="nt">📝 ${esc(o.nota)}</p>` : ''}
        <div class="ft"><b>S/ ${f2(o.total)}</b><div class="acts">${nx ? `<button class="go" data-st="${nx[0]}" data-id="${+o.id}">${nx[1]}</button>` : ''}${o.estado !== 'cancelado' && o.estado !== 'entregado' ? `<button data-st="cancelado" data-id="${+o.id}">Cancelar</button>` : ''}${o.estado === 'cancelado' ? `<button data-st="nuevo" data-id="${+o.id}">Reabrir</button>` : ''}</div></div></article>`;
    }).join('') : `<div class="empty2">${filter === 'abiertos' ? 'No hay pedidos por atender. Cuando una mesa pida, aparecerá aquí con sonido.' : 'Nada por aquí todavía.'}</div>`;
  }
  $('orders').onclick = async e => {
    const b = e.target.closest('[data-st]'); if (!b) return;
    if (b.dataset.st === 'cancelado' && !confirmBtn(b)) return;
    b.disabled = true; const id = +b.dataset.id, st = b.dataset.st;
    const { error } = await sb.from('pedidos').update({ estado: st }).eq('id', id);
    if (error) { b.disabled = false; B.say('No se pudo actualizar el pedido.'); return; }
    const o = orders.find(x => x.id === id); if (o) o.estado = st; renderOrders();
  };
  function confirmBtn(b) { if (b.dataset.ok) return true; b.dataset.ok = 1; b.textContent = '¿Seguro? Toca otra vez'; setTimeout(() => { delete b.dataset.ok; b.textContent = 'Cancelar'; }, 3000); return false; }
  document.querySelectorAll('[data-f]').forEach(b => b.onclick = () => { filter = b.dataset.f; document.querySelectorAll('[data-f]').forEach(x => x.setAttribute('aria-pressed', x === b)); renderOrders(); });
  document.querySelectorAll('[data-c]').forEach(b => b.onclick = () => { canal = b.dataset.c; document.querySelectorAll('[data-c]').forEach(x => x.setAttribute('aria-pressed', x === b)); renderOrders(); });
  document.querySelectorAll('[data-vc]').forEach(b => b.onclick = () => { vcanal = b.dataset.vc; document.querySelectorAll('[data-vc]').forEach(x => x.setAttribute('aria-pressed', x === b)); loadSales(); });
  function seen() { renderOrders(); }

  /* ---------- Ventas ---------- */
  $('vDate').value = B.KEY;
  $('vDate').onchange = loadSales;
  async function loadSales() {
    const d = $('vDate').value || B.KEY;
    $('sales').innerHTML = '<p class="hint" style="padding:12px 0">Cargando…</p>';
    const { data: all, error } = await sb.from('pedidos').select('items,total,estado,tipo').eq('fecha', d).neq('estado', 'cancelado');
    if (error) { $('sales').innerHTML = '<p class="hint">No se pudieron cargar las ventas.</p>'; return; }
    const sum = t => all.filter(p => (p.tipo || 'mesa') === t).reduce((a, p) => ({ s: a.s + +p.total, n: a.n + 1 }), { s: 0, n: 0 });
    const sal = sum('mesa'), ext = sum('llevar');
    const data = all.filter(p => vcanal === 'todos' || (p.tipo || 'mesa') === vcanal);
    const map = new Map(); let total = 0, platos = 0;
    for (const p of data) { total += +p.total; for (const i of p.items || []) {
      const k = i.nombre + '|' + i.precio; const r = map.get(k) || { nombre: i.nombre, precio: +i.precio, cant: 0, sub: 0, sec: i.seccion }; r.cant += +i.cant; r.sub += +i.subtotal; map.set(k, r);
      if (i.seccion === 'segundos') platos += +i.cant; } }
    const rows = [...map.values()].sort((a, b) => b.sub - a.sub || b.cant - a.cant);
    const max = Math.max(1, ...rows.map(r => r.cant));
    $('kpis').innerHTML = `<div class="kpi"><small>Vendido en total</small><b>S/ ${f2(sal.s + ext.s)}</b><small>${all.length} pedidos</small></div><div class="kpi"><small>Salón (mesas)</small><b>S/ ${f2(sal.s)}</b><small>${sal.n} pedidos</small></div><div class="kpi"><small>Para llevar (externos)</small><b>S/ ${f2(ext.s)}</b><small>${ext.n} pedidos</small></div>`;
    $('sales').innerHTML = (vcanal !== 'todos' ? `<p class="hint" style="margin:10px 0 0">${vcanal === 'mesa' ? 'Solo salón' : 'Solo para llevar'}: S/ ${f2(total)} · ${platos} menús</p>` : '') + (rows.length ? `<div class="sr h"><span class="n">Plato</span><span>Cant.</span><span class="pu">Precio</span><span>Total</span></div>` + rows.map(r => `<div class="sr"><span class="n">${esc(r.nombre)}${r.sec === 'entradas' ? ' <small style="color:var(--mute)">(entrada)</small>' : ''}<div class="bar" style="width:${(r.cant / max * 100).toFixed(1)}%"></div></span><span>${r.cant}</span><span class="pu">S/ ${f2(r.precio)}</span><span><b>S/ ${f2(r.sub)}</b></span></div>`).join('')
      : `<p class="hint" style="padding:14px 0">No hubo ventas${vcanal === 'todos' ? '' : ' en este canal'} el ${esc(B.fmtDay(d))}.</p>`);
    loadPast(d);
  }
  async function loadPast(sel) {
    const { data } = await sb.from('menus').select('fecha').order('fecha', { ascending: false }).limit(30);
    $('pastMenus').innerHTML = (data || []).map(m => `<button data-d="${esc(m.fecha)}" aria-pressed="${m.fecha === sel}">${esc(B.fmtDay(m.fecha))}</button>`).join('') || '<p class="hint">Aún no hay cartas guardadas.</p>';
  }
  $('pastMenus').onclick = e => { const b = e.target.closest('[data-d]'); if (b) { $('vDate').value = b.dataset.d; loadSales(); } };

  /* Historial en la pestaña Carta (desde la nube) */
  async function renderHistory() {
    const ul = $('hist'); if (!ul) return;
    const { data, error } = await sb.from('menus').select('fecha,carta').neq('fecha', B.KEY).order('fecha', { ascending: false }).limit(21);
    if (error) { ul.innerHTML = '<li><small>No se pudo leer el historial.</small></li>'; return; }
    if (!data.length) { ul.innerHTML = '<li><small>Aún no hay cartas de otros días.</small></li>'; return; }
    ul.innerHTML = data.map((r, i) => { const n = (r.carta?.entradas?.length || 0) + (r.carta?.segundos?.length || 0); return `<li><span>${esc(B.fmtDay(r.fecha))}<br><small>${n} platos</small></span><button class="btn" data-hh="${i}">Usar hoy</button></li>`; }).join('');
    ul.onclick = e => { const b = e.target.closest('[data-hh]'); if (!b) return; const r = data[+b.dataset.hh]; B.useAsToday(r.carta); B.say('Copiada la carta de ' + B.fmtDay(r.fecha) + '. Dicta los cambios de hoy.'); scrollTo({ top: 0, behavior: 'smooth' }); };
  }

  /* ---------- Mesas y QR ---------- */
  let qrLib = null;
  const loadQRLib = () => qrLib || (qrLib = new Promise((ok, ko) => { const s = document.createElement('script'); s.src = 'https://cdnjs.cloudflare.com/ajax/libs/qrcode-generator/1.4.4/qrcode.min.js'; s.onload = ok; s.onerror = ko; document.head.appendChild(s); }));
  async function loadQR() {
    const box = $('qrs'); if (box.dataset.done) return;
    box.innerHTML = '<p class="hint">Generando códigos…</p>';
    const [{ data, error }, { data: can }] = await Promise.all([sb.from('mesas').select('numero,token').order('numero'), sb.from('canales').select('id,token').eq('id', 'llevar').maybeSingle(), loadQRLib().catch(() => null)]);
    if (error || !data) { box.innerHTML = '<p class="hint">No se pudieron cargar las mesas.</p>'; return; }
    const base = new URL('mesa/', location.href.split('#')[0]).href;
    const qrSvg = url => { if (!window.qrcode) return ''; const q = qrcode(0, 'M'); q.addData(url); q.make(); return q.createSvgTag({ cellSize: 4, margin: 2, scalable: true }); };
    let ext = '';
    if (can?.token) {
      const url = `${base}?llevar=1&k=${encodeURIComponent(can.token)}`;
      const wa = 'https://wa.me/?text=' + encodeURIComponent('Pide tu menú para llevar aquí: ' + url);
      ext = `<div class="qr ext"><div class="mn"><small>Pedidos</small>Para llevar</div>${qrSvg(url)}<p>Escanea, elige y pasa a recoger</p><div class="acts2"><button data-copy="${esc(url)}">Copiar enlace</button><a href="${esc(wa)}" target="_blank" rel="noopener">Compartir por WhatsApp</a></div></div>`;
    }
    box.innerHTML = ext + data.map(m => {
      const url = `${base}?m=${m.numero}&k=${encodeURIComponent(m.token)}`;
      const svg = qrSvg(url);
      return `<div class="qr"><div class="mn"><small>Mesa</small>${+m.numero}</div>${svg}<p>Escanea para ver la carta y pedir</p><a href="${esc(url)}" target="_blank" rel="noopener">Abrir mesa ${+m.numero}</a></div>`;
    }).join('');
    box.dataset.done = 1;
  }
  $('qrs').addEventListener('click', async e => { const b = e.target.closest('[data-copy]'); if (!b) return; try { await navigator.clipboard.writeText(b.dataset.copy); b.textContent = '¡Copiado!'; } catch { B.say(b.dataset.copy); } setTimeout(() => b.textContent = 'Copiar enlace', 2500); });
  $('printQR').onclick = () => { try { window.print(); } catch { B.say('Usa la opción Imprimir de tu navegador.'); } };

  /* ---------- Arranque ---------- */
  route();
})();
