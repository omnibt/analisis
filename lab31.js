import {
    LAB_VERSION,
    LOOKBACK,
    cleanCandles,
    features,
    liveHypothesis,
    predict,
    wilson
} from "./lab.js";

export const VERSION = "lab75-hybrid-v31";

const MINUTE = 60000;
const MODEL = "qwen/qwen3.8-27b";
const CAP = 48;
const DAY = 86400000;

const URL_P = "https://mqljvgyzpsxcchghlqnk.supabase.co";
const PK = "sb_publishable_Pt35BRPp_JUlamL4Gg9zwg_Os0tktqW";

const dir = d => d === "UP" || d === "DOWN";
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const pct = x => x == null ? "—" : (100 * x).toFixed(1) + "%";

const label = d =>
    d === "UP" ? "SUBE (compra demo)" :
    d === "DOWN" ? "BAJA (venta demo)" :
    "ESPERA";

const time = t => new Date(t).toLocaleTimeString(
    "es-SV",
    { hour12: false }
);

const $ = id => document.getElementById(id);

const text = (id, s) => {
    $(id).textContent = s;
};

function read(k, def) {
    try {
        return JSON.parse(localStorage.getItem(k)) ?? def;
    } catch {
        return def;
    }
}

function write(k, v) {
    localStorage.setItem(k, JSON.stringify(v));
}

// ======================================================
// SUPABASE Y AUTENTICACIÓN
// ======================================================

let renewing = null;

async function request(
    path,
    method = "GET",
    body,
    token,
    timeout = 8000,
    prefer
) {
    const headers = {
        apikey: PK,
        "Content-Type": "application/json"
    };

    if (token) {
        headers.Authorization = "Bearer " + token;
    }

    if (prefer) {
        headers.Prefer = prefer;
    }

    const r = await fetch(URL_P + path, {
        method,
        headers,
        body: body === undefined
            ? undefined
            : JSON.stringify(body),

        signal: AbortSignal.timeout(
            Math.max(1, Math.floor(timeout))
        )
    });

    const raw = await r.text();

    let data = null;

    try {
        data = raw ? JSON.parse(raw) : null;
    } catch {}

    if (!r.ok) {
        const e = Error(
            "Supabase " + r.status +
            " · " +
            (data?.error || data?.message || "Solicitud fallida")
        );

        e.status = r.status;
        throw e;
    }

    return data;
}

async function api(
    path,
    {
        method = "GET",
        body,
        timeout = 8000,
        prefer
    } = {}
) {
    let s = read("co_sesion", null);

    if (!s?.a || !s.r) {
        throw Error(
            "Abre el bot principal e inicia sesión primero."
        );
    }

    if (owner && s.correo !== owner) {
        throw Error("Cambió la sesión. Recarga el LAB.");
    }

    if (Date.now() >= s.exp - 60000) {
        renewing ??= (async () => {
            const t = await request(
                "/auth/v1/token?grant_type=refresh_token",
                "POST",
                { refresh_token: s.r }
            );

            s = {
                a: t.access_token,
                r: t.refresh_token,

                exp: Date.now() +
                    (t.expires_in || 3600) * 1000,

                correo: t.user?.email || s.correo
            };

            write("co_sesion", s);

            return s;

        })().finally(() => renewing = null);

        s = await renewing;
    }

    if (owner && s.correo !== owner) {
        throw Error("Cambió la sesión. Recarga el LAB.");
    }

    return request(
        path,
        method,
        body,
        s.a,
        timeout,
        prefer
    );
}

function account() {
    return read("co_sesion", null)?.correo || "";
}

// ======================================================
// CONTROL DE CUOTAS DE QWEN
// ======================================================

function qKey() {
    return "co_lab31_q_" + account();
}

function quota() {
    const a = read(qKey(), {
        times: [],
        pause: 0
    });

    return {
        times: (a.times || []).filter(
            x => Number.isFinite(x) &&
                x > Date.now() - DAY
        ),

        pause: a.pause || 0
    };
}

function reserveQ() {
    const a = quota();
    const now = Date.now();

    if (
        a.pause > now ||
        a.times.length >= CAP
    ) {
        return false;
    }

    a.times.push(now);

    write(qKey(), a);

    return true;
}

