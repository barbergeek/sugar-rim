'use strict';

// ── Utility ────────────────────────────────────────────────────────────────

async function api(method, path, body) {
  const opts = { method, headers: { 'Content-Type': 'application/json' } };
  if (body !== undefined) opts.body = JSON.stringify(body);
  const resp = await fetch(path, opts);
  if (resp.status === 401 && path !== '/config') {
    App._loggedIn = false;
    App.nav.go('login');
    throw new Error('Please login');
  }
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) throw new Error(data.error || data.message || `HTTP ${resp.status}`);
  return data;
}

function get(path, params) {
  if (!params) return api('GET', path);
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (Array.isArray(v)) v.forEach((item) => qs.append(k, item));
    else qs.append(k, v);
  }
  return api('GET', `${path}?${qs}`);
}
function post(path, body) {
  return api('POST', path, body);
}
function put(path, body) {
  return api('PUT', path, body);
}
function del(path) {
  return api('DELETE', path);
}

function el(id) {
  return document.getElementById(id);
}
function qs(sel, ctx) {
  return (ctx || document).querySelector(sel);
}

function debounce(fn, ms) {
  let t;
  return (...a) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...a), ms);
  };
}

function escHtml(s) {
  // Decode any HTML entities the API may have pre-encoded (e.g. &#039; → ')
  // before re-escaping for safe insertion into HTML.
  const _d = document.createElement('textarea');
  _d.innerHTML = String(s ?? '');
  const decoded = _d.value;
  return decoded
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// ── Layout helpers ─────────────────────────────────────────────────────────

const DESKTOP_PX = 900; // mobile/desktop breakpoint

function isMobile() {
  return window.innerWidth < DESKTOP_PX;
}

function isOnShelf(ingId, ingredient) {
  return (
    State.shelfIds.has(ingId) || !!ingredient?.in_bar_shelf || !!Ingredients._shelfState.get(ingId)
  );
}

// ── UI Scale ───────────────────────────────────────────────────────────────

const UIScale = {
  KEY: 'sugar-rim-ui-scale',
  MIN: 50,
  MAX: 200,
  STEP: 25,

  get() {
    const stored = localStorage.getItem(this.KEY);
    if (!stored && window.KIOSK) return 125;
    return parseInt(stored || '100', 10);
  },

  _apply(pct) {
    const z = pct / 100;
    const el = document.documentElement;
    el.style.fontSize = 16 * z + 'px';
    el.style.setProperty('--card-min-w', Math.round(180 * z) + 'px');
    el.style.setProperty('--card-min-h', Math.round(90 * z) + 'px');
    el.style.setProperty('--card-max-h', Math.round(130 * z) + 'px');
  },

  set(pct) {
    pct = Math.max(this.MIN, Math.min(this.MAX, pct));
    localStorage.setItem(this.KEY, String(pct));
    this._apply(pct);
    return pct;
  },

  apply() {
    this._apply(this.get());
  },
};

// ── Unit preference ────────────────────────────────────────────────────────

const UnitPref = {
  get() {
    return localStorage.getItem('sugar-rim-units') || 'oz';
  },
  set(u) {
    localStorage.setItem('sugar-rim-units', u);
  },

  toggle() {
    const next = this.get() === 'oz' ? 'ml' : 'oz';
    this.set(next);
    return next;
  },

  // Convert a single amount+unit pair to the preferred unit.
  // Returns { amount: string, unit: string }.
  convert(amount, unit) {
    if (!amount && amount !== 0) return { amount: amount ?? '', unit: unit || '' };
    const num = parseFloat(amount);
    if (isNaN(num)) return { amount: String(amount), unit: unit || '' };
    const u = (unit || '').toLowerCase().trim();
    const pref = this.get();

    if (pref === 'oz') {
      if (u === 'ml') return { amount: this._fmtOz(num / 30), unit: 'oz' };
      if (u === 'cl') return { amount: this._fmtOz((num * 10) / 30), unit: 'oz' };
    } else {
      if (u === 'oz') return { amount: String(Math.round(num * 30)), unit: 'ml' };
      if (u === 'cl') return { amount: String(Math.round(num * 10)), unit: 'ml' };
    }
    return { amount: String(amount), unit: unit || '' };
  },

  // Round to nearest ¼ oz and render with unicode fraction characters.
  _fmtOz(n) {
    const q = Math.round(n * 4);
    const whole = Math.floor(q / 4);
    const rem = q % 4;
    const fracs = ['', '¼', '½', '¾'];
    const frac = fracs[rem];
    if (whole === 0) return frac || '0';
    return frac ? `${whole} ${frac}` : String(whole);
  },
};

// ── Toast ──────────────────────────────────────────────────────────────────

const Toast = {
  _t: null,
  show(msg, isErr = false) {
    const t = el('toast');
    t.textContent = msg;
    t.className = 'toast' + (isErr ? ' err' : '');
    clearTimeout(this._t);
    this._t = setTimeout(() => {
      t.classList.add('hidden');
    }, 2800);
  },
  err(msg) {
    this.show(msg, true);
  },
};

// ── Modal ──────────────────────────────────────────────────────────────────

const Modal = {
  _required: false,

  open(title, bodyHtml, footerHtml, opts = {}) {
    this._required = !!opts.required;
    el('modal-title').textContent = title;
    el('modal-body').innerHTML = bodyHtml;
    el('modal-footer').innerHTML = footerHtml || '';
    el('modal-close').style.display = this._required ? 'none' : '';
    el('modal-overlay').classList.remove('hidden');
  },
  close() {
    if (this._required) return;
    el('modal-overlay').classList.add('hidden');
  },
  forceClose() {
    this._required = false;
    el('modal-overlay').classList.add('hidden');
  },
  body() {
    return el('modal-body');
  },
};

// ── Navigation ─────────────────────────────────────────────────────────────

const Nav = {
  _history: [],
  current: 'shelf',

  go(view) {
    if (this.current !== view) this._history.push(this.current);
    this._activate(view);
  },

  back() {
    const prev = this._history.pop() || 'cocktails';
    this._activate(prev);
  },

  _activate(view) {
    this.current = view;
    document.querySelectorAll('.view').forEach((v) => v.classList.remove('active'));
    document.querySelectorAll('.nav-btn').forEach((b) => b.classList.remove('active'));
    const section = el(`view-${view}`);
    if (section) section.classList.add('active');
    const btn = qs(`[data-view="${view}"]`);
    if (btn) btn.classList.add('active');
  },
};

// ── AI image generation ────────────────────────────────────────────────────

const AiImage = {
  DEFAULTS: {
    ingredient:
      'Product photograph of {name}, {description}, including its key ingredient or two. Isolated on a plain pure white background, no shadow, soft even lighting, no text or labels.',
    cocktail:
      'Studio photograph of a {name} cocktail[ in a {glass}][, made with {ingredients}][, garnished with {garnish}]. Plain dark background, soft studio lighting, no text or labels.',
  },
  templates: {}, // saved overrides from /config; empty means the default

  // Drop [optional segments] whose placeholders are empty (else unwrap them),
  // fill {placeholders}, then tidy the punctuation an empty one leaves behind.
  render(kind, vars) {
    const tpl = this.templates[kind] || this.DEFAULTS[kind];
    const empty = (k) => !Object.hasOwn(vars, k) || !String(vars[k]).trim();
    return tpl
      .replace(/\[([^[\]]*)\]/g, (m, seg) =>
        [...seg.matchAll(/\{(\w+)\}/g)].some(([, k]) => empty(k)) ? '' : seg
      )
      .replace(/\{(\w+)\}/g, (m, k) => (Object.hasOwn(vars, k) ? vars[k] : m))
      .replace(/,\s*(?=[,.])/g, '')
      .replace(/^[\s,]+/, '')
      .replace(/\s+([,.])/g, '$1')
      .replace(/\s{2,}/g, ' ')
      .trim();
  },

  async generate(prompt, transparent = false) {
    const d = await post('/api/ai/image', { prompt, transparent });
    return d.image;
  },

  // Decoded by hand: fetch(dataUrl) is blocked by the CSP's connect-src.
  toBlob(dataUrl) {
    const [head, b64] = dataUrl.split(',');
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new Blob([bytes], { type: head.match(/^data:([^;,]+)/)?.[1] || 'image/png' });
  },
};

// ── Form image field (file / URL / AI) ─────────────────────────────────────

// Shared by the ingredient (`if`) and cocktail (`cf`) forms; state is per prefix.
const ImageField = {
  _state: {},

  // Returns the markup and resets this prefix's state. buildPrompt() is used
  // when Generate is pressed with an empty prompt.
  html(p, { images, alt, prompt, transparent, buildPrompt }) {
    this._state[p] = { aiImage: null, aiReq: null, transparent, buildPrompt };
    const cur = images?.[0];
    const preview = cur
      ? `<img id="${p}-img-preview" src="${escHtml(cur.thumb_url || `/api/images/${cur.id}/thumb`)}"
               class="ing-form-img-preview" alt="${escHtml(alt)}">`
      : `<div id="${p}-img-preview" class="ing-form-img-empty"></div>`;
    return `
      <div class="form-group">
        <label class="form-label">Image</label>
        <input type="hidden" id="${p}-existing-img-ids"
               value="${escHtml(JSON.stringify((images || []).map((im) => im.id)))}">
        <div class="ing-form-img-wrap">${preview}</div>
        <div class="ing-form-img-inputs">
          <label class="ing-img-file-label">
            <input type="file" id="${p}-image-file" accept="image/*" onchange="App.imageField.previewFile('${p}', this)">
            Choose file
          </label>
          <span class="ing-img-or">or</span>
          <input class="text-input ing-img-url" id="${p}-image-url" placeholder="Paste image URL…"
                 oninput="App.imageField.previewUrl('${p}', this.value)">
        </div>
        <div class="ing-ai-row">
          <textarea class="text-input" id="${p}-ai-prompt" rows="2"
                    placeholder="AI image prompt…">${escHtml(prompt || '')}</textarea>
          <button class="btn btn-ghost" id="${p}-ai-btn" onclick="App.imageField.generate('${p}')">✨ Generate</button>
        </div>
        <div class="ai-error hidden" id="${p}-ai-error">
          <span id="${p}-ai-error-msg"></span>
          <button type="button" class="ai-error-close" aria-label="Dismiss"
                  onclick="App.imageField.clearError('${p}')">×</button>
        </div>
      </div>`;
  },

  existingIds(p) {
    return JSON.parse(el(`${p}-existing-img-ids`)?.value || '[]');
  },

  // The empty placeholder is a div; swap it for an img so a preview can show.
  _previewEl(p) {
    let preview = el(`${p}-img-preview`);
    if (preview && preview.tagName !== 'IMG') {
      const img = document.createElement('img');
      img.id = `${p}-img-preview`;
      img.alt = '';
      preview.replaceWith(img);
      preview = img;
    }
    return preview;
  },

  clearError(p) {
    el(`${p}-ai-error`)?.classList.add('hidden');
  },

  async generate(p) {
    const st = this._state[p];
    this.clearError(p);
    let prompt = el(`${p}-ai-prompt`).value.trim();
    if (!prompt) {
      prompt = st.buildPrompt();
      el(`${p}-ai-prompt`).value = prompt;
    }
    const req = (st.aiReq = {});
    const stale = () => this._state[p].aiReq !== req || !el(`${p}-ai-prompt`);
    const btn = el(`${p}-ai-btn`);
    btn.disabled = true;
    btn.textContent = 'Generating…';
    try {
      const dataUrl = await AiImage.generate(prompt, st.transparent);
      if (stale()) return;
      el(`${p}-image-file`).value = '';
      el(`${p}-image-url`).value = '';
      st.aiImage = dataUrl;
      const preview = this._previewEl(p);
      preview.src = dataUrl;
      preview.className = 'ing-form-img-preview';
    } catch (e) {
      if (!stale()) {
        el(`${p}-ai-error-msg`).textContent = e.message;
        el(`${p}-ai-error`).classList.remove('hidden');
      }
    } finally {
      if (!stale()) {
        btn.disabled = false;
        btn.textContent = '✨ Generate';
      }
    }
  },

  previewFile(p, input) {
    const file = input.files?.[0];
    if (!file) return;
    el(`${p}-image-url`).value = '';
    this._state[p].aiImage = null;
    const preview = this._previewEl(p);
    if (preview) {
      preview.src = URL.createObjectURL(file);
      preview.className = 'ing-form-img-preview';
    }
  },

  previewUrl(p, url) {
    const fileInput = el(`${p}-image-file`);
    if (fileInput) fileInput.value = '';
    if (!url.trim()) return;
    this._state[p].aiImage = null;
    const preview = this._previewEl(p);
    if (!preview) return;
    preview.src = url.trim();
    preview.className = 'ing-form-img-preview';
  },

  // Uploads the chosen image to BA. Returns its id, or null when none was
  // chosen; throws with a user-facing message on failure.
  async upload(p) {
    const fileInput = el(`${p}-image-file`);
    const urlInput = el(`${p}-image-url`);
    const aiImage = this._state[p]?.aiImage;
    const upload = fileInput?.files?.[0] || (aiImage && AiImage.toBlob(aiImage));
    if (upload) {
      const fd = new FormData();
      fd.append(
        'images[0][image]',
        upload,
        upload.name ||
          `ai-image.${(upload.type || '').split('/')[1]?.replace('jpeg', 'jpg') || 'png'}`
      );
      fd.append('images[0][sort]', '1');
      try {
        const r = await fetch('/api/images', { method: 'POST', body: fd });
        const d = await r.json();
        if (!r.ok) throw new Error(d.error || d.message || 'Image upload failed');
        const id = d.data?.[0]?.id;
        if (!id) throw new Error('No image ID returned from BA');
        return id;
      } catch (e) {
        throw new Error('Image upload failed: ' + e.message);
      }
    }
    if (urlInput?.value?.trim()) {
      try {
        const d = await post('/api/images/from-url', { url: urlInput.value.trim() });
        const id = d.data?.[0]?.id;
        if (!id) throw new Error('No image ID returned from BA');
        return id;
      } catch (e) {
        throw new Error('Image URL failed: ' + e.message);
      }
    }
    return null;
  },
};

// ── Settings ───────────────────────────────────────────────────────────────

const Settings = {
  openModal() {
    Modal.open('Settings', this._html());
    this._load();
  },

  _html() {
    return `
      <div style="display:flex;flex-direction:column;gap:20px">
        <div>
          <div style="font-size:0.85rem;font-weight:700;color:var(--accent2);margin-bottom:12px;text-transform:uppercase;letter-spacing:.05em">API Connection</div>
          <label style="display:flex;flex-direction:column;gap:8px;font-size:0.9rem;color:var(--text-dim)">Bar Assistant URL
            <input type="url" id="cfg-url" class="text-input" placeholder="http://192.168.1.x:8000">
          </label>
          <button class="btn btn-primary btn-wide" style="margin-top:10px" onclick="App.settings.saveUrl()">Save URL</button>
          <div id="cfg-message" class="cfg-status" style="margin-top:6px"></div>
        </div>
        <hr>
        <div>
          <div style="font-size:0.85rem;font-weight:700;color:var(--accent2);margin-bottom:12px;text-transform:uppercase;letter-spacing:.05em">Active Bar</div>
          <label style="display:flex;flex-direction:column;gap:8px;font-size:0.9rem;color:var(--text-dim)">Select bar
            <select id="cfg-bar" class="text-input"><option value="">— log in first —</option></select>
          </label>
          <button class="btn btn-primary btn-wide" style="margin-top:10px" onclick="App.settings.saveBar()">Set Active Bar</button>
          <div id="cfg-bar-message" class="cfg-status" style="margin-top:6px"></div>
        </div>
        <hr>
        <div>
          <div style="font-size:0.85rem;font-weight:700;color:var(--accent2);margin-bottom:12px;text-transform:uppercase;letter-spacing:.05em">Display Units</div>
          <div style="display:flex;gap:8px;align-items:center">
            <button class="shelf-toggle-btn" id="settings-unit-oz" onclick="App.settings.setUnit('oz')">oz</button>
            <button class="shelf-toggle-btn" id="settings-unit-ml" onclick="App.settings.setUnit('ml')">ml</button>
          </div>
        </div>
        <hr>
        <div>
          <div style="font-size:0.85rem;font-weight:700;color:var(--accent2);margin-bottom:12px;text-transform:uppercase;letter-spacing:.05em">UI Scale <span style="font-size:0.75rem;color:var(--text-dim);font-weight:400;text-transform:none">(this device only)</span></div>
          <div style="display:flex;gap:8px;align-items:center">
            <button class="shelf-toggle-btn" onclick="App.settings.adjustScale(-25)" style="font-size:1.1rem;line-height:1;padding:6px 14px">−</button>
            <span id="settings-scale-label" style="min-width:48px;text-align:center;font-size:0.95rem;font-weight:600">100%</span>
            <button class="shelf-toggle-btn" onclick="App.settings.adjustScale(25)" style="font-size:1.1rem;line-height:1;padding:6px 14px">+</button>
          </div>
        </div>
        <hr>
        <div style="display:flex;flex-direction:column;gap:4px">
          <div id="server-version" class="header-subtitle">API Version: Loading…</div>
          <div id="app-version" class="header-subtitle">App Version: Loading…</div>
        </div>
      </div>`;
  },

  async _load() {
    try {
      const cfg = await get('/config');
      el('cfg-url').value = cfg.api_url || '';
      if (cfg.is_logged_in) {
        await this._loadBars(cfg.bar_id);
      }
      const av = el('app-version');
      if (av) av.textContent = `App Version: ${cfg.app_version || 'Unknown'}`;
    } catch (e) {
      /* silent */
    }
    this._syncUnitButtons();
    this._syncScaleLabel();
    this._loadVersion();
  },

  setUnit(u) {
    UnitPref.set(u);
    this._syncUnitButtons();
    el('unit-toggle-btn').textContent = u;
    if (App.cocktails.currentData) App.cocktails._renderDetail(App.cocktails.currentData);
  },

  _syncUnitButtons() {
    const u = UnitPref.get();
    const oz = el('settings-unit-oz');
    const ml = el('settings-unit-ml');
    if (oz) oz.classList.toggle('shelf-active', u === 'oz');
    if (ml) ml.classList.toggle('shelf-active', u === 'ml');
  },

  adjustScale(delta) {
    const next = UIScale.set(UIScale.get() + delta);
    this._syncScaleLabel(next);
  },

  _syncScaleLabel(pct) {
    const lbl = el('settings-scale-label');
    if (lbl) lbl.textContent = (pct ?? UIScale.get()) + '%';
  },

  async _loadVersion() {
    const v = el('server-version');
    if (!v) return;
    try {
      const d = await get('/api/server/version');
      v.textContent = `API Version: ${d.data?.version || 'Unknown'}`;
    } catch (e) {
      v.textContent = 'API Version: Error';
    }
  },

  async saveUrl() {
    const url = el('cfg-url').value.trim();
    const msg = el('cfg-message');
    if (!url) {
      msg.textContent = '✗ URL is required';
      msg.className = 'cfg-status err';
      return;
    }
    try {
      await post('/config', { api_url: url });
      msg.textContent = '✓ Saved';
      msg.className = 'cfg-status ok';
      this._loadVersion();
    } catch (e) {
      msg.textContent = '✗ ' + e.message;
      msg.className = 'cfg-status err';
    }
  },

  async _loadBars(currentBarId) {
    const sel = el('cfg-bar');
    if (!sel) return;
    sel.innerHTML = '<option value="">Loading…</option>';
    try {
      const d = await get('/api/bars');
      const bars = d.data || [];
      if (!bars.length) {
        sel.innerHTML = '<option value="">No bars found</option>';
        return;
      }
      sel.innerHTML = bars
        .map(
          (b) =>
            `<option value="${b.id}" ${String(b.id) === String(currentBarId) ? 'selected' : ''}>${escHtml(b.name)}</option>`
        )
        .join('');
      if (bars.length === 1 && !currentBarId) {
        await post('/config', { bar_id: bars[0].id });
        Toast.show(`Bar set to "${bars[0].name}"`);
      }
    } catch (e) {
      sel.innerHTML = '<option value="">Could not load bars</option>';
    }
  },

  async saveBar() {
    const bar_id = el('cfg-bar').value;
    const msg = el('cfg-bar-message');
    if (!bar_id) {
      Toast.err('Select a bar first');
      return;
    }
    try {
      await post('/config', { bar_id });
      App.loadBarName(bar_id);
      msg.textContent = '✓ Bar saved';
      msg.className = 'cfg-status ok';
      Toast.show('Active bar updated');
    } catch (e) {
      msg.textContent = '✗ ' + e.message;
      msg.className = 'cfg-status err';
    }
  },
};

// ── Setup wizard ────────────────────────────────────────────────────────────

const SetupWizard = {
  show() {
    Modal.open('Connect to Bar Assistant', this._step1Html(), '', { required: true });
  },

  _step1Html() {
    return `
      <p style="color:var(--text-dim);margin-bottom:4px">Welcome to Sugar Rim! Enter your Bar Assistant API URL to get started.</p>
      <label style="display:flex;flex-direction:column;gap:8px;font-size:0.9rem;color:var(--text-dim);margin-top:16px">API URL
        <input type="url" id="setup-url" class="text-input" placeholder="http://192.168.1.x:8000"
               onkeydown="if(event.key==='Enter') SetupWizard.saveUrl()">
      </label>
      <div id="setup-msg" class="cfg-status" style="margin-top:10px"></div>
      <button class="btn btn-primary btn-wide" style="margin-top:16px" onclick="SetupWizard.saveUrl()">
        Save &amp; Continue →
      </button>`;
  },

  async saveUrl() {
    const url = (el('setup-url').value || '').trim();
    const msg = el('setup-msg');
    if (!url) {
      msg.textContent = '✗ URL is required';
      msg.className = 'cfg-status err';
      return;
    }
    msg.textContent = 'Connecting…';
    msg.className = 'cfg-status';
    try {
      await post('/config', { api_url: url });
    } catch (e) {
      // e.g. a 401 once a URL is already set — its message carries the recovery hint.
      msg.textContent = `✗ ${e.message}`;
      msg.className = 'cfg-status err';
      return;
    }
    try {
      await get('/api/server/version');
      this._showStep2();
    } catch (e) {
      msg.textContent = '✗ Could not reach that URL — check it and try again.';
      msg.className = 'cfg-status err';
    }
  },

  _showStep2() {
    el('modal-title').textContent = 'Sign In';
    el('modal-body').innerHTML = `
      <div class="form-group">
        <label class="form-label">Email</label>
        <input type="email" id="setup-email" class="text-input" placeholder="you@example.com">
      </div>
      <div class="form-group">
        <label class="form-label">Password</label>
        <input type="password" id="setup-pass" class="text-input" placeholder="••••••••"
               onkeydown="if(event.key==='Enter') SetupWizard.login()">
      </div>
      <div id="setup-msg" class="cfg-status" style="margin-top:10px"></div>
      <button class="btn btn-primary btn-wide" style="margin-top:16px" onclick="SetupWizard.login()">
        Sign In →
      </button>
      <button class="btn btn-ghost btn-wide" style="margin-top:8px" onclick="SetupWizard.show()">
        ← Back
      </button>`;
    el('setup-email').focus();
  },

  async login() {
    const email = (el('setup-email').value || '').trim();
    const password = (el('setup-pass').value || '').trim();
    const msg = el('setup-msg');
    if (!email || !password) {
      msg.textContent = 'Enter email and password';
      msg.className = 'cfg-status err';
      return;
    }
    msg.textContent = 'Signing in…';
    msg.className = 'cfg-status';
    try {
      await post('/api/auth/login', { email, password });
      await this._showStep3();
    } catch (e) {
      msg.textContent = '✗ ' + e.message;
      msg.className = 'cfg-status err';
    }
  },

  async _showStep3() {
    el('modal-title').textContent = 'Select Your Bar';
    el('modal-body').innerHTML = '<div style="color:var(--text-dim)">Loading bars…</div>';
    try {
      const d = await get('/api/bars');
      const bars = d.data || [];
      if (!bars.length) {
        el('modal-body').innerHTML =
          '<p style="color:var(--accent)">No bars found on this server.</p>';
        return;
      }
      if (bars.length === 1) {
        await post('/config', { bar_id: bars[0].id });
        this._complete();
        return;
      }
      const opts = bars.map((b) => `<option value="${b.id}">${escHtml(b.name)}</option>`).join('');
      el('modal-body').innerHTML = `
        <label style="display:flex;flex-direction:column;gap:8px;font-size:0.9rem;color:var(--text-dim)">Active bar
          <select id="setup-bar" class="text-input">${opts}</select>
        </label>
        <div id="setup-msg" class="cfg-status" style="margin-top:10px"></div>
        <button class="btn btn-primary btn-wide" style="margin-top:16px" onclick="SetupWizard.saveBar()">
          Continue →
        </button>`;
    } catch (e) {
      el('modal-body').innerHTML =
        `<p style="color:var(--accent)">Could not load bars: ${escHtml(e.message)}</p>`;
    }
  },

  async saveBar() {
    const bar_id = el('setup-bar').value;
    const msg = el('setup-msg');
    try {
      await post('/config', { bar_id });
      this._complete();
    } catch (e) {
      msg.textContent = '✗ ' + e.message;
      msg.className = 'cfg-status err';
    }
  },

  _complete() {
    Modal.forceClose();
    App.init();
  },
};

// ── App state ──────────────────────────────────────────────────────────────

const State = {
  profile: null,
  shelfIds: new Set(),

  async loadProfile() {
    try {
      const resp = await fetch('/api/profile');
      if (resp.ok) {
        const d = await resp.json();
        this.profile = d.data;
        el('header-subtitle').textContent = this.profile?.name || '';
      }
      // 403 means token lacks ability:* — non-fatal, just skip name display
    } catch (e) {
      /* silent */
    }
  },

  async loadShelfIds() {
    try {
      const d = await get('/api/shelf');
      this.shelfIds = new Set((d.data || []).map((i) => i.id));
    } catch (e) {
      this.shelfIds = new Set();
    }
  },
};

// ── Shelf ──────────────────────────────────────────────────────────────────

const Shelf = {
  items: [],
  filtered: [],

  async load() {
    const grid = el('shelf-list');
    const empty = el('shelf-empty');
    grid.innerHTML = '<div class="loading-row"><div class="spinner"></div></div>';
    try {
      const d = await get('/api/shelf');
      this.items = d.data || [];
      State.shelfIds = new Set(this.items.map((i) => i.id));
      this.render(this.items);
    } catch (e) {
      grid.innerHTML = '';
      empty.classList.remove('hidden');
      empty.querySelector('p').textContent = e.message;
    }
  },

  render(items) {
    const grid = el('shelf-list');
    const empty = el('shelf-empty');
    if (!items.length) {
      grid.innerHTML = '';
      empty.classList.remove('hidden');
      return;
    }
    empty.classList.add('hidden');
    grid.innerHTML = items
      .map((i) => {
        const thumb = i.images?.[0]
          ? `<img src="/api/images/${i.images[0].id}/thumb" class="card-thumb">`
          : '';
        return `<div class="card shelf-card row-layout">
        ${thumb}
        <div class="card-content">
          <div class="card-name">${escHtml(i.name)}</div>
        </div>
        <button class="remove-btn" style="position:static;margin-left:auto;" onclick="App.shelf.remove(${i.id})" title="Remove from shelf">✕</button>
      </div>`;
      })
      .join('');
  },

  filter(q) {
    const lq = q.toLowerCase();
    this.render(
      q
        ? this.items.filter((i) => (i.name || i.ingredient?.name || '').toLowerCase().includes(lq))
        : this.items
    );
  },

  async remove(id) {
    try {
      await post('/api/shelf/batch-delete', { ingredients: [id] });
      State.shelfIds.delete(id);
      this.items = this.items.filter((i) => i.id !== id);
      this.render(this.items);
      Toast.show('Removed from shelf');
    } catch (e) {
      Toast.err(e.message);
    }
  },

  showAddModal() {
    Modal.open(
      'Add to Shelf',
      `<div class="form-group">
        <label class="form-label">Search ingredient</label>
        <input class="text-input" id="shelf-add-search" placeholder="Type to search…">
        <div id="shelf-add-results" style="margin-top:8px;display:flex;flex-direction:column;gap:6px;max-height:260px;overflow-y:auto"></div>
      </div>`,
      `<button class="btn btn-ghost" onclick="App.modal.close()">Cancel</button>`
    );
    const inp = el('shelf-add-search');
    inp.addEventListener(
      'input',
      debounce(() => this._searchForAdd(inp.value), 300)
    );
    inp.focus();
  },

  async _searchForAdd(q) {
    if (q.length < 2) return;
    const res = el('shelf-add-results');
    res.innerHTML = '<div class="spinner"></div>';
    try {
      const d = await get('/api/ingredients', { 'filter[name]': q, per_page: 20 });
      const items = d.data || [];
      if (!items.length) {
        res.innerHTML = '<span style="color:var(--text-dim);font-size:.85rem">No results</span>';
        return;
      }
      res.innerHTML = items
        .map((i) => {
          const onShelf = State.shelfIds.has(i.id);
          return `<button class="card" style="min-height:auto;padding:8px 12px;flex-direction:row;align-items:center;gap:8px;cursor:${onShelf ? 'default' : 'pointer'};opacity:${onShelf ? '.5' : '1'}"
          ${onShelf ? 'disabled' : `data-name="${escHtml(i.name)}" onclick="App.shelf.addById(${i.id}, this.dataset.name)"`}>
          <span style="flex:1;font-size:.88rem">${escHtml(i.name)}</span>
          ${onShelf ? '<span style="color:var(--accent2);font-size:.75rem">on shelf</span>' : ''}
        </button>`;
        })
        .join('');
    } catch (e) {
      res.innerHTML = `<span style="color:#f87171;font-size:.85rem">${escHtml(e.message)}</span>`;
    }
  },

  async addById(id, name) {
    try {
      await post('/api/shelf/batch', { ingredients: [id] });
      State.shelfIds.add(id);
      Toast.show(`Added ${name} to shelf`);
      Modal.close();
      this.load();
    } catch (e) {
      Toast.err(e.message);
    }
  },
};

// ── Ingredient picker ──────────────────────────────────────────────────────

// Inline search that temporarily replaces `anchor`. The empty query lists
// fuzzy matches for `name`, best first; typing searches all ingredients.
const IngredientPicker = {
  open(anchor, { name, placeholder, exclude = () => false, onPick }) {
    const wrap = document.createElement('div');
    wrap.className = 'cf-ing-swap-wrap';
    wrap.innerHTML = `<input type="text" class="text-input" autocomplete="off" placeholder="${escHtml(placeholder)}">
      <ul class="autocomplete-list hidden"></ul>`;
    anchor.style.display = 'none';
    anchor.after(wrap);
    const input = qs('input', wrap);
    const ac = qs('ul', wrap);
    let items = [];
    let active = 0;
    let seq = 0;
    let done = false;

    const finish = (m) => {
      if (done) return;
      done = true;
      wrap.remove();
      anchor.style.display = '';
      if (m) onPick(m);
    };

    const paint = () => {
      ac.innerHTML = '';
      if (!items.length) {
        ac.innerHTML =
          '<li class="autocomplete-item cf-swap-none">No matches — type to search</li>';
      }
      items.forEach((m, i) => {
        const li = document.createElement('li');
        li.className = 'autocomplete-item' + (i === active ? ' ac-active' : '');
        li.innerHTML = `<span class="cf-swap-name">${escHtml(m.name)}</span>
          ${m.on_shelf ? '<span class="cf-swap-meta">on shelf</span>' : ''}
          ${m.score != null ? `<span class="cf-swap-meta">${Math.round(m.score * 100)}%</span>` : ''}`;
        li.addEventListener('mousedown', (e) => {
          e.preventDefault();
          finish(m);
        });
        ac.appendChild(li);
      });
      ac.classList.remove('hidden');
      ac.scrollIntoView({ block: 'nearest' });
    };

    const load = async (q) => {
      const mine = ++seq;
      try {
        let found;
        if (q) {
          const d = await get('/api/ingredients', {
            per_page: 20,
            sort: 'name',
            'filter[name]': q,
          });
          found = (d.data || []).map((i) => ({ id: i.id, name: i.name }));
        } else {
          const d = await post('/api/import/match', { names: [name] });
          found = d.matches?.[0] || [];
        }
        if (mine !== seq || done) return;
        items = found.filter((m) => !exclude(m.id));
        active = 0;
        paint();
      } catch (e) {
        if (mine === seq) Toast.err('Could not load matches: ' + e.message);
      }
    };

    input.addEventListener(
      'input',
      debounce(() => load(input.value.trim()), 250)
    );
    input.addEventListener('blur', () => setTimeout(() => finish(null), 150));
    input.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        if (!items.length) return;
        active = (active + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length;
        paint();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        if (items[active]) finish(items[active]);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        finish(null);
      }
    });
    input.focus();
    load('');
  },
};

