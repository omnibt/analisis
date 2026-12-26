// =====================================================
// CANDLE ORACLE LAB 75 V2
// INTELIGENCIA ARTIFICIAL PREDICTIVA
// Machine Learning: regresión logística regularizada
// Entrenamiento en navegador, sin API externa.
// Investigación demo: no ejecuta órdenes.
// =====================================================

export const LAB_VERSION = "lab75-ml-v2";
export const MINUTE = 60000;
export const LOOKBACK = 360;
export const GOAL = 0.75;

export const MINIMUM = Object.freeze({
    train: 100,
    calibration: 60,
    test: 100,
    forward: 100
});

const FIT_MIN = 1000;

const THRESHOLDS = [
    0.50, 0.55, 0.60, 0.65, 0.70,
    0.75, 0.80, 0.85, 0.90, 0.95
];

// =====================================================
// UTILIDADES MATEMÁTICAS
// =====================================================

const mean = a =>
    a.reduce((s, x) => s + x, 0) / a.length;

const clamp = (x, a, b) =>
    Math.max(a, Math.min(b, x));

const directional = d =>
    d === "UP" || d === "DOWN";

const sigmoid = z =>
    1 / (1 + Math.exp(-clamp(z, -35, 35)));

const pause = () =>
    new Promise(r => setTimeout(r, 0));

// =====================================================
// VALIDACIÓN Y LIMPIEZA DE VELAS
// =====================================================

function valid(c) {
    return c &&
        Number.isSafeInteger(c.timestamp) &&
        c.timestamp > 0 &&
        c.timestamp % MINUTE === 0 &&

        [c.open, c.high, c.low, c.close].every(
            x => Number.isFinite(x) && x > 0
        ) &&

        c.high >= Math.max(c.open, c.close) &&
        c.low <= Math.min(c.open, c.close);
}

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

// =====================================================
// VOLATILIDAD
// =====================================================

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

    if (!(base > 0)) return null;

    const shock = tr.at(-1) / base;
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

// =====================================================
// INDICADORES MATEMÁTICOS
// =====================================================

function ema(a, n) {
    let x = a[0];

    const k = 2 / (n + 1);

    for (let i = 1; i < a.length; i++) {
        x += k * (a[i] - x);
    }

    return x;
}

function rsi(a, n = 14) {
    let g = 0;
    let l = 0;

    for (let i = 1; i <= n; i++) {
        const d = a[i] - a[i - 1];

        g += Math.max(d, 0);
        l += Math.max(-d, 0);
    }

    g /= n;
    l /= n;

    for (let i = n + 1; i < a.length; i++) {
        const d = a[i] - a[i - 1];

        g = (
            g * (n - 1) +
            Math.max(d, 0)
        ) / n;

        l = (
            l * (n - 1) +
            Math.max(-d, 0)
        ) / n;
    }

    return g + l
        ? g / (g + l)
        : 0.5;
}

// =====================================================
// EXTRACCIÓN DE LAS 51 VARIABLES PREDICTIVAS
// =====================================================