function pauseQ() {
    const a = quota();

    a.pause = Date.now() + 8 * 3600000;

    write(qKey(), a);
}

const skipped = reason => ({
    status: "skipped",
    direction: null,
    reason
});

const unavailable = reason => ({
    status: "unavailable",
    direction: null,
    reason
});

// ======================================================
// CONSENSO DE MOTORES
// ======================================================

export function combine(h, q) {
    const ml = {
        status: "ok",
        direction: h.direction,
        scoreUp: h.scoreUp,
        model: LAB_VERSION
    };

    return {
        ml,
        qwen: q,

        consensus: q.status !== "ok"

            ? {
                status: q.status,
                direction: null,
                reason: q.reason
            }

            : {
                status: "ok",

                direction:
                    dir(ml.direction) &&
                    ml.direction === q.direction

                        ? ml.direction
                        : "NEUTRAL"
            }
    };
}

// ======================================================
// CONSULTA DINÁMICA A QWEN
// ======================================================

async function callQwen(closed, h) {
    const left = h.start - Date.now();

    if (left <= 2500) {
        return unavailable(
            "Tiempo insuficiente para consultar Qwen."
        );
    }

    if (!reserveQ()) {
        return skipped(
            "Límite local de Qwen o pausa por cuota."
        );
    }

    try {
        const r = await api(
            "/functions/v1/omnibt",

            {
                method: "POST",

                timeout: Math.min(
                    13000,
                    left - 1500
                ),

                body: {
                    mode: "analyze",

                    targetStart: h.start,

                    candles: closed.slice(-60).map(c => ({
                        timestamp: c.timestamp,
                        open: c.open,
                        high: c.high,
                        low: c.low,
                        close: c.close
                    }))
                }
            }
        );

        if (
            !r?.ok ||
            r.demo !== true ||
            r.provider !== "Groq" ||
            r.model !== MODEL ||
            r.targetStart !== h.start ||
            r.targetEnd !== h.end ||
            !["UP", "DOWN", "NEUTRAL"].includes(r.direction) ||
            !Number.isFinite(r.score) ||
            r.score < 0 ||
            r.score > 1 ||
            !Number.isFinite(r.latencyMs) ||
            r.latencyMs < 0 ||
            typeof r.reason !== "string"
        ) {
            return unavailable(
                "Respuesta de Qwen no válida."
            );
        }

        if (Date.now() >= h.start - 1500) {
            return unavailable("Respuesta tardía.");
        }

        return {
            status: "ok",
            model: r.model,
            direction: r.direction,
            score: r.score,
            reason: r.reason.slice(0, 500),
            latencyMs: r.latencyMs
        };

    } catch (e) {

        if (e.status === 429) {
            pauseQ();
        }

        return unavailable(
            e.status === 429

                ? "Cuota de Groq agotada; pausa de 8 h."

                : "Qwen no disponible: " +
                    (e.status || "tiempo/conexión")
        );
    }
}

// ======================================================
// VERIFICACIÓN DE RESULTADOS
// ======================================================

export function outcome(row, quotes, now) {
    if (row.estado !== "pendiente") return null;

    const q = quotes.filter(x =>
        Number.isFinite(x.at) &&
        Number.isFinite(x.price) &&
        x.price > 0

    ).sort((a, b) => a.at - b.at);

    const r = { ...row };

    if (!r.entrada) {
        r.entrada = q.find(x =>
            x.at >= r.inicio &&
            x.at <= r.inicio + 3000
        );
    }

    if (
        r.entrada &&
        q.some(x => x.at > r.fin)
    ) {
        const e = q.filter(x =>
            x.at >= r.fin - 3000 &&
            x.at <= r.fin

        ).at(-1);

        if (e) {
            r.salida = e;

            r.real =
                e.price > r.entrada.price ? "UP" :
                e.price < r.entrada.price ? "DOWN" :
                "TIE";

            r.estado =
                r.direccion === "NEUTRAL" ? "neutral" :
                r.real === "TIE" ? "empate" :
                r.real === r.direccion ? "acierto" :
                "error";
        }
    }

    if (
        r.estado === "pendiente" &&
        now > r.fin + 60000
    ) {
        r.estado = "sin verificar";
    }

    return (
        r.estado !== row.estado ||
        !!r.entrada !== !!row.entrada
    ) ? r : null;
}

