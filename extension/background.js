
"use strict";

// ======================================================
// CANDLE ORACLE CONECTOR V4.2.1
// OMNIBT V5.3 - DIRECT FEED + HISTORIAL IQ OPTION
// ======================================================

const URL_P = "https://mqljvgyzpsxcchghlqnk.supabase.co";
const PK = "sb_publishable_Pt35BRPp_JUlamL4Gg9zwg_Os0tktqW";

const OMNIBT_ORIGIN = "https://omnibt.github.io";
const OMNIBT_PATH = "/analisis/lab53.html";
const OMNIBT_MESSAGE = "OMNIBT_GET_SNAPSHOT_V1";

const MINUTE = 60000;
const REQUIRED = 360;
const KEEP = 1200;
const HIST = 1e12;

let sent = new Map();
let busy = false;
let loading = false;
let recentLoading = false;
let iqTab = null;
let feedSession = null;
let generation = 0;

let omnibtRequests = [];

const recent = new Map();
const lastBackfill = new Map();


// ======================================================
// REINICIO
// ======================================================

function resetFeed() {
    generation++;
    sent.clear();
    recent.clear();
    lastBackfill.clear();
}


// ======================================================
// VALIDACION DE VELAS
// ======================================================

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
    ) return;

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
        ) continue;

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

    for (const t of conflicts) batch.delete(t);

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

        const remove = [...map.keys()]
            .sort((a, b) => a - b)
            .slice(0, map.size - KEEP);

        for (const t of remove) map.delete(t);
    }
}


// ======================================================
// HISTORIAL CONSECUTIVO
// ======================================================

function continuous(asset, cutoff) {

    const map = recent.get(asset);

    if (!map || !Number.isSafeInteger(cutoff)) {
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


// ======================================================
// SOLICITUD DE HISTORIAL A IQ OPTION
// REUTILIZA GET_HISTORY EXISTENTE
// ======================================================

async function fetchOfficialHistory(asset, cutoff) {

    if (!iqTab) {
        throw Error("PESTANA_IQ_NO_DISPONIBLE");
    }

    const tab = iqTab;
    const g = generation;

    const result = await chrome.tabs.sendMessage(
        tab,
        {
            type: "GET_HISTORY",
            asset,
            to: Math.floor(cutoff / 1000)
        },
        {
            frameId: 0
        }
    );

    if (g !== generation) {
        throw Error("SESION_IQ_CAMBIADA");
    }

    if (!Array.isArray(result?.rows)) {
        throw Error("HISTORIAL_IQ_NO_RECIBIDO");
    }

    addRecent(
        asset,
        result.rows,
        cutoff,
        true
    );

    return continuous(asset, cutoff);
}


// ======================================================
// ASEGURAR HISTORIAL PARA OMNIBT
// ======================================================

async function ensureMarketHistory(s) {

    const cutoff = feedCutoff(s);

    if (
        !Number.isSafeInteger(cutoff) ||
        cutoff % MINUTE !== 0
    ) {
        throw Error("CORTE_M1_INVALIDO");
    }

    let rows = continuous(s.asset, cutoff);

    // Recuperación si faltan velas.
    if (rows.length < REQUIRED) {

        const now = Date.now();

        const previous = lastBackfill.get(s.asset) || 0;

        if (now - previous < 5000) {

            throw Error(
                "HISTORIAL_INSUFICIENTE_" + rows.length
            );

        }

        lastBackfill.set(s.asset, now);

        rows = await fetchOfficialHistory(
            s.asset,
            cutoff
        );
    }

    if (rows.length < REQUIRED) {

        throw Error(
            "HISTORIAL_INSUFICIENTE_" +
            rows.length +
            "_DE_" +
            REQUIRED
        );
    }

    // Verificar continuidad completa.
    for (let i = 1; i < rows.length; i++) {

        if (
            rows[i][0] - rows[i - 1][0] !== MINUTE
        ) {
            throw Error("HUECO_EN_HISTORIAL");
        }
    }

    return rows;
}


// ======================================================
// BACKFILL AUTOMATICO ORIGINAL
// ======================================================

function scheduleRecent(snap) {

    if (recentLoading || loading) return true;

    const now = Date.now();

    const s = (snap.list || []).find(s =>
        s.size === 60 &&
        s.openCandle &&
        now - s.seen <= 10000 &&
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
                {
                    frameId: 0
                }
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

    if (prefer) headers.Prefer = prefer;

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
    (await chrome.storage.local.get("session")).session || null;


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
        throw Error("SIN_SESION");
    }

    if (Date.now() > s.expires - 60000) {

        await save(
            await request(
                "/auth/v1/token?grant_type=refresh_token",
                {
                    refresh_token: s.refresh
                }
            ),
            s.email
        );

        s = await getSession();
    }

    return s.access;
}


// ======================================================
// LECTURA IQ OPTION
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
                    resolve => setTimeout(
                        () => resolve(null),
                        3000
                    )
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
// CONVERTIR VELAS PARA OMNIBT
// ======================================================

function convertCandles(rows) {

    return rows.map(r => ({

        timestamp: r[0],

        from: r[0] / 1000,

        to: r[0] / 1000 + 60,

        open: r[1],

        high: r[2],

        low: r[3],

        close: r[4],

        volume: r[5]

    }));
}


// ======================================================
// PUBLICACION ORIGINAL EN SUPABASE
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
        ) continue;

        count++;

        const series = ingest(snap, s);

        maxClosed = Math.max(
            maxClosed,
            series.length
        );

        const signature = JSON.stringify(series);
        const prev = sent.get(s.asset) || {};

        if (
            prev.seen === s.seen &&
            prev.signature === signature
        ) continue;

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

            row.candle_ts = series.at(-1)?.[0] || 0;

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

    return { count, maxClosed };
}


