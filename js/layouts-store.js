/* ==========================================================================
   FXWINNERS v3 — Persistent Saved Chart Layouts Store (IndexedDB)
   - Primary storage: browser IndexedDB (works offline, survives refresh/reopen)
   - Zero Supabase auth requirement, zero Pine Script dependency, zero paid APIs
   - Stores real structured chart settings, drawings ({t,p}), Fib configs,
     support/resistance zones, annotations, styles & favourite toolbar prefs
   - Modular remote sync adapter hook for optional future Supabase sync
   ========================================================================== */

(function (global) {
  const DB_NAME = 'fxw_layouts_db';
  const DB_VER = 1;
  const STORE = 'layouts';
  const PREF_KEY = 'fxw_layouts_prefs_v3';

  let dbPromise = null;
  let remoteAdapter = null; // Optional future Supabase sync adapter

  function openDB() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve) => {
      try {
        const req = indexedDB.open(DB_NAME, DB_VER);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(STORE)) {
            const st = db.createObjectStore(STORE, { keyPath: 'id' });
            st.createIndex('name', 'name', { unique: false });
            st.createIndex('updatedAt', 'updatedAt', { unique: false });
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
      } catch (e) {
        resolve(null);
      }
    });
    return dbPromise;
  }

  function makeId() {
    return 'ly_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
  }

  function deepClone(v) {
    try { return JSON.parse(JSON.stringify(v)); } catch (e) { return v; }
  }

  // Fallback localStorage map ONLY if IndexedDB is unavailable in restricted mode
  function lsRead() {
    try { return JSON.parse(localStorage.getItem('fxw_layouts_fallback') || '{}'); } catch (e) { return {}; }
  }
  function lsWrite(map) {
    try { localStorage.setItem('fxw_layouts_fallback', JSON.stringify(map)); return true; } catch (e) { return false; }
  }

  async function list() {
    const db = await openDB();
    if (!db) {
      return Object.values(lsRead()).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    }
    return new Promise((resolve) => {
      const tx = db.transaction(STORE, 'readonly');
      const req = tx.objectStore(STORE).getAll();
      req.onsuccess = () => {
        const rows = Array.isArray(req.result) ? req.result : [];
        rows.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
        resolve(rows);
      };
      req.onerror = () => resolve([]);
    });
  }

  async function get(id) {
    if (!id) return null;
    const db = await openDB();
    if (!db) return lsRead()[id] || null;
    return new Promise((resolve) => {
      const tx = db.transaction(STORE, 'readonly');
      const req = tx.objectStore(STORE).get(id);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => resolve(null);
    });
  }

  async function putRecord(rec) {
    const db = await openDB();
    if (!db) {
      const map = lsRead();
      map[rec.id] = rec;
      return lsWrite(map);
    }
    return new Promise((resolve) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).put(rec);
      tx.oncomplete = () => resolve(true);
      tx.onerror = tx.onabort = () => resolve(false);
    });
  }

  async function delRecord(id) {
    const db = await openDB();
    if (!db) {
      const map = lsRead();
      delete map[id];
      return lsWrite(map);
    }
    return new Promise((resolve) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).delete(id);
      tx.oncomplete = () => resolve(true);
      tx.onerror = tx.onabort = () => resolve(false);
    });
  }

  async function findByName(name, excludeId = null) {
    const needle = String(name || '').trim().toLowerCase();
    if (!needle) return null;
    const all = await list();
    return all.find((x) => x.id !== excludeId && String(x.name || '').trim().toLowerCase() === needle) || null;
  }

  async function save(payload, opts = {}) {
    const name = String(payload.name || '').trim();
    if (!name) throw new Error('Enter a layout name first.');

    if (!opts.allowOverwrite) {
      const dup = await findByName(name, payload.id || null);
      if (dup) {
        const err = new Error(`A layout named "${dup.name}" already exists.`);
        err.code = 'DUPLICATE_NAME';
        err.existing = dup;
        throw err;
      }
    }

    const now = Date.now();
    const rec = {
      id: payload.id || makeId(),
      name,
      strategyTag: String(payload.strategyTag || '').trim(),
      source: payload.source === 'live' ? 'live' : 'pro',
      chartMode: payload.chartMode === 'tv' ? 'tv' : 'lw',
      layoutCount: Number(payload.layoutCount) || 1,
      activePane: Number(payload.activePane) || 0,
      panes: deepClone(payload.panes || []),
      drawings: deepClone(payload.drawings || {}),
      candleSettings: deepClone(payload.candleSettings || {}),
      toolbarPrefs: deepClone(payload.toolbarPrefs || {}),
      createdAt: payload.createdAt || now,
      updatedAt: now,
    };
    const ok = await putRecord(rec);
    if (!ok) throw new Error('Could not persist layout in IndexedDB.');
    if (remoteAdapter && typeof remoteAdapter.save === 'function') {
      try { await remoteAdapter.save(rec); } catch (e) {}
    }
    return rec;
  }

  async function update(id, snapshot) {
    const existing = await get(id);
    if (!existing) throw new Error('Layout not found.');
    const merged = Object.assign({}, existing, deepClone(snapshot), {
      id: existing.id,
      name: snapshot.name ? String(snapshot.name).trim() : existing.name,
      createdAt: existing.createdAt,
      updatedAt: Date.now(),
    });
    const ok = await putRecord(merged);
    if (!ok) throw new Error('Failed to update layout.');
    if (remoteAdapter && typeof remoteAdapter.save === 'function') {
      try { await remoteAdapter.save(merged); } catch (e) {}
    }
    return merged;
  }

  async function rename(id, newName) {
    const clean = String(newName || '').trim();
    if (!clean) throw new Error('Layout name cannot be empty.');
    const dup = await findByName(clean, id);
    if (dup) throw new Error(`A layout named "${dup.name}" already exists.`);
    return update(id, { name: clean });
  }

  async function duplicate(id, newName) {
    const existing = await get(id);
    if (!existing) throw new Error('Layout not found.');
    let candidate = String(newName || `${existing.name} (Copy)`).trim();
    let suffix = 2;
    while (await findByName(candidate)) {
      candidate = `${existing.name} (Copy ${suffix++})`;
    }
    return save(Object.assign({}, deepClone(existing), {
      id: makeId(),
      name: candidate,
      createdAt: Date.now(),
    }));
  }

  async function remove(id) {
    const ok = await delRecord(id);
    if (!ok) throw new Error('Failed to delete layout.');
    if (remoteAdapter && typeof remoteAdapter.delete === 'function') {
      try { await remoteAdapter.delete(id); } catch (e) {}
    }
    return true;
  }

  function countDrawings(rec) {
    if (!rec || !rec.drawings) return 0;
    return Object.values(rec.drawings).reduce((acc, arr) => acc + (Array.isArray(arr) ? arr.length : 0), 0);
  }

  async function exportAll() {
    const layouts = await list();
    return JSON.stringify({ app: 'FXWINNERS', version: 3, exportedAt: new Date().toISOString(), layouts }, null, 2);
  }

  async function importJSON(rawText) {
    const parsed = JSON.parse(rawText);
    const items = Array.isArray(parsed) ? parsed : Array.isArray(parsed.layouts) ? parsed.layouts : [];
    let imported = 0;
    for (const item of items) {
      if (!item || !item.name) continue;
      let name = String(item.name).trim();
      let n = 2;
      while (await findByName(name)) name = `${item.name} (Imported ${n++})`;
      await save(Object.assign({}, item, { id: makeId(), name, createdAt: Date.now() }));
      imported++;
    }
    return imported;
  }

  function getLastActiveId(source) {
    try {
      const m = JSON.parse(localStorage.getItem(PREF_KEY) || '{}');
      return m[source] || '';
    } catch (e) { return ''; }
  }

  function setLastActiveId(source, id) {
    try {
      const m = JSON.parse(localStorage.getItem(PREF_KEY) || '{}');
      m[source] = id || '';
      localStorage.setItem(PREF_KEY, JSON.stringify(m));
    } catch (e) {}
  }

  function setSyncAdapter(adapter) {
    remoteAdapter = adapter;
  }

  // ---- Accessible Shared Saved Layouts Manager UI ----
  function openManager(options = {}) {
    // options: { source, getSnapshot, onLoad, onNotice, title }
    const existing = document.getElementById('fxw-layouts-modal-backdrop');
    if (existing) existing.remove();

    const source = options.source || 'pro';
    const canSave = typeof options.getSnapshot === 'function';
    const onLoad = typeof options.onLoad === 'function' ? options.onLoad : null;
    const notice = (msg, isErr) => {
      const el = backdrop.querySelector('.fxw-layouts-status');
      if (el) {
        el.textContent = msg;
        el.style.color = isErr ? '#ff5450' : '#4DD9FF';
      }
      if (typeof options.onNotice === 'function') options.onNotice(msg, isErr);
    };

    const backdrop = document.createElement('div');
    backdrop.id = 'fxw-layouts-modal-backdrop';
    backdrop.className = 'fxw-modal-backdrop';
    backdrop.setAttribute('role', 'dialog');
    backdrop.setAttribute('aria-modal', 'true');
    backdrop.setAttribute('aria-label', 'Saved Chart Layouts Manager');

    backdrop.innerHTML = `
      <div class="fxw-modal">
        <div class="fxw-modal-head">
          <div>
            <h3>${options.title || 'Saved Chart Layouts'}</h3>
            <div style="font-size:12px;color:var(--fx-text-muted);margin-top:2px;">
              Stored locally in IndexedDB — preserves symbols, timeframes, zoom, candles, drawings, Fib configs, zones &amp; favourites.
            </div>
          </div>
          <button type="button" class="fxw-ly-close" aria-label="Close layouts manager">✕ Close</button>
        </div>

        ${canSave ? `
        <form class="fxw-layout-form" autocomplete="off">
          <input type="text" class="fxw-ly-name" placeholder="Layout name (e.g. XAUUSD London DATE)" aria-label="Layout name" required>
          <input type="text" class="fxw-ly-tag" placeholder="Strategy / pair tag (optional)" aria-label="Strategy tag">
          <button type="submit" class="on">+ Save New</button>
        </form>` : `
        <div style="margin-bottom:12px;padding:10px 12px;border-radius:10px;border:1px solid var(--fx-border-subtle);background:#040c18;font-size:13px;color:var(--fx-text);">
          Open a layout directly inside <strong>Live Chart</strong> or <strong>Pro Chart</strong>, or manage and back up your saved layouts below.
        </div>`}

        <div class="row" style="margin-bottom:10px;justify-content:space-between;">
          <input type="search" class="fxw-ly-search" placeholder="Search saved layouts..." aria-label="Search saved layouts" style="flex:1;min-width:160px;">
          <div class="row">
            <button type="button" class="fxw-ly-export">Export JSON</button>
            <button type="button" class="fxw-ly-import">Import JSON</button>
            <input type="file" class="fxw-ly-file" accept=".json" hidden>
          </div>
        </div>

        <p class="fxw-layouts-status" aria-live="polite" style="font-size:12px;min-height:18px;margin:4px 0 10px;color:var(--fx-cyan);"></p>

        <div class="fxw-layouts-list"></div>
      </div>
    `;

    document.body.appendChild(backdrop);

    const closeModal = () => {
      document.removeEventListener('keydown', onEsc);
      backdrop.remove();
    };
    const onEsc = (e) => { if (e.key === 'Escape') closeModal(); };
    document.addEventListener('keydown', onEsc);
    backdrop.addEventListener('click', (e) => { if (e.target === backdrop) closeModal(); });
    backdrop.querySelector('.fxw-ly-close').onclick = closeModal;

    const listEl = backdrop.querySelector('.fxw-layouts-list');
    const searchEl = backdrop.querySelector('.fxw-ly-search');
    let cachedRows = [];

    async function renderList() {
      cachedRows = await list();
      const q = searchEl.value.trim().toLowerCase();
      const filtered = cachedRows.filter((r) => {
        if (!q) return true;
        return [r.name, r.strategyTag, r.source, ...(r.panes || []).map((p) => `${p.sym} ${p.tf}`)].join(' ').toLowerCase().includes(q);
      });
      const activeId = getLastActiveId(source);

      if (!filtered.length) {
        listEl.innerHTML = `<div style="padding:26px 14px;text-align:center;border:1px dashed var(--fx-border-subtle);border-radius:12px;color:var(--fx-text-muted);font-size:13px;">
          ${cachedRows.length ? 'No layouts match your search.' : 'No saved layouts yet. Save your first chart layout above.'}
        </div>`;
        return;
      }

      listEl.innerHTML = '';
      filtered.forEach((rec) => {
        const p0 = (rec.panes && rec.panes[0]) || {};
        const drawCount = countDrawings(rec);
        const dt = new Date(rec.updatedAt || rec.createdAt || Date.now()).toLocaleString();
        const isCurrent = activeId && activeId === rec.id;

        const row = document.createElement('div');
        row.className = 'fxw-layout-item';
        if (isCurrent) row.style.borderColor = 'var(--fx-neon)';

        const info = document.createElement('div');
        const safeName = document.createElement('div');
        safeName.style.cssText = 'font-weight:700;font-size:14px;color:var(--fx-text-strong);display:flex;align-items:center;gap:8px;flex-wrap:wrap;';
        safeName.textContent = rec.name;
        if (rec.strategyTag) {
          const tag = document.createElement('span');
          tag.style.cssText = 'font-family:var(--fx-font-mono);font-size:10px;padding:2px 7px;border-radius:999px;border:1px solid var(--fx-border);color:var(--fx-cyan);';
          tag.textContent = rec.strategyTag;
          safeName.appendChild(tag);
        }
        if (isCurrent) {
          const badge = document.createElement('span');
          badge.style.cssText = 'font-family:var(--fx-font-mono);font-size:10px;padding:2px 7px;border-radius:999px;background:var(--fx-neon);color:#000;font-weight:700;';
          badge.textContent = 'ACTIVE';
          safeName.appendChild(badge);
        }

        const meta = document.createElement('div');
        meta.className = 'fxw-layout-meta';
        meta.innerHTML = `
          <span>${p0.sym || 'CHART'} ${p0.tf || ''}</span>
          <span>${rec.layoutCount > 1 ? rec.layoutCount + ' panes' : '1 pane'}</span>
          <span>${drawCount} drawing${drawCount === 1 ? '' : 's'}</span>
          <span>${rec.source === 'live' ? 'Live' : 'Pro'}</span>
          <span>Updated ${dt}</span>
        `;
        info.append(safeName, meta);

        const acts = document.createElement('div');
        acts.className = 'fxw-layout-actions';

        const mkBtn = (label, fn, cls) => {
          const b = document.createElement('button');
          b.type = 'button';
          b.textContent = label;
          if (cls) b.className = cls;
          b.onclick = fn;
          return b;
        };

        acts.append(
          mkBtn('Load', () => {
            setLastActiveId(source, rec.id);
            if (onLoad) {
              onLoad(rec);
              notice(`Loaded "${rec.name}"`);
              closeModal();
            } else {
              // On homepage standalone modal, navigate straight to Pro Chart with layoutId
              location.href = `pro.html?loadLayout=${encodeURIComponent(rec.id)}`;
            }
          }, 'on')
        );

        if (canSave) {
          acts.append(
            mkBtn('Update', async () => {
              if (!confirm(`Overwrite layout "${rec.name}" with the current chart state?`)) return;
              try {
                const snap = options.getSnapshot();
                await update(rec.id, snap);
                setLastActiveId(source, rec.id);
                notice(`Updated "${rec.name}"`);
                renderList();
              } catch (e) { notice(e.message, true); }
            })
          );
        }

        acts.append(
          mkBtn('Rename', async () => {
            const next = prompt('Rename layout:', rec.name);
            if (next === null || next.trim() === rec.name) return;
            try {
              await rename(rec.id, next);
              notice(`Renamed to "${next.trim()}"`);
              renderList();
            } catch (e) { notice(e.message, true); }
          }),
          mkBtn('Duplicate', async () => {
            try {
              const copy = await duplicate(rec.id);
              notice(`Duplicated as "${copy.name}"`);
              renderList();
            } catch (e) { notice(e.message, true); }
          }),
          mkBtn('Delete', async () => {
            if (!confirm(`Delete saved layout "${rec.name}"? This cannot be undone.`)) return;
            try {
              await remove(rec.id);
              if (getLastActiveId(source) === rec.id) setLastActiveId(source, '');
              notice(`Deleted "${rec.name}"`);
              renderList();
            } catch (e) { notice(e.message, true); }
          }, 'danger')
        );

        row.append(info, acts);
        listEl.appendChild(row);
      });
    }

    searchEl.oninput = renderList;

    const form = backdrop.querySelector('.fxw-layout-form');
    if (form) {
      form.onsubmit = async (e) => {
        e.preventDefault();
        const nameEl = form.querySelector('.fxw-ly-name');
        const tagEl = form.querySelector('.fxw-ly-tag');
        const nm = nameEl.value.trim();
        if (!nm) return;
        const snap = options.getSnapshot();
        try {
          const rec = await save(Object.assign({}, snap, { name: nm, strategyTag: tagEl.value.trim(), source }));
          setLastActiveId(source, rec.id);
          nameEl.value = '';
          tagEl.value = '';
          notice(`Saved "${rec.name}" to IndexedDB.`);
          renderList();
        } catch (err) {
          if (err.code === 'DUPLICATE_NAME' && err.existing) {
            if (confirm(`"${err.existing.name}" already exists. Overwrite it with the current chart?`)) {
              const rec = await update(err.existing.id, Object.assign({}, snap, { strategyTag: tagEl.value.trim() || err.existing.strategyTag }));
              setLastActiveId(source, rec.id);
              nameEl.value = '';
              tagEl.value = '';
              notice(`Updated "${rec.name}".`);
              renderList();
            }
          } else {
            notice(err.message, true);
          }
        }
      };
    }

    backdrop.querySelector('.fxw-ly-export').onclick = async () => {
      try {
        const jsonStr = await exportAll();
        const blob = new Blob([jsonStr], { type: 'application/json' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `FXWINNERS-layouts-${new Date().toISOString().slice(0, 10)}.json`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 1500);
        notice('Exported all layouts to JSON.');
      } catch (e) { notice(e.message, true); }
    };

    const fileInput = backdrop.querySelector('.fxw-ly-file');
    backdrop.querySelector('.fxw-ly-import').onclick = () => fileInput.click();
    fileInput.onchange = async () => {
      if (!fileInput.files || !fileInput.files[0]) return;
      try {
        const txt = await fileInput.files[0].text();
        const n = await importJSON(txt);
        notice(`Imported ${n} layout${n === 1 ? '' : 's'}.`);
        renderList();
      } catch (e) {
        notice('Invalid layout backup JSON.', true);
      }
      fileInput.value = '';
    };

    renderList();
    return { close: closeModal, refresh: renderList };
  }

  global.FXWLayouts = {
    list,
    get,
    save,
    update,
    rename,
    duplicate,
    remove,
    exportAll,
    importJSON,
    countDrawings,
    getLastActiveId,
    setLastActiveId,
    setSyncAdapter,
    openManager,
  };
})(window);
