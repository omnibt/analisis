// LAB 75: investigación de opciones binarias a 1 minuto.
// No ejecuta órdenes de trading.

import {
    analiza,
    niveles15,
    NOMBRES,
    crt
} from "./estrategias.js";

export const LAB_VERSION = "lab75-v1";
export const MINUTE = 60000;
export const LOOKBACK = 360;
export const GOAL = 0.75;

export const MINIMUM = Object.freeze({
    train: 100,
    calibration: 60,
    test: 100,
    forward: 100
});

export const CANDIDATES = Object.freeze([
    {
        id: "familias2",
        name: "2 familias independientes, sin oposición",
        min: 2
    },
    {
        id: "familias3",
        name: "3 familias independientes, sin oposición",
        min: 3
    },
    {
        id: "giro",
        name: "Patrón + nivel 15 min",
        pair: ["pattern", "zone"]
    },
    {
        id: "impulso",
        name: "Patrón + EMA 9/21",
        pair: ["pattern", "ema"]
    },
    {
        id: "reversion",
        name: "Patrón + Bollinger/RSI",
        pair: ["pattern", "band"]
    },
    {
        id: "crt",
        name: "CRT + patrón o nivel",
        crt: true
    }
]);

const mean = a =>
    a.reduce((s, x) => s + x, 0) / a.length;

const directional = d =>
    d === "UP" || d === "DOWN";

// VALIDACIÓN DE VELAS

function valid(c) {
    return (
        Number.isSafeInteger(c.timestamp) &&
        c.timestamp > 0 &&
        c.timestamp % MINUTE === 0 &&

        [c.open, c.high, c.low, c.close].every(
            x => Number.isFinite(x) && x > 0
        ) &&

        c.high >= Math.max(c.open, c.close) &&
        c.low <= Math.min(c.open, c.close)
    );
}

// LIMPIEZA DEL HISTORIAL

export function cleanCandles(rows, before = Infinity) {
    const map = new Map();
    const bad = new Set();

    for (const raw of rows || []) {
        const c = Array.isArray(raw)
            ? {
                timestamp: raw[0],
                open: raw[1],
                high: raw[2],
                low: raw[3],
                close: raw[4]
            }
            : raw;

        if (
            !c ||
            !valid(c) ||
            c.timestamp + MINUTE > before
        ) continue;

        const old = map.get(c.timestamp);

        if (
            old &&
            ["open", "high", "low", "close"].some(
                k => old[k] !== c[k]
            )
        ) {
            bad.add(c.timestamp);
        }

        map.set(c.timestamp, c);
    }

    for (const t of bad) {
        map.delete(t);
    }

    return [...map.values()].sort(
        (a, b) => a.timestamp - b.timestamp
    );
}

// VOLATILIDAD CON VELAS CERRADAS

export function closedVolatility(v) {
    if (v.length < 76) return null;

    const h = v.slice(-76);

    const tr = h.slice(1).map((c, i) =>
        Math.max(
            c.high - c.low,
            Math.abs(c.high - h[i].close),
            Math.abs(c.low - h[i].close)
        ) / h[i].close
    );

    const base = mean(tr.slice(0, 60));
    const recent = mean(tr.slice(-14));
    const shock = tr.at(-1) / base;

    if (!(base > 0)) return null;

    const ratio = recent / base;

    const level =
        shock >= 3 || ratio >= 2
            ? "Extrema"
            : shock >= 2 || ratio >= 1.5
                ? "Alta"
                : ratio < 0.7
                    ? "Baja"
                    : "Normal";

    return {
        level,
        ratio,
        shock
    };
}

// CONSENSO DE UNA FAMILIA

function familyVote(ds) {
    const a = [
        ...new Set(
            ds.filter(directional)
        )
    ];

    return a.length === 1
        ? a[0]
        : "NEUTRAL";
}

// EVALUACIÓN DE LAS SEIS ESTRATEGIAS

export function evaluateWindow(w) {
    if (
        w.length !== LOOKBACK ||
        !w.every((c, i) =>
            valid(c) &&
            (
                !i ||
                c.timestamp - w[i - 1].timestamp === MINUTE
            )
        )
    ) {
        return null;
    }

    const last = w.at(-1);
    const vol = closedVolatility(w);

    const r = analiza(
        w.slice(-150),
        niveles15(w)(last.timestamp)
    );

    const f = {
        pattern: r[NOMBRES[0]].d,
        zone: r[NOMBRES[1]].d,
        ema: r[NOMBRES[2]].d,

        band: familyVote(
            NOMBRES.slice(3).map(
                n => r[n].d
            )
        )
    };

    const c = crt(w);

    const votes = Object.values(f).filter(
        directional
    );

    const all = familyVote(votes);

    const signals = {};

    for (const rule of CANDIDATES) {
        let d = "NEUTRAL";

        // Abstenerse en volatilidad alta, extrema
        // o desconocida.

        if (
            vol &&
            (
                vol.level === "Normal" ||
                vol.level === "Baja"
            ) &&
            directional(all)
        ) {
            if (
                rule.min &&
                votes.length >= rule.min
            ) {
                d = all;
            }

            if (
                rule.pair &&
                rule.pair.every(k => f[k] === all)
            ) {
                d = all;
            }

            if (
                rule.crt &&
                c === all &&
                (
                    f.pattern === all ||
                    f.zone === all
                )
            ) {
                d = all;
            }
        }

        signals[rule.id] = d;
    }

    // T = inicio de la última vela cerrada.
    // Durante T+60s a T+120s se analiza.
    // La predicción corresponde a T+120s a T+180s.

    return {
        source: last.timestamp,
        start: last.timestamp + 2 * MINUTE,
        end: last.timestamp + 3 * MINUTE,
        vol,
        families: f,
        signals
    };
}

