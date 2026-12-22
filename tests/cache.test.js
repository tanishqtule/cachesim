// Run with: node --test
const test = require("node:test");
const assert = require("node:assert/strict");
const { Cache, MissClassifier, parseTrace, validateConfig, simulate, amat, PRESETS } = require("../cache.js");

const base = { sizeBytes: 512, blockBytes: 16, ways: 1, policy: "LRU", write: "WB", addressBits: 32 };
const cfg = (over = {}) => ({ ...base, ...over });

test("address split for a 512 B direct-mapped cache with 16 B blocks", () => {
  const c = new Cache(cfg());
  assert.equal(c.sets, 32);
  assert.equal(c.offsetBits, 4);
  assert.equal(c.indexBits, 5);
  assert.equal(c.tagBits, 23);
  // 0x1234 = 0001 0010 0011 0100 -> offset 0100 (4), index 00011 (3), tag 0x12 >> 1 = 0x9
  assert.deepEqual(c.split(0x1234), { tag: 0x9, index: 3, offset: 4 });
});

test("split handles the top bit of a 32-bit address", () => {
  const c = new Cache(cfg());
  const { tag } = c.split(0xffffffff);
  assert.equal(tag, 2 ** 23 - 1);
  assert.ok(tag > 0);
});

test("fully associative cache has one set and no index bits", () => {
  const c = new Cache(cfg({ ways: 0 }));
  assert.equal(c.sets, 1);
  assert.equal(c.indexBits, 0);
  assert.equal(c.split(0xabcd0).index, 0);
});

test("same block hits, next block misses", () => {
  const c = new Cache(cfg());
  assert.equal(c.access(0x100).hit, false);
  assert.equal(c.access(0x10c).hit, true); // same 16-byte block
  assert.equal(c.access(0x110).hit, false); // next block
});

test("sequential ints: miss once per block", () => {
  const { stats } = simulate(cfg({ blockBytes: 16 }), PRESETS.sequential.build());
  assert.equal(stats.misses, 256 / 4);
  assert.equal(stats.hits / stats.accesses, 0.75);
});

test("conflict in direct-mapped is fixed by 2-way", () => {
  const dm = new Cache(cfg());
  const trace = PRESETS.pingPong.build(dm);
  const one = simulate(cfg(), trace);
  const two = simulate(cfg({ ways: 2 }), trace);
  assert.equal(one.stats.hits, 0);
  assert.ok(two.stats.hits / two.stats.accesses >= 0.74);
  assert.ok(one.threeC.conflict > 0);
  assert.equal(two.threeC.conflict, 0);
});

test("LRU scores zero on a loop one block bigger than the cache; random does better", () => {
  const c = new Cache(cfg({ ways: 0 }));
  const trace = PRESETS.thrash.build(c);
  const lru = simulate(cfg({ ways: 0 }), trace);
  const rnd = simulate(cfg({ ways: 0, policy: "RANDOM" }), trace);
  assert.equal(lru.stats.hits, 0);
  assert.ok(rnd.stats.hits > 0);
});

test("LRU vs FIFO differ when a block is re-used", () => {
  // 2-way set, blocks A B A C: LRU evicts B, FIFO evicts A.
  const A = 0x000, B = 0x200, C = 0x400; // all map to set 0 in a 512 B direct-mapped layout
  const run = (policy) => {
    const c = new Cache(cfg({ ways: 2, policy }));
    [A, B, A, C].forEach((a) => c.access(a));
    return c.access(A).hit;
  };
  assert.equal(run("LRU"), true);
  assert.equal(run("FIFO"), false);
});

test("random replacement is repeatable for the same seed", () => {
  const trace = PRESETS.thrash.build(new Cache(cfg({ ways: 0 })));
  const a = simulate(cfg({ ways: 0, policy: "RANDOM", seed: 42 }), trace);
  const b = simulate(cfg({ ways: 0, policy: "RANDOM", seed: 42 }), trace);
  assert.deepEqual(a, b);
});

test("write-back: dirty block written to memory once, on eviction", () => {
  const c = new Cache(cfg());
  c.access(0x000, true);
  c.access(0x004, true);
  c.access(0x008, true);
  assert.equal(c.stats.memWriteBytes, 0);
  c.access(0x200); // same set, evicts the dirty block
  assert.equal(c.stats.writebacks, 1);
  assert.equal(c.stats.memWriteBytes, 16);
});

test("write-through no-allocate: write miss doesn't fill the cache, every write hits memory", () => {
  const c = new Cache(cfg({ write: "WT" }));
  const r = c.access(0x40, true);
  assert.equal(r.allocated, false);
  assert.equal(c.access(0x40).hit, false); // still not cached
  c.access(0x44, true); // now a write hit
  assert.equal(c.stats.memWriteBytes, 8);
  assert.equal(c.stats.writebacks, 0);
});

test("memcpy: write-back moves less data to memory than write-through", () => {
  const trace = PRESETS.memcpy.build();
  const wb = simulate(cfg({ ways: 2 }), trace).stats;
  const wt = simulate(cfg({ ways: 2, write: "WT" }), trace).stats;
  assert.ok(wt.memWriteBytes > wb.memWriteBytes);
});