// ======================================================
// HISTORIAL DE ENTRENAMIENTO ORIGINAL
// ======================================================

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
            ) continue;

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

                if (!Array.isArray(r?.rows)) break;

                if (i === 0) {

                    addRecent(
                        s.asset,
                        r.rows,
                        feedCutoff(s),
                        true
                    );
                }

                const before = rows.size;

                for (const v of r.rows) {
                    if (validRow(v)) rows.set(v[0], v);
                }

                if (rows.size === before) break;

                to = Math.floor(
                    Math.min(...rows.keys()) / 1000
                ) - 1;
            }

            const candles = [...rows.values()]
                .sort((a, b) => a[0] - b[0]);

            if (candles.length < 1000) {

                done[s.asset] = {
                    at: Date.now() - 12 * 3600000 + 300000,
                    n: candles.length
                };

                await chrome.storage.local.set({
                    hist2: done
                });

                continue;
            }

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

        console.warn("Historial:", e.message);

    } finally {

        loading = false;

    }
}


// ======================================================
// ESTADO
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
// CICLO ORIGINAL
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

        const { count, maxClosed } = await publish(snap);

        if (!scheduleRecent(snap)) {
            history(snap);
        }

        await status(
            count
                ? `Enviando ${count} mercado(s). Hasta ${maxClosed} velas consecutivas.`
                : "IQ abierto, sin velas M1 recientes.",
            count > 0
        );

    } catch (e) {

        await status(e.message, false);

    } finally {

        busy = false;

    }
}


// ======================================================
// SEGURIDAD DE COMUNICACION EXTERNA
// ======================================================

function senderAllowed(sender) {

    try {

        const u = new URL(sender.url);

        return (
            u.origin === OMNIBT_ORIGIN &&
            u.pathname === OMNIBT_PATH
        );

    } catch {

        return false;

    }
}


function rateAllowed() {

    const now = Date.now();

    omnibtRequests = omnibtRequests.filter(
        t => now - t < 1000
    );

    if (omnibtRequests.length >= 5) return false;

    omnibtRequests.push(now);

    return true;
}


// ======================================================
// SNAPSHOT DIRECTO CON HISTORIAL RECUPERADO
// ======================================================

