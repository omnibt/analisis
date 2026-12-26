// web-app/market.mjs

export function activeMarkets(rows, now = Date.now()) {
    const map = new Map();

    const newest = Math.max(
        0,
        ...rows
            .filter(m =>
                m.asset < 1e12 &&
                Number.isFinite(m.server_time)
            )
            .map(m => m.server_time)
    );

    for (const m of rows) {
        if (!(
            m.asset > 0 &&
            m.asset < 1e12 &&
            Number.isFinite(m.price) &&
            m.price > 0 &&
            m.open_candle &&
            Number.isFinite(m.server_time) &&
            now - m.server_time < 15000 &&
            m.server_time - now < 5000 &&
            newest - m.server_time < 15000 &&
            Math.abs(now - newest) < 120000
        )) continue;

        const k = String(m.name || "Activo " + m.asset)
            .trim()
            .toUpperCase()
            .replace(/[\s/_-]/g, '');

        const old = map.get(k);

        if (!old || m.server_time > old.server_time) {
            map.set(k, m);
        }
    }

    return [...map.values()];
}

export function volatility(v) {
    const h = v.slice(-76, -1);
    const o = v.at(-1);

    if (h.length < 75 || !o) return null;

    const tr = h.slice(1).map((c, i) =>
        Math.max(
            c.high - c.low,
            Math.abs(c.high - h[i].close),
            Math.abs(c.low - h[i].close)
        ) / h[i].close
    );

    const mean = a =>
        a.reduce((s, x) => s + x, 0) / a.length;

    const recent = mean(tr.slice(-14));
    const base = mean(tr.slice(-74, -14));

    if (!(base > 0)) return null;

    const ratio = recent / base;

    const shock =
        (o.high - o.low) /
        h.at(-1).close /
        base;

    let level = "Normal";

    if (shock >= 3 || ratio >= 2) {
        level = "Extrema";
    } else if (shock >= 2 || ratio >= 1.5) {
        level = "Alta";
    } else if (ratio < 0.7) {
        level = "Baja";
    }

    return {
        ratio,
        shock,
        atrp: recent * 100,
        level
    };
}
