import { patrones } from "./patrones.js";
import { volatility } from "./market.mjs";

export const NIVELES = [
    "Baja",
    "Normal",
    "Alta",
    "Extrema"
];

export const NOMBRES = [
    "Patrones de velas",
    "Soporte/Resistencia",
    "Medias EMA 9/21",
    "Bollinger + RSI",
    "Bollinger+RSI ajustado",
    "Bollinger+RSI estricto",
    "Bollinger+RSI confirmado"
];

export const PLAZOS = [1, 2, 5];

// UTILIDADES MATEMÁTICAS

const media = a =>
    a.reduce((s, x) => s + x, 0) / a.length;

const ema = (a, n) => {
    const k = 2 / (n + 1);
    const r = [a[0]];

    for (let i = 1; i < a.length; i++) {
        r.push(a[i] * k + r[i - 1] * (1 - k));
    }

    return r;
};

// RSI CON SUAVIZADO WILDER

function rsi(c, n = 14) {
    if (c.length <= n) return 50;

    let g = 0;
    let p = 0;

    for (let i = 1; i <= n; i++) {
        const d = c[i] - c[i - 1];

        if (d > 0) g += d;
        else p -= d;
    }

    g /= n;
    p /= n;

    for (let i = n + 1; i < c.length; i++) {
        const d = c[i] - c[i - 1];

        g = (
            g * (n - 1) +
            (d > 0 ? d : 0)
        ) / n;

        p = (
            p * (n - 1) +
            (d < 0 ? -d : 0)
        ) / n;
    }

    return g + p
        ? 100 * g / (g + p)
        : 50;
}

// SOPORTES Y RESISTENCIAS DE 15 MINUTOS

export function niveles15(v) {
    const b = [];

    for (const x of v) {
        const t = Math.floor(x.timestamp / 900000);
        const u = b.at(-1);

        if (u && u.t === t) {
            u.high = Math.max(u.high, x.high);
            u.low = Math.min(u.low, x.low);
        } else {
            b.push({
                t,
                high: x.high,
                low: x.low
            });
        }
    }

    return momento => {
        const q = Math.floor(momento / 900000);

        let j = 0;
        let h = b.length;

        while (j < h) {
            const m = (j + h) >> 1;

            if (b[m].t < q) j = m + 1;
            else h = m;
        }

        const w = b.slice(
            Math.max(0, j - 48),
            j
        );

        if (w.length < 10) return null;

        const tol = media(
            w.map(x => x.high - x.low)
        ) * 0.25;

        const giros = (k, gana) =>
            w.filter((x, i) =>
                i >= 2 &&
                i < w.length - 2 &&
                [-2, -1, 1, 2].every(
                    d => gana(x[k], w[i + d][k])
                )
            ).map(x => x[k]);

        const dobles = l =>
            l.filter((x, i) =>
                l.some((y, n) =>
                    n !== i &&
                    Math.abs(x - y) <= tol
                )
            );

        return {
            tol,
            soportes: dobles(
                giros("low", (a, c) => a <= c)
            ),
            resistencias: dobles(
                giros("high", (a, c) => a >= c)
            )
        };
    };
}

// MOTOR PRINCIPAL

