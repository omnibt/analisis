// CANDLE ORACLE CONECTOR
// Recuperación automática del historial reciente.
// Compatible con LAB V3 — ML + Qwen.
// No ejecuta operaciones.

const URL_P = "https://mqljvgyzpsxcchghlqnk.supabase.co";
const PK = "sb_publishable_Pt35BRPp_JUlamL4Gg9zwg_Os0tktqW";

let sent = new Map();
let busy = false;
let loading = false;
let iqTab = null;

let recentLoading = false;
let feedSession = null;
let generation = 0;

const recent = new Map();
const lastBackfill = new Map();

const MINUTE = 60000;
const REQUIRED = 360;
const KEEP = 1200;
const HIST = 1e12;

// ======================================================
// HISTORIAL RECIENTE
// ======================================================

function resetFeed() {
    generation++;
    sent.clear();
    recent.clear();
    lastBackfill.clear();
}

function validRow(r) {
    return (
        Array.isArray(r) &&
        Number.isSafeInteger(r[0]) &&
        r[0] > 0 &&
        r[0] % MINUTE === 0 &&
        r.slice(1, 5).length === 4 &&
        r.slice(1, 5).every(
            x => Number.isFinite(x) && x > 0
        ) &&
        r[2] >= Math.max(r[1], r[4]) &&
        r[3] <= Math.min(r[1], r[4])
    );
}

function addRecent(asset, rows, cutoff, official = false) {
    if (
        !Number.isSafeInteger(cutoff) ||
        cutoff % MINUTE !== 0
    ) {
        return;
    }

    let map = recent.get(asset);

    if (!map) {
        map = new Map();
        recent.set(asset, map);
    }

    const batch = new Map();
    const conflicts = new Set();

    for (const r of rows || []) {
        if (
            !validRow(r) ||
            r[0] + MINUTE > cutoff
        ) {
            continue;
        }

        const clean = [
            r[0],
            r[1],
            r[2],
            r[3],
            r[4],
            typeof r[5] === "number" &&
            Number.isFinite(r[5])
                ? r[5]
                : null
        ];

        const old = batch.get(r[0]);

        if (
            old &&
            old.slice(1, 5).some(
                (x, i) => x !== clean[i + 1]
            )
        ) {
            conflicts.add(r[0]);
        }

        batch.set(r[0], clean);
    }

    for (const t of conflicts) {
        batch.delete(t);
    }

    for (const [t, row] of batch) {
        const old = map.get(t);

        if (!old || official || !old.official) {
            map.set(t, {
                row,
                official
            });
        }
    }

    if (map.size > KEEP) {
        for (
            const t of [...map.keys()]
                .sort((a, b) => a - b)
                .slice(0, map.size - KEEP)
        ) {
            map.delete(t);
        }
    }
}

// Obtener exclusivamente velas consecutivas anteriores
// a la vela abierta.

function continuous(asset, cutoff) {
    const map = recent.get(asset);

    if (
        !map ||
        !Number.isSafeInteger(cutoff)
    ) {
        return [];
    }

    const rows = [];

    for (
        let t = cutoff - MINUTE;
        rows.length < 600;
        t -= MINUTE
    ) {
        const r = map.get(t);

        if (!r) break;

        rows.push(r.row);
    }

    return rows.reverse();
}

function feedCutoff(s) {
    return s.openCandle?.timestamp;
}

function ingest(snap, s) {
    const cutoff = feedCutoff(s);
    const series = snap.series?.[s.key] || [];

    addRecent(
        s.asset,

        series.map(c => [
            c.timestamp,
            c.open,
            c.high,
            c.low,
            c.close,
            c.volume
        ]),

        cutoff
    );

    return continuous(s.asset, cutoff);
}

// Descargar historial reciente si faltan las 360 velas.
// Limita la frecuencia de solicitudes por mercado.

function scheduleRecent(snap) {
    if (recentLoading || loading) return true;

    const now = Date.now();

    const s = (snap.list || []).find(s =>
        s.size === 60 &&
        s.openCandle &&
        now - s.seen <= 10000 &&
        Number.isSafeInteger(feedCutoff(s)) &&
        continuous(
            s.asset,
            feedCutoff(s)
        ).length < REQUIRED &&
        now - (lastBackfill.get(s.asset) || 0) >= 60000
    );

    if (!s) return false;

    const tab = iqTab;
    const g = generation;
    const cutoff = feedCutoff(s);

    lastBackfill.set(s.asset, now);

    recentLoading = true;

    (async () => {
        try {
            const r = await chrome.tabs.sendMessage(
                tab,

                {
                    type: "GET_HISTORY",
                    asset: s.asset,
                    to: Math.floor(cutoff / 1000)
                },

                { frameId: 0 }
            );

            if (
                g === generation &&
                Array.isArray(r?.rows)
            ) {
                addRecent(
                    s.asset,
                    r.rows,
                    cutoff,
                    true
                );
            }

        } catch (e) {
            console.warn(
                "Historial reciente:",
                e.message
            );

        } finally {
            recentLoading = false;
        }
    })();

    return true;
}

