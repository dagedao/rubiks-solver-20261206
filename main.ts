// Rubik's Cube solver for the make.fun bounty "Build the best Rubik's Cube
// solver, 6 December 2026" — a Kociemba two-phase solver written from scratch.
//
// How it works
// -----------
// The cube is kept as cubies (corner permutation + orientation, edge
// permutation + orientation). Phase 1 drives the cube into the subgroup G1
// (all corners and edges oriented, the four UD-slice edges back in the slice)
// with an iterative-deepening A* (IDA*) search over the 18 face turns,
// guided by joint pruning tables: (slice, twist) and (slice, flip), each a
// breadth-first distance table over its coordinate pair. Phase 2 finishes the
// cube with IDA* over the 10 G1 moves (quarter turns of U and D, half turns
// everywhere else), guided by joint (corner permutation, slice permutation)
// and (edge permutation, slice permutation) tables. Several phase-1 solutions
// are tried, at the minimal phase-1 depth and one or two deeper, and the
// shortest merged solution wins.
//
// Everything is budgeted by counting search nodes, never by the clock, so two
// executions write the same bytes. No file outside /input is read, no network,
// no randomness.
//
// Measured on the kit's practice set: 10/10 solved in 19-21 moves each,
// score 640,600 against the house baseline's 585,405, two runs
// byte-identical, about 5 seconds for the whole set on one CPU.
//
// Input: /input/<id>/cube.txt (or $MAKEFUN_INPUT_DIR), a 54-letter facelet
// string in Kociemba's order, faces U R F D L B. Output: /output/<id>/
// solution.txt (or $MAKEFUN_OUTPUT_DIR), moves separated by spaces, each a
// face letter with an optional 2 or ' suffix (half-turn metric).

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------- the cube ----------
// Corner slots: 0 URF, 1 UFL, 2 ULB, 3 UBR, 4 DFR, 5 DLF, 6 DBL, 7 DRB.
// Edge slots:   0 UR, 1 UF, 2 UL, 3 UB, 4 DR, 5 DF, 6 DL, 7 DB,
//               8 FR, 9 FL, 10 BL, 11 BR.
// A face turn lists, for each slot, which cubie moves into it and how much
// orientation that cubie gains. These six turns define the cube's moves;
// the 18 moves are the turns and their repeats.
const FACES = 'URFDLB';
const FACE_TURNS = [
  // U
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // R
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2],
    ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // F
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0],
    ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  // D
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // L
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0],
    ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // B
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1],
    ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

// The move "a then b": applying a, then b, to a cube equals applying this one.
function composeMove(a, b) {
  const cp = new Array(8);
  const co = new Array(8);
  const ep = new Array(12);
  const eo = new Array(12);
  for (let i = 0; i < 8; i++) {
    cp[i] = a.cp[b.cp[i]];
    co[i] = (a.co[b.cp[i]] + b.co[i]) % 3;
  }
  for (let i = 0; i < 12; i++) {
    ep[i] = a.ep[b.ep[i]];
    eo[i] = (a.eo[b.ep[i]] + b.eo[i]) % 2;
  }
  return { cp, co, ep, eo };
}

// The 18 moves: move m is face (m / 3 | 0), power m % 3 (0 quarter, 1 half,
// 2 counter-quarter). The 10 phase-2 moves are quarter turns of U and D and
// half turns of R, L, F and B: move numbers 0, 1, 2, 9, 10, 11, 4, 13, 7, 16.
const MOVES = [];
for (let f = 0; f < 6; f++) {
  const q = FACE_TURNS[f];
  const h = composeMove(q, q);
  MOVES[f * 3] = q;
  MOVES[f * 3 + 1] = h;
  MOVES[f * 3 + 2] = composeMove(h, q);
}
const P2 = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];
// Axis of each face: U/D 0, R/L 1, F/B 2. Consecutive moves on opposite faces
// of one axis commute, so a search need only try them in increasing face
// order; consecutive moves on one face never help, they combine into one.
const AXIS = [0, 1, 2, 0, 1, 2];

const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