// ── Batch recipes: per-drink view ──────────────────────────────────────────

const BatchView = {
  // Volumes only; anything else ("4 whole", "2 dash") can't be poured per drink.
  ML: {
    ml: 1,
    cl: 10,
    oz: 30,
    cup: 240,
    cups: 240,
    tbsp: 15,
    tablespoon: 15,
    tablespoons: 15,
    tsp: 5,
    teaspoon: 5,
    teaspoons: 5,
    barspoon: 5,
    shot: 30,
    part: 30,
    l: 1000,
    pint: 480,
    pints: 480,
    quart: 960,
    quarts: 960,
    gallon: 3840,
    gallons: 3840,
  },
  MIN_ML: 30 / 16, // rounds to less than ⅛ oz

  // Last view used on this device, per recipe: { [cocktail id]: 'batch' | 'drink' }
  _modes() {
    return JSON.parse(localStorage.getItem('sugar-rim-batch-modes') || '{}');
  },

  isPerDrink(c) {
    return !!c.batch?.setup && this._modes()[c.id] === 'drink';
  },

  setMode(mode) {
    const c = Cocktails.currentData;
    if (mode === 'drink' && !c.batch.setup) return this.showSetup();
    localStorage.setItem(
      'sugar-rim-batch-modes',
      JSON.stringify({ ...this._modes(), [c.id]: mode })
    );
    Cocktails._servings = 1;
    Cocktails._renderDetail(c);
  },

  // Eighths of an ounce, not UnitPref's quarters: over a whole batch the
  // coarser rounding runs out of an ingredient several drinks early.
  _fmt(ml) {
    if (UnitPref.get() === 'ml') return `${Math.round(ml)} ml`;
    const eighths = Math.round((ml / 30) * 8);
    const whole = Math.floor(eighths / 8);
    const frac = ['', '⅛', '¼', '⅜', '½', '⅝', '¾', '⅞'][eighths % 8];
    return `${[whole || '', frac].filter(Boolean).join(' ') || '0'} oz`;
  },

  // Split the recipe into what's poured per drink and what only makes sense
  // for the whole batch. The made-ahead item replaces the lines that went in it.
  split(c) {
    const { servings, prep } = c.batch.setup;
    const inPrep = (i) => !!prep?.ingredient_ids.includes(i.ingredient?.id);
    const lines = c.ingredients || [];
    const pour = [];
    const whole = [];
    if (lines.some(inPrep)) {
      pour.push({
        name: prep.name,
        note: 'made ahead',
        ml: (prep.amount * this.ML[prep.units]) / servings,
      });
    }
    lines
      .filter((i) => !inPrep(i))
      .forEach((i) => {
        const ml = (i.amount * (this.ML[(i.units || '').toLowerCase().trim()] || 0)) / servings;
        if (ml >= this.MIN_ML)
          pour.push({ name: i.ingredient?.name || '', note: i.note, ml, line: i });
        else whole.push(i);
      });
    return { pour, whole };
  },

  controls(c) {
    if (!c.batch) return '';
    const drink = this.isPerDrink(c);
    const btn = (mode, label) =>
      `<button class="shelf-toggle-btn ${drink === (mode === 'drink') ? 'shelf-active' : ''}" onclick="App.batchView.setMode('${mode}')">${label}</button>`;
    let info = '';
    if (drink) {
      const { servings } = c.batch.setup;
      const size = this.split(c)
        .pour.filter((p) => !/\bice\b/i.test(p.name))
        .reduce((sum, p) => sum + p.ml, 0);
      info = `<button class="btn btn-ghost batch-setup-btn" onclick="App.batchView.showSetup()" title="Change">Makes ${servings} ✎</button>
        <span class="batch-size">about ${this._fmt(size)} each, before ice</span>`;
    }
    return `<div class="batch-controls">${btn('batch', 'Batch')}${btn('drink', 'Per drink')}${info}</div>`;
  },

  showSetup() {
    const c = Cocktails.currentData;
    const { servings = '', prep = null } = c.batch.setup || {};
    const items = new Map((c.ingredients || []).map((i) => [i.ingredient?.id, i.ingredient?.name]));
    const units = prep?.units || UnitPref.get();
    Modal.open(
      `Per drink: ${c.name}`,
      `<div class="form-group"><label class="form-label">Drinks this batch makes</label>
        <input class="text-input" id="bs-servings" type="number" min="1" max="500" step="1" inputmode="numeric" value="${servings}" placeholder="e.g. 16"></div>
      <div class="form-group"><label class="form-label">Made ahead (optional)</label>
        <p class="batch-hint">Tick what goes into a syrup or mix you make first. It shows as one ingredient.</p>
        <div class="batch-picks">${[...items]
          .map(
            ([id, name]) =>
              `<label class="toggle-label"><input type="checkbox" value="${id}" ${prep?.ingredient_ids.includes(id) ? 'checked' : ''}> ${escHtml(name)}</label>`
          )
          .join('')}</div></div>
      <div class="form-group"><label class="form-label">Call it</label>
        <input class="text-input" id="bs-name" maxlength="80" value="${escHtml(prep?.name || '')}" placeholder="e.g. Spiced syrup"></div>
      <div class="form-row">
        <div class="form-group"><label class="form-label">It made</label>
          <input class="text-input" id="bs-amount" type="number" min="0" step="any" inputmode="decimal" value="${prep?.amount ?? ''}" placeholder="e.g. 10"></div>
        <div class="form-group"><label class="form-label">Unit</label>
          <select class="text-input" id="bs-units">${['oz', 'ml']
            .map((u) => `<option ${u === units ? 'selected' : ''}>${u}</option>`)
            .join('')}</select></div>
      </div>`,
      `<button class="btn btn-ghost" onclick="App.modal.close()">Cancel</button>
       <button class="btn btn-primary" onclick="App.batchView.saveSetup()">Save</button>`
    );
    el('bs-servings').focus();
  },

  async saveSetup() {
    const c = Cocktails.currentData;
    const ids = [...document.querySelectorAll('.batch-picks input:checked')].map((i) =>
      Number(i.value)
    );
    const name = el('bs-name').value.trim();
    const amount = Number(el('bs-amount').value);
    if (!ids.length && (name || amount)) {
      Toast.err('Tick what went into the made-ahead item, or clear its name and amount');
      return;
    }
    try {
      const d = await put(`/api/cocktails/${c.id}/batch`, {
        servings: Number(el('bs-servings').value),
        prep: ids.length
          ? { name, amount, units: el('bs-units').value, ingredient_ids: ids }
          : null,
      });
      c.batch.setup = d.data;
    } catch (e) {
      Toast.err(e.message);
      return;
    }
    Modal.close();
    this.setMode('drink');
  },
};

// ── Cocktails ──────────────────────────────────────────────────────────────