// ======================================================
// SUPABASE
// ======================================================

async function request(
    path,
    body,
    token,
    prefer,
    wait = 5000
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
        method: "POST",
        headers,
        body: JSON.stringify(body),
        credentials: "omit",
        signal: AbortSignal.timeout(wait)
    });

    const t = await r.text();

    if (!r.ok) {
        const e = Error("Supabase " + r.status);
        e.status = r.status;
        throw e;
    }

    return t ? JSON.parse(t) : null;
}

const getSession = async () =>
    (await chrome.storage.local.get("session"))
        .session || null;

async function save(t, email) {
    await chrome.storage.local.set({
        session: {
            access: t.access_token,
            refresh: t.refresh_token,
            email,
            expires:
                Date.now() +
                (t.expires_in || 3600) * 1000
        }
    });
}

// La contraseña no se guarda.
// Solo se guarda la sesión de Supabase.

async function login(email, password) {
    await save(
        await request(
            "/auth/v1/token?grant_type=password",
            { email, password }
        ),
        email
    );

    resetFeed();
}

async function accessToken() {
    let s = await getSession();

    if (!s) {
        throw Error(
            "Sin sesión: abre las opciones de la extensión."
        );
    }

    if (Date.now() > s.expires - 60000) {
        try {
            await save(
                await request(
                    "/auth/v1/token?grant_type=refresh_token",
                    {
                        refresh_token: s.refresh
                    }
                ),
                s.email
            );

        } catch (e) {
            if (
                e.status === 400 ||
                e.status === 401
            ) {
                await chrome.storage.local.remove("session");
            }

            throw e;
        }

        s = await getSession();
    }

    return s.access;
}

// ======================================================
// LECTURA DE IQ OPTION
// ======================================================

async function readIQ() {
    const tabs = await chrome.tabs.query({
        url: [
            "https://iqoption.com/*",
            "https://*.iqoption.com/*"
        ]
    });

    for (const tab of tabs) {
        try {
            const r = await Promise.race([
                chrome.tabs.sendMessage(
                    tab.id,

                    {
                        type: "GET_SNAPSHOT_V290"
                    },

                    {
                        frameId: 0
                    }
                ),

                new Promise(
                    f => setTimeout(f, 3000)
                )
            ]);

            if (r?.snapshot?.status?.connected) {
                iqTab = tab.id;
                return r.snapshot;
            }

        } catch {}
    }

    return null;
}

// ======================================================
// PUBLICACIÓN DE DATOS EN VIVO
// ======================================================

async function publish(snap) {
    const jwt = await accessToken();
    const now = Date.now();

    let count = 0;
    let maxClosed = 0;

    for (const s of snap.list || []) {
        if (
            s.size !== 60 ||
            !s.openCandle ||
            now - s.seen > 10000
        ) {
            continue;
        }

        count++;

        const series = ingest(snap, s);

        const ts = series.at(-1)?.[0] || 0;

        const prev = sent.get(s.asset) || {};

        maxClosed = Math.max(
            maxClosed,
            series.length
        );

        const signature = JSON.stringify(series);

        if (
            prev.seen === s.seen &&
            prev.signature === signature
        ) {
            continue;
        }

        const row = {
            asset: s.asset,

            name: String(
                snap.names?.[s.asset] ||
                "Activo " + s.asset
            ).slice(0, 120),

            price: s.price,

            server_time: s.serverTime || null,

            open_candle: s.openCandle,

            quotes: (s.quotes || []).filter(
                q => q.seen >= now - 45000
            )
        };

        if (prev.signature !== signature) {
            row.candle_ts = ts;
            row.candles = series;
        }

        await request(
            "/rest/v1/oracle_feed?on_conflict=owner,asset",

            row,

            jwt,

            "resolution=merge-duplicates,return=minimal"
        );

        sent.set(s.asset, {
            seen: s.seen,
            signature
        });
    }

    return {
        count,
        maxClosed
    };
}

// ======================================================
// HISTORIAL DE ENTRENAMIENTO
// ======================================================

// Conserva el mecanismo original de descarga
// de hasta 30 bloques de 1000 velas.

