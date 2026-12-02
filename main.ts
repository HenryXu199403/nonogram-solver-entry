// make.fun "Build the best nonogram solver" entry.
// Reads /input/<id>/puzzle.txt, writes /output/<id>/solution.txt.
// Deterministic: every cut-off is a work count, never the clock.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const IN = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUT = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

const UNKNOWN = 0, FILL = 1, EMPTY = 2;

function parse(text) {
  const lines = text.split('\n');
  const [W, H] = lines[0].trim().split(/\s+/).map(Number);
  const clueOf = (s) => ((s ?? '').trim() ? s.trim().split(/\s+/).map(Number).filter((n) => n > 0) : []);
  const rows = [], cols = [];
  for (let r = 0; r < H; r++) rows.push(clueOf(lines[1 + r]));
  for (let c = 0; c < W; c++) cols.push(clueOf(lines[1 + H + c]));
  return { W, H, rows, cols };
}

// ---------------------------------------------------------------- one line ---
// A clue read left to right is a small automaton:
//   G(k)  k blocks placed, in a gap        (place empty, or start block k)
//   S(k)  block k-1 just ended             (the next cell must be empty)
//   B(i,c) inside block i, c cells placed  (must place filled)
// Every valid arrangement is one path from G(0) to G(n)/S(n), so a forward and a
// backward reachability pass decides exactly which cells every arrangement agrees
// on. That is complete line reasoning, and there is nothing stronger per line.
function makeLine(idx, clue) {
  const L = idx.length, n = clue.length;
  const nG = n + 1;
  const sIdx = new Int32Array(n + 1);
  for (let k = 0; k <= n; k++) sIdx[k] = nG + k;
  const blockBase = new Int32Array(n);
  let nb = nG + (n + 1);
  for (let i = 0; i < n; i++) {
    if (clue[i] > 1) { blockBase[i] = nb; nb += clue[i] - 1; } else blockBase[i] = -1;
  }
  const S = nb;
  const trans = new Int32Array(S * 3).fill(-1);
  for (let k = 0; k <= n; k++) {
    trans[k * 3 + EMPTY] = k;
    if (k < n) trans[k * 3 + FILL] = clue[k] === 1 ? sIdx[k + 1] : blockBase[k];
  }
  for (let k = 1; k <= n; k++) trans[sIdx[k] * 3 + EMPTY] = k;
  for (let i = 0; i < n; i++) {
    if (clue[i] <= 1) continue;
    for (let c = 1; c < clue[i]; c++) {
      const s = blockBase[i] + c - 1;
      trans[s * 3 + FILL] = c + 1 === clue[i] ? sIdx[i + 1] : s + 1;
    }
  }
  const words = (L + 1) * S;
  // lo/hi/needAfter are only kept so the older t/*.mjs probes still run.
  const needAfter = new Int32Array(n + 1);
  for (let i = n - 1; i >= 0; i--) needAfter[i] = needAfter[i + 1] + clue[i] + (i + 1 < n ? 1 : 0);
  return {
    idx, clue, L, n, S, trans, sIdx, goal: sIdx[n], needAfter,
    lo: new Int32Array(Math.max(n, 1)), hi: new Int32Array(Math.max(n, 1)),
    possible: new Uint8Array(L),
    fwd: new Uint8Array(words), bwd: new Uint8Array(words),
    cntF: new Float64Array(words), cntB: new Float64Array(words),
    changed: new Int32Array(L),
    ops: 0,
  };
}

function checkRuns(grid, line) {
  const { idx, clue, L, n } = line;
  let k = 0, run = 0;
  for (let j = 0; j < L; j++) {
    if (grid[idx[j]] === FILL) { run++; continue; }
    if (run) { if (k >= n || clue[k] !== run) return false; k++; run = 0; }
  }
  if (run) { if (k >= n || clue[k] !== run) return false; k++; }
  return k === n;
}