export function features(w) {
    if (
        w.length !== LOOKBACK ||

        !w.every((c, i) =>
            valid(c) &&
            (
                !i ||
                c.timestamp -
                    w[i - 1].timestamp === MINUTE
            )
        )
    ) {
        return null;
    }

    const h = w.slice(-120);

    const c = h.map(
        x => Math.log(x.close)
    );

    const z = c.at(-1);

    const rets = c.slice(1).map(
        (x, i) => x - c[i]
    );

    const scale = Math.max(
        mean(
            rets.slice(-60).map(Math.abs)
        ),
        1e-8
    );

    // GRUPO 1:
    // RETORNOS Y MOMENTUM DE PRECIOS
    // 8 variables.

    const x = [
        1, 2, 3, 5, 10, 15, 30, 60
    ].map(n =>
        (z - c.at(-1 - n)) /
        scale /
        Math.sqrt(n)
    );

    // GRUPO 2:
    // ESTRUCTURA DE LAS ÚLTIMAS CINCO VELAS
    // 20 variables.

    for (const b of h.slice(-5)) {
        const range = Math.max(
            b.high - b.low,
            b.close * 1e-10
        );

        x.push(
            (b.close - b.open) / range,

            (
                b.high -
                Math.max(b.open, b.close)
            ) / range,

            (
                Math.min(b.open, b.close) -
                b.low
            ) / range,

            Math.log(b.high / b.low) / scale
        );
    }

    // GRUPO 3:
    // MEDIAS MÓVILES, PENDIENTE Y RSI
    // 9 variables.

    const e9 = ema(c, 9);
    const e21 = ema(c, 21);
    const e50 = ema(c, 50);

    x.push(
        (z - e9) / scale,

        (z - e21) / scale,

        (z - e50) / scale,

        (e9 - e21) / scale,

        (e21 - e50) / scale,

        (
            e9 -
            ema(c.slice(0, -5), 9)
        ) / scale,

        (
            e21 -
            ema(c.slice(0, -5), 21)
        ) / scale,

        rsi(c, 14) * 2 - 1,

        rsi(c, 7) * 2 - 1
    );

    // GRUPO 4:
    // RANGO, DISPERSIÓN Y PRESIÓN DIRECCIONAL
    // 12 variables.

    for (const n of [10, 30, 60]) {
        const b = h.slice(-n);

        const hi = Math.log(
            Math.max(
                ...b.map(k => k.high)
            )
        );

        const lo = Math.log(
            Math.min(
                ...b.map(k => k.low)
            )
        );

        const r = rets.slice(-n);

        const m = mean(c.slice(-n));

        const sd = Math.sqrt(
            mean(
                c.slice(-n).map(
                    k => (k - m) ** 2
                )
            )
        );

        x.push(
            (z - lo) /
                Math.max(hi - lo, 1e-8),

            (z - m) /
                Math.max(sd, 1e-8),

            mean(
                r.map(k =>
                    k > 0
                        ? 1
                        : k < 0
                            ? -1
                            : 0
                )
            ),

            mean(r.map(Math.abs)) / scale
        );
    }

    // GRUPO 5:
    // VOLATILIDAD Y SHOCK
    // 2 variables.

    const vol = closedVolatility(w);

    x.push(
        vol?.ratio || 0,
        vol?.shock || 0
    );

    const vector = x.map(
        a => clamp(a, -20, 20)
    );

    if (!vector.every(Number.isFinite)) {
        return null;
    }

    return {
        x: vector,
        vol,
        source: w.at(-1).timestamp
    };
}

// =====================================================
// ENTRENAMIENTO DEL MODELO DE MACHINE LEARNING
// REGRESIÓN LOGÍSTICA CON REGULARIZACIÓN L2
// =====================================================

export async function fit(rows, progress = () => {}) {
    const r = rows.filter(
        a => directional(a.real)
    );

    if (r.length < FIT_MIN) {
        throw Error(
            "Se requieren al menos 1000 ejemplos no empatados para entrenar el modelo."
        );
    }

    const d = r[0].x.length;

    const mu = Array(d).fill(0);
    const sd = Array(d).fill(0);

    // APRENDER LA MEDIA DE CADA VARIABLE
    // Exclusivamente del bloque de entrenamiento.

    for (const a of r) {
        for (let j = 0; j < d; j++) {
            mu[j] += a.x[j];
        }
    }

    for (let j = 0; j < d; j++) {
        mu[j] /= r.length;
    }

    // APRENDER LA DESVIACIÓN ESTÁNDAR

    for (const a of r) {
        for (let j = 0; j < d; j++) {
            sd[j] += (
                a.x[j] - mu[j]
            ) ** 2;
        }
    }

    for (let j = 0; j < d; j++) {
        sd[j] = Math.max(
            Math.sqrt(sd[j] / r.length),
            1e-6
        );
    }

    // NORMALIZACIÓN DE VARIABLES

    const z = r.map(a =>
        Float64Array.from(
            a.x,

            (x, j) => clamp(
                (x - mu[j]) / sd[j],
                -8,
                8
            )
        )
    );

    const y = r.map(
        a => a.real === "UP" ? 1 : 0
    );

    const prior = clamp(
        mean(y),
        0.001,
        0.999
    );

    if (
        prior < 0.02 ||
        prior > 0.98
    ) {
        throw Error(
            "Clases insuficientemente representadas."
        );
    }

    // INICIALIZACIÓN DEL MODELO

    const w = Array(d).fill(0);

    let bias = Math.log(
        prior / (1 - prior)
    );

    const lambda = 0.02;
    const epochs = 150;

    const grad = new Float64Array(d);

    // DESCENSO DEL GRADIENTE

    for (let ep = 0; ep < epochs; ep++) {
        grad.fill(0);

        let db = 0;

        for (let i = 0; i < z.length; i++) {
            let t = bias;

            for (let j = 0; j < d; j++) {
                t += w[j] * z[i][j];
            }

            const err =
                sigmoid(t) - y[i];

            db += err;

            for (let j = 0; j < d; j++) {
                grad[j] += err * z[i][j];
            }
        }

        const lr =
            0.12 / Math.sqrt(1 + ep / 40);

        bias -= lr * db / z.length;

        for (let j = 0; j < d; j++) {
            w[j] -= lr * (
                grad[j] / z.length +
                lambda * w[j]
            );
        }

        // Ceder tiempo al navegador para mantener
        // la interfaz disponible.

        if ((ep + 1) % 15 === 0) {
            await pause();
        }
    }

    return {
        mu,
        sd,
        w,
        bias,
        lambda,
        epochs,
        features: d,
        n: r.length
    };
}

