// LAB V3: motor externo y evaluación prospectiva independiente.
// La clave de Groq permanece en Supabase; este módulo nunca la recibe.

import {
    LAB_VERSION,
    cleanCandles,
    wilson
} from "./lab.js";

export const OMNIBT_VERSION = "lab75-hybrid-v3";
export const QWEN_MODEL = "qwen/qwen3.8-27b";
export const LEAD_MS = 20000;

const MINUTE = 60000;

const directions = [
    "UP",
    "DOWN",
    "NEUTRAL"
];

const directional = d => d === "UP" || d === "DOWN";

const unavailable = error => ({
    status: "unavailable",
    direction: null,
    error
});

export async function queryQwen(api, closed, hypothesis) {
    const start = hypothesis.start;
    const end = hypothesis.end;

    const candles = cleanCandles(
        closed,
        start - MINUTE
    ).slice(-60).map(c => ({
        timestamp: c.timestamp,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close
    }));

    if (
        candles.length !== 60 ||
        candles.at(-1).timestamp !== start - 2 * MINUTE ||
        !candles.every(
            (c, i) => !i ||
                c.timestamp - candles[i - 1].timestamp === MINUTE
        ) ||
        end !== start + MINUTE
    ) {
        throw Error(
            "Historial Qwen inválido: se requieren 60 velas cerradas consecutivas."
        );
    }

    const lead = start - Date.now();

    if (lead < LEAD_MS || lead > 65000) {
        throw Error(
            "Analiza con al menos 20 segundos antes de la próxima vela."
        );
    }

    try {
        const q = await api("/functions/v1/omnibt", {
            method: "POST",
            espera: 13000,
            body: {
                mode: "analyze",
                candles,
                targetStart: start
            }
        });

        if (
            !q?.ok ||
            q.demo !== true ||
            q.provider !== "Groq" ||
            q.model !== QWEN_MODEL ||
            !directions.includes(q.direction) ||
            q.targetStart !== start ||
            q.targetEnd !== end ||
            typeof q.score !== "number" ||
            !Number.isFinite(q.score) ||
            q.score < 0 ||
            q.score > 1 ||
            typeof q.latencyMs !== "number" ||
            !Number.isFinite(q.latencyMs) ||
            q.latencyMs < 0 ||
            typeof q.reason !== "string"
        ) {
            return unavailable(
                "Respuesta inválida o modelo diferente al previsto."
            );
        }

        if (Date.now() >= start - 5000) {
            return unavailable("Respuesta tardía.");
        }

        return {
            status: "ok",
            provider: q.provider,
            model: q.model,
            direction: q.direction,
            score: q.score,
            reason: q.reason.slice(0, 500),
            latencyMs: q.latencyMs
        };

    } catch (e) {
        const status = Number(e?.status);

        const error =
            status === 429
                ? "Cuota temporal de IA agotada."
                : status === 401 || status === 403
                    ? "Autenticación u origen no autorizado."
                    : status >= 400 && status < 600
                        ? "Error de la función omnibt (" + status + ")."
                        : "No se pudo completar la consulta de IA.";

        return unavailable(error);
    }
}

export function buildEngines(hypothesis, qwen) {
    const ml = {
        status: "ok",
        model: LAB_VERSION,
        direction: hypothesis.direction,
        scoreUp: hypothesis.scoreUp,
        threshold: hypothesis.families.threshold
    };

    const q = qwen.status === "ok"
        ? qwen
        : unavailable(qwen.error);

    const consensus = q.status !== "ok"
        ? unavailable("Qwen no disponible.")
        : {
            status: "ok",
            direction:
                directional(ml.direction) &&
                ml.direction === q.direction
                    ? ml.direction
                    : "NEUTRAL"
        };

    return {
        ml,
        qwen: q,
        consensus
    };
}

export function hybridStats(rows, modelId) {
    const seen = new Set();
    const samples = [];

    for (const r of rows) {
        if (
            r.lab !== true ||
            r.experimentVersion !== OMNIBT_VERSION ||
            r.modelId !== modelId ||
            !r.engines
        ) {
            continue;
        }

        const key = r.asset + ":" + r.inicio;

        if (seen.has(key)) continue;

        seen.add(key);
        samples.push(r);
    }

    const out = {
        attempts: samples.length
    };

    for (const name of ["ml", "qwen", "consensus"]) {
        const s = {
            attempts: samples.length,
            available: 0,
            unavailable: 0,
            neutral: 0,
            signals: 0,
            wins: 0,
            losses: 0,
            ties: 0,
            pending: 0,
            unverified: 0,
            baselineUp: 0,
            baselineDown: 0
        };

        for (const r of samples) {
            const e = r.engines[name];

            if (
                e?.status !== "ok" ||
                !directions.includes(e.direction)
            ) {
                s.unavailable++;
                continue;
            }

            s.available++;

            if (!directional(e.direction)) {
                s.neutral++;
                continue;
            }

            s.signals++;

            if (r.real === "UP" || r.real === "DOWN") {
                if (e.direction === r.real) {
                    s.wins++;
                } else {
                    s.losses++;
                }

                if (r.real === "UP") {
                    s.baselineUp++;
                } else {
                    s.baselineDown++;
                }

            } else if (r.real === "TIE") {
                s.ties++;

            } else if (r.estado === "sin verificar") {
                s.unverified++;

            } else {
                s.pending++;
            }
        }

        const n = s.wins + s.losses;

        out[name] = {
            ...s,
            n,

            accuracy: n
                ? s.wins / n
                : null,

            coverage: s.attempts
                ? s.signals / s.attempts
                : 0,

            baseline: n
                ? Math.max(s.baselineUp, s.baselineDown) / n
                : null,

            interval: wilson(s.wins, n)
        };
    }

    return out;
}