// ======================================================
// ESTADÍSTICAS INDEPENDIENTES
// ======================================================

export function stats(rows, key, paired = false) {
    const s = {
        windows: 0,
        signals: 0,
        wins: 0,
        losses: 0,
        ties: 0,
        neutral: 0,
        skipped: 0,
        unavailable: 0,
        pending: 0,
        unverified: 0
    };

    const seen = new Set();

    for (const r of rows) {

        if (
            paired &&
            r.engines?.qwen?.status !== "ok"
        ) {
            continue;
        }

        const k = r.asset + ":" + r.inicio;

        if (seen.has(k)) continue;

        seen.add(k);
        s.windows++;

        const e = r.engines?.[key];

        if (e?.status === "skipped") {
            s.skipped++;
            continue;
        }

        if (e?.status !== "ok") {
            s.unavailable++;
            continue;
        }

        if (!dir(e.direction)) {
            s.neutral++;
            continue;
        }

        s.signals++;

        if (r.real === "TIE") {
            s.ties++;

        } else if (dir(r.real)) {

            if (e.direction === r.real) {
                s.wins++;
            } else {
                s.losses++;
            }

        } else if (r.estado === "sin verificar") {
            s.unverified++;

        } else {
            s.pending++;
        }
    }

    const n = s.wins + s.losses;

    return {
        ...s,

        n,

        accuracy: n
            ? s.wins / n
            : null,

        coverage: s.windows
            ? s.signals / s.windows
            : 0,

        interval: wilson(s.wins, n)
    };
}

function scoreDirection(p, t, v) {
    if (
        !v ||
        ["Alta", "Extrema"].includes(v.level) ||
        p === .5
    ) {
        return "NEUTRAL";
    }

    return p >= t ? "UP" :
        p <= 1 - t ? "DOWN" :
        "NEUTRAL";
}

function assess(rows, ml, t) {
    const rs = rows.map(r => ({
        ...r,

        engines: {
            model: {
                status: "ok",

                direction: scoreDirection(
                    predict(r.trainingInput, ml),
                    t,
                    r.volatilidad
                )
            }
        }
    }));

    return stats(rs, "model");
}

// ======================================================
// ENTRENAMIENTO DE CANDIDATO NOCTURNO
// ======================================================

// Ajusta un candidato independiente con las muestras
// nuevas verificadas. No modifica el modelo congelado.