export function analiza(v, z) {
    const c = v.map(x => x.close);
    const u = v.at(-1);
    const cuerpo = Math.abs(u.close - u.open);
    const r = {};

    const pon = (n, sube, baja, si, no) => {
        r[n] = {
            d: sube
                ? "UP"
                : baja
                    ? "DOWN"
                    : "NEUTRAL",
            why: sube || baja ? si : no
        };
    };

    // 1. PATRONES DE VELAS

    const hay = Object.entries(
        patrones(v.slice(-13))
    );

    const subeP = hay.filter(
        x => x[1] === "UP"
    ).length;

    const bajaP = hay.length - subeP;

    pon(
        NOMBRES[0],
        subeP > bajaP,
        bajaP > subeP,
        "Detectado: " +
            hay.map(
                x => x[0] +
                (x[1] === "UP" ? " ▲" : " ▼")
            ).join(", "),
        hay.length
            ? "Patrones contradictorios"
            : "Ningún patrón"
    );

    // 2. SOPORTE Y RESISTENCIA

    let s = false;
    let b = false;

    if (z && cuerpo > 0) {
        const abajo =
            Math.min(u.open, u.close) - u.low;

        const arriba =
            u.high - Math.max(u.open, u.close);

        s =
            abajo >= 2 * cuerpo &&
            abajo > arriba &&
            z.soportes.some(l =>
                u.low <= l + z.tol &&
                u.close > l
            );

        b =
            arriba >= 2 * cuerpo &&
            arriba > abajo &&
            z.resistencias.some(l =>
                u.high >= l - z.tol &&
                u.close < l
            );
    }

    pon(
        NOMBRES[1],
        s,
        b,
        "Rechazo en zona 15m",
        "Sin rechazo clave"
    );

    // 3. MEDIAS MÓVILES EMA 9/21

    const e9 = ema(c, 9);
    const e21 = ema(c, 21);

    const atr = media(
        v.slice(-14).map(x => x.high - x.low)
    );

    const dif = i => e9.at(i) - e21.at(i);

    const cruce = signo =>
        [...Array(15).keys()].some(i =>
            signo * dif(-i - 2) <= 0 &&
            signo * dif(-i - 1) > 0
        );

    pon(
        NOMBRES[2],

        dif(-1) > 0.2 * atr &&
        cruce(1) &&
        u.low <= e9.at(-1) &&
        u.close > e21.at(-1) &&
        u.close > u.open,

        dif(-1) < -0.2 * atr &&
        cruce(-1) &&
        u.high >= e9.at(-1) &&
        u.close < e21.at(-1) &&
        u.close < u.open,

        "Retroceso tras cruce medias",
        "Sin retroceso válido"
    );

    // 4. BOLLINGER + RSI

    const u20 = c.slice(-20);
    const m = media(u20);

    const ds = Math.sqrt(
        media(u20.map(x => (x - m) ** 2))
    );

    const r14 = rsi(c, 14);

    pon(
        NOMBRES[3],
        u.close < m - 2 * ds && r14 < 30,
        u.close > m + 2 * ds && r14 > 70,
        "Fuera banda + RSI extremo",
        "Dentro bandas o RSI neutro"
    );

    // 5. BOLLINGER + RSI AJUSTADO

    pon(
        NOMBRES[4],
        u.close < m - 1.5 * ds && r14 < 25,
        u.close > m + 1.5 * ds && r14 > 75,
        "Banda 1.5σ + RSI 25/75",
        "Sin condición"
    );

    // 6. BOLLINGER + RSI ESTRICTO

    pon(
        NOMBRES[5],
        u.close < m - 2 * ds && r14 < 20,
        u.close > m + 2 * ds && r14 > 80,
        "Banda 2σ + RSI 20/80",
        "Sin condición"
    );

    // 7. BOLLINGER + RSI CONFIRMADO

    const prev = v.at(-2);

    const confSube =
        prev &&
        prev.low < m - 2 * ds &&
        u.close < m - 1.5 * ds &&
        r14 < 35 &&
        u.close > u.open &&
        prev.close <= prev.open;

    const confBaja =
        prev &&
        prev.high > m + 2 * ds &&
        u.close > m + 1.5 * ds &&
        r14 > 65 &&
        u.close < u.open &&
        prev.close >= prev.open;

    pon(
        NOMBRES[6],
        confSube,
        confBaja,
        "Giro confirmado tras banda",
        "Sin giro confirmado"
    );

    return r;
}

// CONSENSO POR FAMILIAS

export function decide(res, elegidas, vol = null) {
    if (vol?.level === "Extrema") {
        return "NEUTRAL";
    }

    const vote = ns => {
        const dirs = [
            ...new Set(
                ns
                    .filter(n => elegidas.includes(n))
                    .map(n => res[n]?.d)
                    .filter(d =>
                        d === "UP" || d === "DOWN"
                    )
            )
        ];

        return dirs.length === 1
            ? dirs[0]
            : "NEUTRAL";
    };

    const votes = [
        ...NOMBRES.slice(0, 3).map(
            n => vote([n])
        ),
        vote(NOMBRES.slice(3))
    ].filter(d => d !== "NEUTRAL");

    return (
        votes.length &&
        votes.every(d => d === votes[0])
    ) ? votes[0] : "NEUTRAL";
}

// CANDLE RANGE THEORY

export function crt(v) {
    const a = v.at(-2);
    const b = v.at(-1);

    const mechas =
        a.high > Math.max(a.open, a.close) &&
        a.low < Math.min(a.open, a.close);

    const dentro =
        b.close < a.high &&
        b.close > a.low;

    if (!mechas || !dentro) return null;

    if (
        a.close > a.open &&
        b.high > a.high &&
        b.close < b.open
    ) {
        return "DOWN";
    }

    if (
        a.close < a.open &&
        b.low < a.low &&
        b.close > b.open
    ) {
        return "UP";
    }

    return null;
}

// TENDENCIA GENERAL

function tendencia(v) {
    const m = fin =>
        media(
            v.slice(fin - 20, fin).map(x => x.close)
        );

    const ahora = m(v.length);
    const antes = m(v.length - 5);
    const c = v.at(-1).close;

    return c > ahora && ahora > antes
        ? "UP"
        : c < ahora && ahora < antes
            ? "DOWN"
            : null;
}

export const CRT = [
    "CRT",
    "CRT a favor de tendencia"
];

// BACKTEST HISTÓRICO EXPLORATORIO

