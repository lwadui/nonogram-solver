// Nonogram solver.
//
// Method: exact line solving by automaton DP (forward/backward
// reachability over a line's block automaton), propagated to a fixed point,
// then depth-first search with propagation at every node. The search runs
// in a few deterministic traversal variants with escalating node caps —
// first/last unknown cell of the most constrained line, natural or flipped
// value order — because on loose random puzzles one traversal can thrash
// where another walks straight to a solution.
//
// Determinism: every budget is counted in line-DP work units, never read
// from the clock; nothing reads the time, the environment or any
// randomness, so two runs on the same input write byte-identical bytes on
// any machine. Work units track time closely (one unit is one cell of one
// DP table), which nodes do not: a node near the root of a large puzzle
// propagates over the whole grid, a deep node over a few lines.
// A puzzle the search cannot finish within budget is answered with its
// root-propagated partial grid (unknowns written empty): always in format.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const UNKNOWN = 0;
const FILLED = 1;
const EMPTY = 2;

// ---------------------------------------------------------------- puzzles

function parsePuzzle(text) {
  const lines = text.trim().split('\n');
  const [W, H] = lines[0].split(' ').map(Number);
  const clue = (l) => (l.trim() === '0' ? [] : l.trim().split(/\s+/).map(Number));
  return {
    W,
    H,
    rowClues: lines.slice(1, 1 + H).map(clue),
    colClues: lines.slice(1 + H, 1 + H + W).map(clue),
  };
}

// ------------------------------------------------------- the line automaton

// A line clue becomes a small automaton. State (j, r) means: blocks before j
// are placed, and r cells of block j are already filled (r = 0: the previous
// cell was empty or the line has not started). State ids pack (j, r) as
// off[j] + r, with off[j] = sum_{t<j} (blocks[t] + 1); the accept state is
// (k, 0) with id off[k]. onF/onE give the next state per cell value, or -1.
function makeLine(blocks) {
  const k = blocks.length;
  const off = new Int32Array(k + 1);
  for (let j = 0; j < k; j++) off[j + 1] = off[j] + blocks[j] + 1;
  const S = off[k] + 1;
  const onF = new Int32Array(S).fill(-1);
  const onE = new Int32Array(S).fill(-1);
  for (let j = 0; j <= k; j++) {
    onE[off[j]] = off[j]; // between blocks: empty cells keep the state
    if (j < k) {
      onF[off[j]] = off[j] + 1; // first cell of block j
      for (let r = 1; r < blocks[j]; r++) onF[off[j] + r] = off[j] + r + 1;
      onE[off[j] + blocks[j]] = off[j + 1]; // block done: one empty, next gap
    }
  }
  let sum = 0;
  for (const b of blocks) sum += b;
  return { blocks, S, onF, onE, accept: off[k], sum };
}

// Scratch reachability tables, grown to the largest line ever solved. The
// DP runs over n + 1 cells: a virtual trailing EMPTY cell, so a block that
// ends flush with the line's end can still reach the accept state.
let fwd = new Uint8Array(0);
let bwd = new Uint8Array(0);
function growScratch(n, S) {
  const need = (n + 1) * S;
  if (fwd.length < need) {
    fwd = new Uint8Array(need);
    bwd = new Uint8Array(need);
  }
}

// The set-wide work budget, in line-DP cell units (see the header). Every
// reach() pays (n + 1) * S units — the size of the tables it fills — and
// throws BudgetOut when the budget is spent.
const work = { left: 0 };

// Forward/backward reachability of the automaton against the line's cells.
// Returns false when no completion is consistent with the cells.
function reach(line, cells, n) {
  const { S, onF, onE, accept } = line;
  work.left -= (n + 1) * S;
  if (work.left < 0) throw new BudgetOut();
  growScratch(n + 1, S);
  const F = fwd;
  const B = bwd;
  const m = n + 1;
  F.fill(0, 0, (m + 1) * S);
  B.fill(0, 0, (m + 1) * S);
  F[0] = 1; // state (0, 0) has id 0
  for (let i = 0; i < m; i++) {
    const base = i * S;
    const nb = base + S;
    const c = i < n ? cells[i] : EMPTY;
    if (c !== EMPTY) {
      for (let s = 0; s < S; s++) {
        if (F[base + s]) {
          const t = onF[s];
          if (t >= 0) F[nb + t] = 1;
        }
      }
    }
    if (c !== FILLED) {
      for (let s = 0; s < S; s++) {
        if (F[base + s]) {
          const t = onE[s];
          if (t >= 0) F[nb + t] = 1;
        }
      }
    }
  }
  if (!F[m * S + accept]) return false;
  B[m * S + accept] = 1;
  for (let i = m - 1; i >= 0; i--) {
    const base = i * S;
    const nb = base + S;
    const c = i < n ? cells[i] : EMPTY;
    if (c !== EMPTY) {
      for (let s = 0; s < S; s++) {
        const t = onF[s];
        if (t >= 0 && B[nb + t]) B[base + s] = 1;
      }
    }
    if (c !== FILLED) {
      for (let s = 0; s < S; s++) {
        const t = onE[s];
        if (t >= 0 && B[nb + t]) B[base + s] = 1;
      }
    }
  }
  return true;
}