// Mark what the clue forces on one line: 1+ = cells decided, 0 = nothing, -1 = contradiction.
function solveLine(grid, line) {
  const { idx, L, S, trans, sIdx, n, fwd, bwd } = line;
  let unknown = false;
  for (let j = 0; j < L; j++) if (grid[idx[j]] === UNKNOWN) { unknown = true; break; }
  if (!unknown) { line.ops = L + 1; return checkRuns(grid, line) ? 0 : -1; }

  const cells = (L + 1) * S;
  fwd.fill(0, 0, cells);
  fwd[0] = 1;
  let ops = 0;
  for (let j = 0; j < L; j++) {
    const a = j * S, z = a + S;
    const v = grid[idx[j]];
    const okF = v !== EMPTY, okE = v !== FILL;
    let any = 0;
    for (let s = 0; s < S; s++) {
      if (fwd[a + s] === 0) continue;
      if (okF) { const t = trans[s * 3 + FILL]; if (t >= 0) { fwd[z + t] = 1; any = 1; } }
      if (okE) { const t = trans[s * 3 + EMPTY]; if (t >= 0) { fwd[z + t] = 1; any = 1; } }
    }
    ops += S;
    if (!any) { line.ops = ops; return -1; }
  }
  const last = L * S;
  if (fwd[last + n] === 0 && fwd[last + sIdx[n]] === 0) { line.ops = ops; return -1; }
  // backwards, and decide each cell on the way: a cell that every surviving
  // arrangement fills is filled, and one that none covers is empty.
  bwd.fill(0, 0, cells);
  bwd[last + n] = 1;
  bwd[last + sIdx[n]] = 1;
  let changed = 0;
  const list = line.changed;
  for (let j = L - 1; j >= 0; j--) {
    const a = j * S, z = a + S;
    const v = grid[idx[j]];
    const okF = v !== EMPTY, okE = v !== FILL;
    let canF = 0, canE = 0;
    for (let s = 0; s < S; s++) {
      let ok = 0, t = -1;
      if (okF) { t = trans[s * 3 + FILL]; if (t >= 0 && bwd[z + t]) ok = 1; }
      if (!ok && okE) { t = trans[s * 3 + EMPTY]; if (t >= 0 && bwd[z + t]) ok = 1; }
      if (ok) bwd[a + s] = 1;
      if (v !== UNKNOWN || fwd[a + s] === 0) continue;
      if (!canF && okF) { const t2 = trans[s * 3 + FILL]; if (t2 >= 0 && bwd[z + t2]) canF = 1; }
      if (!canE && okE) { const t2 = trans[s * 3 + EMPTY]; if (t2 >= 0 && bwd[z + t2]) canE = 1; }
    }
    ops += S;
    if (v !== UNKNOWN) continue;
    if (canF && canE) continue;
    if (!canF && !canE) { line.ops = ops; return -1; }
    grid[idx[j]] = canF ? FILL : EMPTY;
    if (list) list[changed] = idx[j];
    changed++;
  }
  line.ops = ops;
  return changed;
}

// ------------------------------------------------------------- propagation ---
// Seed some lines, then let every change re-queue the lines across it.
function propagate(grid, ctx, seeds) {
  const { H, W, lines, dirty, queue } = ctx;
  let qh = 0, qt = 0;
  if (seeds) {
    for (let i = 0; i < seeds.length; i++) {
      const li = seeds[i];
      if (!dirty[li]) { dirty[li] = 1; queue[qt++] = li; }
    }
  } else {
    for (let i = 0; i < lines.length; i++) { dirty[i] = 1; queue[qt++] = i; }
  }
  while (qh < qt) {
    const li = queue[qh++];
    const line = lines[li];
    dirty[li] = 0;
    const v = solveLine(grid, line);
    ctx.stat.ops += line.ops;
    if (v < 0) {
      for (let i = qh; i < qt; i++) dirty[queue[i]] = 0;
      return -1;
    }
    if (v > 0) {
      // only the lines that cross a cell this line just decided need another look
      const list = line.changed;
      const isRow = li < H;
      for (let i = 0; i < v; i++) {
        const p = list[i];
        const j = isRow ? H + (p % W) : (p / W) | 0;
        if (!dirty[j]) { dirty[j] = 1; if (qt === queue.length) { for (let k = qh; k < qt; k++) dirty[queue[k]] = 0; return -2; } queue[qt++] = j; }
      }
    }
  }
  for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) return 0;
  return 1;
}