test("3C counts add up to total misses", () => {
  for (const name of Object.keys(PRESETS)) {
    for (const ways of [1, 2, 0]) {
      const c = cfg({ ways });
      const { stats, threeC } = simulate(c, PRESETS[name].build(new Cache(c)));
      assert.equal(threeC.compulsory + threeC.capacity + threeC.conflict, stats.misses, `${name} ways=${ways}`);
    }
  }
});

test("a fully associative cache never has conflict misses", () => {
  for (const name of Object.keys(PRESETS)) {
    const c = cfg({ ways: 0 });
    assert.equal(simulate(c, PRESETS[name].build(new Cache(c))).threeC.conflict, 0, name);
  }
});

test("column-major matrix walk misses far more than row-major", () => {
  const row = simulate(cfg(), PRESETS.rowMajor.build()).stats;
  const col = simulate(cfg(), PRESETS.colMajor.build()).stats;
  assert.ok(col.misses > 3 * row.misses);
});

test("parseTrace accepts R/W, Lackey L/S, bare addresses, comments", () => {
  const { accesses, errors } = parseTrace("# header\nR 0x10\nW 32\n  L 0x20,4\nS 0x30\n0x40\n\n");
  assert.deepEqual(errors, []);
  assert.deepEqual(
    accesses.map((a) => [a.write, a.address]),
    [[false, 16], [true, 32], [false, 32], [true, 48], [false, 64]]
  );
});

test("parseTrace reports bad lines with line numbers", () => {
  const { accesses, errors } = parseTrace("R 0x10\nX 0x20\nR banana\n");
  assert.equal(accesses.length, 1);
  assert.match(errors[0], /^Line 2/);
  assert.match(errors[1], /^Line 3/);
});

test("validateConfig catches impossible caches", () => {
  assert.ok(validateConfig(cfg({ sizeBytes: 500 })).length);
  assert.ok(validateConfig(cfg({ ways: 64 })).length); // only 32 blocks
  assert.ok(validateConfig(cfg({ blockBytes: 1024 })).length);
  assert.ok(validateConfig(cfg({ sizeBytes: 65536, addressBits: 16 })).length); // no tag bits left
  assert.deepEqual(validateConfig(cfg()), []);
  assert.throws(() => new Cache(cfg({ ways: 3 })), /power of two/);
});

test("AMAT formula", () => {
  assert.equal(amat({ accesses: 100, misses: 10 }, 1, 100), 11);
  assert.equal(amat({ accesses: 0, misses: 0 }, 1, 100), 0);
});

test("tree pseudo-LRU: textbook 4-way example differs from true LRU", () => {
  // Fill a 4-way set with A B C D, touch A again, then bring in E.
  // True LRU evicts B (least recently used).
  // PLRU: touching A sets the root to "evict right half" and the right subtree,
  // last set when D (way 3) was used, points at way 2, so it evicts C instead.
  const blocks = [0x000, 0x080, 0x100, 0x180, 0x000, 0x200]; // 512 B, 16 B blocks, 4-way -> 8 sets; all set 0
  const run = (policy) => {
    const c = new Cache(cfg({ ways: 4, policy }));
    let last;
    for (const a of blocks) last = c.access(a);
    return last.way;
  };
  assert.equal(run("LRU"), 1);  // way of B
  assert.equal(run("PLRU"), 2); // way of C
});

test("PLRU equals LRU for 2 ways (one bit is exact)", () => {
  const trace = PRESETS.thrash.build(new Cache(cfg({ ways: 2 })));
  const lru = simulate(cfg({ ways: 2, policy: "LRU" }), trace).stats;
  const plru = simulate(cfg({ ways: 2, policy: "PLRU" }), trace).stats;
  assert.deepEqual(lru, plru);
});

test("PLRU escapes LRU's worst case on a cyclic loop", () => {
  const c = cfg({ ways: 0 });
  const trace = PRESETS.thrash.build(new Cache(c));
  assert.equal(simulate({ ...c, policy: "LRU" }, trace).stats.hits, 0);
  assert.ok(simulate({ ...c, policy: "PLRU" }, trace).stats.hits > 0);
});

test("nextVictim matches the line that actually gets evicted", () => {
  for (const policy of ["LRU", "PLRU", "FIFO"]) {
    const c = new Cache(cfg({ ways: 4, policy }));
    [0x000, 0x080, 0x100, 0x180, 0x080, 0x000].forEach((a) => c.access(a));
    const predicted = c.nextVictim(0);
    const r = c.access(0x400); // new block in set 0
    assert.equal(r.way, predicted, policy);
  }
});

test("nextVictim is null for random replacement and for sets with space", () => {
  const rnd = new Cache(cfg({ ways: 2, policy: "RANDOM" }));
  [0x000, 0x100].forEach((a) => rnd.access(a));
  assert.equal(rnd.nextVictim(0), null);
  const lru = new Cache(cfg({ ways: 2 }));
  lru.access(0x000);
  assert.equal(lru.nextVictim(0), null);
});