export function challenger(rows, base) {
    const w0 = base?.selected?.ml?.w;
    const m = base?.selected?.ml;

    if (
        !Array.isArray(w0) ||
        w0.length !== 51 ||
        !Array.isArray(m.mu) ||
        !Array.isArray(m.sd)
    ) {
        throw Error("Modelo base incompatible.");
    }

    const all = rows.filter(r =>
        r.modelId === base.modelId &&
        dir(r.real) &&
        Array.isArray(r.trainingInput) &&
        r.trainingInput.length === w0.length &&
        r.trainingInput.every(Number.isFinite)

    ).sort((a, b) => a.inicio - b.inicio);

    if (all.length < 220) {
        return {
            trained: false,

            reason:
                "Se requieren por lo menos 220 ejemplos nuevos no empatados; hay " +
                all.length,

            examples: all.length
        };
    }

    const c1 = all[
        Math.floor(all.length * .60)
    ].inicio;

    const c2 = all[
        Math.floor(all.length * .80)
    ].inicio;

    // Separación cronológica con purga temporal.

    const tr = all.filter(
        r => r.fin <= c1 - 2 * MINUTE
    );

    const ca = all.filter(
        r =>
            r.inicio >= c1 + 2 * MINUTE &&
            r.fin <= c2 - 2 * MINUTE
    );

    const te = all.filter(
        r => r.inicio >= c2 + 2 * MINUTE
    );

    if (
        tr.length < 100 ||
        ca.length < 35 ||
        te.length < 35 ||
        !tr.some(r => r.real === "UP") ||
        !tr.some(r => r.real === "DOWN")
    ) {
        return {
            trained: false,
            reason: "Muestra cronológica insuficiente después de la purga.",
            examples: all.length,
            train: tr.length,
            calibration: ca.length,
            test: te.length
        };
    }

    const w = w0.slice();

    let bias = m.bias;

    const z = tr.map(r =>
        r.trainingInput.map((x, j) =>
            clamp(
                (x - m.mu[j]) / m.sd[j],
                -8,
                8
            )
        )
    );

    const y = tr.map(
        r => r.real === "UP" ? 1 : 0
    );

    // 20 épocas de ajuste regularizado.
    // Se conserva el escalador del modelo congelado.

    for (let ep = 0; ep < 20; ep++) {

        const grad = w.map(() => 0);

        let db = 0;

        for (let i = 0; i < z.length; i++) {

            let p = bias;

            for (let j = 0; j < w.length; j++) {
                p += w[j] * z[i][j];
            }

            const e =
                1 / (1 + Math.exp(-clamp(p, -35, 35))) -
                y[i];

            db += e;

            for (let j = 0; j < w.length; j++) {
                grad[j] += e * z[i][j];
            }
        }

        const lr = .04 / Math.sqrt(1 + ep / 10);

        bias -= lr * (
            db / z.length +
            .10 * (bias - m.bias)
        );

        for (let j = 0; j < w.length; j++) {

            w[j] -= lr * (
                grad[j] / z.length +
                .10 * (w[j] - w0[j])
            );
        }
    }

    const candidate = {
        ...m,
        w,
        bias
    };

    const t = base.selected.threshold;

    return {
        trained: true,

        baseId: base.modelId,

        examples: all.length,

        train: tr.length,

        calibration: ca.length,

        test: te.length,

        cut1: c1,

        cut2: c2,

        threshold: t,

        method: "Logistic anchored update 20 epochs",

        candidate,

        calibrationBase: assess(ca, m, t),

        calibrationCandidate: assess(ca, candidate, t),

        testBase: assess(te, m, t),

        testCandidate: assess(te, candidate, t),

        promoted: false
    };
}

// ======================================================
// ESTADO GENERAL
// ======================================================

let models = new Map();
let rows = [];
let asset = null;
let feed = null;
let busy = false;
let pollBusy = false;
let night = null;
let lastResult = null;
let report = null;

let lastAttempt = 0;
let notice = "Inicializando…";
let owner = "";
let switching = false;

const frozen = () => models.get(asset);

const currentOpen = () =>
    feed?.open_candle?.timestamp;

function fresh() {
    const o = currentOpen();
    const t = Date.now();

    return (
        feed?.asset === asset &&
        Number.isSafeInteger(o) &&
        t >= o &&
        t < o + MINUTE &&
        Number.isFinite(feed.server_time) &&
        Math.abs(t - feed.server_time) < 10000
    );
}

function say(s) {
    notice = s;
    text("notice", s);
}

function assertOwner() {
    if (account() !== owner) {
        throw Error("Cambió la sesión. Recarga el LAB.");
    }
}

// ======================================================
// RECUPERACIÓN DE HIPÓTESIS
// ======================================================

async function fetchRows(a) {
    const all = [];

    for (let offset = 0; ; offset += 500) {

        const part = await api(
            "/rest/v1/oracle_web_eval?select=data" +
            "&data->>lab=eq.true" +
            "&data->>experimentVersion=eq." + VERSION +
            "&data->>asset=eq." + a +
            "&order=created.desc,id.desc" +
            "&limit=500&offset=" + offset
        ) || [];

        all.push(...part.map(x => x.data));

        if (part.length < 500) break;
    }

    return all;
}

async function loadAsset(a) {
    switching = true;
    asset = a;
    feed = null;
    lastResult = null;
    lastAttempt = 0;

    try {
        rows = await fetchRows(a);

        renderStats();

        say("Mercado cargado. Esperando cotizaciones…");

    } finally {
        switching = false;
    }
}

