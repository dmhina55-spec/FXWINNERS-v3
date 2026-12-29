# FXWINNERS — Consistency to Profitability (v3.0)

FXWINNERS is a browser-based trading study platform built with pure HTML, CSS, and JavaScript — no build step required.

## What's New in v3.0

- **Neon Blue on True Black Theme (`css/theme.css`)** — Centralized CSS variables (`#000000` background, `#00BFFF` primary neon blue, `#4DD9FF` bright cyan, `#CFEFFF` body text) with semantic green/red candles, amber warnings, thin electric-blue borders, active neon-blue buttons with black text, controlled `120ms` interaction glows, electric dividers, and subtle scroll-triggered lightning effects that respect `prefers-reduced-motion`.
- **Premium 3D Rotating Orbital FXWINNERS Logo** — Bold italic CSS 3D layered typography with dimensional neon-blue lighting and smooth orbital rotation (replacing the blurry bitmap in the landing hero while retaining `assets/discipline-academy.jpeg` in the Academy).
- **Eliminated Idle Glitch** — Removed continuous hero Ken Burns/pulse/shimmer animations, idle `ctaShimmer`, and `IntersectionObserver` bounding-box oscillation feedback loops. Academy ambient dust motes pause automatically when off-tab or hidden.
- **Unified Chart Engine (`js/chart-engine.js`)** — Removed Twelve Data completely (and its hardcoded key) and replaced Pro Chart's raw canvas candlestick renderer with the same proven **TradingView Lightweight Charts v4.2.0** engine used by Live Chart. Supports OANDA API (user token/proxy), Binance BTCUSDT live feed, TradingView Widget (OANDA prices), and CSV import.
- **Unified Drawing Toolbar & Floating Favourites Bar (`js/tv-tools.js`)** — Synchronized `{ time, price }` drawing overlay across pan, zoom, resize, live updates, and replay. Favourites float at the top inside the chart container so they remain accessible in fullscreen mode. Supports colors, line widths, solid/dashed styles, configurable Fib levels, handle dragging, Magnet OHLC snap, Lock/Hide, and Undo/Redo.
- **Historical Bar Replay (1x–10x)** — Slim bottom control panel with selectable start candle, `Cut Again`, `-50`/`-20`/Prev/Next stepping, Play/Pause, all six speeds (`1x`, `2x`, `3x`, `5x`, `7x`, `10x`), and a clear `HISTORICAL REPLAY` badge.
- **Saved Chart Layouts (IndexedDB — `js/layouts-store.js`)** — Save, load, update, rename, duplicate, delete, search, export, and import named layouts offline in both Live Chart and Pro Chart (preserving symbols, timeframes, zoom, candle settings, drawings, Fib levels, zones, annotations, styles, and favourite tools), with overwrite/delete safeguards and an optional future Supabase sync adapter hook.
- **Pine Script v6 Removed** — Deleted `js/pine-worker.js` and removed all Pine Script editor/execution UI and Supabase helpers (`savePineScript`, `listPineScripts`) without touching unrelated Supabase tables or auth functionality.
- **Scrollable Feature Tour Homepage & Book Showcase** — Clickable full-width feature cards with direct hash links (`#drawing-tools`, `#replay`, `#backtest`, `#academy`, `#layouts`), Back-button scroll restoration, sticky `Home` button on every screen, and upcoming book section for **THE PROCESS** by **David John Mhina** (`assets/the-process-cover.png`).

## Deployment

Static hosting — deploy directly to GitHub Pages, Vercel, or Netlify with zero build step. See [DEPLOY.md](DEPLOY.md).
