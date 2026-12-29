/* ==========================================================================
   FXWINNERS v3 — Pro Chart Terminal Controller
   - Unified Lightweight Charts v4.2.0 engine (shared with Live Chart!)
   - Real market data: OANDA API (user token/proxy), Binance BTCUSDT,
     TradingView Widget (OANDA prices), and CSV import
   - Twelve Data feed & raw canvas candlestick renderer COMPLETELY REMOVED
   - Pine Script v6 feature COMPLETELY REMOVED
   - Synchronized FXWTools drawing overlay ({t, p} coords, styles, drag)
   - Floating Favourites Toolbar (stays visible in Fullscreen mode!)
   - Slim bottom Historical Bar Replay panel: 1x, 2x, 3x, 5x, 7x, 10x
   - Persistent IndexedDB Saved Chart Layouts (FXWLayouts)
   - 17-metric Paper Backtest Performance Tracker (FXWBacktest)
   ========================================================================== */

(function () {
  const E = window.FXWChartEngine;
  const T = window.FXWTools;
  const L = window.FXWLayouts;
  const BT = window.FXWBacktest;
  const $ = (id) => document.getElementById(id);

  const store = {
    get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); return true; } catch (e) { return false; } },
  };
  const readJSON = (k, d) => { try { return JSON.parse(store.get(k)) || d; } catch (e) { return d; } };

  const ALL_SYMS = [...Object.keys(E.SYMBOLS), 'CSV'];
  const REPLAY_SPEEDS = [
    { label: '1x', ms: 1000 },
    { label: '2x', ms: 500 },
    { label: '3x', ms: 333 },
    { label: '5x', ms: 200 },
    { label: '7x', ms: 143 },
    { label: '10x', ms: 100 },
  ];

  const DEF = {
    layout: 1,
    active: 0,
    source: 'lw', // 'lw' (Lightweight Charts API/Replay) | 'tv' (TradingView Widget)
    panes: [{ sym: 'BITCOIN', tf: 'M15', ind: {} }],
    draw: {},
    favTF: ['M1', 'M5', 'M15', 'H1', 'H4', 'D'],
    favTool: ['cursor', 'trend', 'hline', 'rect', 'fib', 'long_pos', 'short_pos', 'price_range', 'brush', 'text', 'erase'],
    magnet: false,
    stayDraw: false,
    hideDraw: false,
    lockDraw: false,
    drawColor: '#00BFFF',
    drawWidth: 2,
    drawStyle: 'solid',
    candleSettings: Object.assign({}, E.DEFAULT_CANDLE_SETTINGS),
  };

  const savedRaw = readJSON('fxw_pro_v3', readJSON('fxw_auto', {}));
  let S = Object.assign({}, DEF, savedRaw);
  S.candleSettings = Object.assign({}, E.DEFAULT_CANDLE_SETTINGS, S.candleSettings || {});
  S.favTool = (S.favTool || DEF.favTool).filter((id) => T.ALL_TOOLS[id]);
  if (!S.favTool.length) S.favTool = DEF.favTool.slice();
  if (!Array.isArray(S.panes) || !S.panes.length) S.panes = DEF.panes.slice();
  S.panes = S.panes.map((p) => ({
    sym: ALL_SYMS.includes(p.sym) ? p.sym : 'BITCOIN',
    tf: E.TF[p.tf] ? p.tf : 'M15',
    ind: p.ind || {},
    session: p.session || undefined,
  }));

  let acct = Object.assign({ start: 10000, bal: 10000, pos: [], hist: [] }, readJSON('fxw_paper', {}));
  let tool = 'cursor';
  let panes = [];
  let rp = null; // { pane, now, ms, speedLabel, timer, firstCut }
  let picking = false;
  let cutAgainMode = false;
  let hoverState = null; // { pane, x, y }
  let selectedDraw = null; // { sym, index }
  let csvBars = [];
  let undoStack = [];
  let redoStack = [];
  let dragTradeLine = null;
  let btTab = 'trade';
  let pendingVisibleRange = null; // restored when loading saved layout

  const say = (t) => { const el = $('msg'); if (el) el.textContent = t; };
  function save() {
    store.set('fxw_pro_v3', JSON.stringify(S));
    store.set('fxw_paper', JSON.stringify(acct));
  }

  function updateModePill() {
    const pill = $('mode-pill');
    if (!pill) return;
    if (rp) {
      pill.textContent = 'HISTORICAL REPLAY';
      pill.className = 'source-pill replay';
    } else if (S.source === 'tv') {
      pill.textContent = 'TRADINGVIEW LIVE';
      pill.className = 'source-pill';
    } else {
      const p = active();
      const prov = p ? E.resolveProvider(p.cfg.sym, 'lw') : 'binance';
      pill.textContent = prov === 'oanda' ? 'OANDA LIVE' : prov === 'binance' ? 'BINANCE LIVE' : prov === 'csv' ? 'CSV DATA' : 'LIVE';
      pill.className = 'source-pill';
    }
  }

  function symDec(sym) {
    return (E.SYMBOLS[sym] && E.SYMBOLS[sym].dec) || 5;
  }

  /* ---------- Visible Bars (Live vs Historical Replay) ---------- */
  function visibleBars(p) {
    if (!p || !p.bars) return [];
    if (!rp || p !== rp.pane || cutAgainMode) return p.bars;
    const step = E.TF[p.cfg.tf].sec;
    return p.bars.filter((x) => x.time + step <= rp.now);
  }

  /* ---------- Apply Data + Indicators to Lightweight Charts Series ---------- */
  function syncPaneChartData(p, preserveRange = true) {
    if (!p || !p.lw || !p.series) return;
    const bars = visibleBars(p);
    const prevRange = preserveRange ? p.lw.timeScale().getVisibleLogicalRange() : null;
    p.series.setData(bars);

    // Indicators (EMA / SMA / DATE Engulfing)
    const ind = p.cfg.ind || {};
    if (ind.ema && bars.length > 2) {
      if (!p.emaSeries) p.emaSeries = p.lw.addLineSeries({ color: '#00BFFF', lineWidth: 1.6, priceLineVisible: false, lastValueVisible: false });
      p.emaSeries.setData(E.calcEMA(bars, ind.ema));
    } else if (p.emaSeries) {
      p.lw.removeSeries(p.emaSeries); p.emaSeries = null;
    }

    if (ind.sma && bars.length > 2) {
      if (!p.smaSeries) p.smaSeries = p.lw.addLineSeries({ color: '#f5b942', lineWidth: 1.6, priceLineVisible: false, lastValueVisible: false });
      p.smaSeries.setData(E.calcSMA(bars, ind.sma));
    } else if (p.smaSeries) {
      p.lw.removeSeries(p.smaSeries); p.smaSeries = null;
    }

    p.series.setMarkers(ind.engulf ? E.calcEngulfingMarkers(bars) : []);

    if (pendingVisibleRange && p === active()) {
      const vr = pendingVisibleRange;
      pendingVisibleRange = null;
      requestAnimationFrame(() => {
        try { p.lw.timeScale().setVisibleLogicalRange(vr); } catch (e) {}
        drawOverlay(p);
      });
    } else if (prevRange && preserveRange && !rp) {
      try { p.lw.timeScale().setVisibleLogicalRange(prevRange); } catch (e) {}
    }

    updatePaneHUD(p, bars);
    drawOverlay(p);
  }

  function updatePaneHUD(p, bars) {
    if (!p.hud) return;
    const dec = symDec(p.cfg.sym);
    const last = bars && bars.length ? bars[bars.length - 1] : null;
    const tag = rp && p === rp.pane ? ' <span style="color:#ffd97d;">[HISTORICAL REPLAY]</span>' : picking && p === active() ? ' <span style="color:#4DD9FF;">[PICK START CANDLE]</span>' : '';
    const ohlc = last
      ? `O ${last.open.toFixed(dec)}  H ${last.high.toFixed(dec)}  L ${last.low.toFixed(dec)}  C ${last.close.toFixed(dec)}`
      : (p.busy ? 'Loading market data…' : '');
    p.hud.innerHTML = `<strong>${p.cfg.sym}</strong> ${E.TF[p.cfg.tf].label}${tag}${ohlc ? ' · ' + ohlc : ''}`;
  }

  /* ---------- Synchronized Drawing Overlay Renderer ---------- */
  function drawOverlay(p) {
    if (!p || !p.ov || !p.lw || !p.series) return;
    const cv = p.ov;
    const W = cv.clientWidth, H = cv.clientHeight;
    if (!W || !H) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) {
      cv.width = Math.round(W * dpr);
      cv.height = Math.round(H * dpr);
    }
    const g = cv.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, W, H);

    const bars = visibleBars(p);
    if (!bars.length) return;
    const tfSec = E.TF[p.cfg.tf].sec;
    const dec = symDec(p.cfg.sym);
    const m = E.createMapper(p.lw, p.series, bars, tfSec, W, H);
    if (!m) return;
    p.map = m;

    g.save();
    g.beginPath();
    g.rect(0, 0, m.pw, m.ph);
    g.clip();

    // Render saved drawings + active temp drawing
    if (!S.hideDraw) {
      const list = S.draw[p.cfg.sym] || [];
      list.forEach((d, idx) => {
        const isSel = selectedDraw && selectedDraw.sym === p.cfg.sym && selectedDraw.index === idx;
        T.drawShape(g, d, m, dec, m.pw, m.ph, isSel);
      });
      if (p.temp) T.drawShape(g, p.temp, m, dec, m.pw, m.ph, true);
    }

    // Current Replay Cut marker when in Cut Again mode
    if (rp && p === rp.pane && cutAgainMode) {
      const curCutIdx = m.Ix(rp.now - tfSec);
      const cx = m.X(curCutIdx);
      g.strokeStyle = 'rgba(245, 185, 66, 0.85)';
      g.lineWidth = 1.6;
      g.setLineDash([4, 4]);
      g.beginPath(); g.moveTo(cx, 0); g.lineTo(cx, m.ph); g.stroke();
      g.setLineDash([]);
      g.fillStyle = '#f5b942';
      g.font = '700 10px "JetBrains Mono", monospace';
      g.fillText('1st CUT', cx + 5, 22);
    }

    // Replay Start/Cut Candle hover line
    if (picking && hoverState && hoverState.pane === p) {
      const hx = Math.min(m.pw, Math.max(0, hoverState.x));
      g.fillStyle = 'rgba(0, 191, 255, 0.12)';
      g.fillRect(hx, 0, m.pw - hx, m.ph);
      g.strokeStyle = '#00BFFF';
      g.lineWidth = 2;
      g.beginPath(); g.moveTo(hx, 0); g.lineTo(hx, m.ph); g.stroke();
      g.fillStyle = '#00BFFF';
      g.fillRect(Math.max(4, Math.min(m.pw - 104, hx - 50)), 10, 100, 18);
      g.fillStyle = '#000000';
      g.font = '700 10px "JetBrains Mono", monospace';
      g.textAlign = 'center';
      g.fillText(cutAgainMode ? 'CUT HERE ✂' : 'START REPLAY', Math.max(54, Math.min(m.pw - 54, hx)), 23);
      g.textAlign = 'left';
    }

    // Active Paper Trade Entry / Draggable SL & TP lines during Replay
    if (rp && p === rp.pane) {
      const curPrice = bars[bars.length - 1].close;
      acct.pos.filter((t) => t.sym === p.cfg.sym).forEach((t) => {
        const uPnL = pnl(t, curPrice);
        const rrr = BT.calcRRR(t.side, t.entry, t.sl, t.tp);
        const drawLine = (val, col, label, dragHint) => {
          if (!val) return;
          const y = m.Y(val);
          if (!Number.isFinite(y) || y < -20 || y > m.ph + 20) return;
          g.strokeStyle = col;
          g.lineWidth = dragHint ? 1.8 : 1.4;
          g.setLineDash(dragHint ? [6, 3] : [3, 3]);
          g.beginPath(); g.moveTo(0, y); g.lineTo(m.pw, y); g.stroke();
          g.setLineDash([]);
          g.font = '700 10px "JetBrains Mono", monospace';
          const tw = g.measureText(label).width + 12;
          g.fillStyle = col;
          g.fillRect(m.pw - tw - 4, y - 9, tw, 17);
          g.fillStyle = '#000000';
          g.fillText(label, m.pw - tw + 2, y + 3);
        };
        drawLine(t.entry, '#f5b942', `${t.side > 0 ? 'LONG' : 'SHORT'} ${uPnL >= 0 ? '+' : ''}$${uPnL.toFixed(2)}${rrr ? ` | 1:${rrr.toFixed(2)}` : ''}`, false);
        drawLine(t.sl, '#ff5450', `SL ↕ ${t.sl ? t.sl.toFixed(dec) : ''}`, true);
        drawLine(t.tp, '#22d3a6', `TP ↕ ${t.tp ? t.tp.toFixed(dec) : ''}`, true);
      });
    }

    g.restore();

    // Update overlay interactivity: let Lightweight Charts handle native pan/zoom in cursor mode!
    const needsPointer = picking || tool !== 'cursor' || (rp && p === rp.pane && acct.pos.some((t) => t.sym === p.cfg.sym)) || (selectedDraw && selectedDraw.sym === p.cfg.sym);
    // In plain cursor mode without picking/drawing, let native pan/zoom work unless dragging SL/TP or handle
    cv.classList.toggle('interactive', Boolean(picking || (tool !== 'cursor' && tool !== 'dot')));
  }

  const drawAllOverlays = () => panes.forEach(drawOverlay);

  /* ---------- Snap Helper ---------- */
  function snapPrice(p, rawPrice, barIdx) {
    if (!S.magnet || !p.map || !p.map.c.length) return rawPrice;
    const idx = Math.max(0, Math.min(p.map.c.length - 1, Math.round(barIdx)));
    const k = p.map.c[idx];
    if (!k) return rawPrice;
    const pts = [k.open, k.high, k.low, k.close];
    let best = pts[0], minD = Math.abs(rawPrice - pts[0]);
    for (const v of pts) {
      const d = Math.abs(rawPrice - v);
      if (d < minD) { minD = d; best = v; }
    }
    return best;
  }

  /* ---------- Undo / Redo ---------- */
  function pushUndo(sym) {
    undoStack.push({ sym, snap: JSON.stringify(S.draw[sym] || []) });
    if (undoStack.length > 50) undoStack.shift();
    redoStack = [];
  }
  function doUndo() {
    const last = undoStack.pop();
    if (!last) return;
    redoStack.push({ sym: last.sym, snap: JSON.stringify(S.draw[last.sym] || []) });
    S.draw[last.sym] = JSON.parse(last.snap);
    selectedDraw = null; renderStyleBar();
    save(); syncDrawCloud(last.sym); drawAllOverlays();
  }
  function doRedo() {
    const last = redoStack.pop();
    if (!last) return;
    undoStack.push({ sym: last.sym, snap: JSON.stringify(S.draw[last.sym] || []) });
    S.draw[last.sym] = JSON.parse(last.snap);
    selectedDraw = null; renderStyleBar();
    save(); syncDrawCloud(last.sym); drawAllOverlays();
  }
  function syncDrawCloud(sym) {
    if (window.FXWSupabase && window.FXWSupabase.isAuthenticated()) {
      window.FXWSupabase.syncDrawings(sym, S.draw[sym] || []).catch(() => {});
    }
  }

  /* ---------- Selected Drawing Quick Style Bar ---------- */
  function renderStyleBar() {
    const bar = $('draw-style-bar');
    if (!bar) return;
    if (!selectedDraw) { bar.classList.remove('on'); return; }
    const list = S.draw[selectedDraw.sym] || [];
    const d = list[selectedDraw.index];
    if (!d) { selectedDraw = null; bar.classList.remove('on'); return; }
    bar.classList.add('on');
    bar.innerHTML = '';

    const lbl = document.createElement('span');
    lbl.textContent = (T.ALL_TOOLS[d.k]?.name || d.k) + ':';
    lbl.style.color = '#4DD9FF';
    lbl.style.fontWeight = '700';

    const colIn = document.createElement('input');
    colIn.type = 'color';
    colIn.value = d.col || '#00BFFF';
    colIn.title = 'Drawing color';
    colIn.oninput = () => { d.col = colIn.value; save(); drawAllOverlays(); };

    const wSel = document.createElement('select');
    wSel.title = 'Line width';
    [1, 1.7, 2.5, 4].forEach((w) => wSel.add(new Option(`${w}px`, w, false, (d.w || 1.7) == w)));
    wSel.onchange = () => { d.w = +wSel.value; save(); drawAllOverlays(); };

    const stSel = document.createElement('select');
    stSel.title = 'Line style';
    ['solid', 'dashed', 'dotted'].forEach((s) => stSel.add(new Option(s, s, false, (d.style || 'solid') === s)));
    stSel.onchange = () => { d.style = stSel.value; save(); drawAllOverlays(); };

    bar.append(lbl, colIn, wSel, stSel);

    if (d.k === 'fib' || d.k === 'fib_ext') {
      const fibBtn = document.createElement('button');
      fibBtn.textContent = 'Fib Levels';
      fibBtn.onclick = () => {
        const cur = (Array.isArray(d.fibLevels) ? d.fibLevels : (d.k === 'fib' ? T.DEFAULT_FIB_LEVELS : T.DEFAULT_FIB_EXT_LEVELS)).join(', ');
        const next = prompt('Comma-separated Fibonacci levels:', cur);
        if (!next) return;
        const parsed = next.split(',').map((s) => parseFloat(s.trim())).filter(Number.isFinite);
        if (parsed.length) { d.fibLevels = parsed; save(); drawAllOverlays(); }
      };
      bar.append(fibBtn);
    }

    const delBtn = document.createElement('button');
    delBtn.className = 'danger';
    delBtn.textContent = 'Delete';
    delBtn.onclick = () => {
      pushUndo(selectedDraw.sym);
      list.splice(selectedDraw.index, 1);
      selectedDraw = null;
      save(); syncDrawCloud(d.sym); renderStyleBar(); drawAllOverlays();
    };
    const doneBtn = document.createElement('button');
    doneBtn.textContent = 'Done';
    doneBtn.onclick = () => { selectedDraw = null; renderStyleBar(); drawAllOverlays(); };
    bar.append(delBtn, doneBtn);
  }

  /* ---------- Pane Lifecycle & Data Loading ---------- */
  function showEmptyState(p, msg, showActions) {
    if (!p.emptyEl) {
      p.emptyEl = document.createElement('div');
      p.emptyEl.className = 'pane-empty';
      p.el.appendChild(p.emptyEl);
    }
    p.emptyEl.innerHTML = `<div style="max-width:420px;line-height:1.5;color:var(--fx-text);">${msg}</div>`;
    if (showActions) {
      const row = document.createElement('div');
      row.style.cssText = 'display:flex;flex-wrap:wrap;gap:8px;justify-content:center;margin-top:6px;';
      const tvBtn = document.createElement('button');
      tvBtn.className = 'on';
      tvBtn.textContent = 'View on TradingView (OANDA Prices)';
      tvBtn.onclick = () => { S.source = 'tv'; $('chart-source').value = 'tv'; save(); build(); };
      const btcBtn = document.createElement('button');
      btcBtn.textContent = 'Open BTCUSDT (Live API)';
      btcBtn.onclick = () => { p.cfg.sym = 'BITCOIN'; $('sym').value = 'BITCOIN'; save(); loadPane(p); };
      const setupBtn = document.createElement('a');
      setupBtn.className = 'btn';
      setupBtn.href = 'index.html#setup';
      setupBtn.textContent = 'Add OANDA Token';
      row.append(tvBtn, btcBtn, setupBtn);
      p.emptyEl.appendChild(row);
    }
    p.emptyEl.style.display = 'flex';
  }
  function hideEmptyState(p) {
    if (p.emptyEl) p.emptyEl.style.display = 'none';
  }

  function destroyPaneChart(p) {
    if (p.ro) { p.ro.disconnect(); p.ro = null; }
    if (p.lw) { try { p.lw.remove(); } catch (e) {} p.lw = null; p.series = null; p.emaSeries = null; p.smaSeries = null; }
    if (p.chartHost) p.chartHost.innerHTML = '';
  }

  async function loadPane(p) {
    const id = ++p.run;
    p.bars = []; p.done = false; p.busy = true; p.err = ''; p.polled = Date.now();
    destroyPaneChart(p);
    hideEmptyState(p);
    updateModePill();

    if (S.source === 'tv' && p.cfg.sym !== 'CSV' && !p.cfg.session) {
      p.busy = false;
      if (p.ov) p.ov.classList.remove('interactive');
      if (p.hud) p.hud.style.display = 'none';
      try {
        E.mountTradingView(p.chartHost, p.cfg.sym, p.cfg.tf);
        say(`${p.cfg.sym} via TradingView Widget (OANDA prices). Note: Switch to "Live Candles" for Bar Replay & Saved Layouts drawings.`);
      } catch (e) {
        showEmptyState(p, e.message, false);
      }
      return;
    }

    if (p.hud) p.hud.style.display = 'block';
    const dec = symDec(p.cfg.sym);
    try {
      const created = E.createLWChart(p.chartHost, dec, S.candleSettings);
      p.lw = created.chart;
      p.series = created.series;
      p.lw.timeScale().subscribeVisibleLogicalRangeChange(() => drawOverlay(p));
      p.ro = new ResizeObserver(() => drawOverlay(p));
      p.ro.observe(p.el);
      // Enable selecting existing drawings or dragging SL/TP via click on pane
      p.lw.subscribeClick((param) => {
        if (picking || tool !== 'cursor' || !param.point || !p.map) return;
        const { x, y } = param.point;
        const list = S.draw[p.cfg.sym] || [];
        const hit = T.hitTest(list, p.map, x, y);
        if (hit >= 0 && !S.hideDraw) {
          selectedDraw = { sym: p.cfg.sym, index: hit };
          renderStyleBar();
          drawAllOverlays();
        } else if (selectedDraw) {
          selectedDraw = null;
          renderStyleBar();
          drawAllOverlays();
        }
      });
    } catch (e) {
      p.busy = false;
      return showEmptyState(p, e.message, false);
    }

    const cfg = Object.assign({}, p.cfg);
    if (cfg.session) {
      const d = await E.idbOp('get', 'session|' + cfg.session);
      if (id !== p.run) return;
      p.bars = d && Array.isArray(d.bars) ? d.bars.map((b) => ({
        time: b.time ?? b.t, open: b.open ?? b.o, high: b.high ?? b.h, low: b.low ?? b.l, close: b.close ?? b.c,
      })) : [];
      p.busy = false; p.done = true;
      if (!p.bars.length) return showEmptyState(p, 'Saved session not found on this device.', false);
      syncPaneChartData(p, false);
      return;
    }

    if (cfg.sym === 'CSV') {
      p.bars = csvBars;
      p.busy = false; p.done = true;
      if (!p.bars.length) return showEmptyState(p, 'Import a CSV file under <strong>Indicators</strong> (columns: time, open, high, low, close).', false);
      syncPaneChartData(p, false);
      return;
    }

    const prov = E.resolveProvider(cfg.sym, 'lw');
    const cacheKey = ['lwbars', prov, cfg.sym, cfg.tf].join('|');
    const cached = await E.idbOp('get', cacheKey);
    if (id !== p.run) return;
    if (cached && cached.length) {
      p.bars = cached;
      syncPaneChartData(p, false);
    }

    try {
      const fresh = await E.fetchCandles(cfg.sym, cfg.tf, { count: 1000, source: 'lw' });
      if (id !== p.run) return;
      p.bars = cached && fresh.length && cached[cached.length - 1].time >= fresh[0].time ? E.mergeBars(cached, fresh) : fresh;
      E.idbOp('put', cacheKey, p.bars);
      hideEmptyState(p);
      say(`${cfg.sym} ${E.TF[cfg.tf].label} loaded (${prov.toUpperCase()} · ${p.bars.length} candles)`);
      syncPaneChartData(p, false);
    } catch (e) {
      if (id !== p.run) return;
      p.err = e.message;
      if (!p.bars.length) {
        showEmptyState(p, e.message, e.code === 'NEEDS_OANDA');
      } else {
        say(e.message + ' (showing cached candles)');
      }
    }
    p.busy = false;
    updatePaneHUD(p, visibleBars(p));
    updateModePill();
  }

  // Live candle polling (gentle, non-blocking, paused during Replay & hidden tabs)
  setInterval(async () => {
    if (rp || document.hidden || S.source === 'tv') return;
    for (const p of panes) {
      if (p.busy || !p.bars.length || p.cfg.sym === 'CSV' || p.cfg.session || !p.series) continue;
      if (Date.now() - (p.polled || 0) < 4000) continue;
      p.polled = Date.now();
      const id = p.run;
      try {
        const prov = E.resolveProvider(p.cfg.sym, 'lw');
        if (prov !== 'oanda' && prov !== 'binance') continue;
        const fresh = await E.fetchCandles(p.cfg.sym, p.cfg.tf, { count: 5, source: 'lw' });
        if (id !== p.run || !fresh.length) continue;
        p.bars = E.mergeBars(p.bars, fresh);
        fresh.forEach((b) => { try { p.series.update(b); } catch (e) {} });
        updatePaneHUD(p, visibleBars(p));
        drawOverlay(p);
      } catch (e) {}
    }
  }, 4500);

  /* ---------- Overlay Pointer Events (Drawing / Replay Cut / Eraser / SL-TP Drag) ---------- */
  function bindOverlay(p) {
    const cv = p.ov;
    const pts = new Map();
    let drag = null;

    const xy = (e) => {
      const r = cv.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };

    const findTradeLine = (y) => {
      if (!rp || p !== rp.pane || !p.map) return null;
      for (const t of acct.pos.filter((pos) => pos.sym === p.cfg.sym)) {
        if (t.sl && Math.abs(y - p.map.Y(t.sl)) < 10) return { trade: t, field: 'sl' };
        if (t.tp && Math.abs(y - p.map.Y(t.tp)) < 10) return { trade: t, field: 'tp' };
      }
      return null;
    };

    cv.addEventListener('pointerdown', (e) => {
      setActive(panes.indexOf(p));
      if (!p.map) return;
      const q = xy(e);
      pts.set(e.pointerId, q);
      try { cv.setPointerCapture(e.pointerId); } catch (err) {}

      // 1. Replay start candle / Cut Again
      if (picking) {
        const bars = p.map.c;
        const idx = Math.max(5, Math.min(bars.length - 1, Math.round(p.map.I(q.x))));
        const cutTime = bars[idx].time;
        if (cutAgainMode && rp) applyNewCut(p, cutTime);
        else startReplay(p, cutTime);
        return;
      }

      // 2. Drag SL / TP line during Replay
      const tl = findTradeLine(q.y);
      if (tl) {
        dragTradeLine = { pane: p, trade: tl.trade, field: tl.field };
        return;
      }

      // 3. Eraser
      if (tool === 'erase') {
        if (S.lockDraw) return say('Drawings are locked.');
        const list = S.draw[p.cfg.sym] || [];
        const j = T.hitTest(list, p.map, q.x, q.y);
        if (j >= 0) {
          pushUndo(p.cfg.sym);
          list.splice(j, 1);
          selectedDraw = null; renderStyleBar();
          save(); syncDrawCloud(p.cfg.sym); drawAllOverlays();
          say('Drawing erased');
        }
        return;
      }

      // 4. Handle drag on already-selected drawing
      if (selectedDraw && selectedDraw.sym === p.cfg.sym && tool === 'cursor') {
        const d = (S.draw[p.cfg.sym] || [])[selectedDraw.index];
        const handle = T.hitHandle(d, p.map, q.x, q.y);
        if (handle && !S.lockDraw) {
          pushUndo(p.cfg.sym);
          drag = { moveHandle: handle, drawing: d };
          return;
        }
      }

      // 5. New drawing tool
      if (tool !== 'cursor' && tool !== 'dot') {
        if (S.lockDraw) return say('Drawings are locked.');
        const spec = T.ALL_TOOLS[tool];
        const barIdx = p.map.I(q.x);
        const snapped = snapPrice(p, p.map.V(q.y), barIdx);
        const a = { t: p.map.T(barIdx), p: snapped };
        let textVal;
        if (['text', 'anchored_text', 'note', 'price_note', 'callout'].includes(tool)) {
          textVal = prompt('Enter label text:', tool === 'note' ? 'DATE Setup' : 'Key Level');
          if (textVal === null) return;
        }
        p.temp = {
          id: 'd_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
          k: tool,
          a,
          b: a,
          text: textVal,
          col: S.drawColor || '#00BFFF',
          w: Number(S.drawWidth) || 1.7,
          style: S.drawStyle || 'solid',
          pts: spec?.freehand ? [a] : undefined,
        };
        drag = { draw: true, freehand: Boolean(spec?.freehand) };
        drawOverlay(p);
      }
    });

    cv.addEventListener('pointermove', (e) => {
      const q = xy(e);
      hoverState = { pane: p, x: q.x, y: q.y };

      if (dragTradeLine && p === dragTradeLine.pane && p.map) {
        const val = p.map.V(q.y);
        const t = dragTradeLine.trade;
        const cur = replayBar()?.close || t.entry;
        if (dragTradeLine.field === 'sl' && (cur - val) * t.side > 0) t.sl = val;
        if (dragTradeLine.field === 'tp' && (val - cur) * t.side > 0) t.tp = val;
        drawOverlay(p);
        return;
      }

      if (picking) {
        drawOverlay(p);
        return;
      }

      if (!drag || !p.map) return;

      if (drag.moveHandle && drag.drawing) {
        const barIdx = p.map.I(q.x);
        const pt = { t: p.map.T(barIdx), p: snapPrice(p, p.map.V(q.y), barIdx) };
        drag.drawing[drag.moveHandle] = pt;
        drawOverlay(p);
        return;
      }

      if (drag.draw && p.temp) {
        const barIdx = p.map.I(q.x);
        const pt = { t: p.map.T(barIdx), p: drag.freehand ? p.map.V(q.y) : snapPrice(p, p.map.V(q.y), barIdx) };
        if (drag.freehand) p.temp.pts.push(pt);
        p.temp.b = pt;
        drawOverlay(p);
      }
    });

    const onUp = (e) => {
      pts.delete(e.pointerId);
      if (dragTradeLine) {
        const { trade, field } = dragTradeLine;
        say(`Updated ${field.toUpperCase()} to ${trade[field].toFixed(symDec(trade.sym))}`);
        dragTradeLine = null;
        save();
        refreshReplayPanel();
        return;
      }
      if (drag && drag.moveHandle) {
        save(); syncDrawCloud(p.cfg.sym);
        drag = null;
        return;
      }
      if (drag && drag.draw && p.temp) {
        pushUndo(p.cfg.sym);
        const arr = (S.draw[p.cfg.sym] = S.draw[p.cfg.sym] || []);
        arr.push(p.temp);
        selectedDraw = { sym: p.cfg.sym, index: arr.length - 1 };
        p.temp = null;
        save();
        syncDrawCloud(p.cfg.sym);
        if (!S.stayDraw) tool = 'cursor';
        renderDock();
        renderFavBar();
        renderStyleBar();
        drawAllOverlays();
      }
      drag = null;
    };

    cv.addEventListener('pointerup', onUp);
    cv.addEventListener('pointercancel', onUp);
    cv.addEventListener('pointerleave', () => {
      if (hoverState && hoverState.pane === p) { hoverState = null; if (picking) drawOverlay(p); }
    });
  }

  /* ---------- Build Grid / Active Pane ---------- */
  function build() {
    endReplay(true);
    panes.forEach((p) => { p.run++; destroyPaneChart(p); });
    panes = [];
    const grid = $('grid');
    grid.innerHTML = '';

    while (S.panes.length < S.layout) {
      S.panes.push({ sym: S.panes[0].sym, tf: Object.keys(E.TF)[S.panes.length % 8], ind: {} });
    }
    for (let i = 0; i < S.layout; i++) {
      const el = document.createElement('div');
      el.className = 'pane';
      const host = document.createElement('div');
      host.className = 'pane-chart-host';
      const ov = document.createElement('canvas');
      ov.className = 'pane-overlay';
      const hud = document.createElement('div');
      hud.className = 'pane-hud';
      el.append(host, ov, hud);
      el.addEventListener('mousedown', () => setActive(i));
      grid.appendChild(el);
      const p = { el, chartHost: host, ov, hud, cfg: S.panes[i], bars: [], run: 0 };
      panes.push(p);
      bindOverlay(p);
    }
    shape();
    S.active = Math.min(S.active, S.layout - 1);
    setActive(S.active);
    panes.forEach(loadPane);
  }

  function shape() {
    const n = S.layout, wide = innerWidth > innerHeight;
    const cols = n === 1 ? 1 : wide ? Math.ceil(n / (n > 2 ? 2 : 1) / (n > 8 ? 1.5 : 1)) : n < 4 ? 1 : 2;
    $('grid').style.gridTemplateColumns = `repeat(${cols}, 1fr)`;
    $('grid').style.gridTemplateRows = `repeat(${Math.ceil(n / cols)}, 1fr)`;
    drawAllOverlays();
  }

  const active = () => panes[S.active];
  function setActive(i) {
    S.active = i;
    panes.forEach((p, j) => p.el.classList.toggle('on', j === i));
    if (active()) $('sym').value = active().cfg.sym;
    tfbar();
    updateModePill();
  }

  function tfbar() {
    const el = $('tfs');
    el.innerHTML = '';
    S.favTF.forEach((k) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = E.TF[k].label;
      b.className = active() && active().cfg.tf === k ? 'on' : '';
      b.onclick = () => {
        delete active().cfg.session;
        active().cfg.tf = k;
        save(); tfbar(); loadPane(active());
      };
      el.appendChild(b);
    });
  }

  /* ---------- Floating Favourites Toolbar (Inside #grid-wrap -> Fullscreen Safe!) ---------- */
  function renderFavBar() {
    const bar = $('fav-bar');
    if (!bar) return;
    bar.classList.toggle('hidden', S.source === 'tv');
    bar.innerHTML = `<span class="fav-label" title="Favourite Drawing Tools">★</span>`;
    if (!S.favTool.length) {
      bar.innerHTML += `<span class="fav-empty">Star tools in Tools ★</span>`;
    } else {
      S.favTool.forEach((id) => {
        const spec = T.ALL_TOOLS[id];
        if (!spec) return;
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'fav-icon-btn' + (tool === id ? ' on' : '');
        b.title = spec.name;
        b.setAttribute('aria-label', spec.name);
        b.innerHTML = T.svgIcon(id);
        b.onclick = () => { tool = id; renderFavBar(); renderDock(); drawAllOverlays(); };
        bar.appendChild(b);
      });
    }
    const manage = document.createElement('button');
    manage.type = 'button';
    manage.className = 'fav-icon-btn';
    manage.title = 'Manage Drawing Tools & Favourites';
    manage.setAttribute('aria-label', 'Manage Drawing Tools');
    manage.innerHTML = `<svg viewBox="0 0 24 24"><path d="M12 3l2.6 5.4L20.5 9l-4.3 4 1.1 5.8L12 16l-5.3 2.8L7.8 13 3.5 9l5.9-.6z"/></svg>`;
    manage.onclick = () => openPanel('toolp');
    bar.appendChild(manage);
  }

  /* ---------- Left Vertical Drawing Dock ---------- */
  function renderDock() {
    const dock = $('dock');
    if (!dock) return;
    dock.innerHTML = '';
    const quick = ['cursor', 'trend', 'channel', 'fib', 'long_pos', 'short_pos', 'rect', 'brush', 'text', 'price_range', 'erase'];
    quick.forEach((id) => {
      const spec = T.ALL_TOOLS[id];
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'dock-btn' + (tool === id ? ' on' : '');
      b.title = spec.name;
      b.setAttribute('aria-label', spec.name);
      b.innerHTML = T.svgIcon(id);
      b.onclick = () => { tool = id; renderDock(); renderFavBar(); drawAllOverlays(); };
      dock.appendChild(b);
    });

    const sep = document.createElement('div'); sep.className = 'dock-sep'; dock.appendChild(sep);

    const mkIcon = (title, svg, activeOn, fn, extraCls) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'dock-btn' + (activeOn ? ' on' : '') + (extraCls ? ' ' + extraCls : '');
      b.title = title; b.setAttribute('aria-label', title);
      b.innerHTML = svg; b.onclick = fn;
      dock.appendChild(b);
    };

    mkIcon('All Drawing Tools & Favourites ★', '<svg viewBox="0 0 24 24"><path d="M12 3l2.6 5.4L20.5 9l-4.3 4 1.1 5.8L12 16l-5.3 2.8L7.8 13 3.5 9l5.9-.6z"/></svg>', false, () => openPanel('toolp'), 'star-dock');
    mkIcon('Magnet OHLC Snap', '<svg viewBox="0 0 24 24"><path d="M6 3v7a6 6 0 0 0 12 0V3M6 7h4M14 7h4"/></svg>', S.magnet, () => { S.magnet = !S.magnet; save(); renderDock(); say(S.magnet ? 'Magnet ON' : 'Magnet OFF'); });
    mkIcon('Stay in Drawing Mode', '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"/><path d="M12 8v8M8 12h8"/></svg>', S.stayDraw, () => { S.stayDraw = !S.stayDraw; save(); renderDock(); say(S.stayDraw ? 'Stay in Draw ON' : 'Single-draw mode'); });
    mkIcon('Lock Drawings', '<svg viewBox="0 0 24 24"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>', S.lockDraw, () => { S.lockDraw = !S.lockDraw; save(); renderDock(); say(S.lockDraw ? 'Drawings Locked' : 'Drawings Unlocked'); });
    mkIcon('Hide / Show Drawings', '<svg viewBox="0 0 24 24"><path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7-10-7-10-7z"/><circle cx="12" cy="12" r="3"/></svg>', S.hideDraw, () => { S.hideDraw = !S.hideDraw; save(); renderDock(); drawAllOverlays(); });
    mkIcon('Undo (Ctrl+Z)', '<svg viewBox="0 0 24 24"><path d="M9 14L4 9l5-5"/><path d="M4 9h10a6 6 0 1 1 0 12h-3"/></svg>', false, doUndo);
    mkIcon('Redo (Ctrl+Y)', '<svg viewBox="0 0 24 24"><path d="M15 14l5-5-5-5"/><path d="M20 9H10a6 6 0 1 0 0 12h3"/></svg>', false, doRedo);

    const colPick = document.createElement('input');
    colPick.type = 'color';
    colPick.className = 'dock-color';
    colPick.value = S.drawColor || '#00BFFF';
    colPick.title = 'Default Drawing Color';
    colPick.oninput = () => { S.drawColor = colPick.value; save(); };
    dock.appendChild(colPick);
  }

  /* ---------- Historical Bar Replay (1x, 2x, 3x, 5x, 7x, 10x) ---------- */
  const replayBar = () => {
    if (!rp) return null;
    const step = E.TF[rp.pane.cfg.tf].sec;
    const bars = rp.pane.bars.filter((x) => x.time + step <= rp.now);
    return bars[bars.length - 1] || null;
  };
  const defUnits = () => ({ GOLD: 1, SILVER: 50, 'US OIL': 10, 'S&P 500': 1, NASDAQ: 1, US30: 1, BITCOIN: 0.01 }[rp?.pane.cfg.sym] || 1000);
  const pnl = (t, x) => {
    const v = (x - t.entry) * t.side * t.units;
    return ['USDJPY', 'USDCHF', 'USDCAD'].includes(t.sym) ? v / x : v;
  };

  function updateReplayBar() {
    const bar = $('replay-bar');
    if (!bar) return;
    if (!rp) { bar.classList.remove('on'); updateModePill(); return; }
    bar.classList.add('on');
    bar.innerHTML = '';

    const tag = document.createElement('span');
    tag.className = 'rp-tag';
    tag.textContent = rp.timer ? `HISTORICAL · ${rp.speedLabel}` : 'HISTORICAL REPLAY';

    const cur = replayBar();
    const tm = document.createElement('span');
    tm.className = 'rp-time';
    tm.textContent = cur ? new Date((cur.time - E.TZ_OFFSET_SEC) * 1000).toISOString().slice(0, 16).replace('T', ' ') + ' UTC' : '';

    const mk = (txt, fn, cls) => {
      const b = document.createElement('button');
      b.type = 'button'; b.textContent = txt; if (cls) b.className = cls; b.onclick = fn; return b;
    };

    bar.append(
      tag,
      tm,
      mk('✂ Cut Again', enterCutAgain, 'gold-btn'),
      mk('-50', () => jumpBars(-50)),
      mk('-20', () => jumpBars(-20)),
      mk('◀', () => jumpBars(-1)),
      mk(rp.timer ? '⏸ Pause' : '▶ Play', togglePlayReplay, rp.timer ? 'on' : ''),
      mk('▶', nextBar),
      ...REPLAY_SPEEDS.map((sp) => mk(sp.label, () => setSpeed(sp), rp.speedLabel === sp.label ? 'on' : '')),
      mk('Tracker', () => { btTab = 'perf'; openPanel('backtest'); }),
      mk('Exit', () => { endReplay(); $('panel').style.display = 'none'; }, 'danger')
    );
    updateModePill();
  }

  function enterReplayPick() {
    if (S.source === 'tv') {
      S.source = 'lw'; $('chart-source').value = 'lw'; save();
      build();
      setTimeout(() => {
        picking = true; cutAgainMode = false; tool = 'cursor';
        renderDock(); renderFavBar(); drawAllOverlays();
        say('Select a starting candle on the chart to begin Historical Bar Replay (Esc to cancel)');
      }, 350);
      return;
    }
    const p = active();
    if (!p || !p.bars.length) {
      say('Load candles first (e.g. BTCUSDT, OANDA token, or CSV) to start Bar Replay.');
      return;
    }
    picking = true; cutAgainMode = false; tool = 'cursor';
    renderDock(); renderFavBar(); drawAllOverlays();
    updatePaneHUD(p, visibleBars(p));
    say('Tap any candle on the chart to slice history and begin Replay (Esc to cancel)');
    $('panel').style.display = 'none';
  }

  function startReplay(p, cutTime) {
    picking = false; cutAgainMode = false;
    const step = E.TF[p.cfg.tf].sec;
    rp = { pane: p, now: cutTime + step, firstCut: cutTime, ms: 1000, speedLabel: '1x', timer: null };
    syncPaneChartData(p, false);
    try { p.lw.timeScale().scrollToRealTime(); } catch (e) {}
    updateReplayBar();
    say('Historical Bar Replay active — use ✂ Cut Again to jump earlier, or 1x–10x playback.');
  }

  function enterCutAgain() {
    if (!rp) return;
    if (rp.timer) { clearInterval(rp.timer); rp.timer = null; }
    picking = true; cutAgainMode = true; tool = 'cursor';
    syncPaneChartData(rp.pane, false);
    renderDock(); renderFavBar(); updateReplayBar();
    say('Tap ANY earlier candle to re-cut further back (Esc to cancel)');
    $('panel').style.display = 'none';
  }

  function applyNewCut(p, newCutTime) {
    picking = false; cutAgainMode = false;
    const step = E.TF[p.cfg.tf].sec;
    rp.now = newCutTime + step;
    const before = acct.pos.length;
    acct.pos = acct.pos.filter((pos) => (pos.barT || 0) <= newCutTime);
    const removed = before - acct.pos.length;
    syncPaneChartData(p, false);
    updateReplayBar();
    say(`Re-cut complete${removed ? ` (${removed} future trade(s) reverted)` : ''}`);
  }

  function jumpBars(delta) {
    if (!rp) return;
    const step = E.TF[rp.pane.cfg.tf].sec;
    const bars = rp.pane.bars;
    const visCount = bars.filter((x) => x.time + step <= rp.now).length;
    const targetIdx = Math.max(5, Math.min(bars.length - 1, visCount - 1 + delta));
    rp.now = bars[targetIdx].time + step;
    if (delta < 0) acct.pos = acct.pos.filter((pos) => (pos.barT || 0) <= bars[targetIdx].time);
    afterReplayStep();
  }

  function togglePlayReplay() {
    if (!rp) return;
    if (rp.timer) { clearInterval(rp.timer); rp.timer = null; }
    else rp.timer = setInterval(nextBar, rp.ms);
    updateReplayBar();
    refreshReplayPanel();
  }

  function setSpeed(sp) {
    if (!rp) return;
    rp.ms = sp.ms;
    rp.speedLabel = sp.label;
    if (rp.timer) { clearInterval(rp.timer); rp.timer = setInterval(nextBar, rp.ms); }
    say(`Replay speed: ${sp.label} (${sp.ms}ms/bar)`);
    updateReplayBar();
  }

  function endReplay(skipReload = false) {
    if (!rp) { picking = false; cutAgainMode = false; return; }
    clearInterval(rp.timer);
    if (acct.pos.length) {
      const k = replayBar();
      if (k) acct.pos.slice().forEach((t) => closeTrade(t, k.close, 'REPLAY_EXIT'));
    }
    const p = rp.pane;
    rp = null; picking = false; cutAgainMode = false;
    save(); updateReplayBar(); say('');
    if (!skipReload && p && p.series) syncPaneChartData(p, false);
  }

  function nextBar() {
    if (!rp) return;
    const step = E.TF[rp.pane.cfg.tf].sec;
    const k = rp.pane.bars.find((x) => x.time + step > rp.now);
    if (!k) {
      clearInterval(rp.timer); rp.timer = null;
      say('End of loaded historical candles.');
      updateReplayBar(); refreshReplayPanel();
      return;
    }
    rp.now = k.time + step;
    for (const t of acct.pos.slice()) {
      const hitSL = t.sl && (t.side > 0 ? k.low <= t.sl : k.high >= t.sl);
      const hitTP = t.tp && (t.side > 0 ? k.high >= t.tp : k.low <= t.tp);
      if (hitSL) closeTrade(t, t.side > 0 ? Math.min(k.open, t.sl) : Math.max(k.open, t.sl), 'SL');
      else if (hitTP) closeTrade(t, t.side > 0 ? Math.max(k.open, t.tp) : Math.min(k.open, t.tp), 'TP');
    }
    afterReplayStep();
  }

  function placeOrder(side, units, sl, tp) {
    const k = replayBar();
    if (!k) return say('Start Replay first to place paper backtest trades.');
    const e = k.close;
    if (!(units > 0)) return say('Enter units above zero');
    if (sl && (e - sl) * side <= 0) return say('Stop loss is on the wrong side of price');
    if (tp && (tp - e) * side <= 0) return say('Take profit is on the wrong side of price');
    const rrr = BT.calcRRR(side, e, sl, tp);
    acct.units = units;
    acct.pos.push({
      id: 'T' + Date.now() + Math.floor(Math.random() * 999),
      sym: rp.pane.cfg.sym, side, units, entry: e,
      sl: sl || 0, tp: tp || 0, rrr, barT: k.time, openedAt: Date.now(),
    });
    say(`${side > 0 ? 'LONG' : 'SHORT'} @ ${e.toFixed(symDec(rp.pane.cfg.sym))}${rrr ? ' | R:R 1:' + rrr.toFixed(2) : ''}`);
    afterReplayStep();
  }

  function closeTrade(t, exitPx, reason = 'MANUAL') {
    const pl = pnl(t, exitPx);
    acct.bal += pl;
    const closed = {
      id: t.id || ('T' + Date.now() + Math.floor(Math.random() * 999)),
      sym: t.sym, side: t.side, units: t.units, entry: t.entry, exit: exitPx,
      sl: t.sl || 0, tp: t.tp || 0, rrr: BT.calcRRR(t.side, t.entry, t.sl, t.tp),
      pl, reason, startCap: acct.start, endCap: acct.bal,
      openedAt: t.openedAt || Date.now(), closedAt: Date.now(),
    };
    acct.hist.push(closed);
    const idx = acct.pos.indexOf(t);
    if (idx >= 0) acct.pos.splice(idx, 1);
    if (window.FXWSupabase && window.FXWSupabase.isAuthenticated()) {
      window.FXWSupabase.upsertPaperTrade(closed).catch(() => {});
    }
  }

  function afterReplayStep() {
    save();
    if (rp && rp.pane) syncPaneChartData(rp.pane, false);
    updateReplayBar();
    refreshReplayPanel();
  }

  function refreshReplayPanel() {
    const P = $('panel');
    if (P && P.style.display === 'block' && P.dataset.n === 'backtest') {
      const savedInputs = [...P.querySelectorAll('.order-ticket input')].map((i) => i.value);
      openPanel('backtest');
      P.querySelectorAll('.order-ticket input').forEach((i, j) => {
        if (savedInputs[j] !== undefined) i.value = savedInputs[j];
      });
    }
  }

  /* ---------- Saved Chart Layouts Snapshot / Restore ---------- */
  function captureLayoutSnapshot() {
    const p0 = active();
    const visibleRange = (p0 && p0.lw) ? (p0.lw.timeScale().getVisibleLogicalRange() || null) : null;
    return {
      source: 'pro',
      chartMode: S.source,
      layoutCount: S.layout,
      activePane: S.active,
      panes: S.panes.slice(0, S.layout).map((p, idx) => ({
        sym: p.sym,
        tf: p.tf,
        ind: Object.assign({}, p.ind || {}),
        visibleRange: idx === S.active ? visibleRange : (panes[idx]?.lw?.timeScale()?.getVisibleLogicalRange() || null),
      })),
      drawings: JSON.parse(JSON.stringify(S.draw || {})),
      candleSettings: Object.assign({}, S.candleSettings),
      toolbarPrefs: {
        favTool: S.favTool.slice(),
        favTF: S.favTF.slice(),
        magnet: S.magnet,
        stayDraw: S.stayDraw,
        hideDraw: S.hideDraw,
        lockDraw: S.lockDraw,
        drawColor: S.drawColor,
        drawWidth: S.drawWidth,
        drawStyle: S.drawStyle,
      },
    };
  }

  function applyLayoutRecord(rec) {
    if (!rec) return;
    endReplay(true);
    if (rec.chartMode) {
      S.source = rec.chartMode === 'tv' ? 'tv' : 'lw';
      $('chart-source').value = S.source;
    }
    if (rec.layoutCount) S.layout = Math.max(1, Math.min(12, Number(rec.layoutCount) || 1));
    if (Array.isArray(rec.panes) && rec.panes.length) {
      S.panes = rec.panes.map((p) => ({
        sym: ALL_SYMS.includes(p.sym) ? p.sym : 'BITCOIN',
        tf: E.TF[p.tf] ? p.tf : 'M15',
        ind: Object.assign({}, p.ind || {}),
      }));
      const actIdx = Number(rec.activePane) || 0;
      S.active = Math.min(actIdx, S.panes.length - 1);
      pendingVisibleRange = rec.panes[S.active]?.visibleRange || null;
    }
    if (rec.drawings) S.draw = JSON.parse(JSON.stringify(rec.drawings));
    if (rec.candleSettings) S.candleSettings = Object.assign({}, E.DEFAULT_CANDLE_SETTINGS, rec.candleSettings);
    if (rec.toolbarPrefs) {
      const tp = rec.toolbarPrefs;
      if (Array.isArray(tp.favTool) && tp.favTool.length) S.favTool = tp.favTool.filter((id) => T.ALL_TOOLS[id]);
      if (Array.isArray(tp.favTF) && tp.favTF.length) S.favTF = tp.favTF.filter((id) => E.TF[id]);
      if (tp.magnet !== undefined) S.magnet = Boolean(tp.magnet);
      if (tp.stayDraw !== undefined) S.stayDraw = Boolean(tp.stayDraw);
      if (tp.hideDraw !== undefined) S.hideDraw = Boolean(tp.hideDraw);
      if (tp.lockDraw !== undefined) S.lockDraw = Boolean(tp.lockDraw);
      if (tp.drawColor) S.drawColor = tp.drawColor;
      if (tp.drawWidth) S.drawWidth = Number(tp.drawWidth) || 1.7;
      if (tp.drawStyle) S.drawStyle = tp.drawStyle;
    }
    selectedDraw = null;
    renderStyleBar();
    save();
    renderDock();
    renderFavBar();
    build();
    say(`Loaded layout: ${rec.name}`);
  }

  function openSavedLayoutsManager() {
    L.openManager({
      source: 'pro',
      title: 'Saved Chart Layouts (IndexedDB)',
      getSnapshot: captureLayoutSnapshot,
      onLoad: applyLayoutRecord,
      onNotice: say,
    });
  }

  /* ---------- Overlay Drawer Panels ---------- */
  function openPanel(name) {
    const P = $('panel');
    P.style.display = 'block';
    P.dataset.n = name;
    P.innerHTML = '';

    const head = document.createElement('div'); head.className = 'panel-head';
    const titleMap = {
      toolp: 'Drawing Tools — Star (★) to Pin to Floating Favourites Bar',
      tfp: 'Favorite Timeframes',
      ind: 'Indicators, Candle Settings & CSV Import',
      layouts: 'Multi-Chart Grid (1–12 Panes)',
      sessions: 'Saved Candle Sessions (Device + Supabase)',
      backtest: 'Backtest Tracker & Paper Trading',
    };
    head.innerHTML = `<span class="panel-title">${titleMap[name] || name}</span>`;
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button'; closeBtn.textContent = '✕ Close';
    closeBtn.onclick = () => (P.style.display = 'none');
    head.appendChild(closeBtn);
    P.appendChild(head);

    const row = (...els) => { const d = document.createElement('div'); d.className = 'row'; d.append(...els); P.appendChild(d); return d; };
    const btn = (t, f, cls) => { const b = document.createElement('button'); b.type = 'button'; b.textContent = t; b.onclick = f; if (cls) b.className = cls; return b; };
    const num = (v, ph) => { const i = document.createElement('input'); i.type = 'number'; i.step = 'any'; i.value = v; i.placeholder = ph || ''; return i; };
    const txt = (t, cls) => { const s = document.createElement('span'); s.textContent = t; if (cls) s.className = cls; return s; };

    /* ALL TOOLS */
    if (name === 'toolp') {
      row(txt('Click any tool to draw. Star (★) any tool to display its icon in the floating toolbar at the top of the chart (accessible in fullscreen).'));
      T.TOOL_CATEGORIES.forEach((cat) => {
        const ct = document.createElement('div');
        ct.className = 'tool-cat-title';
        ct.textContent = `${cat.name} (${cat.tools.length})`;
        P.appendChild(ct);

        const grid = document.createElement('div'); grid.className = 'tool-grid';
        cat.tools.forEach((t) => {
          const isFav = S.favTool.includes(t.id);
          const item = document.createElement('div');
          item.className = 'tool-item' + (tool === t.id ? ' active' : '');
          const pick = document.createElement('button');
          pick.type = 'button'; pick.className = 'pick-btn'; pick.title = t.name;
          pick.innerHTML = `${T.svgIcon(t.id)}<span>${t.name}</span>`;
          pick.onclick = () => { tool = t.id; renderDock(); renderFavBar(); drawAllOverlays(); P.style.display = 'none'; say('Tool: ' + t.name); };
          const star = document.createElement('button');
          star.type = 'button'; star.className = 'star-btn' + (isFav ? ' on' : '');
          star.title = isFav ? 'Remove from Floating Favourites' : 'Add to Floating Favourites';
          star.textContent = isFav ? '★' : '☆';
          star.onclick = () => {
            if (isFav) S.favTool = S.favTool.filter((x) => x !== t.id);
            else S.favTool.push(t.id);
            save(); renderFavBar(); openPanel('toolp');
          };
          item.append(pick, star);
          grid.appendChild(item);
        });
        P.appendChild(grid);
      });
    }

    /* TIMEFRAMES */
    if (name === 'tfp') {
      row(...Object.keys(E.TF).map((k) => {
        const on = S.favTF.includes(k);
        return btn((on ? '★ ' : '☆ ') + E.TF[k].label, () => {
          S.favTF = Object.keys(E.TF).filter((x) => (x === k ? !on : S.favTF.includes(x)));
          save(); tfbar(); openPanel('tfp');
        }, on ? 'on' : '');
      }));
    }

    /* INDICATORS, CANDLE DISPLAY SETTINGS & CSV */
    if (name === 'ind') {
      const p = active();
      const I = p.cfg.ind;
      const apply = () => { save(); syncPaneChartData(p, true); openPanel('ind'); };
      const e = num(I.ema || 50), m = num(I.sma || 200);
      row(txt('EMA Period:'), e, btn(I.ema ? 'Remove EMA' : 'Add EMA', () => { I.ema = I.ema ? 0 : Math.max(1, Math.round(+e.value) || 50); apply(); }, I.ema ? 'on' : ''));
      row(txt('SMA Period:'), m, btn(I.sma ? 'Remove SMA' : 'Add SMA', () => { I.sma = I.sma ? 0 : Math.max(1, Math.round(+m.value) || 200); apply(); }, I.sma ? 'on' : ''));
      row(btn('DATE Engulfing Signals', () => { I.engulf = !I.engulf; apply(); }, I.engulf ? 'on' : ''));

      const cs = S.candleSettings;
      const upCol = document.createElement('input'); upCol.type = 'color'; upCol.value = cs.upColor;
      const dnCol = document.createElement('input'); dnCol.type = 'color'; dnCol.value = cs.downColor;
      row(
        txt('Bull Candle:'), upCol,
        txt('Bear Candle:'), dnCol,
        btn(cs.showGrid ? 'Grid: ON' : 'Grid: OFF', () => { cs.showGrid = !cs.showGrid; save(); panes.forEach(loadPane); openPanel('ind'); }, cs.showGrid ? 'on' : ''),
        btn('Apply Candle Colors', () => {
          cs.upColor = cs.wickUpColor = upCol.value;
          cs.downColor = cs.wickDownColor = dnCol.value;
          save(); panes.forEach(loadPane);
        })
      );

      row(btn('Clear Drawings on ' + p.cfg.sym, () => {
        if (!confirm(`Clear all drawings on ${p.cfg.sym}?`)) return;
        pushUndo(p.cfg.sym); delete S.draw[p.cfg.sym];
        selectedDraw = null; renderStyleBar();
        save(); syncDrawCloud(p.cfg.sym); drawAllOverlays();
      }, 'danger'));

      const f = document.createElement('input'); f.type = 'file'; f.accept = '.csv';
      f.onchange = async () => {
        if (!f.files || !f.files[0]) return;
        csvBars = E.parseCSV(await f.files[0].text());
        endReplay(true); delete p.cfg.session; p.cfg.sym = 'CSV'; $('sym').value = 'CSV';
        S.source = 'lw'; $('chart-source').value = 'lw';
        save(); loadPane(p);
        say(csvBars.length + ' CSV candles loaded');
      };
      row(txt('Import CSV (time,o,h,l,c):'), f);
    }

    /* MULTI-CHART GRID */
    if (name === 'layouts') {
      row(...[1, 2, 3, 4, 6, 8, 9, 12].map((n) => btn(n + (n > 1 ? ' charts' : ' chart'), () => { S.layout = n; save(); build(); }, S.layout === n ? 'on' : '')));
      row(btn('Open Saved Layouts Manager (IndexedDB)', () => { P.style.display = 'none'; openSavedLayoutsManager(); }, 'on'));
    }

    /* SAVED CANDLE SESSIONS */
    if (name === 'sessions') {
      const i = document.createElement('input'); i.placeholder = 'Session name (e.g. BTC-Study)';
      const put = (n, d) => E.idbOp('put', 'session|' + n, d);
      const use = (n) => {
        endReplay(true);
        E.idbOp('get', 'session|' + n).then((d) => {
          if (!d) return;
          const p = active(); p.cfg.sym = d.sym; p.cfg.tf = d.tf; p.cfg.session = n;
          S.source = 'lw'; $('chart-source').value = 'lw';
          $('sym').value = d.sym; save(); tfbar(); loadPane(p); P.style.display = 'none';
        });
      };
      row(i, btn('Save Chart Candles', async () => {
        const n = i.value.trim().replace(/[^A-Za-z0-9_-]+/g, '-'), p = active();
        if (!n || !p.bars.length) return say('Enter a name and load candles first');
        say((await put(n, { sym: p.cfg.sym, tf: p.cfg.tf, bars: p.bars })) ? 'Saved on device: ' + n : 'Save failed');
        openPanel('sessions');
      }, 'on'));
      const local = row(txt('Device:'));
      E.idbOp('keys').then((k) => (k || []).filter((x) => String(x).startsWith('session|')).forEach((x) => {
        const n = x.slice(8);
        local.append(
          btn(n, () => use(n)),
          btn('✕', async () => { if (confirm(`Delete session "${n}"?`)) { await E.idbOp('del', x); openPanel('sessions'); } }, 'danger')
        );
      }));
    }

    /* BACKTEST TRACKER & REPLAY PAPER TRADING */
    if (name === 'backtest') {
      const k = rp ? replayBar() : null;
      const curPx = k ? k.close : 0;
      const uPnL = rp ? acct.pos.reduce((a, t) => a + pnl(t, curPx), 0) : 0;
      const M = BT.computeMetrics(acct, uPnL);

      const tabs = document.createElement('div'); tabs.className = 'bt-tabs';
      tabs.append(
        btn('Performance Tracker (17 KPIs)', () => { btTab = 'perf'; openPanel('backtest'); }, btTab === 'perf' ? 'on' : ''),
        btn('Trade Ticket & Open Positions', () => { btTab = 'trade'; openPanel('backtest'); }, btTab === 'trade' ? 'on' : ''),
        btn(`Trade Journal (${acct.hist.length})`, () => { btTab = 'journal'; openPanel('backtest'); }, btTab === 'journal' ? 'on' : '')
      );
      P.appendChild(tabs);

      if (!rp) {
        row(btn('✂ Choose Replay Start Candle', enterReplayPick, 'gold-btn'));
      }

      if (btTab === 'trade') {
        if (rp) {
          const dec = symDec(rp.pane.cfg.sym);
          const uIn = num(acct.units || defUnits(), 'Units');
          const slIn = num('', 'Stop Loss');
          const tpIn = num('', 'Take Profit');
          const rrrOut = txt('R:R —', 'rrr-badge');
          const upd = () => {
            const pNow = replayBar()?.close || 0;
            const slv = +slIn.value, tpv = +tpIn.value;
            const guess = slv ? (pNow > slv ? 1 : -1) : tpv ? (tpv > pNow ? 1 : -1) : 1;
            rrrOut.textContent = 'R:R ' + BT.formatRRR(BT.calcRRR(guess, pNow, slv, tpv));
          };
          slIn.oninput = tpIn.oninput = upd;
          const ticket = row(txt('Units'), uIn, txt('SL'), slIn, txt('TP'), tpIn, rrrOut);
          ticket.classList.add('order-ticket');
          row(
            btn('▲ BUY / LONG', () => placeOrder(1, +uIn.value, +slIn.value, +tpIn.value), 'buy-btn'),
            btn('▼ SELL / SHORT', () => placeOrder(-1, +uIn.value, +slIn.value, +tpIn.value), 'sell-btn'),
            btn('Close All', () => { const c = replayBar(); if (c) acct.pos.slice().forEach((t) => closeTrade(t, c.close, 'CLOSE_ALL')); afterReplayStep(); }, 'danger'),
            txt(`Historical Price: ${curPx.toFixed(dec)} | Equity: $${M.equity.toFixed(2)}`)
          );
        } else {
          row(txt('Start Historical Bar Replay to place paper backtest trades and track live equity.'));
        }

        if (acct.pos.length) {
          const wrap = document.createElement('div'); wrap.className = 'bt-table-wrap';
          const tbl = document.createElement('table'); tbl.className = 'bt-table';
          tbl.innerHTML = '<thead><tr><th>Pair</th><th>Side</th><th>Entry</th><th>SL</th><th>TP</th><th>RRR</th><th>PnL</th><th>Actions</th></tr></thead><tbody></tbody>';
          const tb = tbl.querySelector('tbody');
          acct.pos.forEach((t) => {
            const dec = symDec(t.sym);
            const live = rp ? pnl(t, curPx) : 0;
            const tr = document.createElement('tr');
            tr.innerHTML = `
              <td>${t.sym}</td>
              <td class="${t.side > 0 ? 'side-long' : 'side-short'}">${t.side > 0 ? 'LONG' : 'SHORT'}</td>
              <td>${t.entry.toFixed(dec)}</td>
              <td><input type="number" step="any" class="ed-sl" value="${t.sl || ''}"></td>
              <td><input type="number" step="any" class="ed-tp" value="${t.tp || ''}"></td>
              <td><span class="rrr-badge">${BT.formatRRR(BT.calcRRR(t.side, t.entry, t.sl, t.tp))}</span></td>
              <td class="${live >= 0 ? 'side-long' : 'side-short'}">${live >= 0 ? '+' : ''}$${live.toFixed(2)}</td>
              <td></td>`;
            const act = tr.lastElementChild;
            const slEl = tr.querySelector('.ed-sl'), tpEl = tr.querySelector('.ed-tp');
            act.append(
              btn('Update', () => { t.sl = +slEl.value || 0; t.tp = +tpEl.value || 0; t.rrr = BT.calcRRR(t.side, t.entry, t.sl, t.tp); afterReplayStep(); }, 'on'), ' ',
              btn('BE', () => { t.sl = t.entry; afterReplayStep(); }), ' ',
              btn('Close', () => { closeTrade(t, curPx || t.entry, 'MANUAL'); afterReplayStep(); }, 'danger')
            );
            tb.appendChild(tr);
          });
          wrap.appendChild(tbl);
          P.appendChild(wrap);
        }

        const capIn = num(acct.start);
        row(
          txt('Starting Capital $:'), capIn,
          btn('Reset Account', () => {
            if (!confirm('Reset paper backtest account and clear trade history?')) return;
            const v = Math.max(100, +capIn.value || 10000);
            acct = { start: v, bal: v, pos: [], hist: [] };
            save(); drawAllOverlays(); openPanel('backtest');
          }, 'danger'),
          btn('Export CSV', () => BT.exportCSV(acct.hist))
        );
      }

      if (btTab === 'perf') {
        const eqWrap = document.createElement('div'); eqWrap.className = 'eq-canvas-wrap';
        eqWrap.innerHTML = '<canvas id="eq-cv"></canvas>';
        P.appendChild(eqWrap);

        const kpis = [
          ['Starting Capital', `$${M.startCap.toFixed(2)}`, 'ice'],
          ['Ending Capital', `$${M.equity.toFixed(2)}`, M.equity >= M.startCap ? 'pos' : 'neg'],
          ['Growth %', `${M.growthPct >= 0 ? '+' : ''}${M.growthPct.toFixed(2)}%`, M.growthPct >= 0 ? 'pos' : 'neg'],
          ['Total PnL', `${M.netPnL >= 0 ? '+' : ''}$${M.netPnL.toFixed(2)}`, M.netPnL >= 0 ? 'pos' : 'neg'],
          ['Winrate %', `${M.winRate.toFixed(1)}%`, M.winRate >= 50 ? 'pos' : 'gold'],
          ['Winning Trades', String(M.winCount), 'pos'],
          ['Losing Trades', String(M.lossCount), 'neg'],
          ['Best Asset', M.bestAsset === '—' ? '—' : `${M.bestAsset} ($${M.bestAssetPnL.toFixed(2)})`, 'gold'],
          ['Net Profit', `$${M.netProfit.toFixed(2)}`, 'pos'],
          ['Gross Profit', `$${M.grossProfit.toFixed(2)}`, 'pos'],
          ['Net Loss', `$${M.netLoss.toFixed(2)}`, 'neg'],
          ['Gross Loss', `-$${M.grossLossAbs.toFixed(2)}`, 'neg'],
          ['Max Equity DD', `$${M.maxDD.toFixed(2)} (${M.maxDDPct.toFixed(2)}%)`, 'neg'],
          ['Min Equity DD', `$${M.minDD.toFixed(2)} (${M.minDDPct.toFixed(2)}%)`, 'gold'],
          ['Profit Factor', M.profitFactor === Infinity ? '∞' : M.profitFactor.toFixed(2), M.profitFactor >= 1.5 ? 'pos' : 'gold'],
          ['Expected Return', `${M.expectancy >= 0 ? '+' : ''}$${M.expectancy.toFixed(2)}/tr`, M.expectancy >= 0 ? 'pos' : 'neg'],
          ['ROI %', `${M.roiPct >= 0 ? '+' : ''}${M.roiPct.toFixed(2)}%`, M.roiPct >= 0 ? 'pos' : 'neg'],
          ['Yield / Time', `${M.yieldPctPerDay >= 0 ? '+' : ''}${M.yieldPctPerDay.toFixed(2)}%/day`, 'ice'],
        ];
        const grid = document.createElement('div'); grid.className = 'kpi-grid';
        kpis.forEach(([lbl, val, cls]) => {
          const box = document.createElement('div'); box.className = 'kpi-box';
          box.innerHTML = `<div class="k-lbl">${lbl}</div><div class="k-val ${cls}">${val}</div>`;
          grid.appendChild(box);
        });
        P.appendChild(grid);
        row(btn('Export Full CSV', () => BT.exportCSV(acct.hist), 'on'));
        requestAnimationFrame(() => BT.drawEquityCurve($('eq-cv'), M.curve, M.startCap));
      }

      if (btTab === 'journal') {
        if (!acct.hist.length) {
          row(txt('No closed paper trades yet. Run a Historical Bar Replay session to populate your journal.'));
        } else {
          const wrap = document.createElement('div'); wrap.className = 'bt-table-wrap';
          const tbl = document.createElement('table'); tbl.className = 'bt-table';
          tbl.innerHTML = '<thead><tr><th>#</th><th>Asset</th><th>Side</th><th>Entry</th><th>Exit</th><th>SL / TP</th><th>RRR</th><th>Reason</th><th>PnL</th></tr></thead><tbody></tbody>';
          const tb = tbl.querySelector('tbody');
          acct.hist.slice().reverse().forEach((h, idx) => {
            const dec = symDec(h.sym);
            const tr = document.createElement('tr');
            tr.innerHTML = `
              <td>${acct.hist.length - idx}</td><td>${h.sym}</td>
              <td class="${h.side > 0 ? 'side-long' : 'side-short'}">${h.side > 0 ? 'LONG' : 'SHORT'}</td>
              <td>${Number(h.entry).toFixed(dec)}</td><td>${Number(h.exit).toFixed(dec)}</td>
              <td>${h.sl ? Number(h.sl).toFixed(dec) : '—'} / ${h.tp ? Number(h.tp).toFixed(dec) : '—'}</td>
              <td>${BT.formatRRR(h.rrr)}</td><td>${h.reason || 'MANUAL'}</td>
              <td class="${h.pl >= 0 ? 'side-long' : 'side-short'}">${h.pl >= 0 ? '+' : ''}$${Number(h.pl).toFixed(2)}</td>`;
            tb.appendChild(tr);
          });
          wrap.appendChild(tbl);
          P.appendChild(wrap);
        }
      }
    }
  }

  /* ---------- Keyboard Shortcuts ---------- */
  document.addEventListener('keydown', (e) => {
    if (document.activeElement?.tagName === 'TEXTAREA' || document.activeElement?.tagName === 'INPUT') return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
      e.preventDefault(); e.shiftKey ? doRedo() : doUndo();
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
      e.preventDefault(); doRedo();
    } else if (e.key === 'Escape' && picking) {
      picking = false; cutAgainMode = false; say('Cut cancelled'); drawAllOverlays();
    }
  });

  /* ---------- Wire Top Toolbar ---------- */
  ALL_SYMS.forEach((k) => $('sym').add(new Option(k, k)));
  $('chart-source').value = S.source;
  $('chart-source').onchange = () => {
    endReplay(true);
    S.source = $('chart-source').value;
    save(); renderFavBar(); build();
  };
  $('sym').onchange = () => {
    endReplay(true);
    delete active().cfg.session;
    active().cfg.sym = $('sym').value;
    save(); loadPane(active());
  };
  $('open-layouts').onclick = openSavedLayoutsManager;
  $('btn-replay-open').onclick = () => {
    if (rp) { btTab = 'trade'; openPanel('backtest'); }
    else enterReplayPick();
  };
  document.querySelectorAll('[data-panel]').forEach((b) => {
    b.onclick = () => {
      const P = $('panel');
      if (P.style.display === 'block' && P.dataset.n === b.dataset.panel) P.style.display = 'none';
      else openPanel(b.dataset.panel);
    };
  });
  $('fit').onclick = () => {
    panes.forEach((p) => { if (p.lw) p.lw.timeScale().fitContent(); drawOverlay(p); });
  };
  $('full').onclick = () => {
    const a = $('app');
    if (document.fullscreenElement) return document.exitFullscreen();
    if (a.classList.contains('fake')) { a.classList.remove('fake'); return shape(); }
    if (a.requestFullscreen) a.requestFullscreen().catch(() => { a.classList.add('fake'); shape(); });
    else { a.classList.add('fake'); shape(); }
  };

  window.addEventListener('resize', shape);
  document.addEventListener('fullscreenchange', () => setTimeout(shape, 120));

  /* ---------- Init & Deep Link Routing ---------- */
  renderDock();
  renderFavBar();
  build();

  const params = new URLSearchParams(location.search);
  const loadId = params.get('loadLayout');
  if (loadId) {
    L.get(loadId).then((rec) => { if (rec) applyLayoutRecord(rec); });
  }

  function applyHashAction() {
    const h = location.hash.replace('#', '');
    if (h === 'replay') {
      setTimeout(() => enterReplayPick(), 400);
    } else if (h === 'backtest') {
      btTab = 'perf'; openPanel('backtest');
    } else if (h === 'layouts') {
      openSavedLayoutsManager();
    } else if (h === 'drawing-tools' || h === 'tools') {
      openPanel('toolp');
    }
  }
  window.addEventListener('hashchange', applyHashAction);
  if (location.hash) applyHashAction();
})();