function renderStats() {

    const rs = rows.filter(r =>
        r.modelId === frozen()?.modelId &&
        (!night || r.runId === night.id)
    );

    const cfg = [
        ["ML", "ml", false],

        [
            "ML (mismas ventanas que Qwen)",
            "ml",
            true
        ],

        ["Qwen", "qwen", false],

        ["Consenso", "consensus", false]
    ];

    const body = $("stats");

    body.replaceChildren();

    for (const [name, k, paired] of cfg) {

        const a = stats(rs, k, paired);

        const tr = document.createElement("tr");

        for (const v of [
            name,
            a.windows,
            a.signals,
            a.wins,
            a.losses,
            a.ties,
            pct(a.accuracy),
            pct(a.coverage),
            a.pending,
            a.unverified,
            a.skipped,
            a.unavailable
        ]) {
            const td = document.createElement("td");

            td.textContent = v;

            tr.append(td);
        }

        body.append(tr);
    }

    text(
        "exampleCount",

        rs.filter(r =>
            dir(r.real) &&
            Array.isArray(r.trainingInput)
        ).length +

        " ejemplos nuevos con dirección"
    );
}

// ======================================================
// GUARDADO SEGURO
// ======================================================

async function persistNew(r, timeout) {
    await api(
        "/rest/v1/oracle_web_eval",

        {
            method: "POST",

            timeout,

            prefer: "missing=default,return=minimal",

            body: {
                id: r.id,
                created: r.created,
                data: r
            }
        }
    );
}

async function persistOutcome(r) {

    const data = await api(
        "/rest/v1/oracle_web_eval?id=eq." +
        encodeURIComponent(r.id) +
        "&select=id",

        {
            method: "PATCH",

            body: {
                data: r
            },

            prefer: "return=representation"
        }
    );

    if (
        !Array.isArray(data) ||
        data.length !== 1
    ) {
        throw Error(
            "No se confirmó la actualización del resultado."
        );
    }
}

// ======================================================
// ANÁLISIS DINÁMICO Y NOCTURNO
// ======================================================

async function register(auto = false) {
    if (busy || switching) return;

    busy = true;

    const a = asset;
    const m = frozen();
    const o = currentOpen();

    // Siempre apunta a la siguiente vela.
    const target = o + MINUTE;

    const run = auto ? night : null;
    const clicked = Date.now();

    let qDeferred = false;

    try {

        assertOwner();

        if (!m) {
            throw Error(
                "Guarda primero el modelo ML V2 en el LAB principal."
            );
        }

        // El modelo existente tiene un margen técnico de 5 s.
        // Ya no exigimos los 20 segundos anteriores.

        if (
            !fresh() ||
            target - clicked < 5000
        ) {
            throw Error(
                "ESPERA: faltan menos de 5 s o no llegan datos recientes."
            );
        }

        if (
            rows.some(
                r => r.asset === a &&
                    r.inicio === target
            ) ||
            lastAttempt === target
        ) {
            throw Error(
                "La ventana ya fue analizada."
            );
        }

        lastAttempt = target;

        say("Analizando la siguiente vela…");

        const [d] = await api(
            "/rest/v1/oracle_feed?select=candles&asset=eq." + a,

            {
                timeout: Math.min(
                    8000,
                    target - Date.now() - 1500
                )
            }

        ) || [];

        const closed = cleanCandles(
            d?.candles || [],
            o

        ).slice(-LOOKBACK);

        const h = liveHypothesis(
            closed,
            m,
            o,
            Date.now()
        );

        const f = features(closed);

        if (!f || h.start !== target) {
            throw Error("La ventana cambió.");
        }

        if (
            !fresh() ||
            currentOpen() !== o ||
            asset !== a
        ) {
            throw Error("Cambió el gráfico.");
        }

        if (
            auto &&
            run?.phase !== "running"
        ) {
            throw Error("Modo nocturno detenido.");
        }

        const due =
            !auto ||
            run.nextQwen <= target;

        let q;

        if (due) {

            if (auto) {
                run.nextQwen =
                    target + 10 * MINUTE;
            }

            say(
                "Consultando Qwen con límite de tiempo…"
            );

            q = await callQwen(closed, h);

        } else {

            q = skipped(
                "Muestreo nocturno: una consulta cada diez minutos."
            );

            qDeferred = true;
        }

        if (
            asset !== a ||
            !fresh() ||
            currentOpen() !== o ||
            account() !== owner ||
            Date.now() >= target - 1500
        ) {
            throw Error(
                "ESPERA: respuesta tardía, no se registra ni se cambia la vela."
            );
        }

        if (
            auto &&
            run?.phase !== "running"
        ) {
            throw Error("Modo nocturno detenido.");
        }

        const engines = combine(h, q);

        const r = {
            lab: true,

            labVersion: LAB_VERSION,

            experimentVersion: VERSION,

            id: crypto.randomUUID(),

            modelId: m.modelId,

            candidate: m.selected.id,

            created: Date.now(),

            asset: a,

            mercado: m.name,

            modo: "lab",

            min: 1,

            sourceCandle: h.source,

            volatilidad: h.vol,

            families: h.families,

            engines,

            direccion: h.direction,

            inicio: target,

            fin: target + MINUTE,

            estado: "pendiente",

            estrategias: [],

            historicalQualified: m.qualified,

            // 51 variables conocidas antes del resultado.
            trainingInput: f.x,

            clickedAt: clicked,

            runId: run?.id || null
        };

        await persistNew(
            r,

            Math.min(
                5000,
                target - Date.now() - 500
            )
        );

        rows.unshift(r);

        renderStats();

        if (Date.now() < target) {

            lastResult = r;

            say(
                "Hipótesis registrada" +

                (
                    qDeferred
                        ? " · ML solamente."
                        : "."
                )
            );

        } else {

            lastResult = null;

            say(
                "Registro confirmado tarde. No se muestra señal para esa entrada."
            );
        }

    } catch (e) {

        say(e.message);

    } finally {

        busy = false;

        renderClock();
    }
}