// INTERVALO DE CONFIANZA WILSON

export function wilson(g, n) {
    if (!n) return null;

    const p = g / n;
    const z = 1.96;

    const den = 1 + z * z / n;

    const center =
        (p + z * z / (2 * n)) / den;

    const half =
        z * Math.sqrt(
            p * (1 - p) / n +
            z * z / (4 * n * n)
        ) / den;

    return [
        Math.max(0, center - half),
        Math.min(1, center + half)
    ];
}

// ESTADÍSTICAS

const init = () => ({
    opportunities: 0,
    signals: 0,
    wins: 0,
    losses: 0,
    ties: 0,
    up: 0,
    down: 0,
    baselineUp: 0,
    baselineDown: 0
});

function add(s, d, real) {
    s.opportunities++;

    if (!directional(d)) return;

    s.signals++;

    if (d === "UP") s.up++;
    else s.down++;

    if (real === "TIE") {
        s.ties++;
        return;
    }

    if (real === "UP") {
        s.baselineUp++;
    } else {
        s.baselineDown++;
    }

    if (d === real) {
        s.wins++;
    } else {
        s.losses++;
    }
}

function finish(s) {
    const n = s.wins + s.losses;

    return {
        ...s,
        n,

        accuracy: n
            ? s.wins / n
            : null,

        coverage: s.opportunities
            ? s.signals / s.opportunities
            : 0,

        baseline: n
            ? Math.max(
                s.baselineUp,
                s.baselineDown
            ) / n
            : null,

        interval: wilson(s.wins, n)
    };
}

// CRITERIOS DE VALIDACIÓN

const meets = (s, n) =>
    s.n >= n &&
    s.accuracy >= GOAL &&
    s.coverage >= 0.01 &&
    s.accuracy > s.baseline;

// ENTRENAMIENTO Y VALIDACIÓN HISTÓRICA