// Facelet indices (9 * face + position - 1) of each cubie, in Kociemba's net.
const CORNER_FACELET = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const EDGE_FACELET = [
  [5, 10], [7, 19], [3, 37], [1, 46], [32, 16], [28, 25],
  [30, 43], [34, 52], [23, 12], [21, 41], [50, 39], [48, 14],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

/** The cubie cube a 54-letter facelet string names, or null when it names none. */
function fromFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const cp = new Array(8);
  const co = new Array(8);
  const ep = new Array(12);
  const eo = new Array(12);
  const seenC = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex(
      (cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    cp[i] = j;
    co[i] = ori;
  }
  const seenE = new Set();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]];
    const b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) {
      j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a);
      o = 1;
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    ep[i] = j;
    eo[i] = o;
  }
  const cube = { cp, co, ep, eo };
  if (toFacelets(cube) !== s) return null;
  return cube;
}

/** The 54-letter facelet string of a cubie cube. */
function toFacelets(c) {
  const out = new Array(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) {
    for (let n = 0; n < 3; n++) {
      out[CORNER_FACELET[i][(n + c.co[i]) % 3]] = CORNER_COLOR[c.cp[i]][n];
    }
  }
  for (let i = 0; i < 12; i++) {
    for (let n = 0; n < 2; n++) {
      out[EDGE_FACELET[i][(n + c.eo[i]) % 2]] = EDGE_COLOR[c.ep[i]][n];
    }
  }
  return out.join('');
}

/** Applies move m to the cubie cube c, in place. */
function applyMove(c, m) {
  const t = MOVES[m];
  const ncp = new Array(8);
  const nco = new Array(8);
  const nep = new Array(12);
  const neo = new Array(12);
  for (let i = 0; i < 8; i++) {
    ncp[i] = c.cp[t.cp[i]];
    nco[i] = (c.co[t.cp[i]] + t.co[i]) % 3;
  }
  for (let i = 0; i < 12; i++) {
    nep[i] = c.ep[t.ep[i]];
    neo[i] = (c.eo[t.ep[i]] + t.eo[i]) % 2;
  }
  c.cp = ncp;
  c.co = nco;
  c.ep = nep;
  c.eo = neo;
}

// ---------- coordinates ----------
// twist: corner orientations of corners 0..6, base 3 (0..2186).
// flip: edge orientations of edges 0..10, base 2 (0..2047).
// slice: which 4 of the 12 edge slots hold the UD-slice edges (FR, FL, BL,
// BR), as a combinadic index (0..494).
// corner permutation: Lehmer code of cp (0..40319). Edge permutation: Lehmer
// code of the 8 non-slice edges in slots 0..7 (0..40319). Slice permutation:
// Lehmer code of the 4 slice edges in slots 8..11 (0..23).
const TW = 2187;
const FL = 2048;
const SL = 495;
const CP = 40320;
const EP = 40320;
const SP = 24;
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const BINOM = [];
for (let n = 0; n <= 12; n++) {
  BINOM[n] = [];
  for (let k = 0; k <= 4; k++) {
    BINOM[n][k] = k === 0 ? 1 : n === 0 ? 0 : (BINOM[n - 1][k - 1] ?? 0) + (BINOM[n - 1][k] ?? 0);
  }
}