// ======================================================
// VERIFICACIÓN PERIÓDICA
// ======================================================

async function verify() {
    for (
        const r of rows.filter(
            r => r.estado === "pendiente"
        )
    ) {

        const n = outcome(
            r,
            feed?.quotes || [],
            Date.now()
        );

        if (n) {
            await persistOutcome(n);

            Object.assign(r, n);

            renderStats();
        }
    }
}

// ======================================================
// GUARDAR CANDIDATO SIN REEMPLAZAR MODELO
// ======================================================

async function saveCandidate(result, run) {

    const t = Date.now();

    const version =
        "lab75-challenger-v31-" + run.id;

    await api(
        "/rest/v1/oracle_web_eval",

        {
            method: "POST",

            prefer: "missing=default,return=minimal",

            body: {

                id: crypto.randomUUID(),

                created: t,

                data: {

                    labModel: true,

                    asset: run.asset,

                    version,

                    created: t,

                    model: {

                        version,

                        ...result,

                        runId: run.id
                    }
                }
            }
        }
    );
}

// ======================================================
// FINALIZACIÓN Y ENTRENAMIENTO
// ======================================================

async function finish() {

    if (
        !night ||
        night.phase !== "settling" ||
        busy
    ) {
        return;
    }

    const run = night;

    if (
        rows.some(r =>
            r.runId === run.id &&
            r.estado === "pendiente"
        ) &&
        Date.now() < run.stopped + 2 * MINUTE
    ) {
        return;
    }

    run.phase = "training";

    say("Evaluando candidato separado…");

    try {

        report = challenger(
            rows.filter(
                r => r.runId === run.id
            ),

            frozen()
        );

        if (report.trained) {

            try {

                await saveCandidate(report, run);

                say(
                    "Candidato separado entrenado y guardado. No sustituye el modelo base."
                );

            } catch (e) {

                say(
                    "Candidato entrenado; guardado remoto no confirmado. Exporta el JSON."
                );
            }

        } else {

            say(
                "Sesión terminada. " +
                report.reason
            );
        }

    } catch (e) {

        say(
            "Entrenamiento no completado: " +
            e.message
        );
    }

    run.phase = "done";

    renderStats();

    renderReport();
}