// =====================================================
// PREDICCIÓN DEL MODELO ENTRENADO
// =====================================================

export function predict(x, m) {
    if (
        !m?.w ||
        x.length !== m.features
    ) {
        throw Error(
            "Modelo incompatible."
        );
    }

    let z = m.bias;

    for (let j = 0; j < x.length; j++) {
        z += m.w[j] * clamp(
            (x[j] - m.mu[j]) / m.sd[j],
            -8,
            8
        );
    }

    return sigmoid(z);
}

// =====================================================
// SISTEMA DE DECISIÓN
// =====================================================

function decideScore(p, t, v) {
    // No generar señales durante volatilidad
    // alta, extrema o desconocida.

    if (
        !v ||
        v.level === "Alta" ||
        v.level === "Extrema"
    ) {
        return "NEUTRAL";
    }

    if (p === 0.5) {
        return "NEUTRAL";
    }

    return p >= t
        ? "UP"
        : p <= 1 - t
            ? "DOWN"
            : "NEUTRAL";
}

// =====================================================
// INTERVALO ESTADÍSTICO WILSON
// =====================================================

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

// =====================================================
// CONTROL ESTADÍSTICO
// =====================================================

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

    if (d === "UP") {
        s.up++;
    } else {
        s.down++;
    }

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
    const n =
        s.wins + s.losses;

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

function stats(rows, m, t) {
    const s = init();

    for (const r of rows) {
        add(
            s,

            decideScore(
                predict(r.x, m),
                t,
                r.vol
            ),

            r.real
        );
    }

    return finish(s);
}

// =====================================================
// CRITERIOS DE ACEPTACIÓN
// =====================================================

const enough = (s, n) =>
    s.n >= n &&
    s.coverage >= 0.01;

const meets = (s, n) =>
    enough(s, n) &&
    s.accuracy >= GOAL &&
    s.accuracy > s.baseline;