// Per-cell options from the tables reach() just computed, as a bitmask:
// 1 = can be FILLED, 2 = can be EMPTY, 0 = neither (contradiction).
function optionsAt(line, n, i) {
  const { S, onF, onE } = line;
  const base = i * S;
  const nb = base + S;
  let canF = false;
  let canE = false;
  for (let s = 0; s < S; s++) {
    if (!fwd[base + s]) continue;
    if (!canF) {
      const t = onF[s];
      if (t >= 0 && bwd[nb + t]) canF = true;
    }
    if (!canE) {
      const t = onE[s];
      if (t >= 0 && bwd[nb + t]) canE = true;
    }
    if (canF && canE) break;
  }
  return (canF ? 1 : 0) | (canE ? 2 : 0);
}

// Solve one line exactly: write every forced cell into cells (in place),
// list the changed positions in changedOut. -1 on contradiction.
function solveLine(line, cells, n, changedOut) {
  if (!reach(line, cells, n)) return -1;
  let changed = 0;
  for (let i = 0; i < n; i++) {
    if (cells[i] !== UNKNOWN) continue;
    const o = optionsAt(line, n, i);
    if (o === 0) return -1;
    if (o === 2) {
      cells[i] = EMPTY;
      changedOut[changed++] = i;
    } else if (o === 1) {
      cells[i] = FILLED;
      changedOut[changed++] = i;
    }
  }
  return changed;
}

// ------------------------------------------------------------- propagation

function makeState(P) {
  return {
    grid: new Int8Array(P.W * P.H),
    rowU: new Int32Array(P.H).fill(P.W),
    colU: new Int32Array(P.W).fill(P.H),
  };
}

function cloneState(st) {
  return { grid: st.grid.slice(), rowU: st.rowU.slice(), colU: st.colU.slice() };
}

const changedBuf = new Int32Array(8192);
const colBuf = new Int8Array(8192);

// Propagate line deductions to a fixed point. sr/sc seed the dirty queue:
// sr = -1 seeds every line (a fresh grid); otherwise only row sr and column
// sc are seeded, which is enough when the caller changed just that one cell
// of an already-propagated grid. Returns false on contradiction.
function propagate(P, st, sr, sc) {
  const { W, H, rowLines, colLines } = P;
  const grid = st.grid;
  const rowQ = [];
  const colQ = [];
  const rowIn = new Uint8Array(H);
  const colIn = new Uint8Array(W);
  if (sr < 0) {
    for (let y = 0; y < H; y++) {
      rowQ.push(y);
      rowIn[y] = 1;
    }
    for (let x = 0; x < W; x++) {
      colQ.push(x);
      colIn[x] = 1;
    }
  } else {
    rowQ.push(sr);
    rowIn[sr] = 1;
    colQ.push(sc);
    colIn[sc] = 1;
  }
  while (rowQ.length || colQ.length) {
    while (rowQ.length) {
      const y = rowQ.pop();
      rowIn[y] = 0;
      const view = grid.subarray(y * W, (y + 1) * W);
      const ch = solveLine(rowLines[y], view, W, changedBuf);
      if (ch < 0) return false;
      for (let i = 0; i < ch; i++) {
        const x = changedBuf[i];
        st.rowU[y]--;
        st.colU[x]--;
        if (!colIn[x]) {
          colIn[x] = 1;
          colQ.push(x);
        }
      }
    }
    while (colQ.length) {
      const x = colQ.pop();
      colIn[x] = 0;
      for (let y = 0; y < H; y++) colBuf[y] = grid[y * W + x];
      const ch = solveLine(colLines[x], colBuf, H, changedBuf);
      if (ch < 0) return false;
      for (let i = 0; i < ch; i++) {
        const y = changedBuf[i];
        grid[y * W + x] = colBuf[y];
        st.rowU[y]--;
        st.colU[x]--;
        if (!rowIn[y]) {
          rowIn[y] = 1;
          rowQ.push(y);
        }
      }
    }
  }
  return true;
}

// ------------------------------------------------------------------- DFS

class BudgetOut extends Error {}

// The traversal variant of the current attempt: which unknown cell of the
// chosen line to branch on, and whether the natural value order is flipped.
const variant = { last: false, flip: false };