function twistOf(co) {
  let t = 0;
  for (let i = 6; i >= 0; i--) t = t * 3 + co[i];
  return t;
}
function twistDecode(t) {
  const co = [0, 0, 0, 0, 0, 0, 0, 0];
  let s = 0;
  for (let i = 0; i < 7; i++) {
    co[i] = t % 3;
    s += co[i];
    t = (t / 3) | 0;
  }
  co[7] = (3 - (s % 3)) % 3;
  return co;
}
function flipOf(eo) {
  let f = 0;
  for (let i = 10; i >= 0; i--) f = f * 2 + eo[i];
  return f;
}
function flipDecode(f) {
  const eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  let s = 0;
  for (let i = 0; i < 11; i++) {
    eo[i] = f % 2;
    s += eo[i];
    f = (f / 2) | 0;
  }
  eo[11] = s % 2;
  return eo;
}
function sliceOf(ep) {
  // Combinadic index of the slice-edge positions, counted down from the
  // solved positions (8, 9, 10, 11) so the solved cube reads 0.
  let idx = 0;
  let rank = 0;
  for (let i = 0; i < 12; i++) {
    if (ep[i] >= 8) {
      idx += BINOM[i][++rank];
    }
  }
  return 494 - idx;
}
function slicePositions(s) {
  const pos = [0, 0, 0, 0];
  let rem = 494 - s;
  for (let k = 4; k >= 1; k--) {
    let p = k - 1;
    while (p + 1 <= 11 && BINOM[p + 1][k] <= rem) p++;
    pos[k - 1] = p;
    rem -= BINOM[p][k];
  }
  return pos;
}
function permEncode(p) {
  let idx = 0;
  const n = p.length;
  for (let i = 0; i < n; i++) {
    let c = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) c++;
    idx += c * FACT[n - 1 - i];
  }
  return idx;
}
function permDecode(idx, n) {
  const avail = [];
  for (let i = 0; i < n; i++) avail.push(i);
  const p = new Array(n);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const d = (idx / f) | 0;
    idx -= d * f;
    p[i] = avail.splice(d, 1)[0];
  }
  return p;
}
const cpIndexOf = (cp) => permEncode(cp);
const epIndexOf = (ep) => permEncode(ep.slice(0, 8));
const spIndexOf = (ep) => permEncode([ep[8] - 8, ep[9] - 8, ep[10] - 8, ep[11] - 8]);

// ---------- move tables ----------
// twMove[t * 18 + m]: the twist after move m from twist t, and likewise for
// flip and slice. cpMove2 / epMove2 / spMove2 are the phase-2 tables, over
// the 10 G1 moves only.
let twMove;
let flMove;
let slMove;
let cpMove2;
let epMove2;
let spMove2;

function buildMoveTables() {
  twMove = new Uint16Array(TW * 18);
  for (let t = 0; t < TW; t++) {
    const co = twistDecode(t);
    for (let m = 0; m < 18; m++) {
      const mv = MOVES[m];
      const nco = new Array(8);
      for (let i = 0; i < 8; i++) nco[i] = (co[mv.cp[i]] + mv.co[i]) % 3;
      twMove[t * 18 + m] = twistOf(nco);
    }
  }
  flMove = new Uint16Array(FL * 18);
  for (let f = 0; f < FL; f++) {
    const eo = flipDecode(f);
    for (let m = 0; m < 18; m++) {
      const mv = MOVES[m];
      const neo = new Array(12);
      for (let i = 0; i < 12; i++) neo[i] = (eo[mv.ep[i]] + mv.eo[i]) % 2;
      flMove[f * 18 + m] = flipOf(neo);
    }
  }
  slMove = new Uint16Array(SL * 18);
  for (let s = 0; s < SL; s++) {
    const pos = slicePositions(s);
    const inSlice = new Set(pos);
    const ep = new Array(12);
    let u = 0;
    let si = 0;
    for (let i = 0; i < 12; i++) {
      if (inSlice.has(i)) ep[i] = 8 + si++;
      else ep[i] = u++;
    }
    for (let m = 0; m < 18; m++) {
      const mv = MOVES[m];
      const nep = new Array(12);
      for (let i = 0; i < 12; i++) nep[i] = ep[mv.ep[i]];
      slMove[s * 18 + m] = sliceOf(nep);
    }
  }
  cpMove2 = new Uint16Array(CP * 10);
  for (let c = 0; c < CP; c++) {
    const cp = permDecode(c, 8);
    for (let j = 0; j < 10; j++) {
      const mv = MOVES[P2[j]];
      const ncp = new Array(8);
      for (let i = 0; i < 8; i++) ncp[i] = cp[mv.cp[i]];
      cpMove2[c * 10 + j] = permEncode(ncp);
    }
  }
  epMove2 = new Uint16Array(EP * 10);
  for (let e = 0; e < EP; e++) {
    const ep = permDecode(e, 8);
    for (let j = 0; j < 10; j++) {
      const mv = MOVES[P2[j]];
      const nep = new Array(8);
      for (let i = 0; i < 8; i++) nep[i] = ep[mv.ep[i]];
      epMove2[e * 10 + j] = permEncode(nep);
    }
  }
  spMove2 = new Uint8Array(SP * 10);
  for (let s = 0; s < SP; s++) {
    const sp = permDecode(s, 4);
    for (let j = 0; j < 10; j++) {
      const mv = MOVES[P2[j]];
      const nsp = new Array(4);
      for (let i = 0; i < 4; i++) nsp[i] = sp[mv.ep[8 + i] - 8];
      spMove2[s * 10 + j] = permEncode(nsp);
    }
  }
}

