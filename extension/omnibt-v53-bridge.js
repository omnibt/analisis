
"use strict";

// ======================================================
// OMNIBT V5.3 - PUENTE AUTENTICADO
// Candle Oracle Connector V4.2.1
// ======================================================

const OMNIBT_V53_ORIGIN =
    "https://omnibt.github.io";

const OMNIBT_V53_PATH =
    "/analisis/lab53.html";

const OMNIBT_V53_FUNCTION =
    "omnibt-v53";

const OMNIBT_V53_ACTION =
    "OMNIBT_ANALYZE_V53";

let omnibtV53Busy = false;
let omnibtV53Requests = [];

function omnibtV53Allowed(sender) {

    try {

        const u = new URL(sender.url);

        return (
            u.origin === OMNIBT_V53_ORIGIN &&
            u.pathname === OMNIBT_V53_PATH
        );

    } catch {

        return false;

    }

}

function omnibtV53RateAllowed() {

    const now = Date.now();

    omnibtV53Requests =
        omnibtV53Requests.filter(
            t => now - t < 60000
        );

    if (omnibtV53Requests.length >= 6) {
        return false;
    }

    omnibtV53Requests.push(now);

    return true;

}


// ======================================================
// VALIDAR SOLICITUD
// ======================================================

function omnibtV53Validate(body) {

    if (!body || typeof body !== "object") {
        throw Error("SOLICITUD_INVALIDA");
    }

    if (body.mode !== "analyze" && body.mode !== "health") {
        throw Error("MODO_INVALIDO");
    }

    if (body.mode === "health") {
        return body;
    }

    const input = body.input;

    if (!input || typeof input !== "object") {
        throw Error("CONTEXTO_NO_DISPONIBLE");
    }

    if (
        !Number.isSafeInteger(input.asset) ||
        input.asset <= 0 ||
        input.asset >= 1e12
    ) {
        throw Error("MERCADO_INVALIDO");
    }

    if (
        !Array.isArray(input.closedCandles) ||
        input.closedCandles.length < 120
    ) {
        throw Error("HISTORIAL_INSUFICIENTE");
    }

    if (
        !Number.isFinite(input.remainingSeconds) ||
        input.remainingSeconds < 15 ||
        input.remainingSeconds > 30
    ) {
        throw Error("VENTANA_DE_ANALISIS_INVALIDA");
    }

    return body;

}


// ======================================================
// INVOCAR EDGE FUNCTION
// ======================================================

async function omnibtV53Invoke(body) {

    // Utiliza la misma sesión de Candle Oracle.
    // El JWT nunca se devuelve a GitHub Pages.

    const jwt = await accessToken();

    const response = await fetch(
        URL_P + "/functions/v1/" + OMNIBT_V53_FUNCTION,
        {
            method: "POST",

            headers: {
                apikey: PK,
                Authorization: "Bearer " + jwt,
                "Content-Type": "application/json"
            },

            body: JSON.stringify(body),

            credentials: "omit",

            signal: AbortSignal.timeout(35000)
        }
    );

    const raw = await response.text();

    let data;

    try {
        data = JSON.parse(raw);
    } catch {
        throw Error("RESPUESTA_INVALIDA_DE_SUPABASE");
    }

    if (!response.ok) {

        throw Error(
            "OMNIBT_V53_HTTP_" +
            response.status +
            ": " +
            String(data?.error || raw).slice(0, 400)
        );

    }

    return data;

}


// ======================================================
// MENSAJES EXTERNOS
// ======================================================

chrome.runtime.onMessageExternal.addListener(

    (message, sender, sendResponse) => {

        if (!omnibtV53Allowed(sender)) {

            sendResponse({
                ok: false,
                error: "ORIGEN_NO_AUTORIZADO"
            });

            return false;

        }

        if (message?.type !== OMNIBT_V53_ACTION) {

            sendResponse({
                ok: false,
                error: "ACCION_NO_RECONOCIDA"
            });

            return false;

        }

        if (!omnibtV53RateAllowed()) {

            sendResponse({
                ok: false,
                error: "LIMITE_DE_SOLICITUDES"
            });

            return false;

        }

        if (omnibtV53Busy) {

            sendResponse({
                ok: false,
                error: "ANALISIS_EN_CURSO"
            });

            return false;

        }

        let body;

        try {

            body = omnibtV53Validate(message.body);

        } catch (e) {

            sendResponse({
                ok: false,
                error: e.message
            });

            return false;

        }

        omnibtV53Busy = true;

        omnibtV53Invoke(body)

            .then(result => {

                sendResponse({
                    ok: true,
                    result
                });

            })

            .catch(error => {

                console.error(
                    "[OMNIBT V5.3 BRIDGE]",
                    error.message
                );

                sendResponse({
                    ok: false,
                    error: String(
                        error.message || "ERROR_DE_ANALISIS"
                    ).slice(0, 500)
                });

            })

            .finally(() => {

                omnibtV53Busy = false;

            });

        return true;

    }

);

console.log(
    "[CANDLE ORACLE] OMNIBT V5.3 AUTH BRIDGE ACTIVO"
);