// =====================================================
// ENTRENAMIENTO HISTÓRICO
// =====================================================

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
            "No hay suficientes velas cerradas."
        );
    }

    const start = v[0].timestamp;

    const end =
        v.at(-1).timestamp + MINUTE;

    // SEPARACIÓN CRONOLÓGICA:
    // 60% entrenamiento.
    // 20% calibración del umbral.
    // 20% validación.

    const cut1 = Math.floor(
        (start + (end - start) * 0.60) /
        MINUTE
    ) * MINUTE;

    const cut2 = Math.floor(
        (start + (end - start) * 0.80) /
        MINUTE
    ) * MINUTE;

    // IDENTIFICACIÓN DEL DATASET

    const bytes = new TextEncoder().encode(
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
                bytes
            )
        ),

        x => x.toString(16).padStart(2, "0")
    ).join("");

    // PREPARACIÓN DE LOS TRES BLOQUES

    const sets = {
        train: [],
        calibration: [],
        test: []
    };

    let run = 1;
    let eligible = 0;

    for (let i = 1; i < v.length - 2; i++) {
        run =
            v[i].timestamp -
                v[i - 1].timestamp === MINUTE
                ? run + 1
                : 1;

        if (run < LOOKBACK) continue;

        // No analizar series con saltos temporales.

        if (
            v[i + 1].timestamp !==
                v[i].timestamp + MINUTE ||

            v[i + 2].timestamp !==
                v[i].timestamp + 2 * MINUTE
        ) continue;

        const source = v[i].timestamp;

        const target = v[i + 2];

        const exit =
            target.timestamp + MINUTE;

        // Evitar que las etiquetas atraviesen
        // los límites de cada conjunto.

        const part =
            exit <= cut1
                ? "train"
                : source >= cut1 && exit <= cut2
                    ? "calibration"
                    : source >= cut2
                        ? "test"
                        : null;

        if (!part) continue;

        const f = features(
            v.slice(
                i - LOOKBACK + 1,
                i + 1
            )
        );

        if (!f) continue;

        // ETIQUETADO DE LA DIRECCIÓN REAL

        const real =
            target.close > target.open
                ? "UP"
                : target.close < target.open
                    ? "DOWN"
                    : "TIE";

        sets[part].push({
            ...f,
            real
        });

        if (++eligible % 500 === 0) {
            progress(eligible);

            await pause();
        }
    }

    // ENTRENAR EL MODELO ÚNICAMENTE CON TRAIN

    const m = await fit(
        sets.train,
        progress
    );

    const trainReference = stats(
        sets.train,
        m,
        0.50
    );

    // =================================================
    // CALIBRACIÓN AUTOMÁTICA DEL UMBRAL
    // =================================================

    const thresholds = THRESHOLDS.map(t => ({
        t,

        train: stats(
            sets.train,
            m,
            t
        ),

        calibration: stats(
            sets.calibration,
            m,
            t
        )
    }));

    const supported = thresholds.filter(a =>
        enough(
            a.train,
            MINIMUM.train
        ) &&

        enough(
            a.calibration,
            MINIMUM.calibration
        )
    );

    const good = supported.filter(a =>
        meets(
            a.calibration,
            MINIMUM.calibration
        )
    );

    // Priorizar umbrales con mayor respaldo
    // estadístico en calibración.

    const ranked = (
        good.length
            ? good
            : supported
    ).sort(
        (a, b) =>
            b.calibration.interval[0] -
                a.calibration.interval[0] ||

            b.calibration.n -
                a.calibration.n ||

            a.t - b.t
    );

    const picked = ranked[0];

    const common = {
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

        method: "Logistic-L2",
        window: LOOKBACK,

        candidates: [
            {
                id: "logistic",
                name: "ML logístico (umbral base 50%)",
                train: trainReference
            }
        ],

        calibrationThresholds: thresholds
    };

    // Sin umbral suficientemente respaldado:
    // no congelar un candidato.

    if (!picked) {
        return {
            ...common,
            selected: null,
            calibrationPass: false,
            testPass: false,
            qualified: false,
            modelId: null
        };
    }

    // =================================================
    // VALIDACIÓN FINAL DEL MODELO CONGELADO
    // =================================================

    const selected = {
        id: "logistic",

        name:
            "ML logístico · umbral " +
            Math.round(picked.t * 100) +
            "%",

        threshold: picked.t,

        ml: m,

        train: picked.train,

        calibration:
            picked.calibration,

        test: stats(
            sets.test,
            m,
            picked.t
        )
    };

    const calibrationPass = meets(
        selected.calibration,
        MINIMUM.calibration
    );

    const testPass = meets(
        selected.test,
        MINIMUM.test
    );

    return {
        ...common,

        selected,
        calibrationPass,
        testPass,

        qualified:
            calibrationPass &&
            testPass,

        modelId: [
            LAB_VERSION,
            asset,
            start,
            end,
            cut1,
            cut2,
            picked.t,
            datasetHash
        ].join(":")
    };
}

// =====================================================
// INTELIGENCIA ARTIFICIAL PREDICTIVA EN VIVO
// =====================================================

export function liveHypothesis(
    closed,
    model,
    openTimestamp,
    now
) {
    if (
        model?.version !== LAB_VERSION ||
        !model.selected?.ml
    ) {
        throw Error(
            "Entrena y congela el modelo ML v2 primero."
        );
    }

    if (
        !Number.isFinite(now) ||

        !Number.isSafeInteger(openTimestamp) ||

        now < openTimestamp ||

        now >=
            openTimestamp + MINUTE - 5000
    ) {
        throw Error(
            "La ventana de análisis está por cerrar o el reloj no es válido."
        );
    }

    // SOLO VELAS CERRADAS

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
            "Faltan 360 velas cerradas consecutivas."
        );
    }

    // EXTRAER VARIABLES DEL MERCADO ACTUAL

    const f = features(w);

    if (!f) {
        throw Error(
            "No hay historial continuo y válido."
        );
    }

    const start =
        f.source + 2 * MINUTE;

    const end =
        start + MINUTE;

    if (
        start !== openTimestamp + MINUTE ||
        start < model.end
    ) {
        throw Error(
            "La predicción debe ser posterior al histórico congelado."
        );
    }

    // APLICAR EL MODELO ENTRENADO

    const p = predict(
        f.x,
        model.selected.ml
    );

    const t = model.selected.threshold;

    return {
        source: f.source,
        start,
        end,

        vol: f.vol,

        direction: decideScore(
            p,
            t,
            f.vol
        ),

        families: {
            ml: "Logistic-L2",

            scoreUp: p,

            scoreDown: 1 - p,

            threshold: t,

            version: LAB_VERSION,

            qualified: model.qualified
        },

        scoreUp: p
    };
}

// =====================================================
// REGISTRO Y VALIDACIÓN PROSPECTIVA
// =====================================================

export function forwardStats(rows, modelId) {
    const rs = rows.filter(r =>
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
        const k =
            r.asset + ":" + r.inicio;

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

            summary.accuracy > summary.baseline &&

            unverified === 0 &&

            pending === 0
    };
}