async function history(snap) {
    if (loading) return;

    loading = true;

    try {
        const done = (
            await chrome.storage.local.get("hist2")
        ).hist2 || {};

        for (const s of snap.list || []) {
            if (
                s.size !== 60 ||
                Date.now() - s.seen > 10000 ||
                Date.now() - (done[s.asset]?.at || 0)
                    < 12 * 3600000
            ) {
                continue;
            }

            const g = generation;
            const rows = new Map();

            let to = Math.floor(Date.now() / 1000);

            for (let i = 0; i < 30; i++) {
                const r = await chrome.tabs.sendMessage(
                    iqTab,

                    {
                        type: "GET_HISTORY",
                        asset: s.asset,
                        to
                    },

                    {
                        frameId: 0
                    }
                );

                if (g !== generation) return;

                if (
                    i === 0 &&
                    Array.isArray(r?.rows)
                ) {
                    addRecent(
                        s.asset,
                        r.rows,
                        feedCutoff(s),
                        true
                    );
                }

                const before = rows.size;

                for (const v of r?.rows || []) {
                    if (validRow(v)) {
                        rows.set(v[0], v);
                    }
                }

                if (rows.size === before) break;

                to = Math.floor(
                    Math.min(...rows.keys()) / 1000
                ) - 1;
            }

            if (rows.size < 1000) {
                done[s.asset] = {
                    at:
                        Date.now() -
                        12 * 3600000 +
                        300000,

                    n: rows.size
                };

                await chrome.storage.local.set({
                    hist2: done
                });

                continue;
            }

            const candles = [...rows.values()].sort(
                (a, b) => a[0] - b[0]
            );

            await request(
                "/rest/v1/oracle_feed?on_conflict=owner,asset",

                {
                    asset: HIST + s.asset,

                    name: String(
                        snap.names?.[s.asset] ||
                        "Activo " + s.asset
                    ).slice(0, 120),

                    price: 0,

                    quotes: [],

                    candles,

                    candle_ts: candles.at(-1)[0]
                },

                await accessToken(),

                "resolution=merge-duplicates,return=minimal",

                120000
            );

            done[s.asset] = {
                at: Date.now(),
                n: candles.length
            };

            await chrome.storage.local.set({
                hist2: done
            });
        }

    } catch (e) {
        console.warn(
            "Historial:",
            e.message
        );

    } finally {
        loading = false;
    }
}

// ======================================================
// ESTADO DEL CONECTOR
// ======================================================

async function status(text, ok) {
    await chrome.storage.local.set({
        status: {
            text,
            ok,
            at: Date.now()
        }
    });

    await chrome.action.setBadgeText({
        text: ok ? "ON" : "!"
    });

    await chrome.action.setBadgeBackgroundColor({
        color: ok ? "#1f9d55" : "#c0392b"
    });
}

// ======================================================
// CICLO DE ACTUALIZACIÓN
// ======================================================

async function tick() {
    if (busy) return;

    busy = true;

    try {
        if (!await getSession()) {
            return await status(
                "Falta iniciar sesión.",
                false
            );
        }

        const snap = await readIQ();

        if (!snap) {
            return await status(
                "Abre o recarga IQ Option.",
                false
            );
        }

        if (feedSession !== snap.session) {
            resetFeed();
            feedSession = snap.session;
        }

        const {
            count,
            maxClosed
        } = await publish(snap);

        // Prioridad: completar historial para LAB V3.
        // Después se descarga el histórico de entrenamiento.

        if (!scheduleRecent(snap)) {
            history(snap);
        }

        await status(
            count
                ? `Enviando ${count} mercado(s). Hasta ${maxClosed} velas cerradas consecutivas.`
                : "IQ abierto, sin velas de 1 min recientes.",

            count > 0
        );

    } catch (e) {
        await status(
            e.message,
            false
        );

    } finally {
        busy = false;
    }
}

// ======================================================
// RELOJ DEL CONECTOR
// ======================================================

async function ensureClock() {
    const contexts = await chrome.runtime.getContexts({
        contextTypes: ["OFFSCREEN_DOCUMENT"]
    });

    if (!contexts.length) {
        await chrome.offscreen.createDocument({
            url: "clock.html",

            reasons: ["WORKERS"],

            justification:
                "Reloj que mantiene el envío de datos cada segundo."

        }).catch(() => {});
    }
}

// ======================================================
// EVENTOS DE LA EXTENSIÓN
// ======================================================

chrome.runtime.onInstalled.addListener(async () => {
    await ensureClock();

    if (!await getSession()) {
        chrome.runtime.openOptionsPage();
    }
});

chrome.runtime.onStartup.addListener(ensureClock);

chrome.action.onClicked.addListener(() => {
    ensureClock();
    chrome.runtime.openOptionsPage();
});

