/* ==========================================================================
   FXWINNERS v3 — Unified Chart Engine & Data Layer
   Shared by BOTH Live Chart (index.html) and Pro Chart (pro.html).
   - Uses TradingView Lightweight Charts v4.2.0 (same proven candle renderer
     used by Live Chart's OANDA API mode!)
   - Uses OANDA API (user token/proxy), TradingView Widget (OANDA prices),
     Binance public klines (BTCUSDT), and CSV import
   - Twelve Data feed and raw canvas candlestick renderer COMPLETELY REMOVED
   - Provides exact { t, p } <-> (x, y) coordinate mapping for synchronized
     FXWTools drawings across zoom, pan, resize, live ticks & bar replay
   ========================================================================== */

(function (global) {
  const SYMBOLS = {
    EURUSD: { group: 'Forex', tv: 'OANDA:EURUSD', oanda: 'EUR_USD', dec: 5 },
    GBPUSD: { group: 'Forex', tv: 'OANDA:GBPUSD', oanda: 'GBP_USD', dec: 5 },
    USDJPY: { group: 'Forex', tv: 'OANDA:USDJPY', oanda: 'USD_JPY', dec: 3 },
    USDCHF: { group: 'Forex', tv: 'OANDA:USDCHF', oanda: 'USD_CHF', dec: 5 },
    AUDUSD: { group: 'Forex', tv: 'OANDA:AUDUSD', oanda: 'AUD_USD', dec: 5 },
    USDCAD: { group: 'Forex', tv: 'OANDA:USDCAD', oanda: 'USD_CAD', dec: 5 },
    NZDUSD: { group: 'Forex', tv: 'OANDA:NZDUSD', oanda: 'NZD_USD', dec: 5 },
    GOLD: { group: 'Metals & Oil', tv: 'OANDA:XAUUSD', oanda: 'XAU_USD', dec: 3 },
    SILVER: { group: 'Metals & Oil', tv: 'OANDA:XAGUSD', oanda: 'XAG_USD', dec: 5 },
    'US OIL': { group: 'Metals & Oil', tv: 'OANDA:WTICOUSD', oanda: 'WTICO_USD', dec: 3 },
    BITCOIN: { group: 'Crypto', tv: 'OANDA:BTCUSD', oanda: 'BTC_USD', dec: 2, binance: 'BTCUSDT' },
    'S&P 500': { group: 'Indices', tv: 'OANDA:SPX500USD', oanda: 'SPX500_USD', dec: 1 },
    NASDAQ: { group: 'Indices', tv: 'OANDA:NAS100USD', oanda: 'NAS100_USD', dec: 1 },
    US30: { group: 'Indices', tv: 'OANDA:US30USD', oanda: 'US30_USD', dec: 1 },
    DXY: { group: 'Indices', tv: 'CAPITALCOM:DXY', oanda: null, dec: 3 },
  };

  const TF = {
    M1: { label: '1m', sec: 60, binance: '1m', tv: '1' },
    M5: { label: '5m', sec: 300, binance: '5m', tv: '5' },
    M15: { label: '15m', sec: 900, binance: '15m', tv: '15' },
    M30: { label: '30m', sec: 1800, binance: '30m', tv: '30' },
    H1: { label: '1H', sec: 3600, binance: '1h', tv: '60' },
    H4: { label: '4H', sec: 14400, binance: '4h', tv: '240' },
    D: { label: '1D', sec: 86400, binance: '1d', tv: 'D' },
    W: { label: '1W', sec: 604800, binance: '1w', tv: 'W' },
  };

  const TZ_OFFSET_SEC = 10800; // Africa/Dar_es_Salaam (UTC+3), matches Live Chart

  const getLS = (k) => { try { return localStorage.getItem(k) || ''; } catch (e) { return ''; } };

  /* ---------- IndexedDB Candle Cache ---------- */
  const cacheDbPromise = new Promise((ok) => {
    try {
      const r = indexedDB.open('fxw', 1);
      r.onupgradeneeded = () => {
        if (!r.result.objectStoreNames.contains('k')) r.result.createObjectStore('k');
      };
      r.onsuccess = () => ok(r.result);
      r.onerror = () => ok(null);
    } catch (e) { ok(null); }
  });

  async function idbOp(op, key, val) {
    const db = await cacheDbPromise;
    if (!db) return null;
    return new Promise((ok) => {
      try {
        const tx = db.transaction('k', op === 'get' || op === 'keys' ? 'readonly' : 'readwrite');
        const st = tx.objectStore('k');
        const q = op === 'get' ? st.get(key)
          : op === 'keys' ? st.getAllKeys()
          : op === 'del' ? st.delete(key)
          : st.put(val, key);
        tx.oncomplete = () => ok(op === 'put' || op === 'del' ? true : q.result);
        tx.onerror = tx.onabort = () => ok(null);
      } catch (e) { ok(null); }
    });
  }

  /* ---------- Bar Normalization & Merge ---------- */
  function mergeBars(a, b) {
    const map = new Map();
    (a || []).forEach((x) => { if (x && Number.isFinite(x.time)) map.set(x.time, x); });
    (b || []).forEach((x) => { if (x && Number.isFinite(x.time)) map.set(x.time, x); });
    return [...map.values()].sort((x, y) => x.time - y.time);
  }

  /* ---------- Real Market Data Feeds (NO Twelve Data!) ---------- */
  async function fetchOandaCandles(symKey, tfKey, count = 1000, beforeTimeSec = null) {
    const meta = SYMBOLS[symKey];
    if (!meta || !meta.oanda) throw new Error(`${symKey} is not available on the OANDA API.`);
    const token = getLS('token');
    if (!token) throw new Error('Save your OANDA token under Cloud & Data to load OANDA candles.');
    const base = (getLS('proxy') || getLS('env') || 'https://api-fxpractice.oanda.com').replace(/\/$/, '');
    const toParam = beforeTimeSec ? `&to=${encodeURIComponent(new Date((beforeTimeSec - TZ_OFFSET_SEC) * 1000).toISOString())}` : '';
    const url = `${base}/v3/instruments/${meta.oanda}/candles?price=M&granularity=${tfKey}&count=${Math.min(5000, count)}${toParam}`;
    const r = await fetch(url, { headers: { Authorization: 'Bearer ' + token } });
    if (!r.ok) throw new Error('OANDA HTTP ' + r.status);
    const j = await r.json();
    return (j.candles || []).map((c) => ({
      time: Math.floor(Date.parse(c.time) / 1000) + TZ_OFFSET_SEC,
      open: +c.mid.o,
      high: +c.mid.h,
      low: +c.mid.l,
      close: +c.mid.c,
    }));
  }

  async function fetchBinanceCandles(tfKey, limit = 1000, beforeTimeSec = null) {
    const tf = TF[tfKey] || TF.M15;
    const endParam = beforeTimeSec ? `&endTime=${Math.floor((beforeTimeSec - TZ_OFFSET_SEC) * 1000 - 1)}` : '';
    const url = `https://data-api.binance.vision/api/v3/klines?symbol=BTCUSDT&interval=${tf.binance}&limit=${Math.min(1000, limit)}${endParam}`;
    const r = await fetch(url);
    if (!r.ok) throw new Error('Binance HTTP ' + r.status);
    const rows = await r.json();
    return rows.map((k) => ({
      time: Math.floor(k[0] / 1000) + TZ_OFFSET_SEC,
      open: +k[1],
      high: +k[2],
      low: +k[3],
      close: +k[4],
    }));
  }

  function resolveProvider(symKey, preferredSource) {
    if (symKey === 'CSV') return 'csv';
    if (preferredSource === 'tv') return 'tv';
    if (getLS('token') && SYMBOLS[symKey] && SYMBOLS[symKey].oanda) return 'oanda';
    if (SYMBOLS[symKey] && SYMBOLS[symKey].binance) return 'binance';
    return 'needs_oanda';
  }

  async function fetchCandles(symKey, tfKey, opts = {}) {
    const count = opts.count || 1000;
    const before = opts.before || null;
    if (symKey === 'CSV') return before ? [] : (opts.csvBars || []);
    const prov = resolveProvider(symKey, opts.source);
    if (prov === 'oanda') return fetchOandaCandles(symKey, tfKey, count, before);
    if (prov === 'binance') return fetchBinanceCandles(tfKey, count, before);
    if (prov === 'needs_oanda') {
      const err = new Error(SYMBOLS[symKey]?.oanda
        ? `Add your OANDA token under Cloud & Data for ${symKey} API candles, or switch to TradingView chart (OANDA prices).`
        : `${symKey} is available on the TradingView chart source.`);
      err.code = 'NEEDS_OANDA';
      throw err;
    }
    return [];
  }

  /* ---------- TradingView Widget Helper (Dark / True Black Theme) ---------- */
  function mountTradingView(container, symKey, tfKey, opts = {}) {
    if (!global.TradingView) {
      throw new Error('TradingView widget script did not load.');
    }
    const meta = SYMBOLS[symKey] || SYMBOLS.EURUSD;
    const tf = TF[tfKey] || TF.M15;
    container.innerHTML = '';
    const box = document.createElement('div');
    const id = opts.containerId || ('tvbox_' + Math.random().toString(36).slice(2, 8));
    box.id = id;
    box.style.width = '100%';
    box.style.height = '100%';
    container.appendChild(box);

    const widget = new global.TradingView.widget({
      container_id: id,
      autosize: true,
      symbol: meta.tv,
      interval: tf.tv,
      timezone: 'Africa/Dar_es_Salaam',
      theme: 'dark',
      style: '1',
      locale: 'en',
      toolbar_bg: '#000000',
      backgroundColor: '#000000',
      gridColor: 'rgba(0, 191, 255, 0.08)',
      hide_side_toolbar: false,
      allow_symbol_change: true,
      withdateranges: true,
      save_image: true,
      enable_publishing: false,
      overrides: {
        'paneProperties.background': '#000000',
        'paneProperties.backgroundType': 'solid',
        'paneProperties.vertGridProperties.color': 'rgba(0, 191, 255, 0.07)',
        'paneProperties.horzGridProperties.color': 'rgba(0, 191, 255, 0.07)',
        'scalesProperties.textColor': '#CFEFFF',
        'scalesProperties.backgroundColor': '#000000',
        'mainSeriesProperties.candleStyle.upColor': '#22d3a6',
        'mainSeriesProperties.candleStyle.downColor': '#ff5450',
        'mainSeriesProperties.candleStyle.borderUpColor': '#22d3a6',
        'mainSeriesProperties.candleStyle.borderDownColor': '#ff5450',
        'mainSeriesProperties.candleStyle.wickUpColor': '#22d3a6',
        'mainSeriesProperties.candleStyle.wickDownColor': '#ff5450',
      },
    });
    return widget;
  }

  /* ---------- Lightweight Charts Factory (Exact Live Chart Candle Engine!) ---------- */
  const DEFAULT_CANDLE_SETTINGS = {
    bg: '#000000',
    textColor: '#CFEFFF',
    gridColor: 'rgba(0, 191, 255, 0.08)',
    showGrid: true,
    upColor: '#22d3a6',
    downColor: '#ff5450',
    wickUpColor: '#22d3a6',
    wickDownColor: '#ff5450',
  };

  function createLWChart(container, dec = 5, candleOpts = {}) {
    if (!global.LightweightCharts) {
      throw new Error('Lightweight Charts library failed to load.');
    }
    const cfg = Object.assign({}, DEFAULT_CANDLE_SETTINGS, candleOpts);
    const chart = global.LightweightCharts.createChart(container, {
      autoSize: true,
      layout: {
        background: { type: 'solid', color: cfg.bg },
        textColor: cfg.textColor,
        fontFamily: "'JetBrains Mono', ui-monospace, monospace",
        fontSize: 11,
      },
      grid: {
        vertLines: { color: cfg.showGrid ? cfg.gridColor : 'transparent' },
        horzLines: { color: cfg.showGrid ? cfg.gridColor : 'transparent' },
      },
      crosshair: {
        mode: 0,
        vertLine: { color: 'rgba(77, 217, 255, 0.45)', width: 1, style: 2, labelBackgroundColor: '#041224' },
        horzLine: { color: 'rgba(77, 217, 255, 0.45)', width: 1, style: 2, labelBackgroundColor: '#041224' },
      },
      rightPriceScale: {
        borderColor: 'rgba(0, 191, 255, 0.22)',
      },
      timeScale: {
        borderColor: 'rgba(0, 191, 255, 0.22)',
        timeVisible: true,
        secondsVisible: false,
        rightOffset: 8,
      },
    });

    const series = chart.addCandlestickSeries({
      upColor: cfg.upColor,
      downColor: cfg.downColor,
      borderVisible: false,
      wickUpColor: cfg.wickUpColor,
      wickDownColor: cfg.wickDownColor,
      priceFormat: {
        type: 'price',
        precision: dec,
        minMove: 1 / 10 ** dec,
      },
    });

    return { chart, series, settings: cfg };
  }

  /* ---------- Exact Coordinate Mapper for FXWTools Overlay ---------- */
  function createMapper(chart, series, bars, tfSec, width, height) {
    if (!chart || !series || !bars || !bars.length) return null;
    const ts = chart.timeScale();
    const n = bars.length;
    const step = tfSec || 900;
    const rightAxisW = chart.priceScale('right')?.width?.() || 66;
    const timeAxisH = ts.height?.() || 26;
    const pw = Math.max(10, width - rightAxisW);
    const ph = Math.max(10, height - timeAxisH);

    // Binary search nearest index for time t
    const Ix = (t) => {
      if (!n) return 0;
      if (t >= bars[n - 1].time) return n - 1 + (t - bars[n - 1].time) / step;
      if (t <= bars[0].time) return (t - bars[0].time) / step;
      let a = 0, b = n - 1;
      while (a < b) {
        const mid = (a + b + 1) >> 1;
        if (bars[mid].time <= t) a = mid;
        else b = mid - 1;
      }
      // fractional interpolation between bars[a] and bars[a+1]
      const next = bars[a + 1];
      if (next && next.time > bars[a].time) {
        return a + (t - bars[a].time) / (next.time - bars[a].time);
      }
      return a;
    };

    const X = (logicalIdx) => {
      const c = ts.logicalToCoordinate(logicalIdx);
      if (c != null && Number.isFinite(c)) return c;
      // Fallback linear extrapolation using visible logical range
      const vr = ts.getVisibleLogicalRange();
      if (!vr || vr.to === vr.from) return -9999;
      return ((logicalIdx - vr.from) / (vr.to - vr.from)) * pw;
    };

    const Y = (price) => {
      const c = series.priceToCoordinate(price);
      return c != null && Number.isFinite(c) ? c : -9999;
    };

    const V = (y) => {
      const p = series.coordinateToPrice(y);
      return p != null && Number.isFinite(p) ? p : bars[n - 1].close;
    };

    const I = (x) => {
      const l = ts.coordinateToLogical(x);
      if (l != null && Number.isFinite(l)) return l;
      const vr = ts.getVisibleLogicalRange();
      if (!vr || vr.to === vr.from) return n - 1;
      return vr.from + (x / pw) * (vr.to - vr.from);
    };

    const T = (logicalIdx) => {
      const ri = Math.round(logicalIdx);
      if (ri >= 0 && ri < n) return bars[ri].time;
      if (ri < 0) return bars[0].time + ri * step;
      return bars[n - 1].time + (ri - (n - 1)) * step;
    };

    return { X, Y, V, I, T, Ix, pw, ph, c: bars, rightAxisW, timeAxisH };
  }

  /* ---------- Indicator Math ---------- */
  function calcEMA(bars, period) {
    let v;
    const k = 2 / (period + 1);
    return bars.map((b) => {
      v = v === undefined ? b.close : v + (b.close - v) * k;
      return { time: b.time, value: v };
    });
  }

  function calcSMA(bars, period) {
    let s = 0;
    const out = [];
    for (let i = 0; i < bars.length; i++) {
      s += bars[i].close;
      if (i >= period) s -= bars[i - period].close;
      if (i >= period - 1) out.push({ time: bars[i].time, value: s / period });
    }
    return out;
  }

  function calcEngulfingMarkers(bars) {
    const markers = [];
    for (let i = 1; i < bars.length; i++) {
      const a = bars[i - 1], b = bars[i];
      if (a.close < a.open && b.close > b.open && b.close > a.high && b.low < a.low) {
        markers.push({ time: b.time, position: 'belowBar', color: '#22d3a6', shape: 'arrowUp', text: 'ENG' });
      } else if (a.close > a.open && b.close < b.open && b.close < a.low && b.high > a.high) {
        markers.push({ time: b.time, position: 'aboveBar', color: '#ff5450', shape: 'arrowDown', text: 'ENG' });
      }
    }
    return markers;
  }

  function parseCSV(text) {
    return String(text || '')
      .trim()
      .split(/\r?\n/)
      .map((l) => {
        const v = l.split(/[,;\t]/);
        const rawT = v[0];
        const t = isNaN(+rawT) ? Date.parse(rawT) / 1000 : +rawT;
        const normT = t > 1e12 ? Math.floor(t / 1000) : Math.floor(t);
        return { time: normT, open: +v[1], high: +v[2], low: +v[3], close: +v[4] };
      })
      .filter((x) => [x.time, x.open, x.high, x.low, x.close].every(Number.isFinite))
      .sort((a, b) => a.time - b.time);
  }

  global.FXWChartEngine = {
    SYMBOLS,
    TF,
    TZ_OFFSET_SEC,
    DEFAULT_CANDLE_SETTINGS,
    idbOp,
    mergeBars,
    resolveProvider,
    fetchOandaCandles,
    fetchBinanceCandles,
    fetchCandles,
    mountTradingView,
    createLWChart,
    createMapper,
    calcEMA,
    calcSMA,
    calcEngulfingMarkers,
    parseCSV,
  };
})(window);