function verify(grid, ctx) {
  const { W, H, rows, cols } = ctx;
  const runsOf = (len, at) => {
    const out = [];
    let run = 0;
    for (let k = 0; k < len; k++) {
      if (at(k) === FILL) run++;
      else { if (run) out.push(run); run = 0; }
    }
    if (run) out.push(run);
    return out;
  };
  const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
  for (let r = 0; r < H; r++) if (!same(runsOf(W, (c) => grid[r * W + c]), rows[r])) return false;
  for (let c = 0; c < W; c++) if (!same(runsOf(H, (r) => grid[r * W + c]), cols[c])) return false;
  for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) return false;
  return true;
}

// ------------------------------------------------------- picking a branch cell ---
// How many arrangements of this line fill each cell, and how many exist in total.
// Counts are kept finite by rescaling: only their ratios are used.
function lineCounts(line, grid) {
  const { idx, L, S, trans, sIdx, n, cntF, cntB } = line;
  const cells = (L + 1) * S;
  cntF.fill(0, 0, cells);
  cntB.fill(0, 0, cells);
  cntF[0] = 1;
  for (let j = 0; j < L; j++) {
    const a = j * S, z = a + S;
    const v = grid[idx[j]];
    const okF = v !== EMPTY, okE = v !== FILL;
    let max = 1;
    for (let s = 0; s < S; s++) {
      const c = cntF[a + s];
      if (c === 0) continue;
      if (okF) { const t = trans[s * 3 + FILL]; if (t >= 0) cntF[z + t] += c; }
      if (okE) { const t = trans[s * 3 + EMPTY]; if (t >= 0) cntF[z + t] += c; }
    }
    for (let s = 0; s < S; s++) if (cntF[z + s] > max) max = cntF[z + s];
    if (max > 1e12) for (let s = 0; s < S; s++) cntF[z + s] /= max;
  }
  const last = L * S;
  let total = cntF[last + n] + cntF[last + sIdx[n]];
  cntB[last + n] = 1;
  cntB[last + sIdx[n]] = 1;
  for (let j = L - 1; j >= 0; j--) {
    const a = j * S, z = a + S;
    const v = grid[idx[j]];
    const okF = v !== EMPTY, okE = v !== FILL;
    let max = 1;
    for (let s = 0; s < S; s++) {
      if (okF) { const t = trans[s * 3 + FILL]; if (t >= 0 && cntB[z + t]) cntB[a + s] += cntB[z + t]; }
      if (okE) { const t = trans[s * 3 + EMPTY]; if (t >= 0 && cntB[z + t]) cntB[a + s] += cntB[z + t]; }
      if (cntB[a + s] > max) max = cntB[a + s];
    }
    if (max > 1e12) for (let s = 0; s < S; s++) cntB[a + s] /= max;
  }
  if (!(total > 0)) total = 1;
  return total;
}

// The unknown cells of the most constrained line, best-first for branching.
function pickCells(grid, ctx, want) {
  const { lines } = ctx;
  let best = -1, bestUnknown = 1 << 30;
  for (let li = 0; li < lines.length; li++) {
    const idx = lines[li].idx;
    let u = 0;
    for (let j = 0; j < idx.length; j++) if (grid[idx[j]] === UNKNOWN) u++;
    if (u > 0 && u < bestUnknown) { bestUnknown = u; best = li; }
  }
  if (best < 0) return [];
  const line = lines[best];
  const total = lineCounts(line, grid);
  const { idx, L, S, trans, cntF, cntB } = line;
  const scored = [];
  for (let j = 0; j < L; j++) {
    const p = idx[j];
    if (grid[p] !== UNKNOWN) continue;
    const a = j * S, z = a + S;
    let fill = 0;
    for (let s = 0; s < S; s++) {
      const c = cntF[a + s];
      if (c === 0) continue;
      const t = trans[s * 3 + FILL];
      if (t >= 0) fill += c * cntB[z + t];
    }
    const ratio = fill / total;
    scored.push({ p, d: Math.abs(ratio - 0.5) });
  }
  scored.sort((x, y) => x.d - y.d || x.p - y.p);
  const out = [];
  for (let i = 0; i < scored.length && out.length < want; i++) out.push(scored[i].p);
  return out;
}