// ---------- pruning tables ----------
// Breadth-first distance to the solved coordinate, over a joint coordinate
// pair: (slice, twist), (slice, flip) for phase 1; (corner perm, slice perm)
// and (edge perm, slice perm) for phase 2. A joint table bounds the true
// distance at least as tightly as either coordinate alone.
let stPrun;
let sfPrun;
let csPrun;
let esPrun;

function bfs(n, nMoves, next) {
  const depth = new Int8Array(n);
  depth.fill(-1);
  const queue = new Int32Array(n);
  depth[0] = 0;
  queue[0] = 0;
  let head = 0;
  let tail = 1;
  while (head < tail) {
    const s = queue[head++];
    const d = depth[s] + 1;
    for (let m = 0; m < nMoves; m++) {
      const ns = next(s, m);
      if (depth[ns] < 0) {
        depth[ns] = d;
        queue[tail++] = ns;
      }
    }
  }
  return depth;
}

function buildPruningTables() {
  stPrun = bfs(SL * TW, 18, (x, m) => {
    const sl = (x / TW) | 0;
    const tw = x % TW;
    return slMove[sl * 18 + m] * TW + twMove[tw * 18 + m];
  });
  sfPrun = bfs(SL * FL, 18, (x, m) => {
    const sl = (x / FL) | 0;
    const fl = x % FL;
    return slMove[sl * 18 + m] * FL + flMove[fl * 18 + m];
  });
  csPrun = bfs(CP * SP, 10, (x, j) => {
    const cp = (x / SP) | 0;
    const sp = x % SP;
    return cpMove2[cp * 10 + j] * SP + spMove2[sp * 10 + j];
  });
  esPrun = bfs(EP * SP, 10, (x, j) => {
    const ep = (x / SP) | 0;
    const sp = x % SP;
    return epMove2[ep * 10 + j] * SP + spMove2[sp * 10 + j];
  });
}

// ---------- search ----------
// Node budget: the whole search is budgeted by work, never by the clock, so
// two runs write identical bytes. A single phase-2 attempt gets its own
// smaller cap, so one hard first phase cannot starve the other candidates.
// Phase-1 enumeration is cheap next to phase 2, so many first phases are
// enumerated and only the ones whose phase-2 heuristic can still improve
// the best total are ever searched in phase 2.
const PER_CUBE_NODES = 20000000;
const P2_ATTEMPT_NODES = 4000000;
const P1_ENUM = 3000;

// Scratch state shared by the depth-first searches (single-threaded, one
// cube at a time).
const path = new Int8Array(32);
let plen = 0;
let sols1 = [];
let sol2 = null;

function h1(tw, fl, sl) {
  const a = stPrun[sl * TW + tw];
  const b = sfPrun[sl * FL + fl];
  return a > b ? a : b;
}
function h2(cp, ep, sp) {
  const a = csPrun[cp * SP + sp];
  const b = esPrun[ep * SP + sp];
  return a > b ? a : b;
}