chrome.runtime.onMessage.addListener(
    (m, s, reply) => {
        if (s.id !== chrome.runtime.id) return;

        if (
            m?.type === "TICK" ||
            m?.type === "ORACLE_FEED_TICK" ||
            m?.source === "CANDLE_TICK"
        ) {
            tick();
            return;
        }

        if (
            s.url !== chrome.runtime.getURL("options.html")
        ) {
            return;
        }

        if (m?.type === "LOGIN") {
            login(m.email, m.password)

                .then(async () => {
                    await ensureClock();

                    reply({
                        ok: true
                    });
                })

                .catch(e => {
                    reply({
                        error:
                            e.status === 400
                                ? "Correo o contraseña incorrectos."
                                : e.message
                    });
                });

            return true;
        }

        if (m?.type === "LOGOUT") {
            chrome.storage.local.remove([
                "session",
                "hist2"
            ]).then(() => {
                resetFeed();

                reply({
                    ok: true
                });
            });

            return true;
        }
    }
);

ensureClock();


// ======================================================
// OMNIBT V5.3 - CONEXION DIRECTA DE SOLO LECTURA
// Candle Oracle Conector V4.2.1
// ======================================================

const OMNIBT_ALLOWED_ORIGIN =
    "https://omnibt.github.io";

const OMNIBT_ALLOWED_PATH =
    "/analisis/lab53.html";

const OMNIBT_MESSAGE =
    "OMNIBT_GET_SNAPSHOT_V1";

let omnibtRequests = [];

function omnibtSenderAllowed(sender) {

    try {

        const u = new URL(sender.url);

        return (
            u.origin === OMNIBT_ALLOWED_ORIGIN &&
            u.pathname === OMNIBT_ALLOWED_PATH
        );

    } catch {

        return false;

    }

}

function omnibtRateAllowed() {

    const now = Date.now();

    omnibtRequests =
        omnibtRequests.filter(
            t => now - t < 1000
        );

    if (omnibtRequests.length >= 5) {
        return false;
    }

    omnibtRequests.push(now);

    return true;

}


// ======================================================
// RECIBIR SOLICITUD DESDE LAB53.HTML
// ======================================================

chrome.runtime.onMessageExternal.addListener(

    (message, sender, sendResponse) => {

        if (!omnibtSenderAllowed(sender)) {

            sendResponse({
                ok: false,
                error: "ORIGEN_NO_AUTORIZADO"
            });

            return false;

        }

        if (message?.type !== OMNIBT_MESSAGE) {

            sendResponse({
                ok: false,
                error: "MENSAJE_NO_RECONOCIDO"
            });

            return false;

        }

        if (!omnibtRateAllowed()) {

            sendResponse({
                ok: false,
                error: "LIMITE_DE_SOLICITUDES"
            });

            return false;

        }

        const requestedAsset =
            Number(message.asset);

        if (
            !Number.isSafeInteger(requestedAsset) ||
            requestedAsset <= 0 ||
            requestedAsset >= HIST
        ) {

            sendResponse({
                ok: false,
                error: "MERCADO_INVALIDO"
            });

            return false;

        }

        (async () => {

            try {

                // Leer directamente el snapshot de IQ Option.
                const snap = await readIQ();

                if (
                    !snap ||
                    !snap.status?.connected
                ) {

                    throw Error(
                        "IQ_OPTION_NO_CONECTADO"
                    );

                }

                // Localizar exclusivamente el mercado solicitado.
                const market = (
                    snap.list || []
                ).find(s =>
                    s.asset === requestedAsset &&
                    s.size === 60
                );

                if (!market) {

                    throw Error(
                        "MERCADO_NO_DISPONIBLE"
                    );

                }

                const now = Date.now();

                if (
                    !Number.isFinite(market.seen) ||
                    now - market.seen > 5000 ||
                    now < market.seen - 1000
                ) {

                    throw Error(
                        "COTIZACION_DESACTUALIZADA"
                    );

                }

                if (!market.openCandle) {

                    throw Error(
                        "VELA_ACTUAL_NO_DISPONIBLE"
                    );

                }

                const series =
                    snap.series?.[market.key] || [];

                const name =
                    snap.names?.[requestedAsset] ||
                    "Activo " + requestedAsset;

                // Entregar únicamente el mercado solicitado.
                sendResponse({

                    ok: true,

                    protocol: "OMNIBT_DIRECT_V1",

                    extensionVersion: "4.2.1",

                    asset: requestedAsset,

                    name,

                    snapshotAt: snap.snapshotAt,

                    market: {

                        key: market.key,

                        size: market.size,

                        seen: market.seen,

                        serverTime: market.serverTime,

                        price: market.price,

                        openCandle: market.openCandle,

                        quotes: market.quotes || [],

                        closedCandles: series

                    },

                    status: {

                        connected: true,

                        frames: snap.status?.frames || 0

                    }

                });

            } catch (e) {

                sendResponse({

                    ok: false,

                    error: String(
                        e?.message || "ERROR_DE_LECTURA"
                    ).slice(0, 200)

                });

            }

        })();

        return true;

    }

);

console.log(
    "[CANDLE ORACLE] OMNIBT V5.3 externo habilitado."
);

