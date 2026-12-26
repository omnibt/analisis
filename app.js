import { activeMarkets, volatility } from "./market.mjs";
import { NOMBRES, PLAZOS, niveles15, analiza as evalua, decide, comprobar, CRT, NIVELES } from "./estrategias.js";

const URL_P = "https://mqljvgyzpsxcchghlqnk.supabase.co";
const PK = "sb_publishable_Pt35BRPp_JUlamL4Gg9zwg_Os0tktqW";

const $ = id => document.getElementById(id);
const lee = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d } catch { return d } };
const pon = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)) } catch {} };

let sesion = lee("co_sesion", null), cfg = lee("co_cfg3", { estr: NOMBRES, modo: "binaria", min: 1, pago: 85, monto: 1 });
if (!cfg.patrones) { cfg.estr = [NOMBRES[0]]; cfg.patrones = true; pon("co_cfg3", cfg) }

let vista = "mercado", mercados = [], activo = lee("co_activo", null), filtro = "Todos", busca = "", evals = [], prueba = lee("co_prueba", null), avance = "", resultado = null, aviso = "", desfase = null, visto = 0, ultimoST = 0, ocupado = false, nivelFiltro = lee("co_nivel", "Todas");

function el(tag, texto, clase, al) { const e = document.createElement(tag); if (texto != null) e.textContent = texto; if (clase) e.className = clase; if (al) e.onclick = al; return e }
const par = (t, s, v) => { const f = el("div", null, "fila"); f.append(el("span", t), el("span", v, s)); return f };
const flecha = d => d === "UP" ? "▲ SUBE" : d === "DOWN" ? "▼ BAJA" : "— NEUTRAL";
const color = d => d === "UP" ? "u" : d === "DOWN" ? "d" : "n";

// ---------- Supabase ----------
async function pide(ruta, { method = "GET", body, prefer, espera = 8000 } = {}, token) {
    const h = { apikey: PK, "Content-Type": "application/json" }; if (token) h.Authorization = "Bearer " + token; if (prefer) h.Prefer = prefer;
    const r = await fetch(URL_P + ruta, { method, headers: h, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(espera) });
    const t = await r.text(); if (!r.ok) { const e = Error("Supabase " + r.status); e.status = r.status; throw e }
    return t ? JSON.parse(t) : null;
}
function adopta(t) { sesion = { a: t.access_token, r: t.refresh_token, exp: Date.now() + (t.expires_in || 3600) * 1000, correo: t.user?.email || sesion?.correo }; pon("co_sesion", sesion) }
let renovando = null;
async function api(ruta, op) {
    if (!sesion) throw Error("Sin sesión");
    const guardada = lee("co_sesion", null); if (guardada && guardada.exp > sesion.exp) sesion = guardada;
    if (Date.now() > sesion.exp - 60000) {
        renovando ??= pide("/auth/v1/token?grant_type=refresh_token", { method: "POST", body: { refresh_token: sesion.r } }).then(adopta).catch(e => { if (e.status === 400 || e.status === 401) { salir() } throw e }).finally(() => renovando = null);
        await renovando;
    }
    return pide(ruta, op, sesion.a);
}
function salir() { tablas = []; sesion = null; pon("co_sesion", null); mercados = []; evals = []; pinta() }

// ---------- Datos en vivo ----------
const ahora = () => Date.now() + (desfase ?? 0);
const vivo = () => desfase != null && Date.now() - visto < 6000;
const actual = () => mercados.find(m => m.asset === activo);

async function refresca() {
    const filas = await api("/rest/v1/oracle_feed?select=asset,name,price,server_time,quotes,candle_ts,open_candle&order=name") || [];
    mercados = activeMarkets(filas);
    if (!actual()) { activo = null; visto = 0; ultimoST = 0; }
    const m = actual();
    if (m?.server_time && m.server_time !== ultimoST) {
        if (ultimoST) { visto = Date.now(); const d = m.server_time - Date.now(); desfase = desfase == null || d > desfase || Math.abs(d - desfase) > 10000 ? d : desfase }
        ultimoST = m.server_time;
    }
    await resuelve();
}