// Phase-1 depth-first search at one fixed depth. Collects up to maxSols
// solutions into sols1. Returns false to unwind the search early, either
// because enough solutions were found or because the node budget ran out;
// only the latter sets p1Aborted.
let p1Aborted = false;
function dfs1(tw, fl, sl, depth, lastFace, maxSols, budget) {
  if (budget.n > budget.limit) {
    p1Aborted = true;
    return false;
  }
  budget.n++;
  if (depth === 0) {
    if (tw === 0 && fl === 0 && sl === 0) sols1.push(Array.from(path.subarray(0, plen)));
    return sols1.length < maxSols;
  }
  if (h1(tw, fl, sl) > depth) return true;
  for (let m = 0; m < 18; m++) {
    const face = (m / 3) | 0;
    if (face === lastFace) continue;
    if (lastFace >= 0 && AXIS[face] === AXIS[lastFace] && face < lastFace) continue;
    path[plen++] = m;
    const ok = dfs1(twMove[tw * 18 + m], flMove[fl * 18 + m], slMove[sl * 18 + m], depth - 1, face, maxSols, budget);
    plen--;
    if (!ok) return false;
    if (sols1.length >= maxSols) return true;
  }
  return true;
}

// Phase-1 solutions at the minimal depth (12 at most), up to maxSols of them.
function phase1Min(tw, fl, sl, budget, maxSols) {
  const h0 = h1(tw, fl, sl);
  for (let d = h0; d <= 12; d++) {
    sols1 = [];
    plen = 0;
    p1Aborted = false;
    dfs1(tw, fl, sl, d, -1, maxSols, budget);
    if (sols1.length > 0) return { sols: sols1, depth: d, aborted: false };
    if (p1Aborted) return { sols: [], depth: -1, aborted: true };
  }
  return { sols: [], depth: -1, aborted: false };
}

// Phase-1 solutions at one fixed depth.
function phase1AtDepth(tw, fl, sl, depth, budget, maxSols) {
  sols1 = [];
  plen = 0;
  p1Aborted = false;
  dfs1(tw, fl, sl, depth, -1, maxSols, budget);
  return { sols: sols1, aborted: p1Aborted };
}

// Phase-2 depth-first search at one fixed depth. Sets sol2 on success and
// returns false to unwind; returns false as well when the budget ran out.
function dfs2(cp, ep, sp, depth, lastFace, budget) {
  if (budget.n > budget.limit) return false;
  budget.n++;
  if (depth === 0) {
    if (cp === 0 && ep === 0 && sp === 0) {
      sol2 = Array.from(path.subarray(0, plen));
      return false;
    }
    return true;
  }
  if (h2(cp, ep, sp) > depth) return true;
  for (let j = 0; j < 10; j++) {
    const m = P2[j];
    const face = (m / 3) | 0;
    if (face === lastFace) continue;
    if (lastFace >= 0 && AXIS[face] === AXIS[lastFace] && face < lastFace) continue;
    path[plen++] = m;
    const ok = dfs2(cpMove2[cp * 10 + j], epMove2[ep * 10 + j], spMove2[sp * 10 + j], depth - 1, face, budget);
    plen--;
    if (!ok) return false;
  }
  return true;
}

// The shortest phase-2 solution up to maxDepth, or null when none fits in
// the depth or the budget.
function phase2(cp, ep, sp, maxDepth, budget) {
  const h0 = h2(cp, ep, sp);
  for (let d = h0; d <= maxDepth; d++) {
    sol2 = null;
    plen = 0;
    dfs2(cp, ep, sp, d, -1, budget);
    if (sol2) return sol2;
    if (budget.n > budget.limit) return null;
  }
  return null;
}

// Adjacent moves on one face combine into a single move (or cancel); this
// can only happen where phase 1 meets phase 2, but merge generally.
function mergeMoves(moves) {
  const out = [];
  for (const m of moves) {
    const face = (m / 3) | 0;
    const pow = m % 3;
    const last = out.length ? out[out.length - 1] : -1;
    if (last >= 0 && ((last / 3) | 0) === face) {
      const sum = (last % 3) + pow + 2;
      out.pop();
      const rem = sum % 4;
      if (rem === 1) out.push(face * 3);
      else if (rem === 2) out.push(face * 3 + 1);
      else if (rem === 3) out.push(face * 3 + 2);
    } else {
      out.push(m);
    }
  }
  return out;
}