function halt() {

    if (night?.phase === "running") {

        night.phase = "settling";

        night.stopped = Date.now();

        say(
            "Detenido. Verificando las hipótesis pendientes."
        );
    }
}

// ======================================================
// PROGRAMACIÓN AUTOMÁTICA NOCTURNA
// ======================================================

function maybeAuto() {

    if (night?.phase !== "running") return;

    if (Date.now() >= night.end) {
        halt();
        return;
    }

    if (!fresh() || busy) return;

    const x = Date.now() - currentOpen();

    const target = currentOpen() + MINUTE;

    // La programación automática utiliza una ventana
    // con margen suficiente. El modo manual es dinámico.

    if (
        x >= 12000 &&
        x <= 30000 &&
        lastAttempt !== target &&
        !rows.some(r => r.inicio === target)
    ) {
        void register(true);
    }
}

// ======================================================
// ACTUALIZAR DATOS DE MERCADO
// ======================================================

async function poll() {

    if (
        pollBusy ||
        switching ||
        asset == null
    ) {
        return;
    }

    pollBusy = true;

    const a = asset;

    try {

        assertOwner();

        const [r] = await api(
            "/rest/v1/oracle_feed?select=asset,name,server_time,open_candle,quotes&asset=eq." + a
        ) || [];

        if (a !== asset) return;

        feed = r || null;

        await verify();

        maybeAuto();

    } catch (e) {

        say(e.message);

    } finally {

        pollBusy = false;

        if (
            night?.phase === "running" &&
            Date.now() >= night.end
        ) {
            halt();
        }

        if (night?.phase === "settling") {
            void finish();
        }
    }
}

// ======================================================
// RELOJ DINÁMICO Y RESULTADO
// ======================================================

function renderClock() {

    const now = Date.now();

    const o = currentOpen();

    const isFresh = fresh();

    const active = night && [
        "running",
        "settling",
        "training"
    ].includes(night.phase);

    const target = isFresh
        ? o + MINUTE
        : null;

    const next = target
        ? Math.max(
            0,
            Math.ceil((target - now) / 1000)
        )
        : null;

    const a = lastResult;

    const observing =
        a &&
        a.asset === asset &&
        now >= a.inicio &&
        now < a.fin;

    const display = observing

        ? Math.ceil((a.fin - now) / 1000)

        : next;

    text(
        "clock",

        display == null

            ? "--"

            : String(display).padStart(2, "0") + " s"
    );

    text(
        "clockLabel",

        observing

            ? "Hasta el vencimiento observado"

            : "Hasta la próxima vela"
    );

    text(
        "horizon",

        next == null

            ? "—"

            : (next + 60) + " s"
    );

    text(
        "connection",

        isFresh

            ? "Datos recientes"

            : "Sin datos recientes"
    );

    text(
        "entry",

        observing

            ? time(a.inicio)

            : target

                ? time(target)

                : "—"
    );

    text(
        "expiry",

        observing

            ? time(a.fin)

            : target

                ? time(target + MINUTE)

                : "—"
    );

    text(
        "signal",

        a &&
        now < a.inicio &&
        a.asset === asset

            ? label(a.engines.consensus.direction)

            : a &&
                now >= a.inicio &&
                now < a.fin

                ? "Ventana en observación"

                : "ESPERA"
    );

    text(
        "detail",

        a && a.asset === asset

            ? (
                "ML: " +
                label(a.engines.ml.direction) +

                " · Qwen: " +

                (
                    a.engines.qwen.status === "ok"

                        ? label(a.engines.qwen.direction)

                        : a.engines.qwen.reason
                ) +

                " · Entrada " + time(a.inicio) +

                " · Fin " + time(a.fin)
            )

            : "Sin hipótesis reciente."
    );

    text(
        "nightState",

        night

            ? night.phase === "running"

                ? "Activo hasta " + time(night.end)

                : night.phase === "settling"

                    ? "Esperando resultados"

                    : night.phase === "training"

                        ? "Entrenando candidato"

                        : "Finalizado"

            : "Desactivado"
    );

    text(
        "qCount",

        quota().times.length +

        " / " + CAP +

        " consultas (últimas 24 h)"
    );

    $("asset").disabled =
        !!active ||
        busy ||
        switching;

    $("manual").disabled =
        !!active ||
        busy ||
        switching ||
        !isFresh ||
        next < 5 ||
        !frozen();

    $("start").disabled =
        !!active ||
        busy ||
        switching ||
        !frozen() ||
        !isFresh;

    $("stop").disabled =
        night?.phase !== "running";
}