let cache = null;
async function velasDe(m) {
    if (!cache || cache.asset !== m.asset || cache.ts !== m.candle_ts) {
        const [f] = await api(`/rest/v1/oracle_feed?select=candles,candle_ts&asset=eq.${m.asset}`);
        cache = { asset: m.asset, ts: f.candle_ts, hist: f.candles.map(([timestamp, open, high, low, close, volume]) => ({ timestamp, open, high, low, close, volume })) };
    }
    const o = m.open_candle, hist = cache.hist.filter(c => c.timestamp < o.timestamp);
    let n = 0; while (n < hist.length && hist[hist.length - 1 - n].timestamp === o.timestamp - (n + 1) * 60000) n++;
    if (n < 149) throw Error(`Historial insuficiente (${n} de 149 velas). Deja ese gráfico abierto en IQ.`);
    return [...hist.slice(-n), o];
}

async function enVivo() {
    const caja = $("envivo"), m = actual(); if (!caja) return;
    if (!m || !vivo()) { caja.textContent = ""; return }
    try {
        const vol = volatility(await velasDe(m));
        if (activo !== m.asset || !caja.isConnected) return;
        caja.textContent = "";
        if (vol) caja.append(el("p", `Volatilidad ${vol.level} · rango relativo ${vol.ratio.toFixed(2)}×`, "c " + (["Alta", "Extrema"].includes(vol.level) ? "d" : "n")));
    } catch (e) { caja.textContent = e.message }
}

async function guarda(r) { await api("/rest/v1/oracle_web_eval?on_conflict=owner,id", { method: "POST", prefer: "resolution=merge-duplicates,return=minimal", body: { id: r.id, created: r.created, data: r } }) }

async function resuelve() {
    for (const r of evals) {
        if (r.estado !== "pendiente") continue;
        const q = (mercados.find(m => m.asset === r.asset)?.quotes || []).slice().sort((a, b) => a.at - b.at);
        let cambio = false;
        if (!r.entrada) { const v = q.find(x => x.at >= r.inicio && x.at <= r.inicio + 3000); if (v) { r.entrada = v; cambio = true } }
        if (r.entrada && q.some(x => x.at > r.fin)) {
            const v = q.filter(x => x.at <= r.fin && x.at >= r.fin - 3000).at(-1);
            if (v) { r.salida = v; r.real = v.price > r.entrada.price ? "UP" : v.price < r.entrada.price ? "DOWN" : "TIE";
                r.estado = r.direccion === "NEUTRAL" ? "neutral" : r.real === "TIE" ? "empate" : r.real === r.direccion ? "acierto" : "error"; cambio = true }
        }
        if (r.estado === "pendiente" && desfase != null && ahora() > r.fin + 12000) { r.estado = "sin verificar"; cambio = true }
        if (cambio) { await guarda(r); if (vista !== "mercado") pinta() }
    }
}

// ---------- Análisis ----------
async function analiza() {
    if (ocupado) return; ocupado = true; aviso = "";
    try {
        const m = actual(); if (!m) throw Error("Elige un mercado.");
        if (!vivo()) throw Error("No llegan precios nuevos. Revisa que IQ Option siga abierto en tu PC.");
        if (!cfg.estr.length) throw Error("Elige al menos una estrategia.");
        vista = "analizando"; pinta();
        await refresca();
        const velas = await velasDe(actual()), res = evalua(velas.slice(-150), niveles15(velas)(velas.at(-1).timestamp));
        const t = ahora();
        let inicio, fin;
        if (cfg.modo === "p80") { inicio = t + 20000; fin = t + 80000 }
        else { inicio = t; fin = Math.ceil((t + 30000) / 60000) * 60000 + (cfg.min - 1) * 60000 }
        resultado = { id: crypto.randomUUID(), created: Math.round(t), asset: m.asset, mercado: m.name, modo: cfg.modo, min: cfg.min, pago: cfg.pago,
            volatilidad: volatility(velas), direccion: decide(res, cfg.estr), inicio, fin, estado: "pendiente",
            estrategias: cfg.estr.map(n => ({ n, d: res[n].d, why: res[n].why })) };
        await guarda(resultado); evals.unshift(resultado); vista = "resultado";
    } catch (e) { aviso = e.message; vista = "mercado" }
    finally { ocupado = false; pinta() }
}

