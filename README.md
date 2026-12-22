# cachesim

**An interactive, step-by-step simulator for understanding CPU cache behaviour.**

Live demo: https://tanishqtule.github.io/cachesim/

![Cache simulator interface](docs/screenshot.png)

Instead of showing only a final hit rate, `cachesim` explains each access: how the address is split into tag, index and offset; whether the access hits; which cache line is selected; and why a miss occurred.

## Features

- Configure cache capacity, block size, address width and associativity—from direct-mapped to fully associative.
- Compare LRU, tree pseudo-LRU, FIFO and seeded-random replacement policies.
- Switch between write-back and write-through policies.
- Step through, play, pause or run a trace to completion; use keyboard shortcuts for navigation.
- Classify misses using the compulsory / capacity / conflict (3C) model.
- Compare associativities and calculate average memory access time from configurable hit and miss costs.
- Load built-in locality patterns or paste custom read/write traces, including Valgrind Lackey-style `L` and `S` records.
- Encode valid simulator settings in the URL so an experiment can be shared as a reproducible link.

## Run locally

No build step or runtime dependency is required. Open `index.html` directly, or serve the folder:

```bash
python3 -m http.server
```

Then visit `http://localhost:8000`.

## Tests

Node.js 18 or newer is recommended.

```bash
npm install
npm test
```

To enable the browser tests, install Chromium for Playwright:

```bash
npx playwright install chromium
npm test
```

The tests cover the cache model, replacement policies, miss classification, trace parsing, URL-state validation, keyboard interactions and browser behaviour.

## How the model works

For a byte address, the simulator divides the bit pattern into:

```text
|            tag            |   set index   | block offset |
```

The offset selects a byte within a block, the index selects a set, and the tag identifies the memory block within that set. On a miss, the configured replacement policy chooses a victim when the set is full.

The 3C classifier runs a same-capacity fully associative LRU reference cache alongside the configured cache. First touches are compulsory misses; misses also seen by the reference cache are capacity misses; the remaining misses are conflict misses.

## Code map

| File | Responsibility |
|---|---|
| `cache.js` | Cache model, replacement algorithms, trace parser, presets and miss classifier |
| `app.js` | Browser interface, simulation controls and visual rendering |
| `index.html` | Application structure and security policy |
| `tests/` | Model and Playwright browser tests |

## Scope and assumptions

This is an educational, single-level data-cache model. It does not model L2/L3 caches, instruction caches, TLBs, coherence or out-of-order execution. A single access is assumed not to span multiple blocks. Some display limits apply to very large set/way configurations; the simulator model itself can still process them.

## Privacy and security

The application runs locally in the browser. Traces and settings are not uploaded to a server. See [`SECURITY.md`](SECURITY.md) for the security model and responsible disclosure instructions.

## Learning notes

[`docs/LEARNING.md`](docs/LEARNING.md) covers address decomposition, locality, replacement policies, write policies, AMAT and the 3C model.

## License

MIT. See [`LICENSE`](LICENSE).