async function omnibtSnapshot(asset) {

    const snap = await readIQ();

    if (!snap) {
        throw Error("IQ_OPTION_NO_CONECTADO");
    }

    if (feedSession !== snap.session) {

        resetFeed();
        feedSession = snap.session;
    }

    const s = (snap.list || []).find(x =>
        x.asset === asset &&
        x.size === 60
    );

    if (!s || !s.openCandle) {
        throw Error("MERCADO_NO_DISPONIBLE");
    }

    const now = Date.now();

    if (
        !Number.isFinite(s.seen) ||
        now - s.seen > 5000 ||
        now < s.seen - 1000
    ) {
        throw Error("COTIZACION_DESACTUALIZADA");
    }

    // Primero incorporar el historial que ya posee el interceptor.
    let rows = ingest(snap, s);

    // Recuperar desde IQ Option si el tramo local está incompleto.
    if (rows.length < REQUIRED) {

        rows = await ensureMarketHistory(s);
    }

    if (rows.length < REQUIRED) {
        throw Error("HISTORIAL_INSUFICIENTE");
    }

    // Confirmar que el snapshot sigue siendo reciente.
    const latest = await readIQ();

    if (!latest) {
        throw Error("LECTOR_IQ_DESCONECTADO");
    }

    const current = (latest.list || []).find(x =>
        x.asset === asset &&
        x.size === 60
    );

    if (
        !current ||
        !current.openCandle ||
        Date.now() - current.seen > 5000
    ) {
        throw Error("SNAPSHOT_DESACTUALIZADO");
    }

    // Si cambió la vela durante la recuperación, no mezclar contextos.
    if (
        current.openCandle.timestamp !==
        s.openCandle.timestamp
    ) {
        throw Error("CAMBIO_DE_VELA_DURANTE_CARGA");
    }

    // Usar el historial recuperado, no snap.series vacío.
    rows = continuous(asset, feedCutoff(current));

    if (rows.length < REQUIRED) {
        throw Error("HISTORIAL_NO_CONSECUTIVO");
    }

    const closedCandles = convertCandles(rows);

    const result = {

        ok: true,

        protocol: "OMNIBT_DIRECT_V1",

        extensionVersion: "4.2.1",

        asset,

        name: String(
            latest.names?.[asset] ||
            "Activo " + asset
        ),

        snapshotAt: Date.now(),

        market: {

            key: current.key,

            size: 60,

            seen: current.seen,

            serverTime: current.serverTime,

            price: current.price,

            openCandle: current.openCandle,

            quotes: (current.quotes || []).slice(-1200),

            closedCandles

        },

        status: {

            connected: true,

            frames: latest.status?.frames || 0,

            historySource: "IQ_OPTION_GET_HISTORY",

            historyVerified: true,

            consecutiveM1: closedCandles.length

        }

    };

    return result;
}


// ======================================================
// MENSAJES EXTERNOS
// ======================================================

chrome.runtime.onMessageExternal.addListener(
    (message, sender, sendResponse) => {

        if (!senderAllowed(sender)) {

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

        if (!rateAllowed()) {

            sendResponse({
                ok: false,
                error: "LIMITE_DE_SOLICITUDES"
            });

            return false;
        }

        const asset = Number(message.asset);

        if (
            !Number.isSafeInteger(asset) ||
            asset <= 0 ||
            asset >= HIST
        ) {

            sendResponse({
                ok: false,
                error: "MERCADO_INVALIDO"
            });

            return false;
        }

        omnibtSnapshot(asset)
            .then(sendResponse)
            .catch(e => {

                console.warn(
                    "[OMNIBT V5.3]",
                    e.message
                );

                sendResponse({
                    ok: false,
                    error: String(
                        e.message || "ERROR_LECTURA"
                    ).slice(0, 200)
                });

            });

        return true;
    }
);


// ======================================================
// RELOJ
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
                "Reloj para mantener la captura de datos."
        }).catch(() => {});

    }
}


// ======================================================
// EVENTOS DE LA EXTENSION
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

                    reply({ ok: true });

                })

                .catch(e => {

                    reply({
                        error: e.status === 400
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

                reply({ ok: true });

            });

            return true;
        }

    }
);


ensureClock();

console.log(
    "[CANDLE ORACLE] V4.2.1 + OMNIBT V5.3 + HISTORIAL IQ ACTIVADO"
);