async function opere(dir) {
    const r = resultado, m = mercados.find(x => x.asset === r.asset), monto = Number(cfg.monto);
    if (!vivo() || !m || !(monto > 0)) return;
    if (r.modo === "binaria" && ahora() > r.fin - 30000) { aviso = "Ya cerró la hora de compra de este vencimiento."; return pinta() }
    try {
        if (!tablas.length) await nuevaTabla();
        r.operacion = { dir, monto, pago: cfg.pago, precio: m.price, at: Math.round(ahora()), tabla: tablas[0].id }; await guarda(r); aviso = "";
    } catch (e) { delete r.operacion; aviso = "No se guardó la operación: " + e.message }
    pinta();
}

function ganancia(r) { const o = r.operacion; if (!o || !r.salida) return null; const d = r.salida.price - o.precio; return d === 0 ? 0 : (d > 0) === (o.dir === "UP") ? o.monto * o.pago / 100 : -o.monto }

// ---------- Tablas de operaciones ----------
let tablas = [];
async function cargaTablas() {
    const [t, o] = await Promise.all([
        api("/rest/v1/oracle_web_eval?select=data&data->>sesion=eq.true&order=created.desc&limit=200"),
        api("/rest/v1/oracle_web_eval?select=data&data->operacion=not.is.null&order=created.desc&limit=1000")]);
    tablas = (t || []).map(x => x.data);
    for (const { data: r } of o || []) if (!evals.some(x => x.id === r.id)) evals.push(r);
    evals.sort((a, b) => b.created - a.created);
}
async function nuevaTabla() {
    const t = { sesion: true, id: crypto.randomUUID(), created: Date.now() };
    await guarda(t); tablas.unshift(t); return t;
}
const nombreEstr = r => { const n = r.estrategias.map(s => s.n); return n.length > 4 ? "Las 8 (anteriores)" : n.length === 4 ? "Las 4" : n.sort().join(", ") };

function operaciones(v) {
    const b = el("button", "NUEVAS OPERACIONES", "ancho principal", async () => { b.disabled = true; try { await nuevaTabla(); aviso = "" } catch (e) { aviso = "No se guardó: " + e.message } pinta() });
    v.append(b);
    if (!tablas.length) v.append(el("p", "Pulsa el botón para crear tu primera tabla. Las operaciones que anotes con “Entré SUBE” o “Entré BAJA” se guardan en la más reciente.", "n c"));
    tablas.forEach((t, k) => {
        const ops = evals.filter(r => r.operacion?.tabla === t.id), filas = new Map(), total = { a: 0, p: 0, o: 0, g: 0 };
        for (const r of ops) {
            const e = nombreEstr(r), clave = r.mercado + "|" + e;
            if (!filas.has(clave)) filas.set(clave, { m: r.mercado, e, a: 0, p: 0, o: 0, g: 0 });
            const g = ganancia(r);
            for (const x of [filas.get(clave), total]) { if (g == null || g === 0) x.o++; else { g > 0 ? x.a++ : x.p++; x.g += g } }
        }
        v.append(el("h2", new Date(t.created).toLocaleString() + (k === 0 ? " · actual" : "")));
        const caja = el("div", null, "tabla"), tb = el("table");
        const fila = (celdas, th) => { const tr = el("tr"); celdas.forEach(([txt, c]) => tr.append(el(th ? "th" : "td", txt, c))); tb.append(tr) };
        const dinero = g => [(g < 0 ? "−$" : "$") + Math.abs(g).toFixed(2), g < 0 ? "d" : g > 0 ? "u" : "n"];
        fila([["Mercado"], ["Estrategia"], ["Acert."], ["Perd."], ["Ganancia"]], true);
        for (const x of filas.values()) fila([[x.m], [x.e], [x.a, "u"], [x.p, "d"], dinero(x.g)]);
        fila([["TOTAL"], [""], [total.a, "u"], [total.p, "d"], dinero(total.g)], true);
        caja.append(tb); v.append(caja);
        if (total.o) v.append(el("p", `${total.o} operación(es) pendientes, empatadas o sin verificar (no suman).`, "n"));
    });
}

// ---------- Pantallas ----------
function pinta() {
    const v = $("v"), nav = $("nav"); v.textContent = ""; nav.textContent = ""; nav.hidden = !sesion;
    if (!sesion) return login(v);
    for (const [k, t] of [["mercado", "Mercado"], ["analisis", "Análisis"], ["operaciones", "Operaciones"], ["historial", "Historial"], ["perfil", "Perfil"]]) nav.append(el("button", t, vista === k ? "sel" : "", () => { vista = k; aviso = ""; pinta(); if (k === "operaciones") cargaTablas().then(pinta, e => { aviso = e.message; pinta() }) }));
    if (aviso) v.append(el("p", aviso, "d c"));
    ({ mercado, analisis, operaciones, analizando, resultado: pantallaResultado, historial, perfil, ajustes })[vista](v);
}