export async function comprobar(api, avisa) {
    try {
        const lista = await api(
            "/rest/v1/oracle_feed?select=asset,name&asset=gt.1000000000000"
        ) || [];

        if (!lista.length) {
            return {
                velas: 0,
                desde: 0,
                hasta: 0,
                mercados: 0,
                cuenta: {},
                cuentaVol: {},
                marti: {}
            };
        }

        const cuenta = Object.fromEntries(
            NOMBRES.map(n => [
                n,
                Object.fromEntries(
                    PLAZOS.map(h => [
                        h,
                        { g: 0, n: 0 }
                    ])
                )
            ])
        );

        let velas = 0;
        let desde = Infinity;
        let hasta = 0;
        let mercados = 0;

        for (const n of CRT) {
            cuenta[n] = Object.fromEntries(
                PLAZOS.map(h => [
                    h,
                    { g: 0, n: 0 }
                ])
            );
        }

        const marti = Object.fromEntries(
            CRT.map(n => [
                n,
                {
                    n: 0,
                    primera: 0,
                    segunda: 0,
                    nada: 0
                }
            ])
        );

        const cuentaVol = Object.fromEntries(
            [...NOMBRES, ...CRT].map(n => [
                n,
                Object.fromEntries(
                    PLAZOS.map(h => [
                        h,
                        Object.fromEntries(
                            NIVELES.map(nv => [
                                nv,
                                { g: 0, n: 0 }
                            ])
                        )
                    ])
                )
            ])
        );

        for (const [k, f] of lista.entries()) {
            avisa(
                `Analizando ${f.name} (${k + 1} de ${lista.length})…`
            );

            const [d] = await api(
                `/rest/v1/oracle_feed?select=candles&asset=eq.${f.asset}`,
                { espera: 60000 }
            );

            if (!d || !d.candles) continue;

            const v = d.candles.map(
                ([timestamp, open, high, low, close]) => ({
                    timestamp,
                    open,
                    high,
                    low,
                    close
                })
            );

            if (v.length < 150) continue;

            const zonas = niveles15(v);

            let seguidas = 1;
            let usadas = 0;

            for (let i = 1; i < v.length - 2; i++) {
                if (
                    v[i].timestamp -
                    v[i - 1].timestamp === 60000
                ) {
                    seguidas++;
                } else {
                    seguidas = 1;
                }

                if (seguidas < 150) continue;

                const w = v.slice(i - 149, i + 1);

                const r = analiza(
                    w,
                    zonas(v[i].timestamp)
                );

                const dSignal = crt(w);
                const nivel = volatility(w)?.level;

                r[CRT[0]] = {
                    d: dSignal || "NEUTRAL"
                };

                r[CRT[1]] = {
                    d:
                        dSignal &&
                        tendencia(w) === dSignal
                            ? dSignal
                            : "NEUTRAL"
                };

                for (const n of CRT) {
                    const x = v[i + 1];
                    const y = v[i + 2];

                    if (
                        r[n].d === "NEUTRAL" ||
                        !y ||
                        y.timestamp -
                            v[i].timestamp !== 120000 ||
                        x.close === x.open
                    ) continue;

                    const gana = k => (
                        k.close > k.open
                            ? "UP"
                            : k.close < k.open
                                ? "DOWN"
                                : null
                    ) === r[n].d;

                    marti[n].n++;

                    if (gana(x)) {
                        marti[n].primera++;
                    } else if (gana(y)) {
                        marti[n].segunda++;
                    } else {
                        marti[n].nada++;
                    }
                }

                for (const h of PLAZOS) {
                    const s = v[i + h];

                    if (
                        !s ||
                        s.timestamp -
                            v[i].timestamp !== h * 60000 ||
                        s.close === v[i + 1].open
                    ) continue;

                    const real =
                        s.close > v[i + 1].open
                            ? "UP"
                            : "DOWN";

                    for (const n of [...NOMBRES, ...CRT]) {
                        if (r[n].d === "NEUTRAL") continue;

                        cuenta[n][h].n++;

                        if (r[n].d === real) {
                            cuenta[n][h].g++;
                        }

                        if (nivel) {
                            cuentaVol[n][h][nivel].n++;

                            if (r[n].d === real) {
                                cuentaVol[n][h][nivel].g++;
                            }
                        }
                    }
                }

                usadas++;

                desde = Math.min(
                    desde,
                    v[i].timestamp
                );

                hasta = Math.max(
                    hasta,
                    v[i].timestamp
                );

                if (usadas % 1000 === 0) {
                    await new Promise(
                        z => setTimeout(z, 10)
                    );
                }
            }

            velas += usadas;

            if (usadas) mercados++;
        }

        return {
            velas,
            desde,
            hasta,
            mercados,
            cuenta,
            cuentaVol,
            marti,
            at: Date.now()
        };

    } catch (e) {
        console.error("Error en backtest:", e);
        throw e;
    }
}