const Cocktails = {
  shelfOnly: true,
  sortBy: 'name',
  sortDir: 'asc',
  query: '',
  ingredientFilter: [],
  tagFilter: [],
  _allTags: [],
  _acHighlight: -1,
  currentId: null,
  currentData: null,
  _servings: 1,
  _cache: new Map(),
  _seq: 0,
  PER_PAGE: 500,
  MAX_PAGES: 20,

  // Reflect shelf-only state on both the toolbar and header toggles.
  _syncShelfToggles() {
    el('shelf-only-toggle').classList.toggle('shelf-active', this.shelfOnly);
    el('header-shelf-toggle').classList.toggle('shelf-active', this.shelfOnly);
  },

  toggleShelf() {
    this.shelfOnly = !this.shelfOnly;
    this._syncShelfToggles();
    this.load();
  },

  setSort(value) {
    const [field, dir] = value.split('-');
    this.sortBy = field;
    this.sortDir = dir;
    this.load();
  },

  addIngredient(ing) {
    if (this.ingredientFilter.some((f) => f.id === ing.id)) return;
    this.ingredientFilter.push(ing);
    this._renderChips();
    this._syncClearBtn();
    this.load();
  },

  removeIngredient(id) {
    this.ingredientFilter = this.ingredientFilter.filter((f) => f.id !== id);
    this._renderChips();
    this._syncClearBtn();
    this.load();
  },

  _renderChips() {
    el('ing-chips').innerHTML = this.ingredientFilter
      .map(
        (ing) =>
          `<span class="ing-chip">${escHtml(ing.name)}<button class="ing-chip-remove" onclick="Cocktails.removeIngredient(${ing.id})" title="Remove">×</button></span>`
      )
      .join('');
  },

  _syncClearBtn() {
    const hasFilters = this.ingredientFilter.length > 0 || this.tagFilter.length > 0;
    el('filter-clear-btn').classList.toggle('hidden', !hasFilters);
  },

  clearAllFilters() {
    this.ingredientFilter = [];
    this.tagFilter = [];
    this._renderChips();
    this._renderTagChips();
    this._syncClearBtn();
    this._syncTagBtn();
    this.load();
  },

  _selectIngredient(ing) {
    el('ing-filter-input').value = '';
    el('ing-autocomplete').classList.add('hidden');
    this._acHighlight = -1;
    this.addIngredient(ing);
  },

  async toggleTagModal() {
    if (!this._allTags.length) {
      try {
        const d = await get('/api/tags');
        const sorted = (d.data || []).sort((a, b) => a.name.localeCompare(b.name));
        const seen = new Set();
        this._allTags = sorted.filter((t) => {
          const key = t.name.toLowerCase();
          if (seen.has(key)) return false;
          seen.add(key);
          return true;
        });
      } catch (e) {
        Toast.show('Could not load tags: ' + e.message);
        return;
      }
    }
    const chips = this._allTags
      .map((t) => {
        const active = this.tagFilter.some((f) => f.id === t.id);
        return `<button class="tag-chip-toggle${active ? ' active' : ''}" onclick="Cocktails._toggleTag(${t.id})">${escHtml(t.name)}</button>`;
      })
      .join('');
    App.modal.open(
      'Filter by Style / Tag',
      `<div class="tag-chip-grid">${chips}</div>`,
      `<button class="btn btn-ghost btn-wide" onclick="Cocktails._clearTags(); App.modal.close()">Clear all</button>
       <button class="btn btn-primary btn-wide" onclick="App.modal.close()">Done</button>`
    );
  },

  _toggleTag(id) {
    const idx = this.tagFilter.findIndex((f) => f.id === id);
    if (idx >= 0) {
      this.tagFilter.splice(idx, 1);
    } else {
      const tag = this._allTags.find((t) => t.id === id);
      if (tag) this.tagFilter.push(tag);
    }
    // update chip state in-modal without closing
    document.querySelectorAll('.tag-chip-toggle').forEach((btn) => {
      const btnId = parseInt(btn.getAttribute('onclick').match(/\d+/)[0]);
      btn.classList.toggle(
        'active',
        this.tagFilter.some((f) => f.id === btnId)
      );
    });
    this._renderTagChips();
    this._syncTagBtn();
    this.load();
  },

  _renderTagChips() {
    el('tag-chips').innerHTML = this.tagFilter
      .map(
        (t) =>
          `<span class="tag-chip">${escHtml(t.name)}<button class="ing-chip-remove" onclick="Cocktails._toggleTag(${t.id})" title="Remove">×</button></span>`
      )
      .join('');
    this._syncClearBtn();
  },

  _clearTags() {
    this.tagFilter = [];
    this._renderTagChips();
    this._syncTagBtn();
    this.load();
  },

  _syncTagBtn() {
    const btn = el('tag-filter-btn');
    if (!btn) return;
    const n = this.tagFilter.length;
    btn.textContent = n ? `Tags (${n})` : 'Tags';
    btn.classList.toggle('shelf-active', n > 0);
  },

  _buildParams(page) {
    const params = { page, per_page: this.PER_PAGE };
    if (this.query) params['filter[name]'] = this.query;
    if (this.shelfOnly) params['filter[on_shelf]'] = true;
    if (this.ingredientFilter.length) {
      params['filter[ingredient_name][]'] = this.ingredientFilter.map((i) => i.name);
    }
    if (this.tagFilter.length) {
      params['filter[tag_id][]'] = this.tagFilter.map((t) => t.id);
    }
    if (this.sortBy === 'rating') {
      params['sort'] = this.sortDir === 'desc' ? '-average_rating,name' : 'average_rating,name';
    } else if (this.sortBy === 'date') {
      params['sort'] = this.sortDir === 'desc' ? '-created_at' : 'created_at';
    } else {
      params['sort'] = this.sortDir === 'desc' ? '-name' : 'name';
    }
    return params;
  },

  // Load the entire matching set — walk every page, then render at once.
  // A sequence guard discards results from a load that a newer one superseded.
  async load() {
    const seq = ++this._seq;
    const grid = el('cocktail-list');
    const empty = el('cocktail-empty');
    grid.innerHTML = '<div class="loading-row"><div class="spinner"></div></div>';
    this._updateCount(null);
    el('cocktail-off-shelf')?.classList.add('hidden');
    try {
      let items = [],
        page = 1,
        last = 1;
      do {
        const d = await get('/api/cocktails', this._buildParams(page));
        if (seq !== this._seq) return; // a newer load replaced this one
        items = items.concat(d.data || []);
        last = d.meta?.last_page || 1;
        page++;
      } while (page <= last && page <= this.MAX_PAGES);

      this._loadOffShelfCount(seq, items.length);

      if (!items.length) {
        grid.innerHTML = '';
        this._showEmpty();
        this._updateCount(0);
        return;
      }
      empty.classList.add('hidden');
      grid.innerHTML = items.map((c) => this._card(c)).join('');
      grid.scrollTop = 0;
      this._updateCount(items.length);
      this._loadShelfBadges(seq, items);
    } catch (e) {
      if (seq !== this._seq) return;
      grid.innerHTML = '';
      empty.classList.remove('hidden');
      empty.querySelector('p').textContent = e.message;
      this._updateCount(null);
    }
  },

  _isFiltered() {
    return !!(this.query || this.ingredientFilter.length || this.tagFilter.length);
  },

  // After a search, badge each card with whether the shelf covers it. List
  // items don't say, so ask for the same search limited to the shelf.
  async _loadShelfBadges(seq, items) {
    if (!this._isFiltered()) return;
    try {
      let shelfItems = this.shelfOnly ? items : [];
      if (!this.shelfOnly) {
        let page = 1,
          last = 1;
        do {
          const params = { ...this._buildParams(page), 'filter[on_shelf]': true };
          const d = await get('/api/cocktails', params);
          if (seq !== this._seq) return;
          shelfItems = shelfItems.concat(d.data || []);
          last = d.meta?.last_page || 1;
          page++;
        } while (page <= last && page <= this.MAX_PAGES);
      }
      this._addShelfBadges(el('cocktail-list'), new Set(shelfItems.map((c) => c.id)));
    } catch (e) {
      /* silent — no badge is better than a wrong one */
    }
  },

  _addShelfBadges(grid, makeable) {
    grid.querySelectorAll('.cocktail-card').forEach((card) => {
      const can = makeable.has(Number(card.dataset.id));
      card
        .querySelector('.cocktail-thumb-wrap')
        .insertAdjacentHTML(
          'beforeend',
          `<span class="card-shelf-badge ${can ? 'can-make' : 'cannot-make'}">${can ? '✓ Can make' : '✕ Missing'}</span>`
        );
    });
  },

  // With Shelf only on, tell the user how many more matches it is hiding.
  async _loadOffShelfCount(seq, shown) {
    if (!this.shelfOnly || !this._isFiltered()) return;
    try {
      const params = { ...this._buildParams(1), per_page: 1 };
      delete params['filter[on_shelf]'];
      const d = await get('/api/cocktails', params);
      if (seq !== this._seq) return;
      const n = (d.meta?.total || 0) - shown;
      if (n <= 0) return;
      el('cocktail-off-shelf-text').textContent =
        `${n} ${shown ? 'more ' : ''}${n === 1 ? 'match' : 'matches'} not on your shelf`;
      el('cocktail-off-shelf').classList.remove('hidden');
    } catch (e) {
      /* silent — the shelf results still stand on their own */
    }
  },

  _showEmpty() {
    const empty = el('cocktail-empty');
    empty.classList.remove('hidden');
    empty.querySelector('p').textContent =
      this.shelfOnly && !this._isFiltered()
        ? 'Nothing you can make yet. Add ingredients to your shelf, or turn off Shelf only to see the whole book.'
        : this.shelfOnly
          ? 'Nothing on your shelf matches these filters.'
          : 'No cocktails match these filters.';
  },

  _updateCount(n) {
    const c = el('cocktail-count');
    if (!c) return;
    c.textContent = n == null ? '' : n === 1 ? '1 recipe' : `${n} recipes`;
  },

  _card(c) {
    const fav = c.is_favorited ? '<span class="card-fav-badge">★</span>' : '';
    let ingFull;
    if (c.ingredients?.length) {
      ingFull = c.ingredients
        .filter((i) => !i.optional)
        .map((i) => escHtml(i.ingredient?.name || ''))
        .filter(Boolean)
        .join(' · ');
    } else {
      ingFull = (c.short_ingredients || []).map(escHtml).join(' · ');
    }
    const ingNames =
      ingFull.length > 100 ? ingFull.slice(0, 100).replace(/ ·[^·]*$/, '') + ' …' : ingFull;
    // The cocktail list includes images + ratings, so render them inline.
    // Callers whose payload lacks those relations (Favorites) instead emit
    // slots that _enrichCards backfills from a detail fetch. We key off the
    // relation being a real array/object — not mere key presence — so a
    // null relation still falls back to the slot rather than rendering blank.
    const img = c.images?.[0];
    const thumb = img
      ? `<img class="card-thumb" loading="lazy" alt="" src="${escHtml(img.thumb_url || `/api/images/${img.id}/thumb`)}">`
      : Array.isArray(c.images)
        ? '<div class="card-thumb-empty"></div>'
        : `<div class="card-thumb-slot" id="cthumb-${c.id}"></div>`;
    let rating;
    if (c.rating && typeof c.rating === 'object') {
      const avg = c.rating.average || 0;
      if (avg > 0) {
        const full = Math.round(avg);
        rating =
          `<div class="card-rating"><span class="rating-stars">${'★'.repeat(full)}${'☆'.repeat(5 - full)}</span>` +
          `<span class="rating-num">${avg.toFixed(1)}</span></div>`;
      } else {
        rating = '<div class="card-rating"></div>';
      }
    } else {
      rating = `<div class="card-rating" id="crating-${c.id}"></div>`;
    }
    return `<div class="card cocktail-card" data-id="${c.id}" onclick="App.cocktails.open(${c.id})">
      <div class="cocktail-thumb-wrap">
        ${thumb}
        ${fav}
      </div>
      <div class="cocktail-card-body">
        <div class="card-name">${escHtml(c.name)}</div>
        ${ingNames ? `<div class="card-ings">${ingNames}</div>` : ''}
        ${rating}
      </div>
    </div>`;
  },

  // Backfill thumbnails + ratings for cards rendered from payloads that lack
  // the images/ratings relations (Favorites). One detail fetch per card,
  // memoised in _cache. The primary cocktail list never needs this.
  async _enrichCards(items) {
    await Promise.all(
      items.map(async (c) => {
        try {
          const cached = this._cache.get(c.id);
          const data = cached ?? (await get(`/api/cocktails/${c.id}`)).data;
          if (!cached) this._cache.set(c.id, data);

          const thumbSlot = el(`cthumb-${c.id}`);
          if (thumbSlot) {
            if (data.images?.[0]) {
              const im = document.createElement('img');
              im.src = data.images[0].thumb_url || `/api/images/${data.images[0].id}/thumb`;
              im.className = 'card-thumb';
              im.loading = 'lazy';
              thumbSlot.replaceWith(im);
            } else {
              thumbSlot.className = 'card-thumb-empty';
            }
          }

          const ratingSlot = el(`crating-${c.id}`);
          if (ratingSlot && data.rating?.average > 0) {
            const avg = data.rating.average;
            const full = Math.round(avg);
            ratingSlot.innerHTML =
              `<span class="rating-stars">${'★'.repeat(full)}${'☆'.repeat(5 - full)}</span>` +
              `<span class="rating-num">${avg.toFixed(1)}</span>`;
          }
        } catch (e) {
          /* silent — card just stays without image/rating */
        }
      })
    );
  },

  async open(id) {
    this.currentId = id;
    this._servings = 1;
    Nav.go('detail');
    el('detail-title').textContent = '…';

    // Show cached data immediately while we refresh in background
    const cached = this._cache.get(id);
    if (cached) {
      this.currentData = cached;
      this._renderDetail(cached);
    } else {
      el('detail-body').innerHTML = '<div class="loading-row"><div class="spinner"></div></div>';
    }

    // Always re-fetch cocktail + shelf in parallel for accurate availability
    try {
      const [, cocktailResp] = await Promise.all([
        State.loadShelfIds(),
        get(`/api/cocktails/${id}`),
      ]);
      const data = cocktailResp.data;
      this.currentData = data;
      this._cache.set(id, data);
      if (this.currentId === id) this._renderDetail(data);
    } catch (e) {
      if (!cached)
        el('detail-body').innerHTML = `<p style="color:#f87171">${escHtml(e.message)}</p>`;
    }
  },

  toggleUnit() {
    UnitPref.toggle();
    el('unit-toggle-btn').textContent = UnitPref.get();
    if (this.currentData) this._renderDetail(this.currentData);
  },

  setServings(n) {
    if (n < 1) return;
    this._servings = n;
    if (this.currentData) this._renderDetail(this.currentData);
  },

  _renderDetail(c) {
    el('detail-title').textContent = c.name;
    el('detail-fav-btn').textContent = c.is_favorited ? '★' : '☆';
    el('unit-toggle-btn').textContent = UnitPref.get();

    const s = this._servings;
    const stepper = `<div class="servings-stepper">
      <button class="servings-btn" onclick="App.cocktails.setServings(${s - 1})" ${s <= 1 ? 'disabled' : ''}>−</button>
      <span class="servings-count">${s}×</span>
      <button class="servings-btn" onclick="App.cocktails.setServings(${s + 1})">+</button>
    </div>`;

    const shelfDot = (i) => {
      const onShelf = isOnShelf(i.ingredient_id ?? i.ingredient?.id, i.ingredient);
      return `<span class="ing-dot ${onShelf ? 'ing-dot-on' : 'ing-dot-off'}" title="${onShelf ? 'On shelf' : 'Not on shelf'}"></span>`;
    };
    const perDrink = BatchView.isPerDrink(c) ? BatchView.split(c) : null;
    const pourRows = (perDrink?.pour || [])
      .map(
        (p) => `<div class="ingredient-row">
        ${p.line ? shelfDot(p.line) : '<span class="ing-dot ing-dot-on" title="Made ahead"></span>'}
        <span class="ing-amount">${BatchView._fmt(p.ml * s)}</span>
        <span class="ing-name">${escHtml(p.name)}${p.note ? `<span class="ing-note">${escHtml(p.note)}</span>` : ''}</span>
      </div>`
      )
      .join('');

    const rows = (perDrink ? perDrink.whole : c.ingredients || [])
      .map((i) => {
        const dot = shelfDot(i);
        const scaled =
          i.amount && !isNaN(parseFloat(i.amount))
            ? parseFloat(i.amount) * (perDrink ? 1 : s)
            : i.amount;
        const { amount: amt, unit: unt } = UnitPref.convert(scaled, i.units);
        const amtStr = i.amount ? `${amt} ${unt}`.trim() : '';
        const note = i.note ? `<span class="ing-note">${escHtml(i.note)}</span>` : '';
        return `<div class="ingredient-row">
        ${dot}
        <span class="ing-amount">${escHtml(amtStr)}</span>
        <span class="ing-name">${escHtml(i.name || i.ingredient?.name || '')}${note}</span>
      </div>`;
      })
      .join('');
    const ings =
      pourRows +
      (perDrink && rows ? '<h4 class="batch-whole">For the whole batch</h4>' : '') +
      rows;

    const tags = (c.tags || [])
      .map((t) => `<span class="tag">${escHtml(t.name || t)}</span>`)
      .join('');

    const userRating = c.rating?.user_rating ?? 0;
    const avgRating = c.rating?.average ?? 0;
    const displayStars = userRating || Math.round(avgRating);
    const starsHtml = [1, 2, 3, 4, 5]
      .map(
        (n) =>
          `<span class="detail-rating-star ${n <= displayStars ? 'active' : ''}" onclick="App.cocktails.rate(${c.id},${n})">${n <= displayStars ? '★' : '☆'}</span>`
      )
      .join('');

    const hasImage = !!c.images?.[0];

    const metaSection = `
      <div class="detail-section" style="margin-bottom:0">
        <h3>Description</h3>
        <div class="detail-meta">
          ${c.glass ? `<span><strong>Glass:</strong> ${escHtml(c.glass.name || c.glass)}</span>` : ''}
          ${c.method ? `<span><strong>Method:</strong> ${escHtml(c.method.name || c.method)}</span>` : ''}
          ${c.abv ? `<span><strong>ABV:</strong> ${escHtml(c.abv)}%</span>` : ''}
          <span><strong>Rating:</strong> <span class="meta-stars">${starsHtml}${avgRating > 0 ? `<span class="detail-rating-avg">avg ${avgRating.toFixed(1)}</span>` : ''}</span></span>
        </div>
        ${tags ? `<div class="card-tags">${tags}</div>` : ''}
        ${c.description ? `<p class="detail-instructions" style="margin-top:12px">${escHtml(c.description)}</p>` : ''}
      </div>`;

    const ingsSection = `
      <div class="detail-section">
        <div class="detail-section-header"><h3>Ingredients</h3>${stepper}</div>
        ${BatchView.controls(c)}
        ${ings || '<p style="color:var(--text-dim)">None listed</p>'}
      </div>`;

    const topContent = hasImage
      ? `<div class="detail-main">
           <img class="detail-image-main" src="/api/images/${c.images[0].id}/thumb" alt="${escHtml(c.name)}">
           <div class="detail-main-right">${metaSection}${ingsSection}</div>
         </div>`
      : `${metaSection}${ingsSection}`;

    el('detail-body').innerHTML = `
      ${window.KIOSK ? '' : '<div id="detail-menu-row" class="detail-menu-row"></div>'}
      ${topContent}
      ${c.instructions ? `<div class="detail-section"><h3>Instructions</h3><p class="detail-instructions">${escHtml(c.instructions)}</p></div>` : ''}
      ${c.garnish ? `<div class="detail-section"><h3>Garnish</h3><p class="detail-instructions">${escHtml(c.garnish)}</p></div>` : ''}
    `;
    this._syncMenuBtn();
  },

  // Holiday menu button: the phone UI only (the kiosk renders no row for it).
  _menu: null,
  _menuFetched: false, // once per page load; the Holiday Menu dialog refreshes it

  async _loadMenu() {
    this._menuFetched = true;
    try {
      this._menu = await get('/api/menu');
    } catch (e) {
      this._menu = null; // not an admin or moderator (or BA is down): no pill
    }
    this._syncMenuBtn();
  },

  _syncMenuBtn() {
    const row = el('detail-menu-row');
    if (!row) return;
    if (!this._menuFetched) {
      this._loadMenu();
      return;
    }
    const col = this._menu?.menu;
    const icon = (name) => `<span class="material-symbols-rounded">${name}</span>`;
    if (!col) {
      row.innerHTML = '';
      return;
    }
    const on = col.cocktail_ids.includes(this.currentId);
    row.innerHTML = `<button class="btn ${on ? 'btn-primary' : 'btn-ghost'} menu-pill" onclick="App.cocktails.toggleMenu()" title="${on ? 'Tap to take it off the menu' : ''}">
      ${icon(on ? 'check' : 'add')} ${on ? 'On' : 'Add to'} “${escHtml(col.title)}”</button>`;
  },

  async toggleMenu() {
    const col = this._menu?.menu;
    if (!col || !this.currentId) return;
    const on = !col.cocktail_ids.includes(this.currentId);
    try {
      const state = await post('/api/menu/cocktails', {
        cocktail_id: this.currentId,
        on,
        public_base: location.origin,
      });
      this._menu = state;
      this._syncMenuBtn();
      if (state.publish_error) Toast.err(state.publish_error);
      else Toast.show(on ? `Added to “${col.title}”` : `Removed from “${col.title}”`);
    } catch (e) {
      Toast.err(e.message);
    }
  },

  async toggleFav() {
    if (!this.currentId) return;
    try {
      await post(`/api/cocktails/${this.currentId}/toggle-favorite`);
      const btn = el('detail-fav-btn');
      const nowFav = btn.textContent === '☆';
      btn.textContent = nowFav ? '★' : '☆';
      if (this.currentData) this.currentData.is_favorited = nowFav;
      if (this._cache.has(this.currentId)) this._cache.get(this.currentId).is_favorited = nowFav;
      const wrap = qs(`.cocktail-card[data-id="${this.currentId}"] .cocktail-thumb-wrap`);
      if (wrap) {
        const badge = wrap.querySelector('.card-fav-badge');
        if (nowFav && !badge) {
          const b = document.createElement('span');
          b.className = 'card-fav-badge';
          b.textContent = '★';
          wrap.appendChild(b);
        } else if (!nowFav && badge) {
          badge.remove();
        }
      }
      Toast.show(nowFav ? 'Added to favorites' : 'Removed from favorites');
    } catch (e) {
      Toast.err(e.message);
    }
  },

  async rate(id, stars) {
    if ((this.currentData?.rating?.user_rating ?? 0) === stars) {
      return this.clearRate(id);
    }
    try {
      await post(`/api/cocktails/${id}/ratings`, { rating: stars });
      await this._refreshRating(id, stars);
      Toast.show(`Rated ${stars} ★`);
    } catch (e) {
      Toast.err(e.message);
    }
  },

  async clearRate(id) {
    try {
      await del(`/api/cocktails/${id}/ratings`);
      await this._refreshRating(id, 0);
      Toast.show('Rating cleared');
    } catch (e) {
      Toast.err(e.message);
    }
  },

  async _refreshRating(id, userRating) {
    const fresh = await get(`/api/cocktails/${id}`);
    const rating = fresh.data?.rating || {};
    rating.user_rating = userRating;
    if (this.currentData) this.currentData.rating = rating;
    if (this._cache.has(id)) this._cache.get(id).rating = rating;

    const avgRating = rating.average ?? 0;
    const displayStars = userRating || Math.round(avgRating);
    document.querySelectorAll('#detail-body .detail-rating-star').forEach((s, i) => {
      const filled = i + 1 <= displayStars;
      s.textContent = filled ? '★' : '☆';
      s.classList.toggle('active', filled);
    });
    const avgEl = qs('#detail-body .detail-rating-avg');
    if (avgEl) {
      avgEl.textContent = avgRating > 0 ? `avg ${avgRating.toFixed(1)}` : '';
    } else if (avgRating > 0) {
      qs('#detail-body .detail-rating-row')?.insertAdjacentHTML(
        'beforeend',
        `<span class="detail-rating-avg">avg ${avgRating.toFixed(1)}</span>`
      );
    }
    const ratingSlot = el(`crating-${id}`);
    if (ratingSlot) {
      const cardStars = Math.round(avgRating);
      ratingSlot.innerHTML =
        cardStars > 0
          ? `<span class="rating-stars">${'★'.repeat(cardStars)}${'☆'.repeat(5 - cardStars)}</span><span class="rating-num">${avgRating.toFixed(1)}</span>`
          : '';
    }
  },

  _formIngredients: [],
  _glasses: null,
  _methods: null,

  editCurrent() {
    if (this.currentData) this.showEdit(this.currentData);
  },

  showCreate() {
    this._showForm(null);
  },

  showEdit(c) {
    this._showForm(c);
  },

  async _showForm(c) {
    Modal.open(
      c ? `Edit: ${c.name}` : 'New Cocktail',
      '<div class="loading-row"><div class="spinner"></div></div>',
      ''
    );

    if (!this._glasses) {
      try {
        const d = await get('/api/glasses');
        this._glasses = d.data || [];
      } catch {
        this._glasses = [];
      }
    }
    if (!this._methods) {
      try {
        const d = await get('/api/methods');
        this._methods = d.data || [];
      } catch {
        this._methods = [];
      }
    }

    this._formIngredients = (c?.ingredients || []).map((i, idx) => ({
      ingredient_id: i.ingredient?.id,
      name: i.ingredient?.name || i.name || '',
      amount: i.amount != null ? String(i.amount) : '',
      units: i.units || (i.amount != null ? 'whole' : ''),
      note: i.note || '',
      optional: !!i.optional,
      sort: i.sort ?? idx + 1,
    }));

    const title = c ? `Edit: ${c.name}` : 'New Cocktail';
    Modal.open(
      title,
      `<div class="form-group"><label class="form-label">Name *</label>
        <input class="text-input" id="cf-name" value="${escHtml(c?.name || '')}" placeholder="Cocktail name"></div>
      <div class="form-row">
        <div class="form-group"><label class="form-label">Glass</label>
          <select class="text-input" id="cf-glass">
            <option value="">— none —</option>
            ${this._glasses.map((g) => `<option value="${g.id}" ${c?.glass?.id === g.id ? 'selected' : ''}>${escHtml(g.name)}</option>`).join('')}
          </select></div>
        <div class="form-group"><label class="form-label">Method</label>
          <select class="text-input" id="cf-method">
            <option value="">— none —</option>
            ${this._methods.map((m) => `<option value="${m.id}" ${c?.method?.id === m.id ? 'selected' : ''}>${escHtml(m.name)}</option>`).join('')}
          </select></div>
      </div>
      <div class="form-group"><label class="form-label">Instructions</label>
        <textarea class="text-input" id="cf-instructions">${escHtml(c?.instructions || '')}</textarea></div>
      <div class="form-group"><label class="form-label">Garnish</label>
        <input class="text-input" id="cf-garnish" value="${escHtml(c?.garnish || '')}" placeholder="Optional garnish"></div>
      <div class="form-group"><label class="form-label">Tags (comma-separated)</label>
        <input class="text-input" id="cf-tags" value="${escHtml((c?.tags || []).map((t) => t.name || t).join(', '))}"></div>
      <datalist id="cf-units-list">
        <option value="oz"></option><option value="ml"></option><option value="cl"></option>
        <option value="dashes"></option><option value="barspoon"></option>
        <option value="drops"></option><option value="topup"></option><option value="leaves"></option>
        <option value="whole"></option>
      </datalist>
      <div class="form-group">
        <label class="form-label">Ingredients</label>
        <div id="cf-ing-list"></div>
        <div class="cf-ing-search-wrap">
          <input type="text" id="cf-ing-search" class="text-input" placeholder="Search to add ingredient…" autocomplete="off">
          <ul id="cf-ing-ac" class="autocomplete-list hidden"></ul>
        </div>
      </div>
      ${ImageField.html('cf', {
        images: c?.images,
        alt: c?.name || '',
        transparent: false,
        buildPrompt: () => this._imagePrompt(),
      })}`,
      `${c ? `<button class="btn btn-ghost" style="color:var(--accent);margin-right:auto" onclick="App.modal.close();App.cocktails.deleteCurrent()">Delete</button>` : ''}
       <button class="btn btn-ghost" onclick="App.modal.close()">Cancel</button>
       <button class="btn btn-primary" onclick="App.cocktails._submitForm(${c?.id || 'null'})">${c ? 'Save' : 'Create'}</button>`
    );
    this._renderFormIngredients();
    this._wireFormIngSearch();
    if (c) el('cf-ai-prompt').value = this._imagePrompt();
    el('cf-name').focus();
  },

  // The cocktail template filled from the form's current values.
  _imagePrompt() {
    this._collectFormIngData();
    const glass = el('cf-glass');
    return AiImage.render('cocktail', {
      name: el('cf-name').value.trim(),
      glass: glass.value ? glass.selectedOptions[0].text : '',
      ingredients: this._formIngredients
        .map((i) => i.name)
        .filter(Boolean)
        .join(', '),
      garnish: el('cf-garnish').value.trim(),
    });
  },

  _renderFormIngredients() {
    const list = el('cf-ing-list');
    if (!list) return;
    if (!this._formIngredients.length) {
      list.innerHTML = '<p class="cf-ing-empty">No ingredients yet — search below to add.</p>';
      return;
    }
    list.innerHTML = this._formIngredients
      .map(
        (ing) => `
      <div class="cf-ing-row" data-ingid="${ing.ingredient_id}">
        <div class="cf-ing-row-name">
          <span class="cf-ing-handle material-symbols-rounded">drag_indicator</span>
          <button type="button" class="cf-ing-name-text cf-ing-swap" onclick="App.cocktails._startSwap(this, ${ing.ingredient_id})" title="Swap ingredient">${escHtml(ing.name)}<span class="material-symbols-rounded">swap_horiz</span></button>
          <button class="cf-ing-remove" onclick="App.cocktails._removeFormIng(${ing.ingredient_id})" title="Remove">×</button>
        </div>
        <div class="cf-ing-row-fields">
          <input class="text-input cf-ing-amount" value="${escHtml(ing.amount)}" placeholder="Amt">
          <input class="text-input cf-ing-unit"   value="${escHtml(ing.units)}"  placeholder="Unit" list="cf-units-list">
          <input class="text-input cf-ing-note"   value="${escHtml(ing.note)}"   placeholder="Note">
          <label class="cf-ing-opt-label"><input class="cf-ing-opt-check" type="checkbox" ${ing.optional ? 'checked' : ''}> Opt</label>
        </div>
      </div>`
      )
      .join('');

    if (typeof Sortable !== 'undefined') {
      Sortable.create(list, {
        handle: '.cf-ing-handle',
        animation: 150,
        onEnd: () => {
          this._collectFormIngData();
          const newOrder = [...list.querySelectorAll('.cf-ing-row')].map((row) =>
            this._formIngredients.find((f) => f.ingredient_id === parseInt(row.dataset.ingid))
          );
          this._formIngredients = newOrder;
        },
      });
    }
  },

  _collectFormIngData() {
    document.querySelectorAll('#cf-ing-list .cf-ing-row').forEach((row) => {
      const ing = this._formIngredients.find(
        (f) => f.ingredient_id === parseInt(row.dataset.ingid)
      );
      if (!ing) return;
      ing.amount = row.querySelector('.cf-ing-amount').value.trim();
      ing.units = row.querySelector('.cf-ing-unit').value.trim();
      ing.note = row.querySelector('.cf-ing-note').value.trim();
      ing.optional = row.querySelector('.cf-ing-opt-check').checked;
    });
  },

  _addFormIng(ing) {
    this._collectFormIngData();
    if (this._formIngredients.some((f) => f.ingredient_id === ing.id)) return;
    this._formIngredients.push({
      ingredient_id: ing.id,
      name: ing.name,
      amount: '',
      units: 'oz',
      note: '',
      optional: false,
    });
    this._renderFormIngredients();
    el('cf-ing-search').value = '';
    el('cf-ing-ac').classList.add('hidden');
    el('cf-ing-search').focus();
  },

  _removeFormIng(ingId) {
    this._collectFormIngData();
    this._formIngredients = this._formIngredients.filter((f) => f.ingredient_id !== ingId);
    this._renderFormIngredients();
  },

  // Swap a row's ingredient in place, keeping amount/units/note/order.
  _startSwap(btn, ingId) {
    this._collectFormIngData();
    const ing = this._formIngredients.find((f) => f.ingredient_id === ingId);
    if (!ing) return;
    IngredientPicker.open(btn, {
      name: ing.name,
      placeholder: `Swap ${ing.name} for…`,
      exclude: (id) => this._formIngredients.some((f) => f.ingredient_id === id),
      onPick: (m) => {
        ing.ingredient_id = m.id;
        ing.name = m.name;
        this._renderFormIngredients();
      },
    });
  },

  _wireFormIngSearch() {
    const input = el('cf-ing-search');
    const ac = el('cf-ing-ac');
    if (!input) return;

    const showAc = async (q) => {
      try {
        const params = { per_page: 20, sort: 'name' };
        if (q) params['filter[name]'] = q;
        const d = await get('/api/ingredients', params);
        const items = (d.data || []).filter(
          (i) => !this._formIngredients.some((f) => f.ingredient_id === i.id)
        );
        ac.innerHTML = '';
        if (!items.length) {
          ac.classList.add('hidden');
          return;
        }
        items.forEach((ing) => {
          const li = document.createElement('li');
          li.className = 'autocomplete-item';
          li.innerHTML = `<span>${escHtml(ing.name)}</span>`;
          li.addEventListener('mousedown', (e) => {
            e.preventDefault();
            this._addFormIng({ id: ing.id, name: ing.name });
          });
          ac.appendChild(li);
        });
        ac.classList.remove('hidden');
      } catch (e) {
        /* silent */
      }
    };

    input.addEventListener('focus', () => showAc(input.value.trim()));
    input.addEventListener(
      'input',
      debounce(() => showAc(input.value.trim()), 250)
    );
    input.addEventListener('blur', () => setTimeout(() => ac.classList.add('hidden'), 150));
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        ac.classList.add('hidden');
        input.blur();
      }
    });
  },

  async _submitForm(id) {
    const name = el('cf-name').value.trim();
    if (!name) {
      Toast.err('Name is required');
      return;
    }
    this._collectFormIngData();
    const noUnit = this._formIngredients.find((i) => !i.units);
    if (noUnit) {
      Toast.err(`${noUnit.name} needs a unit (e.g. whole)`);
      return;
    }
    const glassVal = el('cf-glass').value;
    const methodVal = el('cf-method').value;
    const body = {
      name,
      glass_id: glassVal ? parseInt(glassVal) : null,
      cocktail_method_id: methodVal ? parseInt(methodVal) : null,
      instructions: el('cf-instructions').value.trim(),
      garnish: el('cf-garnish').value.trim(),
      tags: el('cf-tags')
        .value.split(',')
        .map((t) => t.trim())
        .filter(Boolean),
      ingredients: this._formIngredients.map((ing, idx) => ({
        ingredient_id: ing.ingredient_id,
        amount: ing.amount !== '' ? parseFloat(ing.amount) || ing.amount : null,
        units: ing.units || null,
        note: ing.note || null,
        optional: ing.optional,
        sort: idx + 1,
      })),
    };
    let imageId;
    try {
      imageId = await ImageField.upload('cf');
    } catch (e) {
      Toast.err(e.message);
      return;
    }
    // Only send images when replacing, so ordinary edits keep the current one.
    if (imageId) body.images = [imageId];
    const oldIds = ImageField.existingIds('cf');
    let newId = id;
    try {
      if (id) {
        await put(`/api/cocktails/${id}`, body);
      } else {
        newId = (await post('/api/cocktails', body)).data?.id;
      }
    } catch (e) {
      Toast.err(e.message);
      if (imageId) del(`/api/images/${imageId}`).catch(() => {}); // don't orphan the upload
      return;
    }
    // Old images go only after a successful save, so a failed one loses nothing.
    if (imageId) await Promise.allSettled(oldIds.map((oid) => del(`/api/images/${oid}`)));
    Toast.show(id ? 'Cocktail updated' : 'Cocktail created');
    if (id) this._cache.delete(id);
    if (!id || imageId) this.load();
    if (newId) this.open(newId);
    Modal.close();
  },

  async deleteCurrent() {
    if (!this.currentId) return;
    if (!confirm(`Delete "${this.currentData?.name}"?`)) return;
    try {
      await del(`/api/cocktails/${this.currentId}`);
      Toast.show('Deleted');
      Nav.go('cocktails');
      this.load();
    } catch (e) {
      Toast.err(e.message);
    }
  },
};