// Depth-first search: propagate, then branch on an unknown cell of the most
// constrained line (fewest unknowns). The work budget is spent inside
// reach(), which every node's propagation calls. Returns a solved grid
// or null.
function dfs(P, st, sr, sc) {
  if (!propagate(P, st, sr, sc)) return null;
  const { W, H } = P;
  let bestU = Infinity;
  let bestIsRow = true;
  let bestIdx = -1;
  for (let y = 0; y < H; y++) {
    const u = st.rowU[y];
    if (u > 0 && u < bestU) {
      bestU = u;
      bestIdx = y;
      bestIsRow = true;
    }
  }
  for (let x = 0; x < W; x++) {
    const u = st.colU[x];
    if (u > 0 && u < bestU) {
      bestU = u;
      bestIdx = x;
      bestIsRow = false;
    }
  }
  if (bestIdx < 0) return st.grid; // no unknowns: solved
  let bx = -1;
  let by = -1;
  let need = 0;
  let knownF = 0;
  if (bestIsRow) {
    by = bestIdx;
    for (let x = 0; x < W; x++) {
      const v = st.grid[by * W + x];
      if (v === UNKNOWN && (variant.last || bx < 0)) bx = x;
      if (v === FILLED) knownF++;
    }
    need = P.rowLines[by].sum - knownF;
  } else {
    bx = bestIdx;
    for (let y = 0; y < H; y++) {
      const v = st.grid[y * W + bx];
      if (v === UNKNOWN && (variant.last || by < 0)) by = y;
      if (v === FILLED) knownF++;
    }
    need = P.colLines[bx].sum - knownF;
  }
  let first = need * 2 >= bestU ? FILLED : EMPTY;
  if (variant.flip) first = first === FILLED ? EMPTY : FILLED;
  const second = first === FILLED ? EMPTY : FILLED;
  for (const v of [first, second]) {
    const child = cloneState(st);
    child.grid[by * W + bx] = v;
    child.rowU[by]--;
    child.colU[bx]--;
    const got = dfs(P, child, by, bx);
    if (got) return got;
  }
  return null;
}

// -------------------------------------------------------------- per puzzle

// Search attempts per puzzle: traversal variants with escalating work
// caps, all drawn from the set-wide work budget the caller passes in.
// Returns { grid, used } — used is the work actually spent.
const ATTEMPTS = [
  { cap: 12000000, last: false, flip: false },
  { cap: 30000000, last: false, flip: true },
  { cap: 48000000, last: true, flip: false },
];

function solvePuzzle(puz, workBudget) {
  const P = {
    W: puz.W,
    H: puz.H,
    rowLines: puz.rowClues.map(makeLine),
    colLines: puz.colClues.map(makeLine),
  };
  const root = makeState(P);
  let used = 0;
  work.left = workBudget;
  try {
    if (!propagate(P, root, -1, -1)) return { grid: root.grid, used: 0 };
  } catch (e) {
    if (!(e instanceof BudgetOut)) throw e;
    return { grid: root.grid, used: workBudget };
  }
  used += workBudget - Math.max(0, work.left);
  let unk = 0;
  for (let y = 0; y < P.H; y++) unk += root.rowU[y];
  if (unk === 0) return { grid: root.grid, used };
  for (const att of ATTEMPTS) {
    const allow = Math.min(att.cap, workBudget - used);
    if (allow <= 0) break;
    variant.last = att.last;
    variant.flip = att.flip;
    work.left = allow;
    let got = null;
    try {
      got = dfs(P, cloneState(root), -1, -1);
    } catch (e) {
      if (!(e instanceof BudgetOut)) throw e;
    }
    used += allow - Math.max(0, work.left);
    if (got) return { grid: got, used };
  }
  return { grid: root.grid, used };
}

// ------------------------------------------------------------------- main

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

// One work budget for the whole set, spent smallest puzzle first: the easy
// instances bank their points for almost nothing, and the budget bounds
// the total work — hence the total time — no matter how the drawn set's
// hard instances behave. 700M units is roughly 12 s on the development
// machine; the set's wall is 60 s.
const TOTAL_WORK = 700000000;

const jobs = [];
for (const id of readdirSync(I).sort()) {
  const puz = parsePuzzle(readFileSync(join(I, id, 'puzzle.txt'), 'utf8'));
  jobs.push({ id, puz, area: puz.W * puz.H });
}
jobs.sort((a, b) => a.area - b.area || (a.id < b.id ? -1 : 1));

let remaining = TOTAL_WORK;
for (const { id, puz } of jobs) {
  const { grid, used } = solvePuzzle(puz, remaining);
  remaining -= used;
  const out = [];
  for (let y = 0; y < puz.H; y++) {
    let row = '';
    for (let x = 0; x < puz.W; x++) row += grid[y * puz.W + x] === FILLED ? '#' : '.';
    out.push(row);
  }
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), out.join('\n') + '\n');
}