function login(v) {
    const c = el("input"), p = el("input"); c.type = "email"; c.placeholder = "Correo del LAB"; c.autocomplete = "username"; p.type = "password"; p.placeholder = "Contraseña del LAB (no la de IQ Option)"; p.autocomplete = "current-password";
    v.append(c, p, el("button", "Entrar", "ancho principal", async () => { try { adopta(await pide("/auth/v1/token?grant_type=password", { method: "POST", body: { email: c.value.trim(), password: p.value } })); await arranca() } catch (e) { aviso = e.status === 400 ? "Correo o contraseña incorrectos." : e.message; pinta() } }));
    if (aviso) v.append(el("p", aviso, "d c"));
}

function mercado(v) {
    v.append(el("button", `Estrategia: ${cfg.estr.length} · ${cfg.modo === "p80" ? "Predictive 80" : "Vencimiento " + cfg.min + " min"} ›`, "ancho", () => { vista = "ajustes"; v.textContent = ""; ajustes(v) }));
    const i = el("input"); i.id = "busca"; i.placeholder = "Buscar un activo"; i.value = busca; i.oninput = () => { busca = i.value; lista() }; v.append(i);
    const f = el("div", null, "chips"); for (const t of ["Todos", "OTC", "Real"]) f.append(el("button", t, filtro === t ? "sel" : "", () => { filtro = t; pinta() })); v.append(f);
    const h = el("h2", null); h.id = "estado"; const l = el("div"); l.id = "lista"; const b = el("button", null, "ancho principal", analiza); b.id = "analiza"; const e = el("div"); e.id = "envivo"; v.append(h, e, b, l); lista();
}

function lista() {
    const l = $("lista"); if (!l) return;
    const ms = mercados.filter(m => (filtro === "Todos" || (filtro === "OTC") === /OTC/.test(m.name)) && m.name.toLowerCase().includes(busca.toLowerCase()));
    const clave = ms.map(m => m.asset).join();
    if (l.dataset.clave !== clave || !l.children.length) {
        l.textContent = ""; l.dataset.clave = clave;
        for (const m of ms) { const b = el("button", null, "fila", () => { activo = m.asset; pon("co_activo", activo); ultimoST = 0; visto = 0; lista() }); b.append(el("span", m.name), el("span")); l.append(b) }
        if (!ms.length) l.append(el("p", mercados.length ? "Sin resultados." : "Todavía no llega ningún mercado desde tu extensión.", "n c"));
    }
    ms.forEach((m, k) => { const b = l.children[k]; b.classList.toggle("sel", m.asset === activo); b.lastChild.textContent = String(m.price) });
    const m = actual(); $("estado").textContent = !m ? "Elige un mercado" : vivo() ? "● En vivo" : "○ Esperando precios nuevos";
    $("analiza").textContent = "Analizar " + (m?.name || ""); $("analiza").disabled = !m || !vivo();
}

function ajustes(v) {
    v.append(el("h2", "Estrategias")); const e = el("div", null, "chips");
    for (const n of NOMBRES) e.append(el("button", n, cfg.estr.includes(n) ? "sel" : "", ev => { cfg.estr = cfg.estr.includes(n) ? cfg.estr.filter(x => x !== n) : [...cfg.estr, n]; ev.target.classList.toggle("sel"); pon("co_cfg3", cfg) }));
    v.append(e, el("h2", "Vencimiento")); const t = el("div", null, "chips");
    for (const [modo, min, txt] of [["binaria", 1, "1 min"], ["binaria", 2, "2 min"], ["binaria", 5, "5 min"], ["p80", 1, "20 s antes (1 min)"]])
        t.append(el("button", txt, cfg.modo === modo && cfg.min === min ? "sel" : "", () => { cfg.modo = modo; cfg.min = min; pon("co_cfg3", cfg); v.textContent = ""; ajustes(v) }));
    v.append(t, el("button", "Usar", "ancho principal", () => { vista = "mercado"; pinta() }));
}