// ======================================================
// INFORME DEL CANDIDATO
// ======================================================

function renderReport() {

    if (!report) {

        text(
            "candidate",
            "Sin candidato nocturno."
        );

        return;
    }

    if (!report.trained) {

        text(
            "candidate",
            report.reason
        );

        return;
    }

    text(
        "candidate",

        "Candidato separado · Train " + report.train +

        " · Cal " + report.calibration +

        " · Test " + report.test +

        " · Base test " + pct(report.testBase.accuracy) +

        " · Candidato test " + pct(report.testCandidate.accuracy) +

        " · No activado."
    );
}

// ======================================================
// INICIAR SESIÓN NOCTURNA
// ======================================================

function startNight() {

    if (
        !fresh() ||
        !frozen() ||
        busy ||
        switching
    ) {
        return;
    }

    report = null;
    lastResult = null;

    const now = Date.now();

    night = {

        id: crypto.randomUUID(),

        asset,

        modelId: frozen().modelId,

        start: now,

        end: now + 8 * 3600000,

        nextQwen: 0,

        phase: "running"
    };

    say(
        "Modo nocturno activo durante 8 horas. Solo investigación demo."
    );

    renderStats();

    renderReport();

    renderClock();
}

// ======================================================
// EXPORTAR DATOS
// ======================================================

function exportData() {

    const data = {

        version: VERSION,

        asset,

        model: frozen(),

        night,

        report,

        predictions: rows
    };

    const url = URL.createObjectURL(

        new Blob(

            [JSON.stringify(data, null, 2)],

            {
                type: "application/json"
            }
        )
    );

    const a = document.createElement("a");

    a.href = url;

    a.download = "lab31-" + asset + ".json";

    a.click();

    setTimeout(
        () => URL.revokeObjectURL(url),
        1000
    );
}

// ======================================================
// INICIALIZACIÓN
// ======================================================

async function init() {

    try {

        owner = account();

        if (!owner) {
            throw Error(
                "Inicia sesión en el bot principal y vuelve a esta página."
            );
        }

        const m = await api(

            "/rest/v1/oracle_web_eval?select=data" +

            "&data->>labModel=eq.true" +

            "&data->>version=eq." + LAB_VERSION +

            "&order=created.desc&limit=500"

        ) || [];

        for (const { data: r } of m) {

            if (
                r.model?.selected?.ml &&
                !models.has(Number(r.asset))
            ) {

                models.set(
                    Number(r.asset),
                    r.model
                );
            }
        }

        if (!models.size) {

            throw Error(
                "No hay un modelo ML congelado. Entrénalo en el LAB principal."
            );
        }

        const select = $("asset");

        select.replaceChildren();

        for (const [id, r] of models) {

            select.append(
                new Option(
                    r.name,
                    String(id)
                )
            );
        }

        const pref = read("co_activo", null);

        const initial = models.has(pref)

            ? pref

            : models.keys().next().value;

        select.value = String(initial);

        select.onchange = async () => {

            night = null;

            report = null;

            renderReport();

            try {

                await loadAsset(
                    Number(select.value)
                );

            } catch (e) {

                say(e.message);
            }
        };

        $("manual").onclick = () => register(false);

        $("start").onclick = startNight;

        $("stop").onclick = halt;

        $("export").onclick = exportData;

        await loadAsset(initial);

        await poll();

        setInterval(
            () => void poll(),
            3500
        );

        setInterval(
            renderClock,
            250
        );

        renderClock();

    } catch (e) {

        say(e.message);
    }
}

if (typeof document !== "undefined") {
    void init();
}
