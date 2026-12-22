# Learning notes: cachesim

Tick a box only when you can explain it out loud without looking.

## Read in this order

1. `cache.js` top comment, then `Cache.split()`. Split `0x1234` by hand for a 512 B, 16 B-block, direct-mapped cache. The answer is in the first test.
2. `Cache.access()`: the hit path, the miss path, the write-through shortcut.
3. `Cache.victim()`: how LRU and FIFO differ by one field (`lastUsed` vs `loadedAt`). Then `plruTouch()` / `plruVictim()`: draw the tree for 4 ways and replay the unit test "textbook 4-way example" on paper.
4. `MissClassifier`: the 3C model.
5. `PRESETS`: for each one, predict the hit rate *before* running it.
6. `tests/cache.test.js`
7. `app.js`: `rebuild()`, `step()`, `paintSet()`. Why does `runToEnd()` skip drawing until the end? Then `readHash()` / `writeHash()`: why does `readHash` only accept values that exist in the menus?
8. `tests/e2e.test.js`: browser tests with Playwright.

## Concepts to be able to explain

- [ ] Temporal vs spatial locality, with an example of each from the presets
- [ ] Direct-mapped vs set-associative vs fully associative: trade-offs in hardware cost and speed
- [ ] Number of sets = blocks / ways; bits for offset, index, tag
- [ ] LRU, FIFO, random, and why LRU can be the *worst* on a cyclic loop
- [ ] Tree pseudo-LRU: storage cost (ways − 1 bits vs log2(ways!) for true LRU) and how the bits are updated
- [ ] Binary tree stored in an array (children of node i at 2i+1, 2i+2)
- [ ] Write-back vs write-through; write-allocate vs no-write-allocate; dirty bit
- [ ] The 3C model and how this code computes it
- [ ] AMAT = hit time + miss rate × miss penalty
- [ ] Why loop order matters for matrices in C (row-major) vs Fortran (column-major)
- [ ] Why `>>> 0` appears in the code (JavaScript bitwise ops are signed 32-bit)
- [ ] Seeded pseudo-random number generator: why use one in a simulator
- [ ] Security: what the Content-Security-Policy in `index.html` blocks, why bar widths are set with `el.style.width` instead of `style=""`, and why a shared link only accepts values that exist in the menus (see SECURITY.md)

## Questions an interviewer could ask

- "A 32 KB, 8-way cache with 64 B lines and 32-bit addresses: how many tag bits?"
- "Why don't real L1 caches use full LRU at 8 ways?" (cost: pseudo-LRU needs 7 bits per set; exact LRU needs at least log2(8!) ≈ 16)
- "What's the difference between a unit test and an end-to-end test? Why have both?"
- "How would you add an L2 cache to this?"
- "Why is the cache model in a separate file from the UI?"

## Try this

- [ ] Find a cache size where column-by-column matrix access stops being terrible
- [ ] Find a trace where pseudo-LRU does worse than true LRU
- [ ] Record a real trace with `valgrind --tool=lackey --trace-mem=yes ./a.out` and paste part of it in

## My notes

_(write here as you go)_