// ── Favorites ──────────────────────────────────────────────────────────────

const Favorites = {
  shelfOnly: false,
  sortBy: 'name',
  sortDir: 'asc',
  _allItems: [],
  _seq: 0,

  toggleShelf() {
    this.shelfOnly = !this.shelfOnly;
    el('fav-shelf-toggle').classList.toggle('shelf-active', this.shelfOnly);
    el('header-fav-shelf-toggle').classList.toggle('shelf-active', this.shelfOnly);
    this._render();
  },

  setSort(value) {
    const [field, dir] = value.split('-');
    this.sortBy = field;
    this.sortDir = dir;
    this._render();
  },

  async load() {
    const grid = el('favorites-list');
    grid.innerHTML = '<div class="loading-row"><div class="spinner"></div></div>';
    try {
      const d = await get('/api/favorites');
      this._allItems = (d.data || []).map((c) => ({ ...c, is_favorited: true }));
      await this._render();
    } catch (e) {
      grid.innerHTML = '';
      el('favorites-empty').classList.remove('hidden');
      el('favorites-empty').querySelector('p').textContent = e.message;
    }
  },

  // Ids of every cocktail the shelf covers.
  async _makeableIds() {
    const ids = new Set();
    let page = 1,
      last = 1;
    do {
      const d = await get('/api/cocktails', { 'filter[on_shelf]': true, per_page: 500, page });
      (d.data || []).forEach((c) => ids.add(c.id));
      last = d.meta?.last_page || 1;
      page++;
    } while (page <= last);
    return ids;
  },

  // A sequence guard stops a render that a newer one superseded.
  async _render() {
    const seq = ++this._seq;
    const grid = el('favorites-list');
    const empty = el('favorites-empty');
    let items = [...this._allItems];
    const makeable = items.length ? this._makeableIds() : null;

    if (this.shelfOnly && items.length) {
      try {
        const shelfIds = await makeable;
        items = items.filter((c) => shelfIds.has(c.id));
      } catch (e) {
        /* fall back to unfiltered on error */
      }
      if (seq !== this._seq) return;
    }

    if (!items.length) {
      grid.innerHTML = '';
      empty.querySelector('p').textContent = this.shelfOnly
        ? 'No favorites on your shelf.'
        : 'No favorites yet. Star a cocktail to save it here.';
      empty.classList.remove('hidden');
      return;
    }

    if (this.sortBy === 'name') {
      items.sort((a, b) =>
        this.sortDir === 'asc' ? a.name.localeCompare(b.name) : b.name.localeCompare(a.name)
      );
    }

    empty.classList.add('hidden');
    grid.innerHTML = items.map((c) => Cocktails._card(c)).join('');
    // Badge when the ids arrive; no badge is better than a wrong one.
    makeable
      .then((ids) => {
        if (seq === this._seq) Cocktails._addShelfBadges(grid, ids);
      })
      .catch(() => {});

    await Cocktails._enrichCards(items);
    if (seq !== this._seq) return;

    if (this.sortBy === 'rating') {
      const cards = [...grid.children];
      cards.sort((a, b) => {
        const rA = Cocktails._cache.get(parseInt(a.dataset.id))?.rating?.average ?? 0;
        const rB = Cocktails._cache.get(parseInt(b.dataset.id))?.rating?.average ?? 0;
        const rCmp = this.sortDir === 'desc' ? rB - rA : rA - rB;
        if (rCmp !== 0) return rCmp;
        return (a.querySelector('.card-name')?.textContent ?? '').localeCompare(
          b.querySelector('.card-name')?.textContent ?? ''
        );
      });
      grid.innerHTML = '';
      cards.forEach((c) => grid.appendChild(c));
    }
  },
};

// ── Ingredients ────────────────────────────────────────────────────────────

const Ingredients = {
  query: '',
  sortBy: 'name',
  sortDir: 'asc',
  _cache: new Map(),
  _shelfState: new Map(),
  _cartState: new Map(),
  _seq: 0,
  PER_PAGE: 500,
  MAX_PAGES: 20,

  setSort(value) {
    const [field, dir] = value.split('-');
    this.sortBy = field;
    this.sortDir = dir;
    this.load();
  },

  _buildParams(page) {
    const params = { page, per_page: this.PER_PAGE };
    if (this.query) params['filter[name]'] = this.query;
    params['sort'] =
      this.sortBy === 'name'
        ? this.sortDir === 'desc'
          ? '-name'
          : 'name'
        : this.sortDir === 'desc'
          ? `-${this.sortBy},name`
          : `${this.sortBy},name`;
    return params;
  },

  // Load every matching ingredient (walk all pages), then render at once.
  async load() {
    const seq = ++this._seq;
    const grid = el('ingredient-list');
    const empty = el('ingredient-empty');
    grid.innerHTML = '<div class="loading-row"><div class="spinner"></div></div>';
    this._updateCount(null);
    try {
      let items = [],
        page = 1,
        last = 1;
      do {
        const d = await get('/api/ingredients', this._buildParams(page));
        if (seq !== this._seq) return; // a newer load replaced this one
        items = items.concat(d.data || []);
        last = d.meta?.last_page || 1;
        page++;
      } while (page <= last && page <= this.MAX_PAGES);

      if (!items.length) {
        grid.innerHTML = '';
        empty.classList.remove('hidden');
        empty.querySelector('p').textContent = this.query
          ? 'No ingredients match your search.'
          : 'No ingredients found.';
        this._updateCount(0);
        return;
      }
      empty.classList.add('hidden');
      items.forEach((i) => {
        this._shelfState.set(i.id, !!i.in_bar_shelf);
        this._cartState.set(i.id, !!i.in_shopping_list);
        if (i.in_bar_shelf) State.shelfIds.add(i.id);
      });
      grid.innerHTML = items.map((i) => this._card(i)).join('');
      grid.scrollTop = 0;
      this._updateCount(items.length);
    } catch (e) {
      if (seq !== this._seq) return;
      grid.innerHTML = '';
      empty.classList.remove('hidden');
      empty.querySelector('p').textContent = e.message;
      this._updateCount(null);
    }
  },

  _updateCount(n) {
    const c = el('ingredient-count');
    if (!c) return;
    c.textContent = n == null ? '' : n === 1 ? '1 ingredient' : `${n} ingredients`;
  },

  _card(i) {
    const onShelf = this._shelfState.get(i.id);
    const inCart = this._cartState.get(i.id);
    const img = i.images?.[0];
    const thumb = img
      ? `<img class="card-thumb" loading="lazy" alt="" src="${escHtml(img.thumb_url || `/api/images/${img.id}/thumb`)}">`
      : '<div class="card-thumb-empty"></div>';
    return `<div class="card row-layout" onclick="if(!event.target.closest('.ing-actions')) App.ingredients.showEdit(${i.id})">
      <div class="ing-thumb-wrap">${thumb}</div>
      <div class="card-content">
        <div class="card-name">${escHtml(i.name)}</div>
        ${i.strength ? `<div class="card-sub">${i.strength}% ABV</div>` : ''}
        <div class="ing-actions">
          <button class="ing-action-btn ${onShelf ? 'shelf-active' : ''}" id="ishelf-${i.id}"
            onclick="App.ingredients.toggleShelf(${i.id})"
            title="${onShelf ? 'Remove from bar shelf' : 'Add to bar shelf'}">
            ${onShelf ? '✓ shelf' : '+ shelf'}
          </button>
          <button class="ing-action-btn ${inCart ? 'cart-active' : ''}" id="icart-${i.id}"
            onclick="App.ingredients.toggleCart(${i.id})"
            title="${inCart ? 'Remove from shopping list' : 'Add to shopping list'}">
            ${inCart ? '✓ list' : '+ list'}
          </button>
        </div>
      </div>
    </div>`;
  },

  async toggleShelf(id) {
    const onShelf = this._shelfState.get(id);
    try {
      if (onShelf) {
        await post('/api/shelf/batch-delete', { ingredients: [id] });
        State.shelfIds.delete(id);
        this._shelfState.set(id, false);
      } else {
        await post('/api/shelf/batch', { ingredients: [id] });
        State.shelfIds.add(id);
        this._shelfState.set(id, true);
      }
      const btn = el(`ishelf-${id}`);
      if (btn) {
        const now = !onShelf;
        btn.textContent = now ? '✓ shelf' : '+ shelf';
        btn.className = 'ing-action-btn' + (now ? ' shelf-active' : '');
        btn.title = now ? 'Remove from bar shelf' : 'Add to bar shelf';
      }
      Toast.show(onShelf ? 'Removed from shelf' : 'Added to shelf');
    } catch (e) {
      Toast.err(e.message);
    }
  },

  async toggleCart(id) {
    const inCart = this._cartState.get(id);
    try {
      if (inCart) {
        await post('/api/shopping-list/batch-delete', { ingredients: [{ id }] });
        this._cartState.set(id, false);
      } else {
        await post('/api/shopping-list/batch', { ingredients: [{ id, quantity: 1 }] });
        this._cartState.set(id, true);
      }
      const btn = el(`icart-${id}`);
      if (btn) {
        const now = !inCart;
        btn.textContent = now ? '✓ list' : '+ list';
        btn.className = 'ing-action-btn' + (now ? ' cart-active' : '');
        btn.title = now ? 'Remove from shopping list' : 'Add to shopping list';
      }
      Toast.show(inCart ? 'Removed from shopping list' : 'Added to shopping list');
    } catch (e) {
      Toast.err(e.message);
    }
  },

  showCreate() {
    return this._openForm(null);
  },

  showEdit(id) {
    return this._openForm(id);
  },

  async _openForm(id) {
    Modal.open('Loading…', '<div class="loading-row"><div class="spinner"></div></div>', '');
    try {
      const [d, all] = await Promise.all([
        id ? get(`/api/ingredients/${id}`) : null,
        this._loadAll(),
      ]);
      if (d) this._cache.set(id, d.data);
      this._showForm(d?.data || null, all);
    } catch (e) {
      Modal.close();
      Toast.err(e.message);
    }
  },

  async _loadAll() {
    let items = [],
      page = 1,
      last = 1;
    do {
      const d = await get('/api/ingredients', { page, per_page: this.PER_PAGE, sort: 'name' });
      items = items.concat(d.data || []);
      last = d.meta?.last_page || 1;
      page++;
    } while (page <= last);
    return items;
  },

  // BA has no separate categories: an ingredient's category is its one parent
  // ingredient. List those already used as parents first, then everything else.
  _categoryOptions(i, all) {
    const path = (x) => (x.materialized_path || '').split('/').filter(Boolean).map(Number);
    const parentIds = new Set(all.map((x) => path(x).at(-1)));
    const current = i?.hierarchy?.parent_ingredient?.id;
    // An ingredient can't sit under itself or its own descendants.
    const allowed = all.filter((x) => !i || (x.id !== i.id && !path(x).includes(i.id)));
    const group = (label, items) =>
      `<optgroup label="${label}">${items
        .map(
          (x) =>
            `<option value="${x.id}" ${x.id === current ? 'selected' : ''}>${escHtml(x.name)}</option>`
        )
        .join('')}</optgroup>`;
    return (
      '<option value="">None</option>' +
      group(
        'Categories',
        allowed.filter((x) => parentIds.has(x.id))
      ) +
      group(
        'Other ingredients',
        allowed.filter((x) => !parentIds.has(x.id))
      )
    );
  },

  _showForm(i, all) {
    const title = i ? `Edit: ${i.name}` : 'New Ingredient';
    const imgSection = ImageField.html('if', {
      images: i?.images,
      alt: i?.name || '',
      prompt: i ? this._defaultPrompt(i.name, i.description) : '',
      transparent: true,
      buildPrompt: () => this._defaultPrompt(el('if-name').value.trim(), el('if-desc').value),
    });
    Modal.open(
      title,
      `<div class="form-group"><label class="form-label">Name *</label>
        <input class="text-input" id="if-name" value="${escHtml(i?.name || '')}" placeholder="Ingredient name"></div>
      <div class="form-row">
        <div class="form-group"><label class="form-label">Category</label>
          <select class="text-input" id="if-category">${this._categoryOptions(i, all)}</select></div>
        <div class="form-group"><label class="form-label">ABV %</label>
          <input class="text-input" id="if-strength" type="number" min="0" max="100" step="any" value="${i?.strength ?? ''}" placeholder="0"></div>
      </div>
      <div class="form-row">
        <div class="form-group"><label class="form-label">Origin</label>
          <input class="text-input" id="if-origin" value="${escHtml(i?.origin || '')}" placeholder="e.g. Mexico"></div>
        <div class="form-group"><label class="form-label">Distillery</label>
          <input class="text-input" id="if-distillery" value="${escHtml(i?.distillery || '')}"></div>
      </div>
      <div class="form-row">
        <div class="form-group"><label class="form-label">Unit</label>
          <input class="text-input" id="if-units" value="${escHtml(i?.units || '')}" placeholder="e.g. ml"></div>
        <div class="form-group"><label class="form-label">Sugar</label>
          <input class="text-input" id="if-sugar" type="number" min="0" step="any" value="${i?.sugar_g_per_ml ?? ''}" placeholder="g/ml"></div>
        <div class="form-group"><label class="form-label">Acidity</label>
          <input class="text-input" id="if-acidity" type="number" min="0" step="any" value="${i?.acidity ?? ''}"></div>
      </div>
      <div class="form-group"><label class="form-label">Color (hex)</label>
        <input class="text-input" id="if-color" value="${escHtml(i?.color || '')}" placeholder="#ffffff"></div>
      <div class="form-group"><label class="form-label">Description</label>
        <textarea class="text-input" id="if-desc">${escHtml(i?.description || '')}</textarea></div>
      ${imgSection}`,
      `<button class="btn btn-ghost" onclick="App.modal.close()">Cancel</button>
       ${i ? `<button class="btn btn-danger" onclick="App.ingredients._delete(${i.id})">Delete</button>` : ''}
       <button class="btn btn-primary" onclick="App.ingredients._submit(${i?.id || 'null'})">${i ? 'Save' : 'Create'}</button>`
    );
    el('if-name').focus();
  },

  _defaultPrompt(name, description) {
    const first = (description || '').trim().split(/(?<=[.!?])\s/)[0];
    return AiImage.render('ingredient', {
      name: name || 'this ingredient',
      description: first.replace(/[.!?]+$/, ''),
    });
  },

  async _submit(id) {
    const name = el('if-name').value.trim();
    if (!name) {
      Toast.err('Name is required');
      return;
    }
    if (['if-strength', 'if-sugar', 'if-acidity'].some((f) => el(f)?.checkValidity() === false)) {
      Toast.err('ABV must be 0–100; sugar and acidity must be positive numbers');
      return;
    }

    // BA's PUT replaces the whole ingredient and resets anything left out, so
    // start from what it has now. The kiosk form only offers some of the fields.
    let old = {};
    let imageId;
    try {
      if (id) old = (await get(`/api/ingredients/${id}`)).data;
      imageId = await ImageField.upload('if');
    } catch (e) {
      Toast.err(e.message);
      return;
    }

    const field = (f, current) => (el(f) ? el(f).value.trim() || null : (current ?? null));
    const body = {
      name,
      description: el('if-desc').value.trim(),
      color: el('if-color').value.trim(),
      strength: Number(field('if-strength', old.strength)),
      parent_ingredient_id: field('if-category', old.hierarchy?.parent_ingredient?.id),
      origin: field('if-origin', old.origin),
      distillery: field('if-distillery', old.distillery),
      units: field('if-units', old.units),
      sugar_g_per_ml: field('if-sugar', old.sugar_g_per_ml),
      acidity: field('if-acidity', old.acidity),
      calculator_id: old.calculator_id ?? null,
      complex_ingredient_part_ids: (old.ingredient_parts || []).map((p) => p.id),
    };
    if (imageId) body.images = [imageId];
    const oldIds = ImageField.existingIds('if');

    try {
      if (id) {
        await put(`/api/ingredients/${id}`, body);
      } else {
        await post('/api/ingredients', body);
      }
    } catch (e) {
      Toast.err(e.message);
      if (imageId) del(`/api/images/${imageId}`).catch(() => {}); // don't orphan the upload
      return;
    }
    // Old images go only after a successful save, so a failed one loses nothing.
    if (imageId) await Promise.allSettled(oldIds.map((oid) => del(`/api/images/${oid}`)));
    if (id) this._cache.delete(id);
    Toast.show(id ? 'Ingredient updated' : 'Ingredient created');
    Modal.close();
    this.load();
    State.loadShelfIds();
  },

  async _delete(id) {
    let used, children;
    try {
      [used, children] = await Promise.all([
        get(`/api/ingredients/${id}/cocktails`, { per_page: 10 }),
        get('/api/ingredients', { 'filter[parent_ingredient_id]': id, per_page: 10, sort: 'name' }),
      ]);
    } catch (e) {
      Toast.err('Could not check whether this ingredient is in use: ' + e.message);
      return;
    }
    // One "Used in N …" block per blocker, each with a short linked list.
    const section = (res, noun, fix, onclick) => {
      const list = res.data || [];
      if (!list.length) return '';
      const total = res.meta?.total ?? list.length;
      const more = total - list.length;
      return `<p>${noun(total)}. ${fix}</p>
        <ul class="in-use-list">${list
          .map(
            (x) =>
              `<li><a href="#" onclick="event.preventDefault();${onclick(parseInt(x.id))}">${escHtml(x.name)}</a></li>`
          )
          .join('')}</ul>
        ${more > 0 ? `<p class="in-use-more">…and ${more} more</p>` : ''}`;
    };
    const blockers =
      section(
        children,
        (n) => `Parent of ${n} sub-ingredient${n === 1 ? '' : 's'}`,
        'Delete them first.',
        (cid) => `App.ingredients.showEdit(${cid})`
      ) +
      section(
        used,
        (n) => `Used in ${n} recipe${n === 1 ? '' : 's'}`,
        'Swap or remove it there before deleting.',
        (cid) => `App.modal.close();App.cocktails.open(${cid})`
      );
    if (blockers) {
      Modal.open(
        'Ingredient in use',
        blockers,
        `<button class="btn btn-ghost" onclick="App.modal.close()">Close</button>`
      );
      return;
    }
    if (!confirm('Delete this ingredient?')) return;
    try {
      await del(`/api/ingredients/${id}`);
      this._cache.delete(id);
      Toast.show('Deleted');
      Modal.close();
      this.load();
    } catch (e) {
      Toast.err(e.message);
    }
  },
};

