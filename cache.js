/*
 * cachesim core: a set-associative cache model with no DOM code in it,
 * so the same file runs in the browser and in Node tests.
 *
 * Address layout (high bits on the left):
 *
 *   | tag | index | offset |
 *
 *   offset bits = log2(block size)      which byte inside the block
 *   index bits  = log2(number of sets)  which set the block must live in
 *   tag bits    = the rest              which block it is, among all that map to that set
 */
(function (root) {
  "use strict";

  const log2 = (n) => Math.log2(n);
  const isPow2 = (n) => Number.isInteger(n) && n > 0 && (n & (n - 1)) === 0;

  // Small seeded PRNG (mulberry32) so "random" replacement is repeatable.
  function rng(seed) {
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function validateConfig(c) {
    const errors = [];
    if (!isPow2(c.sizeBytes)) errors.push("Cache size must be a power of two.");
    if (!isPow2(c.blockBytes)) errors.push("Block size must be a power of two.");
    if (c.blockBytes > c.sizeBytes) errors.push("Block size can't be bigger than the cache.");
    const blocks = c.sizeBytes / c.blockBytes;
    const ways = c.ways === 0 ? blocks : c.ways;
    if (!isPow2(ways)) errors.push("Associativity must be a power of two.");
    if (ways > blocks) errors.push(`A ${c.sizeBytes} B cache with ${c.blockBytes} B blocks only has ${blocks} blocks, so it can't be ${ways}-way.`);
    if (!["LRU", "PLRU", "FIFO", "RANDOM"].includes(c.policy)) errors.push("Unknown replacement policy.");
    if (!["WB", "WT"].includes(c.write)) errors.push("Unknown write policy.");
    if (![16, 32].includes(c.addressBits)) errors.push("Address width must be 16 or 32 bits.");
    if (errors.length === 0) {
      const used = log2(c.blockBytes) + log2(blocks / ways);
      if (used >= c.addressBits) errors.push("Not enough address bits left for a tag. Use a smaller cache or wider addresses.");
    }
    return errors;
  }

  class Cache {
    /**
     * @param {object} c
     * @param {number} c.sizeBytes   total data capacity
     * @param {number} c.blockBytes  bytes per block (line)
     * @param {number} c.ways        lines per set; 0 means fully associative
     * @param {"LRU"|"PLRU"|"FIFO"|"RANDOM"} c.policy  PLRU = tree pseudo-LRU, what most real L1 caches use
     * @param {"WB"|"WT"} c.write    WB = write-back + write-allocate, WT = write-through + no-write-allocate
     * @param {16|32} c.addressBits
     * @param {number} [c.seed]
     */
    constructor(c) {
      const errors = validateConfig(c);
      if (errors.length) throw new Error(errors.join(" "));
      this.config = { seed: 1, ...c };
      this.blocks = c.sizeBytes / c.blockBytes;
      this.ways = c.ways === 0 ? this.blocks : c.ways;
      this.sets = this.blocks / this.ways;
      this.offsetBits = log2(c.blockBytes);
      this.indexBits = log2(this.sets);
      this.tagBits = c.addressBits - this.indexBits - this.offsetBits;
      this.reset();
    }

    reset() {
      this.lines = Array.from({ length: this.sets }, () =>
        Array.from({ length: this.ways }, () => ({ valid: false, dirty: false, tag: 0, lastUsed: -1, loadedAt: -1 }))
      );
      // Tree pseudo-LRU keeps (ways - 1) bits per set, arranged as a binary tree
      // stored in an array: node i has children 2i+1 and 2i+2. Each bit says which
      // half of the ways below it to evict next: 0 = left half, 1 = right half.
      this.plru = Array.from({ length: this.sets }, () => new Uint8Array(Math.max(this.ways - 1, 0)));
      this.time = 0;
      this.random = rng(this.config.seed);
      this.stats = { accesses: 0, hits: 0, misses: 0, reads: 0, writes: 0, evictions: 0, writebacks: 0, memReadBytes: 0, memWriteBytes: 0 };
    }

    split(address) {
      const a = address >>> 0;
      const offset = a & ((1 << this.offsetBits) - 1);
      const index = this.indexBits === 0 ? 0 : (a >>> this.offsetBits) & ((1 << this.indexBits) - 1);
      // ">>> 0" after the shift keeps the value unsigned for 32-bit addresses.
      const tag = this.offsetBits + this.indexBits >= 32 ? 0 : (a >>> (this.offsetBits + this.indexBits)) >>> 0;
      return { tag, index, offset };
    }

    /** Record a use of `way` in the PLRU tree: on the path to it, point every bit away from it. */
    plruTouch(set, way) {
      const bits = this.plru[set];
      let node = 0;
      let lo = 0;
      let hi = this.ways;
      while (hi - lo > 1) {
        const mid = (lo + hi) >> 1;
        if (way < mid) {
          bits[node] = 1; // just used the left half, so evict from the right next
          node = 2 * node + 1;
          hi = mid;
        } else {
          bits[node] = 0;
          node = 2 * node + 2;
          lo = mid;
        }
      }
    }

    /** Follow the PLRU bits from the root to a leaf: that way is the victim. */
    plruVictim(set) {
      const bits = this.plru[set];
      let node = 0;
      let lo = 0;
      let hi = this.ways;
      while (hi - lo > 1) {
        const mid = (lo + hi) >> 1;
        if (bits[node] === 0) {
          node = 2 * node + 1;
          hi = mid;
        } else {
          node = 2 * node + 2;
          lo = mid;
        }
      }
      return lo;
    }

    /**
     * Which way would be replaced if this set needed space now.
     * Returns null for Random (unpredictable by design) and for sets with a free line.
     */
    nextVictim(set) {
      if (this.config.policy === "RANDOM" || this.lines[set].some((l) => !l.valid)) return null;
      return this.config.policy === "PLRU" ? this.plruVictim(set) : this.victim(set);
    }

    /** Pick which way in a full set gets replaced. */
    victim(set) {
      const lines = this.lines[set];
      if (this.config.policy === "RANDOM") return Math.floor(this.random() * this.ways);
      if (this.config.policy === "PLRU") return this.plruVictim(set);
      const key = this.config.policy === "LRU" ? "lastUsed" : "loadedAt";
      let best = 0;
      for (let w = 1; w < lines.length; w++) if (lines[w][key] < lines[best][key]) best = w;
      return best;
    }

    /**
     * Simulate one memory access.
     * @returns {{hit:boolean, set:number, way:number|null, tag:number, index:number, offset:number,
     *            allocated:boolean, evicted:{tag:number, dirty:boolean}|null}}
     */
    access(address, isWrite = false) {
      const { tag, index, offset } = this.split(address);
      const lines = this.lines[index];
      const s = this.stats;
      const bb = this.config.blockBytes;
      this.time += 1;
      s.accesses += 1;
      isWrite ? (s.writes += 1) : (s.reads += 1);

      const way = lines.findIndex((l) => l.valid && l.tag === tag);
      if (way !== -1) {
        s.hits += 1;
        const line = lines[way];
        line.lastUsed = this.time;
        this.plruTouch(index, way);
        if (isWrite) {
          if (this.config.write === "WB") line.dirty = true;
          else s.memWriteBytes += 4; // write-through: the word goes to memory too
        }
        return { hit: true, set: index, way, tag, index, offset, allocated: false, evicted: null };
      }

      s.misses += 1;
      // Write-through caches here are no-write-allocate: a write miss goes straight to memory.
      if (isWrite && this.config.write === "WT") {
        s.memWriteBytes += 4;
        return { hit: false, set: index, way: null, tag, index, offset, allocated: false, evicted: null };
      }

      let target = lines.findIndex((l) => !l.valid);
      let evicted = null;
      if (target === -1) {
        target = this.victim(index);
        const old = lines[target];
        evicted = { tag: old.tag, dirty: old.dirty };
        s.evictions += 1;
        if (old.dirty) {
          s.writebacks += 1;
          s.memWriteBytes += bb;
        }
      }
      s.memReadBytes += bb; // fetch the whole block
      lines[target] = { valid: true, dirty: isWrite, tag, lastUsed: this.time, loadedAt: this.time };
      this.plruTouch(index, target);
      return { hit: false, set: index, way: target, tag, index, offset, allocated: true, evicted };
    }

    /** Block number = address without its offset bits. Two addresses in the same block share it. */
    blockOf(address) {
      return Math.floor((address >>> 0) / this.config.blockBytes);
    }
  }

  /**
   * Classifies every miss with the "3C" model:
   *   compulsory  first time this block was ever touched (even an infinite cache misses)
   *   capacity    a fully associative LRU cache of the same size would also miss
   *   conflict    a fully associative cache would have hit, so the miss is due to
   *               too many blocks fighting over one set
   */
  class MissClassifier {
    constructor(config) {
      this.seen = new Set();
      this.full = new Cache({ ...config, ways: 0, policy: "LRU" });
      this.counts = { compulsory: 0, capacity: 0, conflict: 0 };
    }

    classify(address, isWrite, realResult) {
      const block = this.full.blockOf(address);
      const firstTime = !this.seen.has(block);
      this.seen.add(block);
      const fullHit = this.full.access(address, isWrite).hit;
      if (realResult.hit) return null;
      const kind = firstTime ? "compulsory" : fullHit ? "conflict" : "capacity";
      this.counts[kind] += 1;
      return kind;
    }
  }

  /** Parse a trace: one access per line, "R 0x1f40" / "W 8000" / just an address (read). # starts a comment. */
  function parseTrace(text) {
    const out = [];
    const errors = [];
    text.split(/\r?\n/).forEach((raw, i) => {
      const line = raw.replace(/#.*/, "").trim();
      if (!line) return;
      const parts = line.split(/[\s,]+/);
      let op = "R";
      let addrText = parts[0];
      if (parts.length >= 2) {
        op = parts[0].toUpperCase();
        addrText = parts[1];
      }
      if (op === "L") op = "R"; // Valgrind/Lackey style
      if (op === "S") op = "W";
      if (op !== "R" && op !== "W") {
        errors.push(`Line ${i + 1}: "${parts[0]}" isn't R or W.`);
        return;
      }
      const address = /^0x/i.test(addrText) ? parseInt(addrText, 16) : /^\d+$/.test(addrText) ? parseInt(addrText, 10) : NaN;
      if (!Number.isFinite(address) || address < 0 || address > 0xffffffff) {
        errors.push(`Line ${i + 1}: "${addrText}" isn't a valid address. Use hex like 0x1f40 or a decimal number.`);
        return;
      }
      out.push({ write: op === "W", address });
    });
    return { accesses: out, errors };
  }

  function formatTrace(accesses) {
    return accesses.map((a) => `${a.write ? "W" : "R"} 0x${a.address.toString(16).padStart(4, "0")}`).join("\n");
  }

  /*
   * Built-in access patterns. Each one demonstrates a single idea.
   * Base addresses are arbitrary but block-aligned.
   */
  const PRESETS = {
    sequential: {
      label: "Array sum, one pass",
      idea: "Spatial locality. One miss brings in a whole block, so the next few ints are hits. Hit rate ≈ 1 − 4 / block size.",
      build: () => range(256).map((i) => ({ write: false, address: 0x1000 + 4 * i })),
    },
    rowMajor: {
      label: "Matrix 32×32, row by row",
      idea: "C stores matrices row by row, so walking along a row is the same as walking through memory.",
      build: () => matrix(32, (i, j) => [i, j]),
    },
    colMajor: {
      label: "Matrix 32×32, column by column",
      idea: "Same data, different loop order. Each step jumps 128 bytes, so every access can land in a new block.",
      build: () => matrix(32, (i, j) => [j, i]),
    },
    pingPong: {
      label: "Two arrays exactly one cache apart",
      idea: "a[i] and b[i] map to the same set. Direct-mapped: every access evicts the other. Try 2-way.",
      build: (cache) => {
        const gap = cache ? cache.config.sizeBytes : 512;
        return range(64).flatMap((i) => [
          { write: false, address: 0x4000 + 4 * i },
          { write: false, address: 0x4000 + gap + 4 * i },
        ]);
      },
    },
    thrash: {
      label: "Loop just bigger than the cache",
      idea: "Working set = cache + 1 block. Set associativity to fully associative: LRU then always evicts the block needed next and scores 0%. Now try Random, or pseudo-LRU.",
      build: (cache) => {
        const size = cache ? cache.config.sizeBytes : 512;
        const bb = cache ? cache.config.blockBytes : 16;
        const blocks = size / bb + 1;
        return range(4).flatMap(() => range(blocks).map((b) => ({ write: false, address: 0x8000 + b * bb })));
      },
    },
    memcpy: {
      label: "memcpy, 256 bytes",
      idea: "Half reads, half writes. Write-back sends nothing to memory until a dirty block is evicted; write-through sends every single write. Compare \"Written to memory\".",
      build: () =>
        range(64).flatMap((i) => [
          { write: false, address: 0x2000 + 4 * i },
          { write: true, address: 0x6100 + 4 * i }, // offset so src and dst don't share sets
        ]),
    },
  };

  function range(n) {
    return Array.from({ length: n }, (_, i) => i);
  }

  function matrix(n, order) {
    const out = [];
    for (let a = 0; a < n; a++)
      for (let b = 0; b < n; b++) {
        const [row, col] = order(a, b);
        out.push({ write: false, address: 0x10000 + 4 * (row * n + col) });
      }
    return out;
  }

  /** Run a whole trace on a fresh cache and return final stats + 3C counts. */
  function simulate(config, accesses) {
    const cache = new Cache(config);
    const cls = new MissClassifier(config);
    for (const a of accesses) cls.classify(a.address, a.write, cache.access(a.address, a.write));
    return { stats: { ...cache.stats }, threeC: { ...cls.counts } };
  }

  /** Average memory access time in cycles. */
  function amat(stats, hitCycles, missPenaltyCycles) {
    if (!stats.accesses) return 0;
    return hitCycles + (stats.misses / stats.accesses) * missPenaltyCycles;
  }

  const api = { Cache, MissClassifier, parseTrace, formatTrace, validateConfig, simulate, amat, PRESETS };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.CacheSim = api;
})(typeof self !== "undefined" ? self : this);