// ---------------------------------------------------------------- the search ---
// Propagate, probe candidate cells (a value that contradicts is the other value),
// branch when both values survive. Depth is the number of real forks only.
function search(grid, ctx, seeds) {
  let r = propagate(grid, ctx, seeds);
  if (r === -2) return null;
  if (r < 0) return null;
  if (r === 1) return verify(grid, ctx) ? grid : null;
  for (;;) {
    if (ctx.stat.ops > ctx.budget || ctx.stat.nodes > ctx.nodeCap) return null;
    const cands = pickCells(grid, ctx, ctx.probe);
    if (cands.length === 0) return null;
    let branch = null, fixed = false;
    for (let i = 0; i < cands.length; i++) {
      const p = cands[i];
      const s = [(p / ctx.W) | 0, ctx.H + (p % ctx.W)];
      const a = Uint8Array.from(grid);
      a[p] = FILL;
      if (propagate(a, ctx, s) < 0) {
        grid[p] = EMPTY;
        const v = propagate(grid, ctx, s);
        if (v < 0) return null;
        if (v === 1) return verify(grid, ctx) ? grid : null;
        fixed = true;
        break;
      }
      const b = Uint8Array.from(grid);
      b[p] = EMPTY;
      if (propagate(b, ctx, s) < 0) {
        grid[p] = FILL;
        const v = propagate(grid, ctx, s);
        if (v < 0) return null;
        if (v === 1) return verify(grid, ctx) ? grid : null;
        fixed = true;
        break;
      }
      if (!branch) branch = { a, b };
    }
    if (fixed) continue;
    if (!branch) return null;
    ctx.stat.nodes++;
    const hit = search(branch.a, ctx, EMPTY_SEED);
    if (hit) return hit;
    return search(branch.b, ctx, EMPTY_SEED);
  }
}

const EMPTY_SEED = [];

function makeCtx(W, H, rows, cols, budget, probe = 4) {
  const lines = [];
  for (let r = 0; r < H; r++) {
    const a = new Int32Array(W);
    for (let c = 0; c < W; c++) a[c] = r * W + c;
    lines.push(makeLine(a, rows[r]));
  }
  for (let c = 0; c < W; c++) {
    const a = new Int32Array(H);
    for (let r = 0; r < H; r++) a[r] = r * W + c;
    lines.push(makeLine(a, cols[c]));
  }
  return {
    W, H, rows, cols, lines, budget, probe,
    nodeCap: 1 << 24,
    dirty: new Uint8Array(H + W),
    queue: new Int32Array(1 << 18),
    stat: { nodes: 0, ops: 0 },
  };
}

function dfs(g, ctx, depth) {
  return search(g, ctx, null);
}

function solvePuzzle(W, H, rows, cols, budget) {
  const ctx = makeCtx(W, H, rows, cols, budget);
  return search(new Uint8Array(W * H), ctx, null);
}

// ------------------------------------------------------------------- the run ---
const ids = readdirSync(IN).sort();
// One wall for the whole set. Work is counted, never timed, so two runs agree;
// a puzzle that finishes early hands its leftover to the ones after it.
const TOTAL_OPS = 2e9;
let left = TOTAL_OPS;
for (let k = 0; k < ids.length; k++) {
  const id = ids[k];
  const { W, H, rows, cols } = parse(readFileSync(join(IN, id, 'puzzle.txt'), 'utf8'));
  const share = Math.floor((left / (ids.length - k)) * 1.5);
  const ctx = makeCtx(W, H, rows, cols, share);
  const grid = new Uint8Array(W * H);
  const solved = search(grid, ctx, null);
  left -= Math.min(ctx.stat.ops, share);
  const out = solved ?? grid;
  const lines = [];
  for (let r = 0; r < H; r++) {
    let s = '';
    for (let c = 0; c < W; c++) s += out[r * W + c] === FILL ? '#' : '.';
    lines.push(s);
  }
  mkdirSync(join(OUT, id), { recursive: true });
  writeFileSync(join(OUT, id, 'solution.txt'), lines.join('\n') + '\n');
  process.stderr.write(`${id} ${W}x${H} ${solved ? 'solved' : 'UNSOLVED'} nodes=${ctx.stat.nodes} ops=${ctx.stat.ops}\n`);
}