// ── Tokens ─────────────────────────────────────────────────────────────────

const Tokens = {
  // Bar Assistant accepts only these abilities (its AbilityEnum); "*" is rejected.
  ABILITIES: [
    'cocktails.read',
    'cocktails.write',
    'cocktails.import',
    'ingredients.read',
    'ingredients.write',
    'bars.read',
    'bars.write',
    'menu.read',
    'menu.write',
  ],

  async load() {
    const grid = el('token-list');
    const empty = el('token-empty');
    grid.innerHTML = '<div class="loading-row"><div class="spinner"></div></div>';
    try {
      const d = await get('/api/tokens');
      const items = d.data || [];
      if (!items.length) {
        grid.innerHTML = '';
        empty.classList.remove('hidden');
        return;
      }
      empty.classList.add('hidden');
      grid.innerHTML = items
        .map(
          (t) => `
        <div class="card shelf-card">
          <div class="card-name">${escHtml(t.token_name || t.name)}</div>
          <div class="card-sub">Abilities: ${escHtml(t.abilities?.join(', ') || 'none')}</div>
          <div class="card-sub">Last used: ${t.last_used_at ? new Date(t.last_used_at).toLocaleDateString() : 'Never'}</div>
          <button class="remove-btn" onclick="App.tokens.delete(${t.id})" title="Revoke token">✕</button>
        </div>`
        )
        .join('');
    } catch (e) {
      grid.innerHTML = '';
      empty.classList.remove('hidden');
      empty.querySelector('p').textContent = e.message;
    }
  },

  showCreate() {
    Modal.open(
      'New API Token',
      `<div class="form-group">
        <label class="form-label">Token Name *</label>
        <input class="text-input" id="tf-name" placeholder="e.g. Mobile App">
      </div>
      <div class="form-group">
        <label class="form-label">Abilities</label>
        <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(160px,1fr));gap:6px">
          ${this.ABILITIES.map(
            (
              a
            ) => `<label style="display:flex;align-items:center;gap:8px;font-size:0.9rem;color:var(--text-dim)">
              <input type="checkbox" class="tf-ability" value="${a}" checked> ${a}
            </label>`
          ).join('')}
        </div>
      </div>`,
      `<button class="btn btn-ghost" onclick="App.modal.close()">Cancel</button>
       <button class="btn btn-primary" onclick="App.tokens.submit()">Create Token</button>`
    );
    el('tf-name').focus();
  },

  async submit() {
    const name = el('tf-name').value.trim();
    const abilities = [...document.querySelectorAll('.tf-ability:checked')].map((c) => c.value);
    if (!name) {
      Toast.err('Name is required');
      return;
    }
    if (!abilities.length) {
      Toast.err('Choose at least one ability');
      return;
    }
    try {
      const d = await post('/api/tokens', { name, abilities });
      const plainToken = d.data?.token;
      Modal.open(
        'Token Created',
        `<p style="font-size:0.9rem;margin-bottom:12px">Copy this token now. It will not be shown again!</p>
         <div class="card" style="background:var(--bg-deep);cursor:text;user-select:all;word-break:break-all;font-family:monospace;font-size:0.85rem;padding:12px;border:1px solid var(--accent)">
           ${escHtml(plainToken)}
         </div>`,
        `<button class="btn btn-primary" onclick="App.modal.close(); App.tokens.load()">I have copied it</button>`
      );
    } catch (e) {
      Toast.err(e.message);
    }
  },

  async delete(id) {
    if (!confirm('Are you sure you want to revoke this token?')) return;
    try {
      await del(`/api/tokens/${id}`);
      Toast.show('Token revoked');
      this.load();
    } catch (e) {
      Toast.err(e.message);
    }
  },
};

// ── Auth ───────────────────────────────────────────────────────────────────

const Auth = {
  async login() {
    const email = el('login-email').value.trim();
    const password = el('login-pass').value.trim();
    const msg = el('login-msg');
    if (!email || !password) {
      msg.textContent = 'Enter email and password';
      return;
    }
    msg.textContent = 'Logging in…';
    try {
      const d = await post('/api/auth/login', { email, password });
      Toast.show(`Welcome, ${d.user?.name || 'User'}`);
      el('logout-btn').classList.remove('hidden');
      App.init(); // Refresh config and go to shelf
    } catch (e) {
      msg.textContent = e.message;
    }
  },

  async logout() {
    try {
      await post('/api/auth/logout');
      App._loggedIn = false;
      el('logout-btn').classList.add('hidden');
      App.nav.go('login');
    } catch (e) {
      Toast.err(e.message);
    }
  },
};

// ── Users ──────────────────────────────────────────────────────────────────

const Users = {
  async load() {
    const grid = el('user-list');
    const empty = el('user-empty');
    grid.innerHTML = '<div class="loading-row"><div class="spinner"></div></div>';
    try {
      const d = await get('/api/users');
      const items = d.data || [];
      if (!items.length) {
        grid.innerHTML = '';
        empty.classList.remove('hidden');
        return;
      }
      empty.classList.add('hidden');
      grid.innerHTML = items
        .map(
          (u) => `
        <div class="card shelf-card">
          <div class="card-name">${escHtml(u.name)}</div>
          <div class="card-sub">${escHtml(u.email)}</div>
          <div class="card-sub">Role: ${escHtml(u.role?.role_name || '—')}</div>
          <button class="remove-btn" onclick="App.users.delete(${u.id})" title="Delete user">✕</button>
        </div>`
        )
        .join('');
    } catch (e) {
      grid.innerHTML = '';
      empty.classList.remove('hidden');
      empty.querySelector('p').textContent = e.message;
    }
  },

  showCreate() {
    Modal.open(
      'New User',
      `<div class="form-group">
        <label class="form-label">Name *</label>
        <input class="text-input" id="uf-name">
      </div>
      <div class="form-group">
        <label class="form-label">Email *</label>
        <input type="email" class="text-input" id="uf-email">
      </div>
      <div class="form-group">
        <label class="form-label">Password *</label>
        <input type="password" class="text-input" id="uf-pass">
      </div>
      <div class="form-group">
        <label class="form-label">Role *</label>
        <select class="text-input" id="uf-role">
          <option value="1">Admin</option>
          <option value="2">Moderator</option>
          <option value="3" selected>General</option>
          <option value="4">Guest</option>
        </select>
      </div>`,
      `<button class="btn btn-ghost" onclick="App.modal.close()">Cancel</button>
       <button class="btn btn-primary" onclick="App.users.submit()">Create User</button>`
    );
  },

  async submit() {
    const name = el('uf-name').value;
    const email = el('uf-email').value;
    const password = el('uf-pass').value;
    const role_id = Number(el('uf-role').value);
    if (!name || !email || !password) {
      Toast.err('All fields are required');
      return;
    }
    try {
      await post('/api/users', { name, email, password, role_id });
      Toast.show('User created');
      Modal.close();
      this.load();
    } catch (e) {
      Toast.err(e.message);
    }
  },

  async delete(id) {
    if (!confirm('Are you sure you want to delete this user?')) return;
    try {
      await del(`/api/users/${id}`);
      Toast.show('User deleted');
      this.load();
    } catch (e) {
      Toast.err(e.message);
    }
  },
};

// ── Shopping List ──────────────────────────────────────────────────────────

const ShoppingList = {
  CHECK_KEY: 'sl-checked',
  items: [],
  checked: new Set(),

  _loadChecked() {
    try {
      this.checked = new Set(JSON.parse(localStorage.getItem(this.CHECK_KEY) || '[]'));
    } catch (e) {
      this.checked = new Set();
    }
  },
  _saveChecked() {
    localStorage.setItem(this.CHECK_KEY, JSON.stringify([...this.checked]));
  },

  async load() {
    const grid = el('shopping-list-items');
    const empty = el('shopping-list-empty');
    grid.innerHTML = '<div class="loading-row"><div class="spinner"></div></div>';
    try {
      const d = await get('/api/shopping-list');
      this.items = d.data || [];
      if (!this.items.length) {
        grid.innerHTML = '';
        empty.classList.remove('hidden');
        return;
      }
      empty.classList.add('hidden');
      // Drop checks for items no longer on the list.
      this._loadChecked();
      const ids = new Set(this.items.map((i) => i.ingredient.id));
      this.checked = new Set([...this.checked].filter((id) => ids.has(id)));
      this._saveChecked();
      this._render();
    } catch (e) {
      grid.innerHTML = '';
      empty.classList.remove('hidden');
      empty.querySelector('p').textContent = e.message;
    }
  },

  _render() {
    const grid = el('shopping-list-items');
    const total = this.items.length;
    const got = this.items.filter((i) => this.checked.has(i.ingredient.id)).length;
    const left = total - got;

    // Still-to-get first, in-cart sink to the bottom; alphabetical within each.
    const rows = [...this.items].sort((a, b) => {
      const ca = this.checked.has(a.ingredient.id);
      const cb = this.checked.has(b.ingredient.id);
      if (ca !== cb) return ca ? 1 : -1;
      return a.ingredient.name.localeCompare(b.ingredient.name);
    });

    const head = `
      <div class="sl-head">
        <div class="sl-progress">
          <span class="sl-left">${left === 0 ? 'All in the cart 🎉' : left + (left === 1 ? ' item to get' : ' items to get')}</span>
          <span class="sl-got">${got} of ${total} in cart</span>
        </div>
        ${got ? `<button class="sl-tobar" onclick="App.shoppingList.purchasedToShelf()">Move ${got} to shelf</button>` : ''}
      </div>`;

    const list = rows
      .map((item) => {
        const ing = item.ingredient;
        const isGot = this.checked.has(ing.id);
        return `<div class="sl-row${isGot ? ' got' : ''}" onclick="App.shoppingList.toggle(${ing.id})">
          <span class="sl-check material-symbols-rounded">${isGot ? 'check_circle' : 'radio_button_unchecked'}</span>
          <span class="sl-name">${escHtml(ing.name)}</span>
          ${item.quantity && item.quantity > 1 ? `<span class="sl-qty">×${item.quantity}</span>` : ''}
          <span class="sl-remove material-symbols-rounded" title="Remove from list"
            onclick="event.stopPropagation();App.shoppingList.remove(${ing.id})">close</span>
        </div>`;
      })
      .join('');

    grid.innerHTML = head + `<div class="sl-rows">${list}</div>`;
  },

  toggle(id) {
    if (this.checked.has(id)) this.checked.delete(id);
    else this.checked.add(id);
    this._saveChecked();
    this._render();
  },

  async remove(id) {
    try {
      await post('/api/shopping-list/batch-delete', { ingredients: [{ id }] });
      this.checked.delete(id);
      this._saveChecked();
      const btn = el(`icart-${id}`);
      if (btn) {
        btn.textContent = '+ list';
        btn.className = 'ing-action-btn';
        btn.title = 'Add to shopping list';
        Ingredients._cartState.set(id, false);
      }
      Toast.show('Removed from list');
      this.load();
    } catch (e) {
      Toast.err(e.message);
    }
  },

  // Grocery → bar: add the checked (purchased) items to the shelf and clear
  // them off the list in one tap.
  async purchasedToShelf() {
    const ids = [...this.checked];
    if (!ids.length) return;
    try {
      const toShelf = ids.filter((id) => !State.shelfIds.has(id));
      if (toShelf.length) {
        await post('/api/shelf/batch', { ingredients: toShelf });
        toShelf.forEach((id) => {
          State.shelfIds.add(id);
          Ingredients._shelfState?.set(id, true);
        });
      }
      await post('/api/shopping-list/batch-delete', { ingredients: ids.map((id) => ({ id })) });
      ids.forEach((id) => Ingredients._cartState?.set(id, false));
      this.checked.clear();
      this._saveChecked();
      Toast.show(ids.length === 1 ? '1 item moved to shelf' : `${ids.length} items moved to shelf`);
      this.load();
    } catch (e) {
      Toast.err(e.message);
    }
  },

  async clearAll() {
    if (!confirm('Remove all items from your shopping list?')) return;
    try {
      const d = await get('/api/shopping-list');
      const ids = (d.data || []).map((i) => ({ id: i.ingredient.id }));
      if (!ids.length) return;
      await post('/api/shopping-list/batch-delete', { ingredients: ids });
      // Reset any visible ingredient card buttons
      ids.forEach(({ id }) => {
        const btn = el(`icart-${id}`);
        if (btn) {
          btn.textContent = '+ list';
          btn.className = 'ing-action-btn';
        }
        Ingredients._cartState.set(id, false);
      });
      this.checked.clear();
      this._saveChecked();
      Toast.show('Shopping list cleared');
      this.load();
    } catch (e) {
      Toast.err(e.message);
    }
  },
};

// ── Bar Statistics ─────────────────────────────────────────────────────────

const Stats = {
  _NUMS: [
    { key: 'total_cocktails', label: 'Cocktails', icon: 'local_bar' },
    { key: 'total_ingredients', label: 'Ingredients', icon: 'eco' },
    { key: 'total_shelf_ingredients', label: 'My shelf', icon: 'inventory_2' },
    { key: 'total_bar_shelf_ingredients', label: 'Bar shelf', icon: 'liquor' },
    { key: 'total_favorited_cocktails', label: 'Favorites', icon: 'star' },
    { key: 'total_shelf_cocktails', label: 'I can make', icon: 'check_circle' },
    { key: 'total_bar_shelf_cocktails', label: 'Bar can make', icon: 'sports_bar' },
    { key: 'total_collections', label: 'Collections', icon: 'collections_bookmark' },
    { key: 'total_bar_members', label: 'Members', icon: 'group' },
  ],

  _LISTS: [
    {
      key: 'most_popular_ingredients',
      title: 'Most Popular Ingredients',
      icon: 'emoji_events',
      row: (i) => ({ name: i.name, badge: `${i.cocktails_count} cocktails` }),
    },
    {
      key: 'top_rated_cocktails',
      title: 'Top Rated Cocktails',
      icon: 'star',
      row: (i) => ({ name: i.name, badge: '★'.repeat(Math.round(i.avg_rating)) }),
    },
    {
      key: 'your_top_ingredients',
      title: 'Your Top Ingredients',
      icon: 'inventory_2',
      row: (i) => ({ name: i.name, badge: `${i.cocktails_count} cocktails` }),
    },
    {
      key: 'favorite_tags',
      title: 'Favorite Tags',
      icon: 'label',
      row: (i) => ({ name: i.name, badge: `${i.cocktails_count} cocktails` }),
    },
  ],

  async load() {
    const body = el('stats-body');
    body.innerHTML = '<div class="loading-row"><div class="spinner"></div></div>';
    try {
      const cfg = await get('/config');
      if (!cfg.bar_id) {
        body.innerHTML =
          '<p class="empty-state">No bar selected. Go to Settings to set an active bar.</p>';
        return;
      }
      const d = await get(`/api/bars/${cfg.bar_id}/stats`);
      const s = d.data || {};

      const numsHtml = this._NUMS
        .filter((n) => n.key in s)
        .map(
          (n) => `
          <div class="stat-num-card">
            <span class="stat-num-icon material-symbols-rounded">${n.icon}</span>
            <div class="stat-num-value">${s[n.key] ?? '—'}</div>
            <div class="stat-num-label">${n.label}</div>
          </div>`
        )
        .join('');

      const listsHtml = this._LISTS
        .filter((l) => s[l.key]?.length)
        .map((l) => {
          const rows = s[l.key]
            .map((item, idx) => {
              const { name, badge } = l.row(item);
              return `<div class="stat-list-row">
              <span class="stat-list-rank">${idx + 1}</span>
              <span class="stat-list-name">${escHtml(name)}</span>
              <span class="stat-list-badge">${escHtml(badge)}</span>
            </div>`;
            })
            .join('');
          return `<div class="stat-list-card">
            <div class="stat-list-header">
              <span class="material-symbols-rounded">${l.icon}</span>
              ${l.title}
            </div>
            ${rows}
          </div>`;
        })
        .join('');

      body.innerHTML = `
        <div class="stat-nums">${numsHtml}</div>
        <div class="stat-lists">${listsHtml}</div>`;
    } catch (e) {
      body.innerHTML = `<p style="color:#f87171;padding:24px">${escHtml(e.message)}</p>`;
    }
  },
};

// ── Glasses ────────────────────────────────────────────────────────────────

const Glasses = {
  _cache: null,

  async load() {
    const grid = el('glass-list');
    const empty = el('glass-empty');
    grid.innerHTML = '<div class="loading-row"><div class="spinner"></div></div>';
    try {
      const d = await get('/api/glasses');
      this._cache = d.data || [];
      Cocktails._glasses = this._cache;
      if (!this._cache.length) {
        grid.innerHTML = '';
        empty.classList.remove('hidden');
        return;
      }
      empty.classList.add('hidden');
      grid.innerHTML = this._cache
        .map(
          (g) => `
        <div class="card shelf-card">
          <div class="card-name">${escHtml(g.name)}</div>
          ${g.volume ? `<div class="card-sub">${g.volume} ${g.volume_units || 'ml'}</div>` : ''}
          <div class="card-actions">
            <button class="btn btn-ghost btn-sm" onclick="App.glasses._showForm(${g.id})">Edit</button>
            <button class="btn btn-ghost btn-sm" style="color:var(--accent)" onclick="App.glasses.delete(${g.id})">Delete</button>
          </div>
        </div>`
        )
        .join('');
    } catch (e) {
      grid.innerHTML = '';
      empty.classList.remove('hidden');
      empty.querySelector('p').textContent = e.message;
    }
  },

  showCreate() {
    this._showForm(null);
  },

  _showForm(id) {
    const g = id != null ? this._cache?.find((x) => x.id === id) : null;
    Modal.open(
      g ? `Edit: ${g.name}` : 'New Glass',
      `<div class="form-group"><label class="form-label">Name *</label>
         <input class="text-input" id="gf-name" value="${escHtml(g?.name || '')}" placeholder="e.g. Rocks glass"></div>
       <div class="form-group"><label class="form-label">Volume (ml, optional)</label>
         <input class="text-input" id="gf-volume" type="number" value="${g?.volume ?? ''}" placeholder="e.g. 300"></div>`,
      `${g ? `<button class="btn btn-ghost" style="color:var(--accent);margin-right:auto" onclick="App.glasses.delete(${g.id})">Delete</button>` : ''}
       <button class="btn btn-ghost" onclick="App.modal.close()">Cancel</button>
       <button class="btn btn-primary" onclick="App.glasses._submit(${g?.id ?? 'null'})">${g ? 'Save' : 'Create'}</button>`
    );
    el('gf-name').focus();
  },

  async _submit(id) {
    const name = el('gf-name').value.trim();
    if (!name) {
      Toast.err('Name is required');
      return;
    }
    const vol = el('gf-volume').value;
    const body = { name, volume: vol ? parseFloat(vol) : null };
    try {
      if (id) {
        await put(`/api/glasses/${id}`, body);
        Toast.show('Glass updated');
      } else {
        await post('/api/glasses', body);
        Toast.show('Glass created');
      }
      this._cache = null;
      Cocktails._glasses = null;
      Modal.close();
      this.load();
    } catch (e) {
      Toast.err(e.message);
    }
  },

  async delete(id) {
    const name = this._cache?.find((g) => g.id === id)?.name || 'this glass';
    if (!confirm(`Delete "${name}"?`)) return;
    try {
      await del(`/api/glasses/${id}`);
      Toast.show('Deleted');
      this._cache = null;
      Cocktails._glasses = null;
      Modal.close();
      this.load();
    } catch (e) {
      Toast.err(e.message);
    }
  },
};

// ── Methods ────────────────────────────────────────────────────────────────