// ---------- Análisis con datos históricos (BACKTEST) ----------
const cifra = (n, h, nv) => { const c = nv && nv !== "Todas" ? prueba?.cuentaVol?.[n]?.[h]?.[nv] : prueba?.cuenta?.[n]?.[h]; return c?.n ? { p: c.g / c.n, n: c.n, m: 1.96 * Math.sqrt(c.g / c.n * (1 - c.g / c.n) / (c.n / h)) } : null };

function analisis(v) {
    // AQUÍ ESTÁ LA CLAVE: Llamamos a comprobar() importado de estrategias.js
    const b = el("button", avance ? "Analizando… " : "Analizar datos históricos", "ancho principal", async () => {
        if (avance) return; avance = "Cargando… "; aviso = ""; pinta();
        try {
            // Ejecutamos la función comprobar que está en estrategias.js
            prueba = await comprobar(api, t => { avance = t; if (vista === "analisis") pinta() });
            pon("co_prueba", prueba);
        } catch (e) { aviso = "Error: " + e.message; console.error(e); }
        avance = ""; if (vista === "analisis") pinta();
    });
    b.disabled = !!avance; v.append(b);

    if (avance) return v.append(el("p", avance, "n c"));
    if (!prueba) return v.append(el("p", "Usa el historial que el conector descarga de IQ Option.", "n c"));
    if (!prueba.velas) return v.append(el("p", "Todavía no hay historial descargado. Deja IQ abierto con gráficos de 1 min.", "d c"));

    const nec = 1 / (1 + cfg.pago / 100), dia = t => new Date(t).toLocaleDateString();
    v.append(el("h2", `${prueba.velas} velas · ${prueba.mercados} mercado(s) · ${dia(prueba.desde)} a ${dia(prueba.hasta)}`));

    if (prueba.cuentaVol) {
        const f = el("div", null, "chips");
        for (const nv of ["Todas", ...NIVELES]) f.append(el("button", nv, nivelFiltro === nv ? "sel" : "", () => { nivelFiltro = nv; pon("co_nivel", nivelFiltro); pinta() }));
        v.append(f, el("p", "Filtra las señales por la volatilidad del mercado en el momento de analizar.", "n"));
    }

    const caja = el("div", null, "tabla"), tb = el("table"), fila = (c, th) => { const tr = el("tr"); for (const [x, cl] of c) tr.append(el(th ? "th" : "td", x, cl)); tb.append(tr) };
    fila([["Estrategia"], ...PLAZOS.map(h => [h + " min"])], true);

    for (const n of [...NOMBRES, ...CRT]) {
        fila([[n], ...PLAZOS.map(h => {
            const c = cifra(n, h, nivelFiltro); if (!c) return ["—", "n"];
            const ok = c.n / h >= 300 && c.p - c.m > nec;
            return [`${ok ? "★ " : ""}${(100 * c.p).toFixed(1)}% ±${(100 * c.m).toFixed(1)} (${c.n})`, ok ? "u" : "n"]
        })]);
    }
    caja.append(tb); v.append(caja, el("p", `Acierto, margen y (señales). Para no perder necesitas ${(100 * nec).toFixed(1)}%. ★ = lo supera aun restando el margen.`, "n"));

    if (prueba.marti) {
        v.append(el("h2", "CRT con martingala de 1 paso (1 min, $1 y luego $2)"));
        for (const n of CRT) {
            const m = prueba.marti[n]; if (!m?.n) continue;
            const k = cfg.pago / 100, neto = (m.primera * k + m.segunda * (2 * k - 1) - m.nada * 3) / m.n;
            v.append(par(n, "", `gana ${(100 * (m.primera + m.segunda) / m.n).toFixed(1)}% de ${m.n}`),
                par("Resultado medio por señal", neto < 0 ? "d" : "u", (neto < 0 ? "−$" : "+$") + Math.abs(neto).toFixed(3)));
        }
    }
}

function analizando(v) { v.append(el("p", "Analizando el mercado", "c"), el("p", cfg.estr.join(" • "), "n c"), el("div", null, "giro")) }

