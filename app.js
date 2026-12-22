/* cachesim UI. All cache behaviour lives in cache.js; this file only draws it. */
(function () {
  "use strict";
  // Bar widths are set through the DOM rather than inline style attributes, so the
  // page's Content-Security-Policy can forbid inline styles.
  const applyWidths = (root) => { for (const el of root.querySelectorAll("[data-w]")) el.style.width = el.dataset.w + "%"; };
  const { Cache, MissClassifier, parseTrace, formatTrace, validateConfig, simulate, amat, PRESETS } = window.CacheSim;

  const $ = (id) => document.getElementById(id);
  const el = {
    size: $("size"), block: $("block"), ways: $("ways"), policy: $("policy"), write: $("write"), abits: $("abits"),
    preset: $("preset"), idea: $("idea"), trace: $("trace"), loadTrace: $("load-trace"),
    configError: $("config-error"), traceError: $("trace-error"),
    hitCycles: $("hit-cycles"), missCycles: $("miss-cycles"),
    step: $("step"), play: $("play"), run: $("run"), reset: $("reset"), speed: $("speed"), progress: $("progress"),
    copyLink: $("copy-link"), copied: $("copied"),
    pins: $("pins"), fields: $("fields"), op: $("op"), hex: $("hex"), verdict: $("verdict"),
    shape: $("shape"), sets: $("sets"), log: $("log"),
    rate: $("rate"), spark: $("spark"), numbers: $("numbers"), threec: $("threec"), sweep: $("sweep"),
  };

  const state = {
    cache: null,
    classifier: null,
    trace: [],
    custom: null, // trace the user pasted, if any
    pos: 0,
    hitHistory: [],
    log: [],
    lastAddress: null,
    cells: [], // cells[set][way] -> <td>
    rows: [],
    activeSet: null,
    timer: null,
  };

  // ---------- setup ----------

  for (const [key, p] of Object.entries(PRESETS)) {
    el.preset.add(new Option(p.label, key));
  }
  el.preset.add(new Option("My trace", "custom"));

  function readConfig() {
    return {
      sizeBytes: +el.size.value,
      blockBytes: +el.block.value,
      ways: +el.ways.value,
      policy: el.policy.value,
      write: el.write.value,
      addressBits: +el.abits.value,
      seed: 7,
    };
  }

  // ---------- shareable links ----------
  // The settings live in the URL after #, e.g. #size=512&ways=2&policy=PLRU&preset=pingPong,
  // so a link reopens the same experiment. Pasted traces are not included (they can be huge).

  const LINKED = { size: el.size, block: el.block, ways: el.ways, policy: el.policy, write: el.write, abits: el.abits, preset: el.preset };

  function readHash() {
    const params = new URLSearchParams(location.hash.slice(1));
    for (const [key, select] of Object.entries(LINKED)) {
      const v = params.get(key);
      // Only accept values that exist in the menu; ignore anything else in the link.
      if (v !== null && [...select.options].some((o) => o.value === v) && v !== "custom") select.value = v;
    }
  }

  function writeHash() {
    const params = new URLSearchParams();
    for (const [key, select] of Object.entries(LINKED)) {
      if (!(key === "preset" && select.value === "custom")) params.set(key, select.value);
    }
    history.replaceState(null, "", "#" + params.toString());
  }

  function rebuild({ keepTraceText = false } = {}) {
    stop();
    writeHash();
    const config = readConfig();
    const errors = validateConfig(config);
    el.configError.textContent = errors.join(" ");
    const usable = errors.length === 0;
    [el.step, el.play, el.run, el.reset].forEach((b) => (b.disabled = !usable));
    if (!usable) return;

    state.cache = new Cache(config);
    state.classifier = new MissClassifier(config);

    const key = el.preset.value;
    if (key === "custom") {
      state.trace = state.custom || [];
      el.idea.textContent = state.trace.length ? `${state.trace.length} accesses from your trace.` : "Paste a trace below and choose Use this trace.";
    } else {
      // Some presets depend on cache size (e.g. "one cache apart"), so build with the live cache.
      state.trace = PRESETS[key].build(state.cache);
      el.idea.textContent = PRESETS[key].idea;
      if (!keepTraceText) el.trace.value = formatTrace(state.trace);
    }

    state.pos = 0;
    state.hitHistory = [];
    state.log = [];
    state.lastAddress = null;
    state.activeSet = null;

    buildTable();
    renderAddress(null);
    renderShape();
    renderStats();
    renderSweep();
    renderProgress();
  }

  // ---------- address strip ----------

  function renderAddress(address, result) {
    const c = state.cache;
    const bits = c.config.addressBits;
    el.pins.style.setProperty("--bits", bits);
    el.fields.style.setProperty("--bits", bits);

    const value = address == null ? 0 : address >>> 0;
    const prev = state.lastAddress == null ? null : state.lastAddress >>> 0;
    const frag = document.createDocumentFragment();
    for (let i = bits - 1; i >= 0; i--) {
      const bit = Math.floor(value / 2 ** i) % 2;
      const kind = i < c.offsetBits ? "offset" : i < c.offsetBits + c.indexBits ? "index" : "tag";
      const pin = document.createElement("div");
      pin.className = `pin ${kind}${bit ? " one" : ""}`;
      pin.textContent = bit;
      if (prev != null && Math.floor(prev / 2 ** i) % 2 !== bit) pin.classList.add("flip");
      frag.appendChild(pin);
    }
    el.pins.replaceChildren(frag);
    requestAnimationFrame(() => setTimeout(() => el.pins.querySelectorAll(".flip").forEach((p) => p.classList.remove("flip")), 160));

    const parts = c.split(value);
    const fields = [
      ["tag", c.tagBits, parts.tag],
      ["index", c.indexBits, parts.index],
      ["offset", c.offsetBits, parts.offset],
    ].filter(([, n]) => n > 0);
    el.fields.replaceChildren(
      ...fields.map(([name, n, v]) => {
        const f = document.createElement("div");
        f.className = `field ${name}`;
        f.style.gridColumn = `span ${n}`;
        f.innerHTML = `<b>${name}</b> ${n} bit${n > 1 ? "s" : ""}${address == null ? "" : `<span>${v}</span>`}`;
        return f;
      })
    );

    if (address == null) {
      el.op.textContent = "–";
      el.hex.textContent = "Press Step to make the first access";
      el.verdict.textContent = "";
      el.verdict.className = "verdict";
      return;
    }
    const width = bits / 4;
    el.hex.textContent = "0x" + value.toString(16).padStart(width, "0");
    if (result) {
      const where = c.sets > 1 ? `set ${result.set}` : "the only set";
      let text;
      if (result.hit) text = `Hit in ${where}, way ${result.way}`;
      else if (!result.allocated) text = `Miss (${result.kind}). Write sent straight to memory`;
      else {
        text = `Miss (${result.kind}), loaded into ${where}, way ${result.way}`;
        if (result.evicted) text += `, evicting tag 0x${result.evicted.tag.toString(16)}${result.evicted.dirty ? " (dirty, written back)" : ""}`;
      }
      el.verdict.textContent = text;
      el.verdict.className = `verdict ${result.hit ? "hit" : "miss"}`;
    }
  }

  function renderShape() {
    const c = state.cache;
    const kind = c.ways === 1 ? "direct-mapped" : c.sets === 1 ? "fully associative" : `${c.ways}-way`;
    el.shape.textContent = `${c.blocks} blocks of ${c.config.blockBytes} B arranged as ${c.sets} set${c.sets > 1 ? "s" : ""} × ${c.ways} way${c.ways > 1 ? "s" : ""} (${kind}).`;
  }

  // ---------- cache table ----------

  const MAX_ROWS = 256;

  function buildTable() {
    const c = state.cache;
    const shownWays = Math.min(c.ways, 16);
    const head = document.createElement("tr");
    head.innerHTML = `<th class="set" scope="col">set</th>` + Array.from({ length: shownWays }, (_, w) => `<th scope="col">way ${w}</th>`).join("");
    const thead = document.createElement("thead");
    thead.appendChild(head);
    const tbody = document.createElement("tbody");
    state.cells = [];
    state.rows = [];
    const rows = Math.min(c.sets, MAX_ROWS);
    for (let s = 0; s < rows; s++) {
      const tr = document.createElement("tr");
      tr.innerHTML = `<th class="set" scope="row">${s}</th>`;
      const cells = [];
      for (let w = 0; w < shownWays; w++) {
        const td = document.createElement("td");
        td.className = "empty";
        td.textContent = "empty";
        tr.appendChild(td);
        cells.push(td);
      }
      tbody.appendChild(tr);
      state.cells.push(cells);
      state.rows.push(tr);
    }
    el.sets.replaceChildren(thead, tbody);
    if (c.sets > MAX_ROWS || c.ways > 16) {
      el.shape.dataset.note = "1";
    }
  }

  function paintSet(set, highlight) {
    const c = state.cache;
    const cells = state.cells[set];
    if (!cells) return; // set beyond the displayed rows
    const lines = c.lines[set];
    const key = c.config.policy === "FIFO" ? "loadedAt" : "lastUsed";
    const next = c.nextVictim(set);
    const times = lines.filter((l) => l.valid).map((l) => l[key]);
    const newest = Math.max(...times, 0);
    const oldest = Math.min(...times, newest);
    cells.forEach((td, w) => {
      const l = lines[w];
      td.className = "";
      if (!l.valid) {
        td.className = "empty";
        td.textContent = "empty";
      } else {
        const tagHex = "0x" + l.tag.toString(16);
        // Bar length shows recency (LRU) or load order (FIFO): the shortest bar goes next.
        const share = newest === oldest ? 1 : 0.2 + (0.8 * (l[key] - oldest)) / (newest - oldest);
        // Recency bars only make sense for policies that track exact order.
        const showAge = (c.config.policy === "LRU" || c.config.policy === "FIFO") && c.ways > 1;
        td.innerHTML = `<span class="t">${tagHex}</span>${l.dirty ? '<span class="d">dirty</span>' : ""}` +
          (next === w && c.ways > 1 ? '<span class="next">next out</span>' : "") +
          (showAge ? `<span class="age" data-w="${Math.round(share * 100)}"></span>` : "");
      }
      applyWidths(td);
      if (highlight && highlight.way === w) td.classList.add(highlight.hit ? "hit" : "miss");
    });
  }

  function setActiveRow(set) {
    if (state.activeSet != null && state.rows[state.activeSet]) {
      state.rows[state.activeSet].classList.remove("active");
      paintSet(state.activeSet, null);
    }
    state.activeSet = set;
    const row = state.rows[set];
    if (row) {
      row.classList.add("active");
      const wrap = $("table-wrap");
      const top = row.offsetTop - wrap.clientHeight / 2;
      wrap.scrollTo({ top: Math.max(0, top), behavior: "auto" });
    }
  }

  // ---------- stepping ----------

  function doAccess(a) {
    const r = state.cache.access(a.address, a.write);
    r.kind = state.classifier.classify(a.address, a.write, r);
    state.hitHistory.push(r.hit);
    state.log.unshift({ a, r });
    if (state.log.length > 10) state.log.pop();
    return r;
  }

  function step() {
    if (state.pos >= state.trace.length) return stop();
    const a = state.trace[state.pos++];
    const r = doAccess(a);
    setActiveRow(r.set);
    paintSet(r.set, r);
    el.op.textContent = a.write ? "W" : "R";
    renderAddress(a.address, r);
    state.lastAddress = a.address;
    renderStats();
    renderProgress();
    if (state.pos >= state.trace.length) stop();
  }

  function runToEnd() {
    stop();
    let last = null;
    while (state.pos < state.trace.length) {
      const a = state.trace[state.pos++];
      last = { a, r: doAccess(a) };
    }
    // Repaint everything once at the end instead of on every access.
    for (let s = 0; s < state.cells.length; s++) paintSet(s, null);
    if (last) {
      setActiveRow(last.r.set);
      paintSet(last.r.set, last.r);
      el.op.textContent = last.a.write ? "W" : "R";
      renderAddress(last.a.address, last.r);
      state.lastAddress = last.a.address;
    }
    renderStats();
    renderProgress();
  }

  function play() {
    if (state.timer) return stop();
    if (state.pos >= state.trace.length) rebuild({ keepTraceText: true });
    el.play.textContent = "Pause";
    const tick = () => {
      step();
      if (state.timer) state.timer = setTimeout(tick, 1000 / +el.speed.value);
    };
    state.timer = setTimeout(tick, 0);
  }

  function stop() {
    if (state.timer) clearTimeout(state.timer);
    state.timer = null;
    el.play.textContent = "Play";
  }

  // ---------- stats ----------

  function pct(x) {
    return Number.isFinite(x) ? `${(x * 100).toFixed(1)}%` : "–";
  }

  function bytes(n) {
    return n >= 1024 ? `${(n / 1024).toFixed(1)} KB` : `${n} B`;
  }

  function renderStats() {
    const s = state.cache.stats;
    el.rate.textContent = s.accesses ? pct(s.hits / s.accesses) : "–";
    const t = amat(s, +el.hitCycles.value || 1, +el.missCycles.value || 1);
    const rows = [
      ["Accesses", s.accesses],
      ["Hits", s.hits],
      ["Misses", s.misses],
      ["Average access time", s.accesses ? `${t.toFixed(1)} cycles` : "–"],
      ["Read from memory", bytes(s.memReadBytes)],
      ["Written to memory", bytes(s.memWriteBytes)],
      ["Dirty write-backs", s.writebacks],
    ];
    el.numbers.innerHTML = rows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join("");

    const c3 = state.classifier.counts;
    const total = c3.compulsory + c3.capacity + c3.conflict;
    el.threec.innerHTML = ["compulsory", "capacity", "conflict"]
      .map((k) => `<i class="${k}" data-w="${total ? (100 * c3[k]) / total : 0}"></i>`)
      .join("");
    applyWidths(el.threec);
    el.threec.setAttribute("aria-label", `Compulsory ${c3.compulsory}, capacity ${c3.capacity}, conflict ${c3.conflict}`);
    document.querySelectorAll(".legend li").forEach((li, i) => {
      const k = ["compulsory", "capacity", "conflict"][i];
      let span = li.querySelector("span");
      if (!span) li.appendChild((span = document.createElement("span")));
      span.textContent = c3[k];
    });
    drawSpark();
  }

  function drawSpark() {
    const canvas = el.spark;
    const dpr = window.devicePixelRatio || 1;
    const w = canvas.clientWidth;
    const h = canvas.clientHeight || 56;
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    const g = canvas.getContext("2d");
    g.scale(dpr, dpr);
    g.clearRect(0, 0, w, h);
    const css = getComputedStyle(document.documentElement);
    g.strokeStyle = css.getPropertyValue("--line");
    g.lineWidth = 1;
    g.beginPath();
    g.moveTo(0, h - 0.5);
    g.lineTo(w, h - 0.5);
    g.stroke();
    const hist = state.hitHistory;
    const n = Math.max(state.trace.length, 1);
    if (!hist.length) return;
    g.strokeStyle = css.getPropertyValue("--hit");
    g.lineWidth = 1.6;
    g.beginPath();
    let hits = 0;
    hist.forEach((hit, i) => {
      hits += hit ? 1 : 0;
      const x = ((i + 1) / n) * w;
      const y = h - 3 - (hits / (i + 1)) * (h - 6);
      i === 0 ? g.moveTo(x, y) : g.lineTo(x, y);
    });
    g.stroke();
  }

  function renderProgress() {
    const done = state.pos;
    const total = state.trace.length;
    el.progress.textContent = total ? `Access ${done} of ${total}` : "No accesses loaded";
    el.step.disabled = done >= total;
    el.run.disabled = done >= total;
    el.log.innerHTML = state.log
      .map(({ a, r }) => {
        const hex = "0x" + a.address.toString(16);
        const what = r.hit ? `<span class="h">hit</span> set ${r.set}` : `<span class="m">miss</span> ${r.kind}`;
        return `<li><span>${a.write ? "W" : "R"}</span><span>${hex}</span><span>${what}</span></li>`;
      })
      .join("");
  }

  function renderSweep() {
    const base = readConfig();
    const options = [1, 2, 4, 8, 0];
    const rows = options
      .map((ways) => {
        const cfg = { ...base, ways };
        if (validateConfig(cfg).length || !state.trace.length) return "";
        const { stats } = simulate(cfg, state.trace);
        const rate = stats.hits / stats.accesses;
        const label = ways === 1 ? "Direct-mapped" : ways === 0 ? "Fully assoc." : `${ways}-way`;
        const current = ways === base.ways ? " current" : "";
        return `<div class="row${current}"><span>${label}</span><span class="bar"><i data-w="${(rate * 100).toFixed(1)}"></i></span><span class="pct">${pct(rate)}</span></div>`;
      })
      .join("");
    el.sweep.innerHTML = rows || `<p class="hint">Load a trace to compare.</p>`;
    applyWidths(el.sweep);
  }

  // ---------- events ----------

  [el.size, el.block, el.ways, el.policy, el.write, el.abits].forEach((s) => s.addEventListener("change", () => rebuild({ keepTraceText: el.preset.value === "custom" })));
  el.preset.addEventListener("change", () => rebuild());
  el.step.addEventListener("click", () => { stop(); step(); });
  el.play.addEventListener("click", play);
  el.run.addEventListener("click", runToEnd);
  el.reset.addEventListener("click", () => rebuild({ keepTraceText: true }));
  [el.hitCycles, el.missCycles].forEach((i) => i.addEventListener("input", renderStats));
  el.loadTrace.addEventListener("click", () => {
    const { accesses, errors } = parseTrace(el.trace.value);
    el.traceError.textContent = errors.slice(0, 3).join(" ") + (errors.length > 3 ? ` (and ${errors.length - 3} more)` : "");
    if (!accesses.length) {
      if (!errors.length) el.traceError.textContent = "The trace is empty. Add at least one line like R 0x40.";
      return;
    }
    if (accesses.length > 200000) {
      el.traceError.textContent = "That's over 200,000 accesses. Trim the trace so the page stays responsive.";
      return;
    }
    state.custom = accesses;
    el.preset.value = "custom";
    rebuild({ keepTraceText: true });
  });
  window.addEventListener("resize", drawSpark);

  el.copyLink.addEventListener("click", async () => {
    writeHash();
    try {
      await navigator.clipboard.writeText(location.href);
      el.copied.textContent = "Link copied";
    } catch {
      el.copied.textContent = "Copy the address bar to share this setup";
    }
    setTimeout(() => (el.copied.textContent = ""), 2500);
  });

  // Keyboard shortcuts, ignored while typing in a field.
  document.addEventListener("keydown", (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.target.closest("input, textarea, select")) return;
    const k = e.key.toLowerCase();
    if (k === "arrowright") { stop(); step(); }
    else if (k === "p") play();
    else if (k === "e") runToEnd();
    else if (k === "r") rebuild({ keepTraceText: true });
    else return;
    e.preventDefault();
  });

  window.addEventListener("hashchange", () => { readHash(); rebuild(); });

  readHash();
  rebuild();
})();