const Methods = {
  _cache: null,

  async load() {
    const grid = el('method-list');
    const empty = el('method-empty');
    grid.innerHTML = '<div class="loading-row"><div class="spinner"></div></div>';
    try {
      const d = await get('/api/methods');
      this._cache = d.data || [];
      Cocktails._methods = this._cache;
      if (!this._cache.length) {
        grid.innerHTML = '';
        empty.classList.remove('hidden');
        return;
      }
      empty.classList.add('hidden');
      grid.innerHTML = this._cache
        .map(
          (m) => `
        <div class="card shelf-card">
          <div class="card-name">${escHtml(m.name)}</div>
          <div class="card-sub">Dilution: ${m.dilution_percentage}%</div>
          <div class="card-actions">
            <button class="btn btn-ghost btn-sm" onclick="App.methods._showForm(${m.id})">Edit</button>
            <button class="btn btn-ghost btn-sm" style="color:var(--accent)" onclick="App.methods.delete(${m.id})">Delete</button>
          </div>
        </div>`
        )
        .join('');
    } catch (e) {
      grid.innerHTML = '';
      empty.classList.remove('hidden');
      empty.querySelector('p').textContent = e.message;
    }
  },

  showCreate() {
    this._showForm(null);
  },

  _showForm(id) {
    const m = id != null ? this._cache?.find((x) => x.id === id) : null;
    Modal.open(
      m ? `Edit: ${m.name}` : 'New Method',
      `<div class="form-group"><label class="form-label">Name *</label>
         <input class="text-input" id="mf-name" value="${escHtml(m?.name || '')}" placeholder="e.g. Shaken"></div>
       <div class="form-group"><label class="form-label">Dilution %</label>
         <input class="text-input" id="mf-dilution" type="number" value="${m?.dilution_percentage ?? 0}" placeholder="0"></div>`,
      `${m ? `<button class="btn btn-ghost" style="color:var(--accent);margin-right:auto" onclick="App.methods.delete(${m.id})">Delete</button>` : ''}
       <button class="btn btn-ghost" onclick="App.modal.close()">Cancel</button>
       <button class="btn btn-primary" onclick="App.methods._submit(${m?.id ?? 'null'})">${m ? 'Save' : 'Create'}</button>`
    );
    el('mf-name').focus();
  },

  async _submit(id) {
    const name = el('mf-name').value.trim();
    if (!name) {
      Toast.err('Name is required');
      return;
    }
    const body = { name, dilution_percentage: parseInt(el('mf-dilution').value) || 0 };
    try {
      if (id) {
        await put(`/api/methods/${id}`, body);
        Toast.show('Method updated');
      } else {
        await post('/api/methods', body);
        Toast.show('Method created');
      }
      this._cache = null;
      Cocktails._methods = null;
      Modal.close();
      this.load();
    } catch (e) {
      Toast.err(e.message);
    }
  },

  async delete(id) {
    const name = this._cache?.find((m) => m.id === id)?.name || 'this method';
    if (!confirm(`Delete "${name}"?`)) return;
    try {
      await del(`/api/methods/${id}`);
      Toast.show('Deleted');
      this._cache = null;
      Cocktails._methods = null;
      Modal.close();
      this.load();
    } catch (e) {
      Toast.err(e.message);
    }
  },
};

// ── Recipe import ──────────────────────────────────────────────────────────

const Importer = {
  _draft: null,
  _scraper: '',
  _url: '',
  _html: '',
  _pasteMode: false,

  show() {
    this._renderInput();
  },

  _renderInput() {
    Modal.open(
      'Import Recipe',
      `<div class="form-group"><label class="form-label">Recipe URL <span id="imp-url-opt" class="${this._pasteMode ? '' : 'hidden'}">(optional with pasted source)</span></label>
        <input class="text-input" id="imp-url" type="url" placeholder="https://…"></div>
      <label class="cf-ing-opt-label" style="margin-bottom:8px">
        <input type="checkbox" id="imp-paste-toggle" ${this._pasteMode ? 'checked' : ''}
          onchange="App.importer._togglePaste(this.checked)"> Paste HTML instead
      </label>
      <div class="form-group ${this._pasteMode ? '' : 'hidden'}" id="imp-html-wrap">
        <label class="form-label">Page HTML</label>
        <textarea class="text-input" id="imp-html" placeholder="Paste the page source here"></textarea>
      </div>`,
      `<button class="btn btn-ghost" onclick="App.modal.close()">Cancel</button>
       <button class="btn btn-primary" id="imp-go" onclick="App.importer._scrape()">Import</button>`
    );
    el('imp-url').value = this._url;
    el('imp-html').value = this._html;
    el('imp-url').focus();
  },

  _parseAmount(str) {
    const t = str.trim();
    let m;
    if (/^\d+(\.\d+)?$/.test(t)) return parseFloat(t);
    if ((m = t.match(/^(\d+)\/(\d+)$/))) return m[2] > 0 ? m[1] / m[2] : null;
    if ((m = t.match(/^(\d+)\s+(\d+)\/(\d+)$/))) return m[3] > 0 ? +m[1] + m[2] / m[3] : null;
    return null;
  },

  _togglePaste(on) {
    this._pasteMode = on;
    el('imp-html-wrap').classList.toggle('hidden', !on);
    el('imp-url-opt').classList.toggle('hidden', !on);
  },

  async _scrape() {
    const url = el('imp-url').value.trim();
    const html = this._pasteMode ? el('imp-html').value : '';
    this._url = url;
    this._html = html;
    if (!url && !this._pasteMode) return Toast.err('URL is required');
    if (this._pasteMode && !html.trim()) return Toast.err('Paste the page HTML');
    const btn = el('imp-go');
    const live = () => btn.isConnected && !el('modal-overlay').classList.contains('hidden');
    btn.disabled = true;
    btn.innerHTML = '<span class="spinner"></span>';
    try {
      const body = { url };
      if (this._pasteMode) body.html = html;
      const d = await post('/api/import/scrape', body);
      if (!live()) return;
      await this._review(d.data, d.scraper);
    } catch (e) {
      if (!live()) return;
      btn.disabled = false;
      btn.textContent = 'Import';
      Toast.err(e.message);
    }
  },

  async _loadLists() {
    if (!Cocktails._glasses) {
      try {
        Cocktails._glasses = (await get('/api/glasses')).data || [];
      } catch {
        Cocktails._glasses = [];
      }
    }
    if (!Cocktails._methods) {
      try {
        Cocktails._methods = (await get('/api/methods')).data || [];
      } catch {
        Cocktails._methods = [];
      }
    }
  },

  _options(list, current) {
    const names = list.map((x) => x.name);
    if (current && !names.includes(current)) names.unshift(current);
    return (
      '<option value="">— none —</option>' +
      names
        .map(
          (n) =>
            `<option value="${escHtml(n)}" ${n === current ? 'selected' : ''}>${escHtml(n)}</option>`
        )
        .join('')
    );
  },

  _matchSelect(matches = []) {
    const pre = matches.findIndex((m) => m.score >= 0.8);
    return `<select class="text-input imp-ing-match" onchange="App.importer._matchChanged(this)">
      <option value="">Use name as typed</option>${matches
        .map(
          (m, i) =>
            `<option value="${escHtml(m.name)}" data-score="${m.score}" ${i === pre ? 'selected' : ''}>${escHtml(m.name)}${m.on_shelf ? ' · on shelf' : ''}</option>`
        )
        .join('')}
      <option value="__search">Search all ingredients…</option></select>`;
  },

  // "Search all ingredients…" opens the picker; the pick becomes a selected option.
  _matchChanged(sel) {
    const row = sel.closest('.cf-ing-row');
    if (sel.value !== '__search') return this._mark(row);
    sel.value = sel.dataset.prev || '';
    IngredientPicker.open(sel, {
      name: qs('.imp-ing-name', row).value.trim(),
      placeholder: 'Search your ingredients…',
      onPick: (m) => {
        let opt = [...sel.options].find((o) => o.value === m.name);
        if (!opt) {
          opt = new Option(m.name, m.name);
          sel.add(opt, sel.options[sel.options.length - 1]);
        }
        opt.dataset.picked = '1';
        sel.value = m.name;
        this._mark(row);
      },
    });
  },

  // Flag each row as an exact match, a soft (fuzzy) match, or a new ingredient.
  _mark(row) {
    const sel = qs('.imp-ing-match', row);
    if (sel) sel.dataset.prev = sel.value;
    const opt = sel && sel.value ? sel.selectedOptions[0] : null;
    const score = opt ? parseFloat(opt.dataset.score) : null;
    const typed = qs('.imp-ing-name', row).value.trim();
    const state = !opt ? 'new' : opt.dataset.picked || score >= 1 ? 'exact' : 'soft';
    row.classList.remove('imp-exact', 'imp-soft', 'imp-new');
    row.classList.add(`imp-${state}`);
    qs('.imp-ing-status', row).innerHTML =
      state === 'exact'
        ? opt.dataset.picked
          ? `✓ Your pick: “${escHtml(typed)}” will be saved as “${escHtml(opt.value)}”`
          : '✓ Existing ingredient'
        : state === 'soft'
          ? `≈ Soft match (${Math.round(score * 100)}%): “${escHtml(typed)}” will be saved as “${escHtml(opt.value)}”`
          : '+ New ingredient — or choose an existing one above';
    this._summary();
  },

  _summary() {
    const soft = document.querySelectorAll('#imp-ing-list .imp-soft').length;
    const sum = el('imp-match-summary');
    sum.classList.toggle('hidden', !soft);
    sum.textContent = `≈ ${soft} soft match${soft === 1 ? '' : 'es'} highlighted below. Check ${soft === 1 ? 'it' : 'them'} before saving.`;
  },

  _ingRow(ing, idx, matches) {
    return `<div class="cf-ing-row" data-idx="${idx}">
      <div class="cf-ing-row-name">
        <input class="text-input imp-ing-name" value="${escHtml(ing.name)}" placeholder="Ingredient" oninput="const r = this.closest('.cf-ing-row'), m = r.querySelector('.imp-ing-match'); if (m) m.value = ''; App.importer._mark(r)">
        <button class="cf-ing-remove" onclick="this.closest('.cf-ing-row').remove(); App.importer._summary()" title="Remove">×</button>
      </div>
      ${this._matchSelect(matches)}
      <div class="imp-ing-status"></div>
      <div class="cf-ing-row-fields">
        <input class="text-input cf-ing-amount" value="${escHtml(ing.amount ?? '')}" placeholder="Amt">
        <input class="text-input cf-ing-unit" value="${escHtml(ing.units || (ing.amount != null ? 'whole' : ''))}" placeholder="Unit" list="cf-units-list">
        <input class="text-input cf-ing-note" value="${escHtml(ing.note ?? '')}" placeholder="Note">
        <label class="cf-ing-opt-label"><input class="cf-ing-opt-check" type="checkbox" ${ing.optional ? 'checked' : ''}> Opt</label>
      </div>
    </div>`;
  },

  async _review(draft, scraper) {
    this._draft = draft;
    this._scraper = scraper || '';
    Modal.open(
      'Review Import',
      '<div class="loading-row" id="imp-loading"><div class="spinner"></div></div>',
      ''
    );
    const loading = el('imp-loading');
    await this._loadLists();
    let matches = [];
    const names = (draft.ingredients || []).map((i) => String(i.name ?? ''));
    if (names.length) {
      try {
        matches = (await post('/api/import/match', { names })).matches || [];
      } catch (e) {
        Toast.err('Could not match ingredients: ' + e.message);
      }
    }
    if (!loading.isConnected || el('modal-overlay').classList.contains('hidden')) return;
    const d = draft;
    const img = (d.images || [])[0];
    const imgUri = img && /^https?:\/\//i.test(String(img.uri || '')) ? String(img.uri) : '';
    const tags = (d.tags || []).map((t) => t?.name ?? t).join(', ');
    Modal.open(
      'Review Import',
      `<p class="cf-ing-empty" style="padding-top:0">Scraped by: <span class="tag-chip">${escHtml(this._scraper)}</span></p>
      <div class="form-group"><label class="form-label">Name *</label>
        <input class="text-input" id="imp-name" value="${escHtml(d.name)}"></div>
      <div class="form-row">
        <div class="form-group"><label class="form-label">Glass</label>
          <select class="text-input" id="imp-glass">${this._options(Cocktails._glasses, d.glass)}</select></div>
        <div class="form-group"><label class="form-label">Method</label>
          <select class="text-input" id="imp-method">${this._options(Cocktails._methods, d.method)}</select></div>
      </div>
      <div class="form-group"><label class="form-label">Description</label>
        <textarea class="text-input" id="imp-description">${escHtml(d.description)}</textarea></div>
      <div class="form-group"><label class="form-label">Instructions</label>
        <textarea class="text-input" id="imp-instructions">${escHtml(d.instructions)}</textarea></div>
      <div class="form-group"><label class="form-label">Garnish</label>
        <input class="text-input" id="imp-garnish" value="${escHtml(d.garnish)}"></div>
      <div class="form-group"><label class="form-label">Tags (comma-separated)</label>
        <input class="text-input" id="imp-tags" value="${escHtml(tags)}"></div>
      ${
        imgUri
          ? `<div class="form-group imp-image-row">
        <label class="cf-ing-opt-label"><input type="checkbox" id="imp-image" checked> Include image</label>
        <a href="${escHtml(imgUri)}" target="_blank" rel="noopener noreferrer">${escHtml(imgUri)}</a></div>`
          : ''
      }
      <datalist id="cf-units-list">
        <option value="oz"></option><option value="ml"></option><option value="cl"></option>
        <option value="dashes"></option><option value="barspoon"></option>
        <option value="drops"></option><option value="topup"></option><option value="leaves"></option>
        <option value="whole"></option>
      </datalist>
      <div class="form-group"><label class="form-label">Ingredients</label>
        <p class="imp-match-summary hidden" id="imp-match-summary"></p>
        <div id="imp-ing-list">${(d.ingredients || []).map((i, n) => this._ingRow(i, n, matches[n])).join('')}</div></div>`,
      `<button class="btn btn-ghost" onclick="App.importer.show()">Back</button>
       <button class="btn btn-primary" id="imp-save" onclick="App.importer._save()">Save</button>`
    );
    document.querySelectorAll('#imp-ing-list .cf-ing-row').forEach((r) => this._mark(r));
  },

  _collect() {
    const orig = this._draft;
    const val = (id) => el(id).value.trim();
    const rows = [...document.querySelectorAll('#imp-ing-list .cf-ing-row')];
    const ingredients = [];
    rows.forEach((row) => {
      const picked = qs('.imp-ing-match', row)?.value;
      const name = picked || qs('.imp-ing-name', row).value.trim();
      if (!name) return;
      const base = orig.ingredients?.[parseInt(row.dataset.idx)] || {};
      const amtStr = qs('.cf-ing-amount', row).value.trim();
      const origStr = base.amount == null ? '' : String(base.amount);
      const edited = amtStr !== origStr;
      ingredients.push({
        ...base,
        name,
        amount: edited ? this._parseAmount(amtStr) : base.amount,
        ...(edited ? { amount_max: null } : {}),
        units: qs('.cf-ing-unit', row).value.trim() || null,
        note: qs('.cf-ing-note', row).value.trim() || null,
        optional: qs('.cf-ing-opt-check', row).checked,
        sort: ingredients.length + 1,
      });
    });
    const imgBox = el('imp-image');
    return {
      ...orig,
      name: val('imp-name'),
      description: val('imp-description') || null,
      instructions: val('imp-instructions'),
      garnish: val('imp-garnish') || null,
      glass: val('imp-glass') || null,
      method: val('imp-method') || null,
      tags: val('imp-tags')
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean),
      images: imgBox && imgBox.checked ? [orig.images[0]] : [],
      ingredients,
    };
  },

  async _save() {
    const draft = this._collect();
    if (!draft.name) return Toast.err('Name is required');
    const btn = el('imp-save');
    btn.disabled = true;
    try {
      const d = await post('/api/import/cocktail', { draft });
      Toast.show('Cocktail imported');
      Modal.close();
      Nav.go('cocktails');
      Cocktails.load();
      Cocktails.open(d.id);
    } catch (e) {
      btn.disabled = false;
      Toast.err(e.message);
    }
  },
};

// ── Holiday menu (Manage) ──────────────────────────────────────────────────

