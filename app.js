import { activeMarkets, volatility } from "./market.mjs";
import { NOMBRES, PLAZOS, niveles15, analiza as evalua, decide, comprobar, CRT } from "./estrategias.js";

const URL_P = "https://mqljvgyzpsxcchghlqnk.supabase.co";
const PK = "sb_publishable_Pt35BRPp_JUlamL4Gg9zwg_Os0tktqW";

const $ = id => document.getElementById(id);
const lee = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d } catch { return d } };
const pon = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)) } catch {} };

let sesion = lee("co_sesion", null), cfg = lee("co_cfg3", { estr: NOMBRES, modo: "binaria", min: 1, pago: 85, monto: 1 });
if (!cfg.patrones) { cfg.estr = [NOMBRES[0]]; cfg.patrones = true; pon("co_cfg3", cfg) }

let vista = "mercado", mercados = [], activo = lee("co_activo", null), filtro = "Todos", busca = "", evals = [], prueba = lee("co_prueba", null), avance = " ", resultado = null, aviso = " ", desfase = null, visto = 0, ultimoST = 0, ocupado = false;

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
    if (!m || !vivo()) { caja.textContent = " "; return }
    try {
        const vol = volatility(await velasDe(m));
        if (activo !== m.asset || !caja.isConnected) return;
        caja.textContent = " ";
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
    if (ocupado) return; ocupado = true; aviso = " ";
    try {
        const m = actual(); if (!m) throw Error("Elige un mercado.");
        if (!vivo()) throw Error("No llegan precios nuevos. Revisa que IQ Option siga abierto en tu PC.");
        if (!cfg.estr.length) throw Error("Elige al menos una estrategia.");
        vista = "analizando"; pinta();
        await refresca();
        const velas = await