function pantallaResultado(v) {
    const r = resultado, h = r.modo === "p80" ? 1 : r.min;
    v.append(el("p", r.mercado, "n c"), el("div", r.direccion === "UP" ? "SUBIDA ▲" : r.direccion === "DOWN" ? "BAJADA ▼" : "NO OPERAR", "gran " + color(r.direccion)),
        el("p", "Vence " + new Date(r.fin - (desfase ?? 0)).toLocaleTimeString() + " · " + r.estado, "n c"));
    if (r.volatilidad) v.append(el("p", `Volatilidad al analizar: ${r.volatilidad.level} (${r.volatilidad.ratio.toFixed(2)}×)`, "c"));
    if (r.operacion) { const g = ganancia(r); v.append(el("p", `Tu entrada: ${flecha(r.operacion.dir)} $${r.operacion.monto}` + (g == null ? " · pendiente" : ` · ${g >= 0 ? "+" : "−"}$${Math.abs(g).toFixed(2)}`), "c")) }
    else if (r.estado === "pendiente") { const d = el("div", null, "fila"); d.append(el("button", "Entré SUBE", "ancho u", () => opere("UP")), el("button", "Entré BAJA", "ancho d", () => opere("DOWN"))); v.append(el("h2", "Anota tu operación demo en el momento de hacerla"), d) }
    v.append(el("h2", "Estrategias utilizadas"));
    for (const s of r.estrategias) { const c = cifra(s.n, h); v.append(par(s.n, color(s.d), flecha(s.d)), el("p", (s.why || "") + (c ? ` · en el historial acertó ${(100 * c.p).toFixed(1)}%` : ""), "n")) }
    v.append(el("button", "Nuevo análisis", "ancho", () => { vista = "mercado"; aviso = ""; pinta() }));
}

function historial(v) {
    const n = e => evals.filter(r => r.estado === e).length, a = n("acierto"), f = n("error"), neto = evals.reduce((s, r) => s + (ganancia(r) ?? 0), 0);
    v.append(par("Señales: aciertos / errores", "", a + " / " + f), par("Acierto de señales", "", a + f ? (100 * a / (a + f)).toFixed(1) + "%" : "—"), par("Necesario con pago " + cfg.pago + "%", "", (100 / (1 + cfg.pago / 100)).toFixed(1) + "%"), par("Sin señal / sin verificar", "", n("neutral") + " / " + n("sin verificar")), par("Neto de tus operaciones", neto < 0 ? "d" : "u", (neto < 0 ? "−$" : "$") + Math.abs(neto).toFixed(2)));
    v.append(el("button", "Descargar JSON", "ancho", () => { const u = URL.createObjectURL(new Blob([JSON.stringify(evals)], { type: "application/json" })); const x = el("a"); x.href = u; x.download = "evaluaciones.json"; x.click(); setTimeout(() => URL.revokeObjectURL(u), 1000) }));
    for (const r of evals.slice(0, 100)) v.append(el("button", `${new Date(r.created).toLocaleTimeString()} · ${r.mercado} · ${flecha(r.direccion)} · ${r.estado}`, "ancho", () => { resultado = r; vista = "resultado"; pinta() }));
}

function perfil(v) {
    v.append(el("p", sesion.correo || "", "c"));
    for (const [k, t] of [["pago", "Pago que muestra IQ (%)"], ["monto", "Monto por operación ($)"]]) { const i = el("input"); i.type = "number"; i.min = "1"; i.value = cfg[k]; i.onchange = () => { const x = Number(i.value); if (x > 0) { cfg[k] = x; pon("co_cfg3", cfg) } }; v.append(el("h2", t), i) }
    v.append(el("button", "Cerrar sesión", "ancho", salir), el("p", "Uso en cuenta demo. No es asesoramiento financiero.", "n c"));
}

async function ciclo() {
    try { if (sesion && !ocupado) { await refresca(); if (vista === "mercado") { lista(); await enVivo() } } }
    catch (e) { if (vista === "mercado" && $("estado")) $("estado").textContent = "Sin conexión: " + e.message }
    setTimeout(ciclo, evals.some(r => r.estado === "pendiente") || vista === "mercado" ? 1200 : 4000);
}

async function arranca() {
    aviso = ""; vista = "mercado";
    try { evals = (await api("/rest/v1/oracle_web_eval?select=data&data->>auto=is.null&data->>sesion=is.null&order=created.desc&limit=500") || []).map(x => x.data); await cargaTablas() }
    catch (e) { aviso = "No se pudo leer el historial. ¿Ejecutaste supabase.sql? (" + e.message + ")" }
    pinta();
}

pinta(); if (sesion) arranca(); ciclo();