const HolidayMenu = {
  show() {
    this._mr = { open: new Set(), recipeErr: new Map() };
    Modal.open('Holiday Menu', this._html());
    this._loadMenu();
  },

  _html() {
    return `
        <div id="cfg-menu-wrap">
          <label style="display:flex;flex-direction:column;gap:8px;font-size:0.9rem;color:var(--text-dim)">Title
            <input type="text" id="cfg-menu-title" class="text-input" placeholder="e.g. Christmas 2026">
          </label>
          <label style="display:flex;flex-direction:column;gap:8px;font-size:0.9rem;color:var(--text-dim);margin-top:10px">Subtitle
            <div style="display:flex;gap:8px">
              <input type="text" id="cfg-menu-subtitle" class="text-input" style="flex:1">
              <button class="btn btn-ghost" onclick="App.holidayMenu.saveTitle()">Save</button>
            </div>
          </label>
          <label style="display:flex;flex-direction:column;gap:8px;font-size:0.9rem;color:var(--text-dim);margin-top:10px">Theme
            <select id="cfg-menu-theme" class="text-input" onchange="App.holidayMenu.themeChanged()"></select>
          </label>
          <div id="hm-drinks" style="margin-top:12px"></div>
          <button class="btn btn-ghost btn-wide" style="margin-top:8px" onclick="App.holidayMenu.openChecklist()">Ingredient Checklist</button>
          <div id="hm-add" style="margin-top:8px">
            <input type="search" id="hm-search" class="text-input" style="width:100%" placeholder="Add a drink: type its name" autocomplete="off" oninput="App.holidayMenu.search()">
            <div id="hm-results"></div>
            <div class="cfg-status" style="margin-top:6px">You can also add a drink from its cocktail page.</div>
          </div>
          <div style="display:flex;gap:8px;margin-top:10px">
            <button class="btn btn-ghost" style="flex:1" onclick="App.holidayMenu.previewMenu()">Preview</button>
            <button class="btn btn-primary" style="flex:1" onclick="App.holidayMenu.publishMenu()">Publish Menu</button>
          </div>
          <div id="cfg-menu-status" class="cfg-status" style="margin-top:6px">Loading…</div>
          <div id="cfg-menu-link" style="display:none;flex-direction:column;gap:8px;margin-top:10px">
            <label style="display:flex;flex-direction:column;gap:8px;font-size:0.9rem;color:var(--text-dim)">Display link (the TV and the QR codes use it; it always shows what's published)
              <input type="text" id="cfg-menu-url" class="text-input" readonly onclick="this.select()">
            </label>
          </div>
          <label id="cfg-menu-seconds-row" style="display:none;flex-direction:column;gap:8px;font-size:0.9rem;color:var(--text-dim);margin-top:10px">Seconds per page on the TV (this menu has more drinks than fit on one screen)
            <div style="display:flex;gap:8px">
              <input type="number" id="cfg-menu-seconds" class="text-input" style="flex:1" min="3" max="600" step="1">
              <button class="btn btn-ghost" onclick="App.holidayMenu.saveSeconds()">Save</button>
            </div>
          </label>
          <div style="display:flex;flex-direction:column;gap:10px;margin-top:16px">
            <label style="display:flex;flex-direction:column;gap:8px;font-size:0.9rem;color:var(--text-dim)">Suggest drinks for
              <input type="text" id="cfg-menu-occasion" class="text-input" placeholder="e.g. Thanksgiving dinner">
            </label>
            <button class="btn btn-ghost btn-wide" onclick="App.holidayMenu.suggestMenu()">Suggest a Menu</button>
            <label style="display:flex;gap:8px;align-items:center;font-size:0.9rem;color:var(--text-dim)">
              <input type="checkbox" id="cfg-menu-fresh"> Start fresh (judge every drink again)
            </label>
            <div id="hm-engine" class="cfg-status"></div>
          </div>
        </div>`;
  },

  async _loadMenu() {
    const back = this._restore;
    this._restore = null;
    try {
      const state = await get('/api/menu');
      if (!el('cfg-menu-title')) return;
      el('cfg-menu-title').value = state.menu.title;
      el('cfg-menu-subtitle').value = state.menu.subtitle;
      const option = (t) => `<option value="${escHtml(t.id)}">${escHtml(t.name)}</option>`;
      const group = (label, key) =>
        `<optgroup label="${label}">${state.themes
          .filter((t) => t.group === key)
          .map(option)
          .join('')}</optgroup>`;
      el('cfg-menu-theme').innerHTML =
        group('Holidays and events', 'holiday') + group('Any time of year', 'generic');
      el('cfg-menu-theme').value = state.menu.theme;
      if (back) {
        el('cfg-menu-title').value = back.title;
        el('cfg-menu-subtitle').value = back.subtitle;
        el('cfg-menu-theme').value = back.theme;
      }
      this._autoOccasion = this._themeOccasion();
      el('cfg-menu-occasion').value = back?.occasion || this._autoOccasion;
      this._showEngine(state.suggest);
      this._showMenu(state);
    } catch (e) {
      if (!el('cfg-menu-wrap')) return;
      if (e.message.startsWith('Only bar admins')) {
        // Not allowed: the message replaces every control.
        el('cfg-menu-wrap').innerHTML = `<div class="cfg-status err">${escHtml(e.message)}</div>`;
        return;
      }
      el('cfg-menu-status').className = 'cfg-status err';
      el('cfg-menu-status').textContent = e.message;
    }
  },

  async saveTitle() {
    const title = el('cfg-menu-title').value.trim();
    if (!title) return;
    try {
      const state = await post('/api/menu/title', {
        title,
        subtitle: el('cfg-menu-subtitle').value.trim(),
        theme: el('cfg-menu-theme').value,
      });
      this._showMenu(state, 'Saved. Publish to put it on the board.');
    } catch (e) {
      Toast.err(e.message);
    }
  },

  async saveSeconds() {
    const n = parseInt(el('cfg-menu-seconds').value, 10);
    if (!n) return;
    try {
      await post('/config', { menu_page_seconds: n });
      const state = await get('/api/menu');
      el('cfg-menu-seconds').value = state.page_seconds;
      Toast.show(`Pages flip every ${state.page_seconds} s (the TV picks it up within 5 minutes)`);
    } catch (e) {
      Toast.err(e.message);
    }
  },

  // The suggestion box follows the theme ("Christmas party") until you type your own.
  _themeOccasion() {
    const name = el('cfg-menu-theme').selectedOptions[0]?.textContent || '';
    return name ? `${name} party` : '';
  },

  themeChanged() {
    const box = el('cfg-menu-occasion');
    const next = this._themeOccasion();
    if (!box.value.trim() || box.value === this._autoOccasion) box.value = next;
    this._autoOccasion = next;
  },

  _showEngine(s) {
    el('hm-engine').textContent = s?.ready
      ? `Suggestions use ${s.engine}.`
      : 'Suggestions need an AI provider and chat model. Set them up in Manage → AI.';
  },

  // ── Menu suggestions: a model judges each drink, the server picks a set, you approve ──
  // The popup opens at once and fills in as the server streams each judgment.
  _sg: null,
  _MORE_PAGE: 10,

  async suggestMenu() {
    const occasion = el('cfg-menu-occasion').value.trim();
    if (!occasion) return;
    // Read the dialog before the suggestion popup replaces it. Its title,
    // subtitle and theme are saved with the approved menu.
    const theme = el('cfg-menu-theme').value;
    const fresh = this._takeFresh();
    this._draft = {
      title: el('cfg-menu-title').value.trim(),
      subtitle: el('cfg-menu-subtitle').value.trim(),
      theme,
    };
    const sg = (this._sg = {
      occasion,
      engine: '',
      considered: null,
      judged: 0,
      cached: 0, // answers remembered from an earlier run for this theme
      cachedOccasion: null, // the occasion they were judged for, when it differs
      latest: '',
      drinks: new Map(), // id → assessed drink, as judged
      pickIds: new Map(), // id → why it was picked (role), for the menu so far
      choice: new Map(), // id → checked, where you've changed the default
      open: new Set(), // ids with their recipe shown
      recipeErr: new Map(), // id → why its recipe didn't load
      moreShown: this._MORE_PAGE,
      unfilled: [],
      state: 'running', // running | done | cancelled | error
      error: '',
      ctrl: new AbortController(),
    });
    this._openSuggestion();
    try {
      const resp = await fetch('/api/menu/suggest', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          occasion,
          theme,
          fresh,
        }),
        signal: sg.ctrl.signal,
      });
      if (!resp.ok) {
        const d = await resp.json().catch(() => ({}));
        throw new Error(d.error || `HTTP ${resp.status}`);
      }
      const reader = resp.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        // Closed or navigated away: stop asking.
        if (!el('sg-list') || el('modal-overlay').classList.contains('hidden')) {
          sg.ctrl.abort();
          return;
        }
        buf += decoder.decode(value, { stream: true });
        const lines = buf.split('\n');
        buf = lines.pop();
        lines.filter(Boolean).forEach((line) => this._onSuggestEvent(sg, JSON.parse(line)));
      }
      if (sg.state === 'running') {
        sg.state = 'error';
        sg.error = 'The connection closed before the suggestion finished; try again.';
      }
    } catch (e) {
      if (sg.state !== 'running') return; // cancelled
      sg.state = 'error';
      sg.error = e.message;
    }
    this._queueSuggestRender();
  },

  // Start fresh applies to one run: read it, then untick it.
  _takeFresh() {
    const box = el('cfg-menu-fresh');
    const fresh = !!box?.checked;
    if (box) box.checked = false;
    return fresh;
  },

  _onSuggestEvent(sg, ev) {
    if (sg !== this._sg || sg.state !== 'running') return;
    if (ev.type === 'start') {
      sg.engine = ev.engine || '';
      sg.considered = ev.considered;
      sg.cached = ev.cached || 0;
      sg.cachedOccasion = ev.cached_occasion ?? null;
    } else if (ev.type === 'judged') {
      ev.drinks.forEach((d) => sg.drinks.set(d.id, d));
      sg.judged = ev.judged;
      sg.pickIds = new Map(ev.picks.map((p) => [p.id, p.role]));
      if (!ev.remembered) sg.latest = ev.drinks[ev.drinks.length - 1]?.name || '';
    } else if (ev.type === 'done') {
      [...ev.picks, ...ev.alternates].forEach((d) => sg.drinks.set(d.id, d));
      sg.pickIds = new Map(ev.picks.map((p) => [p.id, p.role]));
      sg.unfilled = ev.unfilled;
      sg.state = 'done';
    } else if (ev.type === 'error') {
      sg.state = 'error';
      sg.error = ev.error;
    }
    this._queueSuggestRender();
  },

  cancelSuggestion() {
    const sg = this._sg;
    if (!sg || sg.state !== 'running') return;
    sg.state = 'cancelled';
    sg.ctrl.abort();
    this._renderSuggestion();
  },

  // A new random draw from the drinks already judged; your ticks start over.
  async repick() {
    const sg = this._sg;
    const btn = el('sg-repick');
    btn.disabled = true;
    try {
      const out = await post('/api/menu/suggest/pick', { drinks: [...sg.drinks.values()] });
      if (sg !== this._sg) return;
      sg.pickIds = new Map(out.picks.map((p) => [p.id, p.role]));
      sg.unfilled = out.unfilled;
      sg.choice = new Map();
      this._renderSuggestion();
    } catch (e) {
      Toast.err(e.message);
    } finally {
      btn.disabled = false;
    }
  },

  // Back to the Holiday Menu screen as you left it, unsaved edits included.
  backFromSuggestion() {
    this.cancelSuggestion();
    this._restore = { ...this._draft, occasion: this._sg?.occasion };
    this.show();
  },

  // ── Ingredient checklist: everything the menu's drinks need, with BA's shelf judgment ──
  CHECK_KEY: 'hm-ing-checked',
  _ck: null,

  _loadChecked() {
    try {
      return new Set(JSON.parse(localStorage.getItem(this.CHECK_KEY) || '[]'));
    } catch (e) {
      return new Set();
    }
  },
  _saveChecked() {
    try {
      localStorage.setItem(this.CHECK_KEY, JSON.stringify([...this._ck.checked]));
    } catch (e) {
      /* private window or blocked storage: checks last until the view closes */
    }
  },

  async openChecklist() {
    Modal.open(
      'Ingredient Checklist',
      '<div id="hm-ck"><div class="loading-row"><div class="spinner"></div></div></div>',
      '<button class="btn btn-ghost" onclick="App.holidayMenu.show()">Back</button>'
    );
    try {
      const d = await get('/api/menu/ingredients');
      if (!el('hm-ck')) return;
      // Drop checks for ingredients no longer on the menu.
      const ids = new Set(d.rows.map((r) => r.id));
      this._ck = {
        rows: d.rows,
        drinks: d.drinks,
        checked: new Set([...this._loadChecked()].filter((id) => ids.has(id))),
      };
      this._saveChecked();
      this._renderChecklist();
    } catch (e) {
      if (el('hm-ck'))
        el('hm-ck').innerHTML = `<div class="cfg-status err">${escHtml(e.message)}</div>`;
    }
  },

  _renderChecklist() {
    const box = el('hm-ck');
    if (!box) return;
    const { rows, drinks, checked } = this._ck;
    if (!rows.length) {
      box.innerHTML = `<div class="cfg-status">${
        drinks ? 'The menu’s drinks list no ingredients.' : 'The menu has no drinks yet.'
      }</div>`;
      return;
    }
    const got = rows.filter((r) => checked.has(r.id)).length;
    const groups = [
      ['missing', 'Not on the shelf'],
      ['probably', 'Probably on the shelf'],
      ['on_shelf', 'On the shelf'],
    ];
    // "Cider Sour: ¾ oz per drink", "Punch: 68 oz per batch", or just the drink
    // when the recipe gives no amount. Each recipe's own amount, never summed.
    const use = (u) => {
      if (!u.amount) return escHtml(u.drink);
      const lo = UnitPref.convert(u.amount, u.units);
      const hi = u.amount_max ? UnitPref.convert(u.amount_max, u.units) : null;
      const amt = hi && hi.amount !== lo.amount ? `${lo.amount}–${hi.amount}` : lo.amount;
      const qty = `${amt} ${lo.unit}`.trim();
      return `${escHtml(u.drink)}: ${escHtml(qty)} ${u.batch ? 'per batch' : 'per drink'}`;
    };
    const row = (r) => {
      const on = checked.has(r.id);
      const uses = r.uses.map((u) => `<span class="hm-ck-meta">${use(u)}</span>`).join('');
      return `<div class="sl-row${on ? ' got' : ''}" onclick="App.holidayMenu.toggleChecked(${r.id})">
          <span class="sl-check material-symbols-rounded">${on ? 'check_circle' : 'radio_button_unchecked'}</span>
          <span class="sl-name">${escHtml(r.name)}${r.optional ? ' <span class="tag">optional</span>' : ''}
            ${uses}
            ${r.via ? `<span class="hm-ck-via">${escHtml(r.via)}</span>` : ''}
          </span>
        </div>`;
    };
    box.innerHTML =
      `<div class="sl-got">${got} of ${rows.length} checked</div>` +
      groups
        .map(([status, label]) => {
          const these = rows.filter((r) => r.status === status);
          return these.length
            ? `<div class="hm-ck-group hm-ck-${status}">${label}</div><div class="sl-rows">${these.map(row).join('')}</div>`
            : '';
        })
        .join('');
  },

  toggleChecked(id) {
    const { checked } = this._ck;
    if (checked.has(id)) checked.delete(id);
    else checked.add(id);
    this._saveChecked();
    this._renderChecklist();
  },

  _suggestRow(d, checked, note = '') {
    const tags = [
      ...(note ? [`<span class="tag">${note}</span>`] : []),
      ...(d.tags || []).map((t) => `<span class="tag">${escHtml(t)}</span>`),
    ].join(' ');
    const needs = d.missing?.length
      ? `<div class="cfg-status">Needs: ${d.missing.map((m) => escHtml(m.name)).join(', ')}</div>`
      : '';
    const score =
      d.value == null
        ? ''
        : `<span class="cfg-status" title="10 made for the occasion · 5 suits it like any other time · below 0 out of place. Less up to 2 for an acquired taste and 1 per ingredient to buy.">Score ${d.value.toFixed(1)}</span>`;
    const open = this._sg?.open.has(d.id);
    return `<div style="padding:8px 0;border-bottom:1px solid var(--border)">
      <div style="display:flex;gap:10px;align-items:flex-start">
        <label style="display:flex;gap:10px;align-items:flex-start;flex:1;min-width:0;cursor:pointer">
          <input type="checkbox" class="sg-pick" value="${d.id}" ${checked ? 'checked' : ''} onchange="App.holidayMenu._choose(this)" style="margin-top:4px">
          <div style="flex:1;min-width:0"><div style="display:flex;justify-content:space-between;gap:8px"><span style="font-weight:600">${escHtml(d.name)}</span>${score}</div>
            <div style="display:flex;flex-wrap:wrap;gap:4px;margin-top:4px">${tags}</div>${needs}</div>
        </label>
        <button type="button" class="btn btn-ghost btn-sm" style="padding:4px 10px;font-size:0.8rem" onclick="App.holidayMenu.toggleRecipe(${d.id})">Recipe ${open ? '▴' : '▾'}</button>
      </div>
      ${open ? this._recipeHtml(d.id) : ''}
    </div>`;
  },

  // The menu's drink list keeps its own open recipes, apart from the suggestion view's.
  _mr: { open: new Set(), recipeErr: new Map() },

  // A list's recipe state and how to redraw it: 'menu' is the drink list, otherwise the suggestion view.
  _recipeList(list) {
    return list === 'menu'
      ? [this._mr, () => App.cocktails._menu?.menu && this._showDrinks(App.cocktails._menu.menu)]
      : [this._sg, () => this._renderSuggestion()];
  },

  // Show or hide a drink's full recipe under its row, fetching it the first time.
  async toggleRecipe(id, list) {
    const [st, render] = this._recipeList(list);
    if (st.open.has(id)) st.open.delete(id);
    else {
      st.open.add(id);
      st.recipeErr.delete(id); // a retry shows "Loading recipe…", not the last error
    }
    render();
    if (!st.open.has(id) || App.cocktails._cache.has(id)) return;
    try {
      App.cocktails._cache.set(id, (await get(`/api/cocktails/${id}`)).data);
      st.recipeErr.delete(id);
    } catch (e) {
      st.recipeErr.set(id, e.message);
    }
    if (st === this._recipeList(list)[0]) render();
  },

  _recipeHtml(id, recipeErr = this._sg.recipeErr) {
    const c = App.cocktails._cache.get(id);
    const err = recipeErr.get(id);
    if (!c)
      return `<div class="cfg-status${err ? ' err' : ''}" style="margin:8px 0 0 28px">${err ? escHtml(err) : 'Loading recipe…'}</div>`;
    const ings = (c.ingredients || [])
      .map((i) => {
        const ingId = i.ingredient_id ?? i.ingredient?.id;
        const onShelf = isOnShelf(ingId, i.ingredient);
        const { amount, unit } = UnitPref.convert(i.amount, i.units);
        const amt = i.amount ? `${amount} ${unit}`.trim() : '';
        const note = i.note ? `<span class="ing-note">${escHtml(i.note)}</span>` : '';
        return `<div class="ingredient-row">
          <span class="ing-dot ${onShelf ? 'ing-dot-on' : 'ing-dot-off'}" title="${onShelf ? 'On shelf' : 'Not on shelf'}"></span>
          <span class="ing-amount">${escHtml(amt)}</span>
          <span class="ing-name">${escHtml(i.name || i.ingredient?.name || '')}${i.optional ? ' <span class="ing-note">optional</span>' : ''}${note}</span>
        </div>`;
      })
      .join('');
    const meta = [
      c.glass && `<span><strong>Glass:</strong> ${escHtml(c.glass.name || c.glass)}</span>`,
      c.method && `<span><strong>Method:</strong> ${escHtml(c.method.name || c.method)}</span>`,
      c.abv && `<span><strong>ABV:</strong> ${escHtml(c.abv)}%</span>`,
    ].filter(Boolean);
    const img = c.images?.[0]
      ? `<img src="/api/images/${c.images[0].id}/thumb" alt="${escHtml(c.name)}" style="width:96px;height:96px;object-fit:cover;border-radius:12px;flex-shrink:0">`
      : '';
    return `<div style="margin:10px 0 4px 28px;padding:12px;border-radius:12px;background:var(--bg-glass-heavy);display:flex;flex-direction:column;gap:10px">
      <div style="display:flex;gap:12px;align-items:flex-start">
        ${img}
        <div style="flex:1;min-width:0">
          ${meta.length ? `<div class="detail-meta">${meta.join('')}</div>` : ''}
          ${c.description ? `<p class="detail-instructions" style="margin-top:6px">${escHtml(c.description)}</p>` : ''}
        </div>
      </div>
      <div>${ings || '<p class="cfg-status">No ingredients listed</p>'}</div>
      ${c.instructions ? `<div><strong>Instructions</strong><p class="detail-instructions">${escHtml(c.instructions)}</p></div>` : ''}
      ${c.garnish ? `<div><strong>Garnish</strong><p class="detail-instructions">${escHtml(c.garnish)}</p></div>` : ''}
    </div>`;
  },

  _choose(box) {
    this._sg.choice.set(parseInt(box.value, 10), box.checked);
    this._syncSuggestCount();
  },

  _isChosen(id) {
    const sg = this._sg;
    return sg.choice.has(id) ? sg.choice.get(id) : sg.pickIds.has(id);
  },

  // Everything ticked: the current menu, then every drink judged so far.
  _chosenIds() {
    const current = (App.cocktails._menu?.menu?.drinks || []).map((d) => d.id);
    const ids = [...new Set([...current, ...this._sg.drinks.keys()])];
    return ids.filter((id) => this._isChosen(id));
  },

  _showMoreSuggestions() {
    this._sg.moreShown += this._MORE_PAGE;
    this._renderSuggestion();
  },

  _openSuggestion() {
    const sg = this._sg;
    const year = new Date().getFullYear();
    const name = this._draft.title || `${sg.occasion} ${year}`;
    const body = `
      <div id="sg-working" class="sg-working"></div>
      <div id="sg-list"></div>
      <label style="display:flex;flex-direction:column;gap:8px;font-size:0.9rem;color:var(--text-dim)">Menu title
        <input type="text" id="sg-name" class="text-input" value="${escHtml(name)}">
      </label>
      <label style="display:flex;gap:8px;align-items:center;font-size:0.9rem;color:var(--text-dim)">
        <input type="checkbox" id="sg-shop" checked> Add missing ingredients to the shopping list
      </label>
      <div id="sg-status" class="cfg-status"></div>`;
    const footer = `<button class="btn btn-ghost" onclick="App.holidayMenu.backFromSuggestion()">Back</button>
      <button class="btn btn-ghost" id="sg-cancel" onclick="App.holidayMenu.cancelSuggestion()">Cancel</button>
      <button class="btn btn-ghost" id="sg-repick" style="display:none" onclick="App.holidayMenu.repick()">Pick Again</button>
      <button class="btn btn-ghost" onclick="App.holidayMenu.previewSuggestion()">Preview</button>
      <button class="btn btn-primary" id="sg-save" onclick="App.holidayMenu.approveSuggestion()">Save &amp; Publish</button>`;
    Modal.open(`Menu for ${sg.occasion}`, body, footer);
    this._renderSuggestion();
  },

  // Judgments can arrive many per second; draw at most once a frame.
  _queueSuggestRender() {
    if (this._renderQueued) return;
    this._renderQueued = true;
    requestAnimationFrame(() => {
      this._renderQueued = false;
      this._renderSuggestion();
    });
  },

  _renderSuggestion() {
    const sg = this._sg;
    if (!el('sg-list')) return;
    const running = sg.state === 'running';
    const of = sg.considered == null ? '' : ` of ${sg.considered}`;

    // The working banner: what's happening now, and how far along.
    const remembered = sg.cached
      ? ` (${sg.cached} remembered from ${sg.cachedOccasion != null ? `‘${escHtml(sg.cachedOccasion)}’` : 'last time'})`
      : '';
    const pct = sg.considered ? Math.round((100 * sg.judged) / sg.considered) : 0;
    let line, sub;
    if (running) {
      line =
        sg.considered == null
          ? 'Looking over your shelf and recipes…'
          : `Asking ${escHtml(sg.engine || 'the model')} about your drinks: ${sg.judged}${of} judged${remembered}`;
      sub = sg.latest
        ? `Just judged: ${escHtml(sg.latest)}`
        : 'The menu fills in below as drinks are judged.';
    } else if (sg.state === 'done') {
      line = `Judged ${sg.judged} drinks you can make or are at most two ingredients away from${remembered}.`;
      sub = sg.unfilled.map(escHtml).join(' · ');
    } else if (sg.state === 'cancelled') {
      line = `Stopped after judging ${sg.judged}${of} drinks.`;
      sub = 'Pick from what was judged, or go back and suggest again.';
    } else {
      line = escHtml(sg.error);
      sub = sg.judged ? `${sg.judged}${of} drinks were judged before it failed.` : '';
    }
    el('sg-working').className =
      `sg-working${running ? ' running' : ''}${sg.state === 'error' ? ' err' : ''}`;
    el('sg-working').innerHTML = `
      <span class="material-symbols-rounded sg-working-icon">${running ? 'local_bar' : sg.state === 'done' ? 'check_circle' : sg.state === 'error' ? 'error' : 'pause_circle'}</span>
      <div style="flex:1;min-width:0">
        <div>${line}</div>
        ${sub ? `<div class="cfg-status">${sub}</div>` : ''}
        ${running ? `<div class="sg-progress"><div style="width:${pct}%"></div></div>` : ''}
      </div>`;

    // Current menu first, then the picks, then every other drink by score.
    const heading = (text) =>
      `<div style="font-size:0.85rem;font-weight:700;color:var(--accent2);margin:16px 0 4px;text-transform:uppercase;letter-spacing:.05em">${text}</div>`;
    const current = App.cocktails._menu?.menu?.drinks || [];
    const currentIds = new Set(current.map((d) => d.id));
    const fresh = [...sg.drinks.values()].filter((d) => !currentIds.has(d.id));
    const picks = fresh.filter((d) => sg.pickIds.has(d.id)).sort((x, y) => y.value - x.value);
    // Why a pick is there when a higher score was passed over.
    const why = {
      zero_proof: 'zero-proof slot',
      batchable: 'batch-ahead slot',
      variety: 'different spirit',
      mix: 'for variety',
    };
    const more = fresh.filter((d) => !sg.pickIds.has(d.id)).sort((x, y) => y.value - x.value);
    const shown = more.slice(0, sg.moreShown);
    const left = more.length - shown.length;
    const waiting = running ? 'Waiting for the first drinks…' : 'Nothing fits.';
    el('sg-list').innerHTML = `
      ${
        current.length
          ? heading('Current menu') +
            current
              .map((d) =>
                this._suggestRow(
                  sg.drinks.get(d.id) || d,
                  this._isChosen(d.id),
                  sg.pickIds.has(d.id) ? 'suggested' : ''
                )
              )
              .join('')
          : ''
      }
      ${heading(running ? 'Suggested so far' : 'Suggested')}
      ${picks.map((d) => this._suggestRow(d, this._isChosen(d.id), why[sg.pickIds.get(d.id)] || '')).join('') || `<div class="cfg-status">${sg.pickIds.size ? 'All on the current menu.' : waiting}</div>`}
      ${
        more.length
          ? `${heading('More drinks, best first')}
             ${shown.map((d) => this._suggestRow(d, this._isChosen(d.id))).join('')}
             ${left > 0 ? `<button class="btn btn-ghost btn-wide" style="margin-top:8px" onclick="App.holidayMenu._showMoreSuggestions()">Show ${Math.min(left, this._MORE_PAGE)} more (${left} left)</button>` : ''}`
          : ''
      }`;
    el('sg-cancel').style.display = running ? '' : 'none';
    el('sg-repick').style.display = running || !sg.drinks.size ? 'none' : '';
    this._syncSuggestCount();
  },

  _syncSuggestCount() {
    const running = this._sg.state === 'running';
    const n = this._chosenIds().length;
    const max = App.cocktails._menu?.max_drinks || 12;
    const ok = n >= 1 && n <= max;
    el('sg-save').disabled = running || !ok;
    el('sg-status').className = 'cfg-status' + (ok ? '' : ' err');
    el('sg-status').textContent = ok
      ? `${n} drinks selected${running ? ' (Save unlocks when judging finishes or you cancel)' : ''}`
      : `Choose 1 to ${max} drinks`;
  },

  async approveSuggestion() {
    const ids = this._chosenIds();
    const name = el('sg-name').value.trim();
    const status = el('sg-status');
    if (!ids.length || !name) return;
    el('sg-save').disabled = true;
    status.className = 'cfg-status';
    status.textContent = 'Saving…';
    try {
      await post('/api/menu/title', { ...this._draft, title: name });
      const state = await post('/api/menu/cocktails/set', {
        cocktail_ids: ids,
        public_base: location.origin,
      });
      App.cocktails._menu = state;
      if (el('sg-shop').checked) {
        const missing = new Map();
        ids
          .map((id) => this._sg.drinks.get(id))
          .forEach((d) => d?.missing.forEach((m) => m.id && missing.set(m.id, m)));
        if (missing.size)
          await post('/api/shopping-list/batch', {
            ingredients: [...missing.keys()].map((id) => ({ id, quantity: 1 })),
          });
      }
      Modal.close();
      if (state.publish_error) Toast.err(state.publish_error);
      else Toast.show(`Published “${state.published?.title || name}”`);
    } catch (e) {
      status.className = 'cfg-status err';
      status.textContent = e.message;
      el('sg-save').disabled = false;
    }
  },

  _showMenu(state, msg) {
    App.cocktails._menu = state; // keep the cocktail page's menu button in step
    App.cocktails._menuFetched = true;
    const p = state.published;
    const status = el('cfg-menu-status');
    status.className = 'cfg-status';
    status.textContent =
      msg ||
      (p
        ? `Showing “${p.title}” (${p.count} drinks), published ${new Date(p.published_at).toLocaleString()}`
        : 'Nothing published yet.');
    el('cfg-menu-link').style.display = state.url ? 'flex' : 'none';
    el('cfg-menu-url').value = state.url || '';
    if (state.page_seconds) el('cfg-menu-seconds').value = state.page_seconds;
    // Only a menu longer than one screen pages, so only then is the speed worth setting.
    const paged = (state.menu?.drinks.length || 0) > state.per_page;
    el('cfg-menu-seconds-row').style.display = paged ? 'flex' : 'none';
    this._showDrinks(state.menu);
  },

  // The drinks on the menu, each draggable and removable, plus a search to add more.
  _showDrinks(col) {
    const list = el('hm-drinks');
    if (!list) return;
    const { open, recipeErr } = this._mr;
    const ids = new Set(col.drinks.map((d) => d.id));
    for (const id of open) if (!ids.has(id)) open.delete(id); // a drink taken off closes its recipe
    list.innerHTML = col.drinks.length
      ? col.drinks
          .map(
            (
              d
            ) => `<div class="hm-drink" data-id="${d.id}"><div class="hm-drink-row"><span class="cf-ing-handle material-symbols-rounded" title="Drag to reorder">drag_indicator</span><span>${escHtml(d.name)}</span>
              <button type="button" class="btn btn-ghost btn-sm" style="padding:4px 10px;font-size:0.8rem" onclick="App.holidayMenu.toggleRecipe(${d.id}, 'menu')">Recipe ${open.has(d.id) ? '▴' : '▾'}</button>
              <button class="btn btn-ghost" title="Take off the menu" onclick="App.holidayMenu.setDrink(${d.id}, false)">✕</button></div>
              ${open.has(d.id) ? this._recipeHtml(d.id, recipeErr) : ''}</div>`
          )
          .join('')
      : `<div class="cfg-status">“${escHtml(col.title)}” has no drinks yet. Add some below.</div>`;
    // The list element outlives its rows, so one Sortable covers every redraw.
    if (typeof Sortable !== 'undefined' && !Sortable.get(list)) {
      Sortable.create(list, {
        handle: '.cf-ing-handle',
        draggable: '.hm-drink',
        animation: 150,
        onEnd: (e) => e.oldIndex !== e.newIndex && this._saveOrder(list),
      });
    }
  },

  async _saveOrder(list) {
    const status = el('cfg-menu-status');
    const sortable = Sortable.get(list);
    status.className = 'cfg-status';
    status.textContent = 'Saving order…';
    sortable.option('disabled', true); // one save at a time, so they can't land out of order
    try {
      const state = await post('/api/menu/cocktails/set', {
        cocktail_ids: [...list.querySelectorAll('.hm-drink')].map((row) => Number(row.dataset.id)),
        public_base: location.origin,
      });
      this._showMenu(state);
      if (state.publish_error) {
        status.className = 'cfg-status err';
        status.textContent = state.publish_error;
      }
    } catch (e) {
      status.className = 'cfg-status err';
      status.textContent = e.message;
      this._showDrinks(App.cocktails._menu.menu); // back to the saved order
    } finally {
      sortable.option('disabled', false);
    }
  },

  search() {
    clearTimeout(this._searchTimer);
    this._searchTimer = setTimeout(() => this._search(), 250);
  },

  async _search() {
    const q = el('hm-search').value.replace(/,/g, ' ').trim();
    const out = el('hm-results');
    const on = new Set(App.cocktails._menu?.menu?.cocktail_ids || []);
    if (q.length < 2) {
      out.innerHTML = '';
      return;
    }
    try {
      const d = await get('/api/cocktails', { 'filter[name]': q, per_page: 8 });
      if (el('hm-search').value.replace(/,/g, ' ').trim() !== q) return; // a newer search won
      const hits = (d.data || []).filter((c) => !on.has(c.id));
      out.innerHTML = hits.length
        ? hits
            .map(
              (
                c
              ) => `<button class="btn btn-ghost menu-pill" style="width:100%;justify-content:flex-start" onclick="App.holidayMenu.setDrink(${c.id}, true)">
                <span class="material-symbols-rounded">add</span>${escHtml(c.name)}</button>`
            )
            .join('')
        : '<div class="cfg-status">No matching cocktails.</div>';
    } catch (e) {
      out.innerHTML = `<div class="cfg-status err">${escHtml(e.message)}</div>`;
    }
  },

  async setDrink(id, on) {
    const status = el('cfg-menu-status');
    status.className = 'cfg-status';
    status.textContent = on ? 'Adding…' : 'Removing…';
    try {
      const state = await post('/api/menu/cocktails', {
        cocktail_id: id,
        on,
        public_base: location.origin,
      });
      if (on) {
        el('hm-search').value = '';
        el('hm-results').innerHTML = '';
      }
      this._showMenu(state);
      if (state.publish_error) {
        status.className = 'cfg-status err';
        status.textContent = state.publish_error;
      }
    } catch (e) {
      status.className = 'cfg-status err';
      status.textContent = e.message;
    }
  },

  // The board as it would look, in a new tab; nothing is saved.
  _openPreview(title, subtitle, theme, ids) {
    const q = new URLSearchParams({ title, subtitle, theme, ids: ids.join(',') });
    window.open(`/menu/preview?${q}`, '_blank');
  },

  previewMenu() {
    this._openPreview(
      el('cfg-menu-title').value.trim(),
      el('cfg-menu-subtitle').value.trim(),
      el('cfg-menu-theme').value,
      (App.cocktails._menu?.menu?.drinks || []).map((d) => d.id)
    );
  },

  previewSuggestion() {
    const d = this._draft;
    this._openPreview(el('sg-name').value.trim(), d.subtitle, d.theme, this._chosenIds());
  },

  async publishMenu() {
    const status = el('cfg-menu-status');
    status.className = 'cfg-status';
    status.textContent = 'Publishing…';
    try {
      const state = await post('/api/menu/publish', {
        public_base: location.origin,
      });
      this._showMenu(state);
    } catch (e) {
      status.className = 'cfg-status err';
      status.textContent = e.message;
    }
  },
};