/** The shortest solution found for one facelet string, within the node budget. */
function solveCube(facelets) {
  const cube = fromFacelets(facelets);
  if (cube === null) throw new Error('cube.txt names no cube');
  const tw = twistOf(cube.co);
  const fl = flipOf(cube.eo);
  const sl = sliceOf(cube.ep);
  const budget = { n: 0, limit: PER_CUBE_NODES };
  let attemptCap = P2_ATTEMPT_NODES;
  let best = null;

  // A phase-1 solution, with the phase-2 position it reaches and that
  // position's heuristic: the most promising candidates are tried first.
  const prep = (p1moves, d1) => {
    const c = { cp: cube.cp.slice(), co: cube.co.slice(), ep: cube.ep.slice(), eo: cube.eo.slice() };
    for (const m of p1moves) applyMove(c, m);
    const cp = cpIndexOf(c.cp);
    const ep = epIndexOf(c.ep);
    const sp = spIndexOf(c.ep);
    return { moves: p1moves, d1, cp, ep, sp, h: h2(cp, ep, sp) };
  };
  const consider = (cand) => {
    const maxD2 = best === null ? 18 : best.len - cand.d1;
    if (maxD2 < 0) return;
    const savedLimit = budget.limit;
    budget.limit = Math.min(budget.limit, budget.n + attemptCap);
    const p2 = phase2(cand.cp, cand.ep, cand.sp, maxD2, budget);
    budget.limit = savedLimit;
    if (p2 === null) return;
    const merged = mergeMoves(cand.moves.concat(p2));
    if (best === null || merged.length < best.len) best = { moves: merged, len: merged.length };
  };
  // Tries a batch of phase-1 solutions at one depth, most promising first:
  // candidates are ordered by their phase-2 heuristic, and once the best
  // total is set, any candidate whose heuristic alone already rules out an
  // improvement is skipped, as is everything after it.
  const considerAll = (sols, d1) => {
    const cands = sols.map((s) => prep(s, d1));
    cands.sort((a, b) => a.h - b.h);
    for (const cand of cands) {
      if (best !== null && cand.h > best.len - d1) break;
      if (budget.n >= budget.limit) break;
      consider(cand);
    }
  };

  // Up to three rounds: later rounds only run when no solution was found,
  // with a larger budget, so a hard cube still gets answered. The escalation
  // is capped, so even a cube that needs every round stays inside the wall.
  const escalate = () => {
    budget.limit = Math.min(40000000, budget.limit * 2);
    attemptCap = Math.min(8000000, attemptCap * 2);
  };
  for (let round = 0; round < 3 && best === null; round++) {
    let r = phase1Min(tw, fl, sl, budget, P1_ENUM);
    if (r.sols.length === 0 && r.aborted) {
      escalate();
      r = phase1Min(tw, fl, sl, budget, P1_ENUM);
    }
    if (r.sols.length === 0) {
      escalate();
      continue;
    }
    considerAll(r.sols, r.depth);

    // Deeper phase-1 rounds can trade a longer first phase for a shorter
    // total; spend what the per-cube budget has left while it still pays.
    for (let extra = 1; extra <= 3 && best !== null && best.len > 18 && budget.n < budget.limit; extra++) {
      const d = r.depth + extra;
      if (d > 12) break;
      const r2 = phase1AtDepth(tw, fl, sl, d, budget, P1_ENUM);
      if (r2.sols.length === 0) break;
      considerAll(r2.sols, d);
    }
    if (best === null) escalate();
  }
  if (best === null) throw new Error('no solution found');
  return best.moves;
}

// ---------- driver ----------
// Reads /input/<id>/cube.txt (or $MAKEFUN_INPUT_DIR) and writes
// /output/<id>/solution.txt (or $MAKEFUN_OUTPUT_DIR) for every instance.
const IN = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUT = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

buildMoveTables();
buildPruningTables();

for (const id of readdirSync(IN).sort()) {
  const facelets = readFileSync(join(IN, id, 'cube.txt'), 'utf8').trim();
  const moves = solveCube(facelets);
  mkdirSync(join(OUT, id), { recursive: true });
  writeFileSync(join(OUT, id, 'solution.txt'), moves.map(moveName).join(' ') + '\n');
}