export async function validateHistory(
    rows,
    {
        asset,
        name,
        now = Date.now(),
        progress = () => {}
    } = {}
) {
    const v = cleanCandles(rows, now);

    if (v.length < LOOKBACK + 5) {
        throw Error(
            "Se requieren al menos 365 velas de 1 minuto cerradas."
        );
    }

    const start = v[0].timestamp;
    const end = v.at(-1).timestamp + MINUTE;

    // Identificación verificable del dataset.

    const dataBytes = new TextEncoder().encode(
        JSON.stringify(
            v.map(c => [
                c.timestamp,
                c.open,
                c.high,
                c.low,
                c.close
            ])
        )
    );

    const datasetHash = Array.from(
        new Uint8Array(
            await crypto.subtle.digest(
                "SHA-256",
                dataBytes
            )
        ),
        x => x.toString(16).padStart(2, "0")
    ).join("");

    // División cronológica 60 / 20 / 20.

    const cut1 = Math.floor(
        (start + (end - start) * 0.60) / MINUTE
    ) * MINUTE;

    const cut2 = Math.floor(
        (start + (end - start) * 0.80) / MINUTE
    ) * MINUTE;

    const stats = Object.fromEntries(
        CANDIDATES.map(c => [
            c.id,
            {
                train: init(),
                calibration: init(),
                test: init()
            }
        ])
    );

    let run = 1;
    let eligible = 0;

    for (let i = 1; i < v.length - 2; i++) {
        run =
            v[i].timestamp -
                v[i - 1].timestamp === MINUTE
                ? run + 1
                : 1;

        if (run < LOOKBACK) continue;

        if (
            v[i + 1].timestamp !==
                v[i].timestamp + MINUTE ||

            v[i + 2].timestamp !==
                v[i].timestamp + 2 * MINUTE
        ) continue;

        const target = v[i + 2];
        const exit = target.timestamp + MINUTE;
        const source = v[i].timestamp;

        // Evita que una etiqueta cruce las fronteras
        // de entrenamiento, calibración o validación.

        const part =
            exit <= cut1
                ? "train"
                : source >= cut1 && exit <= cut2
                    ? "calibration"
                    : source >= cut2
                        ? "test"
                        : null;

        if (!part) continue;

        const x = evaluateWindow(
            v.slice(i - LOOKBACK + 1, i + 1)
        );

        if (!x) continue;

        const real =
            target.close > target.open
                ? "UP"
                : target.close < target.open
                    ? "DOWN"
                    : "TIE";

        for (const c of CANDIDATES) {
            add(
                stats[c.id][part],
                x.signals[c.id],
                real
            );
        }

        if (++eligible % 500 === 0) {
            progress(eligible);

            await new Promise(
                r => setTimeout(r, 0)
            );
        }
    }

    const all = CANDIDATES.map(c => ({
        ...c,
        train: finish(stats[c.id].train),
        calibration: finish(stats[c.id].calibration),
        test: finish(stats[c.id].test)
    }));

    // Selección exclusivamente en entrenamiento.

    const ranked = all.filter(
        c =>
            c.train.n >= MINIMUM.train &&
            c.train.coverage >= 0.01
    ).sort(
        (a, b) =>
            b.train.interval[0] - a.train.interval[0] ||
            b.train.n - a.train.n ||
            a.id.localeCompare(b.id)
    );

    const selected = ranked[0] || null;

    const calibrationPass =
        !!selected &&
        meets(
            selected.calibration,
            MINIMUM.calibration
        );

    const testPass =
        !!selected &&
        meets(
            selected.test,
            MINIMUM.test
        );

    const qualified =
        calibrationPass && testPass;

    return {
        version: LAB_VERSION,
        asset,
        name,
        created: now,
        start,
        end,
        cut1,
        cut2,
        eligible,
        rows: v.length,
        datasetHash,

        candidates: all.map(c => ({
            id: c.id,
            name: c.name,
            train: c.train
        })),

        selected,
        calibrationPass,
        testPass,
        qualified,

        modelId: selected
            ? [
                LAB_VERSION,
                asset,
                start,
                end,
                cut1,
                cut2,
                selected.id,
                datasetHash
            ].join(":")
            : null
    };
}

// HIPÓTESIS PROSPECTIVA EN VIVO

export function liveHypothesis(
    closed,
    model,
    openTimestamp,
    now
) {
    if (
        model?.version !== LAB_VERSION ||
        !model.selected
    ) {
        throw Error(
            "Primero congela un candidato con el análisis histórico LAB."
        );
    }

    if (
        !Number.isFinite(now) ||
        !Number.isSafeInteger(openTimestamp) ||
        now < openTimestamp ||
        now >= openTimestamp + MINUTE - 5000
    ) {
        throw Error(
            "La ventana de análisis está por cerrar o el reloj no es válido."
        );
    }

    const w = cleanCandles(
        closed,
        openTimestamp
    ).slice(-LOOKBACK);

    if (
        w.length !== LOOKBACK ||
        w.at(-1).timestamp !==
            openTimestamp - MINUTE
    ) {
        throw Error(
            "Faltan 360 velas cerradas consecutivas inmediatamente anteriores."
        );
    }

    const x = evaluateWindow(w);

    if (
        !x ||
        x.start !== openTimestamp + MINUTE
    ) {
        throw Error(
            "No hay historial continuo para este protocolo."
        );
    }

    if (x.start < model.end) {
        throw Error(
            "La predicción debe estar fuera del histórico congelado."
        );
    }

    return {
        ...x,
        direction: x.signals[model.selected.id]
    };
}

// ESTADÍSTICAS DE PREDICCIONES REALES EN DEMO

export function forwardStats(rows, modelId) {
    const rs = rows.filter(
        r =>
            r.lab === true &&
            r.modelId === modelId
    );

    const seen = new Set();
    const s = init();

    let pending = 0;
    let unverified = 0;
    let neutral = 0;
    let duplicates = 0;

    for (const r of rs) {
        const k = r.asset + ":" + r.inicio;

        if (seen.has(k)) {
            duplicates++;
            continue;
        }

        seen.add(k);

        if (r.direccion === "NEUTRAL") {
            neutral++;
            add(s, "NEUTRAL", null);
            continue;
        }

        if (r.estado === "pendiente") {
            pending++;
            continue;
        }

        if (r.estado === "sin verificar") {
            unverified++;
            continue;
        }

        if (
            ["UP", "DOWN", "TIE"].includes(r.real)
        ) {
            add(
                s,
                r.direccion,
                r.real
            );
        }
    }

    const summary = finish(s);

    return {
        ...summary,
        pending,
        unverified,
        neutral,
        duplicates,
        attempts: seen.size,

        qualified:
            summary.n >= MINIMUM.forward &&
            summary.accuracy >= GOAL &&
            unverified === 0 &&
            pending === 0
    };
}