// ── AI settings (Manage → AI): provider, menu suggestions, image prompts ────

const Ai = {
  // One section per prompt template.
  SECTIONS: [
    {
      kind: 'ingredient',
      label: 'Ingredient image prompt',
      hint: '{name} = ingredient name, {description} = first sentence of its description. Text in [ ] is dropped when a placeholder inside it is empty.',
    },
    {
      kind: 'cocktail',
      label: 'Cocktail image prompt',
      hint: '{name} = cocktail name, {glass} = glass, {ingredients} = ingredient names, {garnish} = garnish. Text in [ ] is dropped when a placeholder inside it is empty.',
    },
  ],

  async show() {
    Modal.open('AI', '<div id="ai-wrap" class="cfg-status">Loading…</div>');
    let cfg;
    try {
      cfg = await get('/api/ai/settings');
    } catch (e) {
      // Not allowed (or failed): the message replaces the form.
      const wrap = el('ai-wrap');
      if (wrap) {
        wrap.className = 'cfg-status err';
        wrap.textContent = e.message;
      }
      return;
    }
    // Closed (or replaced) while loading: don't reopen it.
    if (!el('ai-wrap') || el('modal-overlay').classList.contains('hidden')) return;
    Modal.open(
      'AI',
      this._html(cfg),
      `<button class="btn btn-ghost" onclick="App.modal.close()">Close</button>
       <button class="btn btn-primary" id="ai-save" onclick="App.ai.save()">Save</button>`
    );
    el('cfg-ai-provider').value = cfg.ai_provider || '';
    this._fill(cfg);
    this._syncAi();
    if (cfg.ai_provider) this._loadModels();
  },

  _html(cfg) {
    const head = (t) =>
      `<div style="font-size:0.85rem;font-weight:700;color:var(--accent2);margin-bottom:12px;text-transform:uppercase;letter-spacing:.05em">${t}</div>`;
    const lbl = 'display:flex;flex-direction:column;gap:8px;font-size:0.9rem;color:var(--text-dim)';
    const prompts = this.SECTIONS.map(
      (s) => `<div class="form-group">
        <label class="form-label">${escHtml(s.label)}</label>
        <textarea class="text-input" id="aip-${s.kind}" rows="5">${escHtml(cfg[`ai_prompt_${s.kind}`] || AiImage.DEFAULTS[s.kind])}</textarea>
        <div class="cfg-status">${escHtml(s.hint)}</div>
        <button class="btn btn-ghost" onclick="App.ai.reset('${s.kind}')">Reset to default</button>
      </div>`
    );
    // A model picker: a dropdown once the provider's list loads, else a text box.
    const picker = (kind, label, hint, value) => `
            <label style="${lbl}">${label}
              <select id="cfg-${kind}-model-select" class="text-input" style="display:none"></select>
              <input type="text" id="cfg-${kind}-model" class="text-input" autocomplete="off" value="${escHtml(value || '')}">
            </label>
            <div class="cfg-status" style="margin-top:-4px">${hint}</div>`;
    return `
      <div style="display:flex;flex-direction:column;gap:20px">
        <div>
          ${head('Provider')}
          <div style="display:flex;flex-direction:column;gap:10px">
            <label style="${lbl}">Provider
              <select id="cfg-ai-provider" class="text-input" onchange="App.ai._providerChanged()">
                <option value="">None</option>
                <option value="openai">OpenAI</option>
                <option value="gemini">Google Gemini</option>
                <option value="compatible">OpenAI-compatible</option>
              </select>
            </label>
            <label id="cfg-ai-base-wrap" style="display:none;${lbl.replace('display:flex;', '')}">Base URL
              <input type="url" id="cfg-ai-base" class="text-input" placeholder="http://192.168.1.x:8080/v1" value="${escHtml(cfg.ai_base_url || '')}" onchange="App.ai._loadModels()">
            </label>
            <label style="${lbl}">API key
              <input type="password" id="cfg-ai-key" class="text-input" autocomplete="off" onchange="App.ai._loadModels()">
            </label>
          </div>
        </div>
        <hr>
        <div>
          ${head('Models')}
          <div style="display:flex;flex-direction:column;gap:10px">
            <div id="cfg-ai-model-msg" class="cfg-status"></div>
            ${picker('image', 'Image model', 'Makes the cocktail and ingredient photos.', cfg.ai_model)}
            ${picker('chat', 'Chat model', 'Picks drinks for Holiday Menu suggestions.', cfg.menu_suggest_model)}
            <div id="ai-engine" class="cfg-status"></div>
          </div>
        </div>
        <hr>
        <div>
          ${head('Image prompts')}
          ${prompts.join('')}
        </div>
        <hr>
        <div>
          ${head('TypeSafe (optional)')}
          <div style="display:flex;flex-direction:column;gap:10px">
            <div class="cfg-status">Not needed: the chat model above handles menu suggestions. With a key saved and TypeSafe switched on, suggestions use TypeSafe instead.</div>
            <label style="${lbl}">TypeSafe API key
              <input type="password" id="cfg-typesafe-key" class="text-input" autocomplete="off">
            </label>
            <label style="display:flex;align-items:center;gap:10px;font-size:0.9rem;color:var(--text-dim)">
              <input type="checkbox" id="cfg-typesafe-on" ${cfg.typesafe_enabled ? 'checked' : ''}>
              Use TypeSafe for menu suggestions (off = use the chat model; the key stays saved)
            </label>
          </div>
        </div>
        <div id="cfg-ai-message" class="cfg-status"></div>
      </div>`;
  },

  // Key placeholders and the engine line, from /api/ai/settings.
  _fill(cfg) {
    el('cfg-ai-key').placeholder = cfg.ai_key_set ? '•••• (saved)' : '';
    el('cfg-typesafe-key').placeholder = cfg.typesafe_key_set ? '•••• (saved)' : '';
    el('ai-engine').textContent = !cfg.engine
      ? 'Menu suggestions are off until a provider and chat model are set.'
      : cfg.typesafe_key_set && cfg.typesafe_enabled
        ? `Menu suggestions use ${cfg.engine}, because TypeSafe is switched on below.`
        : `Menu suggestions use ${cfg.engine}.`;
  },

  // Defaults when the model list can't load (mirrors the server's).
  _DEFAULTS: {
    image: { openai: 'gpt-image-2', gemini: 'gemini-2.5-flash-image' },
    chat: { openai: 'gpt-5.4-mini', gemini: 'gemini-2.5-flash' },
  },

  _syncAi() {
    const p = el('cfg-ai-provider').value;
    el('cfg-ai-base-wrap').style.display = p === 'compatible' ? 'flex' : 'none';
    for (const kind of ['image', 'chat']) {
      const d = this._DEFAULTS[kind][p];
      el(`cfg-${kind}-model`).placeholder = d
        ? `blank = default (${d})`
        : p === 'compatible'
          ? kind === 'image'
            ? 'required'
            : 'blank = no menu suggestions'
          : '';
    }
  },

  _providerChanged() {
    for (const kind of ['image', 'chat']) {
      el(`cfg-${kind}-model`).value = '';
      el(`cfg-${kind}-model-select`).style.display = 'none';
      el(`cfg-${kind}-model`).style.display = '';
    }
    this._syncAi();
    this._loadModels();
  },

  _model(kind) {
    const sel = el(`cfg-${kind}-model-select`);
    return sel.style.display === 'none' ? el(`cfg-${kind}-model`).value.trim() : sel.value;
  },

  // Fill both dropdowns from the provider's model list. The first option is the
  // provider default (saved as blank); fall back to text boxes when the list
  // can't be loaded.
  async _loadModels() {
    const provider = el('cfg-ai-provider').value;
    const msg = el('cfg-ai-model-msg');
    const current = { image: this._model('image'), chat: this._model('chat') };
    const req = (this._modelsReq = {});
    const stale = () => req !== this._modelsReq || !el('cfg-image-model-select');
    const useInputs = (text) => {
      for (const kind of ['image', 'chat']) {
        el(`cfg-${kind}-model-select`).style.display = 'none';
        el(`cfg-${kind}-model`).style.display = '';
        el(`cfg-${kind}-model`).value = current[kind];
      }
      msg.textContent = text;
      msg.className = 'cfg-status' + (text ? ' err' : '');
    };
    if (!provider) return useInputs('');
    msg.textContent = 'Loading models…';
    msg.className = 'cfg-status';
    let d;
    try {
      d = await post('/api/ai/models', {
        provider,
        base_url: el('cfg-ai-base').value.trim(),
        api_key: el('cfg-ai-key').value,
      });
    } catch (e) {
      if (!stale()) useInputs(e.message);
      return;
    }
    if (stale()) return;
    const lists = {
      image: { models: d.models || [], def: d.default, none: 'Choose a model' },
      chat: {
        models: d.chat_models || [],
        def: d.chat_default,
        none: 'None (menu suggestions off)',
      },
    };
    for (const kind of ['image', 'chat']) {
      const { models, def, none } = lists[kind];
      const cur = current[kind];
      if (cur && !models.includes(cur)) models.unshift(cur);
      const first = def ? `Default (${def})` : none;
      const opt = (v, t) =>
        `<option value="${escHtml(v)}" ${v === cur ? 'selected' : ''}>${escHtml(t)}</option>`;
      el(`cfg-${kind}-model-select`).innerHTML =
        opt('', first) + models.map((m) => opt(m, m)).join('');
      el(`cfg-${kind}-model-select`).style.display = '';
      el(`cfg-${kind}-model`).style.display = 'none';
    }
    msg.textContent = '';
  },

  reset(kind) {
    el(`aip-${kind}`).value = AiImage.DEFAULTS[kind];
  },

  // One save for the whole card. Keys are write-only: blank keeps the saved key
  // (a provider change with a blank key clears it, server side).
  async save() {
    const msg = el('cfg-ai-message');
    const provider = el('cfg-ai-provider').value;
    const model = this._model('image');
    const base = el('cfg-ai-base').value.trim();
    if (provider === 'compatible' && (!base || !model)) {
      msg.textContent = '✗ Base URL and image model are required';
      msg.className = 'cfg-status err';
      return;
    }
    const body = {
      ai_provider: provider,
      ai_model: model,
      ai_base_url: base,
      ai_api_key: el('cfg-ai-key').value,
      menu_suggest_model: this._model('chat'),
      typesafe_enabled: el('cfg-typesafe-on').checked,
    };
    const typesafe = el('cfg-typesafe-key').value.trim();
    if (typesafe) body.typesafe_api_key = typesafe;
    for (const { kind } of this.SECTIONS) {
      const val = el(`aip-${kind}`).value.split(/\s+/).join(' ').trim();
      // Saving the default text stores '' so later default changes still apply.
      body[`ai_prompt_${kind}`] = val === AiImage.DEFAULTS[kind] ? '' : val;
    }
    el('ai-save').disabled = true;
    try {
      await post('/config', body);
      for (const { kind } of this.SECTIONS) AiImage.templates[kind] = body[`ai_prompt_${kind}`];
      el('cfg-ai-key').value = '';
      el('cfg-typesafe-key').value = '';
      msg.textContent = '✓ Saved';
      msg.className = 'cfg-status ok';
      try {
        this._fill(await get('/api/ai/settings'));
      } catch (e) {
        /* saved; placeholders and engine line refresh on reopen */
      }
    } catch (e) {
      msg.textContent = '✗ ' + e.message;
      msg.className = 'cfg-status err';
    } finally {
      if (el('ai-save')) el('ai-save').disabled = false;
    }
  },
};

// ── App bootstrap ──────────────────────────────────────────────────────────

const App = {
  nav: Nav,
  modal: Modal,
  auth: Auth,
  shelf: Shelf,
  batchView: BatchView,
  cocktails: Cocktails,
  importer: Importer,
  favorites: Favorites,
  ingredients: Ingredients,
  imageField: ImageField,
  shoppingList: ShoppingList,
  tokens: Tokens,
  users: Users,
  glasses: Glasses,
  methods: Methods,
  settings: Settings,
  holidayMenu: HolidayMenu,
  stats: Stats,
  ai: Ai,

  _loggedIn: false,
  _initialized: false,

  async init() {
    // Install the nav override and event listeners exactly once.
    if (!this._initialized) {
      this._initialized = true;

      const syncHeader = (view) => {
        el('app-header').classList.toggle('cocktails-active', view === 'cocktails');
        el('app-header').classList.toggle('favorites-active', view === 'favorites');
      };

      const origGo = Nav.go.bind(Nav);
      Nav.go = async (view) => {
        if (!App._loggedIn && view !== 'login') {
          origGo('login');
          syncHeader('login');
          return;
        }
        origGo(view);
        syncHeader(view);
        if (view === 'shelf' && !Shelf.items.length) Shelf.load();
        if (view === 'favorites') Favorites.load();
        if (view === 'ingredients' && !Ingredients._seq) Ingredients.load();
        if (view === 'shopping-list') ShoppingList.load();
        if (view === 'tokens') Tokens.load();
        if (view === 'users') Users.load();
      };

      const origBack = Nav.back.bind(Nav);
      Nav.back = () => {
        origBack();
        syncHeader(Nav.current);
      };

      // Wire search inputs
      el('shelf-search').addEventListener(
        'input',
        debounce((e) => Shelf.filter(e.target.value), 250)
      );
      el('cocktail-search').addEventListener(
        'input',
        debounce((e) => {
          Cocktails.query = e.target.value;
          Cocktails.load();
        }, 350)
      );
      el('ingredient-search').addEventListener(
        'input',
        debounce((e) => {
          Ingredients.query = e.target.value;
          Ingredients.load();
        }, 350)
      );

      // Wire ingredient filter autocomplete
      const ingFilterInput = el('ing-filter-input');
      const ingAutoList = el('ing-autocomplete');

      el('ing-token-box').addEventListener('click', () => ingFilterInput.focus());

      const showIngAc = async (q) => {
        try {
          const params = { per_page: 20, sort: 'name' };
          if (q) params['filter[name]'] = q;
          const d = await get('/api/ingredients', params);
          const items = (d.data || []).filter(
            (i) => !Cocktails.ingredientFilter.some((f) => f.id === i.id)
          );
          Cocktails._acHighlight = -1;
          ingAutoList.innerHTML = '';
          if (!items.length) {
            ingAutoList.classList.add('hidden');
            return;
          }
          items.forEach((ing) => {
            const li = document.createElement('li');
            li.className = 'autocomplete-item';
            li.innerHTML = `<div class="ac-ing-img" id="ac-img-${ing.id}"><span class="ac-ing-placeholder">🍶</span></div><span>${escHtml(ing.name)}</span>`;
            li.addEventListener('mousedown', (e) => {
              e.preventDefault();
              Cocktails._selectIngredient({ id: ing.id, name: ing.name });
            });
            ingAutoList.appendChild(li);
          });
          ingAutoList.classList.remove('hidden');

          // Enrich each row with an image, using the ingredient detail cache when warm
          items.forEach(async (ing) => {
            try {
              const cached = Ingredients._cache.get(ing.id);
              const data = cached ?? (await get(`/api/ingredients/${ing.id}`)).data;
              if (!cached) Ingredients._cache.set(ing.id, data);
              if (data.images?.[0]) {
                const slot = el(`ac-img-${ing.id}`);
                if (slot) {
                  const img = document.createElement('img');
                  img.src = `/api/images/${data.images[0].id}/thumb`;
                  img.alt = '';
                  slot.innerHTML = '';
                  slot.appendChild(img);
                }
              }
            } catch (e) {
              /* silent */
            }
          });
        } catch (e) {
          /* silent */
        }
      };

      ingFilterInput.addEventListener('focus', () => showIngAc(ingFilterInput.value.trim()));
      ingFilterInput.addEventListener(
        'input',
        debounce(() => showIngAc(ingFilterInput.value.trim()), 250)
      );
      ingFilterInput.addEventListener('keydown', (e) => {
        const items = ingAutoList.querySelectorAll('.autocomplete-item');
        if (!items.length) return;
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          Cocktails._acHighlight = Math.min(Cocktails._acHighlight + 1, items.length - 1);
          items.forEach((it, i) => it.classList.toggle('ac-active', i === Cocktails._acHighlight));
        } else if (e.key === 'ArrowUp') {
          e.preventDefault();
          Cocktails._acHighlight = Math.max(Cocktails._acHighlight - 1, -1);
          items.forEach((it, i) => it.classList.toggle('ac-active', i === Cocktails._acHighlight));
        } else if (e.key === 'Enter' && Cocktails._acHighlight >= 0) {
          e.preventDefault();
          items[Cocktails._acHighlight]?.dispatchEvent(new MouseEvent('mousedown'));
        } else if (e.key === 'Escape') {
          ingAutoList.classList.add('hidden');
          ingFilterInput.blur();
        }
      });
      ingFilterInput.addEventListener('blur', () => {
        setTimeout(() => ingAutoList.classList.add('hidden'), 150);
      });

      el('unit-toggle-btn').textContent = UnitPref.get();
    }

    try {
      const cfg = await get('/config');
      AiImage.templates.ingredient = cfg.ai_prompt_ingredient || '';
      AiImage.templates.cocktail = cfg.ai_prompt_cocktail || '';
      if (!cfg.api_url) {
        this._loggedIn = false;
        SetupWizard.show();
        return;
      }
      if (!cfg.is_logged_in) {
        this._loggedIn = false;
        el('logout-btn').classList.add('hidden');
        Nav.go('login');
        return;
      }

      this._loggedIn = true;
      el('logout-btn').classList.remove('hidden');
      this.loadBarName(cfg.bar_id);

      // Shelf-only is the default mode; reflect it on the toggles before loading.
      Cocktails._syncShelfToggles();
      await Cocktails.load();
      Nav.go('cocktails');
    } catch (e) {
      if (e.message !== 'Please login') console.error('Init error:', e);
    }
  },

  // Show the active bar's name in the header; keep "Sugar Rim" if unknown.
  async loadBarName(barId) {
    try {
      const d = await get('/api/bars');
      const bar = (d.data || []).find((b) => String(b.id) === String(barId));
      el('header-title').textContent = bar?.name || 'Sugar Rim';
    } catch (e) {
      /* keep current title */
    }
  },
};

document.addEventListener('DOMContentLoaded', () => {
  UIScale.apply();
  App.init();
});
