// A Rubik's cube solver: Kociemba's two-phase search, written from scratch in this
// session. No vendored solver code, no downloaded tables: every table is built at
// runtime from the cubie model below.
//
// Method: a cube is split into phase 1 (orientation + slice: reach the subgroup
// <U, D, R2, F2, L2, B2>) and phase 2 (solve inside that subgroup). Both phases
// are iterative-deepening A* over Kociemba coordinates, with pruning tables built
// by breadth-first search. The search counts nodes, never the clock, so two runs
// on one input write identical bytes.

export const FACES = 'URFDLB';

// ---------------------------------------------------------------- cubie model
//
// Corners 0..7: URF UFL ULB UBR DFR DLF DBL DRB. Edges 0..11: UR UF UL UB DR DF
// DL DB FR FL BL BR. A cube is cp/co (corners) and ep/eo (edges). A face turn is
// a permutation of the cubies plus an orientation delta, in "to <- from" form:
// after the move, the cubie now at position `to` is the one that was at `from`.

const FACE_TURNS = [
  // U: corners UBR->URF->UFL->ULB, edges UB->UR->UF->UL; no orientation change.
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // R: corners URF->UBR->DRB->DFR, edges UR->FR->DR->BR.
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2],
    ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // F: corners URF->UFL->DLF->DFR, edges UF->FL->DF->FR; four edges flip.
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0],
    ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  // D: corners DFR->DLF->DBL->DRB, edges DF->DL->DB->DR; no orientation change.
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // L: corners UFL->ULB->DBL->DLF, edges UF->UL->BL->DL... (UL->BL->DL->FL cycle)
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0],
    ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // B: corners ULB->UBR->DRB->DBL, edges UB->BR->DB->BL; four edges flip.
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1],
    ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

// Move m = face * 3 + power (power 0 quarter, 1 half, 2 counter-quarter).
export const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];
export const parseMove = (tok) => {
  const m = /^([URFDLB])([2']?)$/.exec(tok);
  if (m === null) return -1;
  return FACES.indexOf(m[1]) * 3 + (m[2] === '' ? 0 : m[2] === '2' ? 1 : 2);
};

/** A cube: cp/co for the 8 corners, ep/eo for the 12 edges. -1 marks "no cubie"
 *  (used for the partial cubes that coordinate tables are built from). */
export class Cubie {
  constructor() {
    this.cp = [0, 1, 2, 3, 4, 5, 6, 7];
    this.co = [0, 0, 0, 0, 0, 0, 0, 0];
    this.ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
    this.eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  }
  /** Apply one face turn (face 0..5), once. */
  turnFace(face) {
    const t = FACE_TURNS[face];
    const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
    for (let to = 0; to < 8; to++) {
      const from = t.cp[to];
      cp[to] = this.cp[from];
      co[to] = this.cp[from] < 0 ? 0 : (this.co[from] + t.co[to]) % 3;
    }
    for (let to = 0; to < 12; to++) {
      const from = t.ep[to];
      ep[to] = this.ep[from];
      eo[to] = this.ep[from] < 0 ? 0 : (this.eo[from] + t.eo[to]) % 2;
    }
    this.cp = cp; this.co = co; this.ep = ep; this.eo = eo;
    return this;
  }
  /** Apply move m (0..17). */
  turn(m) {
    const times = (m % 3) + 1;
    for (let k = 0; k < times; k++) this.turnFace((m / 3) | 0);
    return this;
  }
  apply(moves) { for (const m of moves) this.turn(m); return this; }
  isSolved() {
    for (let i = 0; i < 8; i++) if (this.cp[i] !== i || this.co[i] !== 0) return false;
    for (let i = 0; i < 12; i++) if (this.ep[i] !== i || this.eo[i] !== 0) return false;
    return true;
  }
}

// ------------------------------------------------------- facelet <-> cubie
//
// Facelet string: 54 letters, faces U R F D L B, nine facelets each, read row
// by row as the face is seen from outside (U up for R, F, L, B; F at the bottom
// of U's picture, F at the top of D's). Centres never move.

const faceBase = (f) => 9 * FACES.indexOf(f);
// For each corner position, the three facelets that show it, in the order of
// the corner's own colour name (so the first is the U/D colour when oriented).
const CORNER_SPOTS = [
  [faceBase('U') + 8, faceBase('R') + 0, faceBase('F') + 2], // URF
  [faceBase('U') + 6, faceBase('F') + 0, faceBase('L') + 2], // UFL
  [faceBase('U') + 0, faceBase('L') + 0, faceBase('B') + 2], // ULB
  [faceBase('U') + 2, faceBase('B') + 0, faceBase('R') + 2], // UBR
  [faceBase('D') + 2, faceBase('F') + 8, faceBase('R') + 6], // DFR
  [faceBase('D') + 0, faceBase('L') + 8, faceBase('F') + 6], // DLF
  [faceBase('D') + 6, faceBase('B') + 8, faceBase('L') + 6], // DBL
  [faceBase('D') + 8, faceBase('R') + 8, faceBase('B') + 6], // DRB
];
const EDGE_SPOTS = [
  [faceBase('U') + 5, faceBase('R') + 1], // UR
  [faceBase('U') + 7, faceBase('F') + 1], // UF
  [faceBase('U') + 3, faceBase('L') + 1], // UL
  [faceBase('U') + 1, faceBase('B') + 1], // UB
  [faceBase('D') + 5, faceBase('R') + 7], // DR
  [faceBase('D') + 1, faceBase('F') + 7], // DF
  [faceBase('D') + 3, faceBase('L') + 7], // DL
  [faceBase('D') + 7, faceBase('B') + 7], // DB
  [faceBase('F') + 5, faceBase('R') + 3], // FR
  [faceBase('F') + 3, faceBase('L') + 5], // FL
  [faceBase('B') + 5, faceBase('L') + 3], // BL
  [faceBase('B') + 3, faceBase('R') + 5], // BR
];
const CORNER_NAMES = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_NAMES = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

/** The cube a 54-letter facelet string names, or null when it names none. */
export function cubeFromFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = new Cubie();
  const seenC = new Set(), seenE = new Set();
  for (let i = 0; i < 8; i++) {
    // The orientation is where the U/D colour sits among the three facelets.
    let ori = 0;
    while (ori < 3 && s[CORNER_SPOTS[i][ori]] !== 'U' && s[CORNER_SPOTS[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const a = s[CORNER_SPOTS[i][(ori + 1) % 3]];
    const b = s[CORNER_SPOTS[i][(ori + 2) % 3]];
    const j = CORNER_NAMES.findIndex((n) => n[0] === s[CORNER_SPOTS[i][ori]] && n[1] === a && n[2] === b);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    c.cp[i] = j;
    c.co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_SPOTS[i][0]], b = s[EDGE_SPOTS[i][1]];
    let j = EDGE_NAMES.findIndex((n) => n[0] === a && n[1] === b);
    let o = 0;
    if (j < 0) { j = EDGE_NAMES.findIndex((n) => n[0] === b && n[1] === a); o = 1; }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    c.ep[i] = j;
    c.eo[i] = o;
  }
  return c;
}

/** The facelet string of a cubie cube (for self-checks). */
export function cubeToFacelets(c) {
  const out = new Array(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) for (let n = 0; n < 3; n++)
    out[CORNER_SPOTS[i][(n + c.co[i]) % 3]] = CORNER_NAMES[c.cp[i]][n];
  for (let i = 0; i < 12; i++) for (let n = 0; n < 2; n++)
    out[EDGE_SPOTS[i][(n + c.eo[i]) % 2]] = EDGE_NAMES[c.ep[i]][n];
  return out.join('');
}

// ---------------------------------------------------------------- coordinates
//
// A coordinate is a number that names one aspect of a cube, with 0 for the
// solved aspect. twist (3^7 = 2187) and flip (2^11 = 2048) are the corner/edge
// orientations as mixed-radix numbers; the permutation coordinates name where a
// chosen set of cubies sits, as (combination, permutation) pairs:
//   FRtoBR  the 4 slice edges FR FL BL BR among the 12 edge slots: 11880
//   URFtoDLF the 6 corners URF..DLF among the 8 corner slots: 20160
//   URtoDF  the 6 edges UR..DF among the 12 edge slots: 20160
//   URtoUL  the 3 edges UR UF UL among the 12 edge slots: 1320
//   UBtoDF  the 3 edges UB DR DF among the 12 edge slots: 1320
// The combination part is counted from the far end of the slots, so the solved
// cube (its chosen cubies in the highest slots) has combination 0; the
// permutation part is the Lehmer rank of the cubies in slot order, so the
// solved cube has permutation 0 too. Hence every coordinate is 0 when solved.

const FACT = [1, 1, 2, 6, 24, 120, 720];
const CNK = (n, k) => {
  if (n < k || k < 0) return 0;
  if (k > n / 2) k = n - k;
  let s = 1;
  for (let i = n, j = 1; i !== n - k; i--, j++) { s *= i; s /= j; }
  return s;
};

/** Combination index of the slots holding the chosen cubies.
 *  `high`: counted from the far end (0 when the cubies sit in the highest
 *  slots) — for the slice edges, which sit in the highest slots when solved.
 *  Otherwise counted from the near end (0 when they sit in the lowest slots)
 *  — for the other coordinates, whose cubies sit in the lowest slots when
 *  solved. Either way 0 is the solved combination, which the pruning tables
 *  need. */
function comboIndex(perm, lo, hi, n, high) {
  let a = 0, x = 0;
  if (high) {
    for (let j = n - 1; j >= 0; j--) {
      if (lo <= perm[j] && perm[j] <= hi) { a += CNK(n - 1 - j, x + 1); x++; }
    }
  } else {
    for (let j = 0; j < n; j++) {
      if (lo <= perm[j] && perm[j] <= hi) { a += CNK(j, x + 1); x++; }
    }
  }
  return a;
}
/** The slots holding the chosen cubies, from a combination index. */
function comboSlots(a, k, n, high) {
  if (high) {
    // Work with q_i = n-1-p_{k-1-i}, the distances from the far end, which are
    // strictly increasing; a = sum C(q_i, i+1) is the standard colex form.
    const q = new Array(k);
    for (let i = k - 1; i >= 0; i--) {
      // Largest q with C(q, i+1) <= a.
      let lo = i, hi = n - 1;
      while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (CNK(mid, i + 1) <= a) lo = mid; else hi = mid - 1; }
      q[i] = lo;
      a -= CNK(lo, i + 1);
    }
    const slots = new Array(k);
    for (let i = 0; i < k; i++) slots[i] = n - 1 - q[k - 1 - i];
    return slots;
  }
  // Low form: a = sum C(p_j, j+1) over the ascending slots; invert from the
  // top down, taking the largest slot whose binomial still fits.
  const slots = new Array(k);
  for (let j = k - 1; j >= 0; j--) {
    let lo = j, hi = n - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (CNK(mid, j + 1) <= a) lo = mid; else hi = mid - 1; }
    slots[j] = lo;
    a -= CNK(lo, j + 1);
  }
  return slots;
}
/** Lehmer rank of a sequence against the sorted values lo..hi. */
function lehmerRank(seq, lo) {
  const k = seq.length;
  const used = new Array(k).fill(false);
  let b = 0;
  for (let i = 0; i < k; i++) {
    let c = 0;
    for (let v = 0; v < seq[i] - lo; v++) if (!used[v]) c++;
    used[seq[i] - lo] = true;
    b = b * (k - i) + c;
  }
  return b;
}
/** The sequence with a Lehmer rank, against the sorted values lo..hi. */
function lehmerSeq(b, k, lo) {
  const avail = Array.from({ length: k }, (_, i) => lo + i);
  const seq = new Array(k);
  for (let i = 0; i < k; i++) {
    const f = FACT[k - 1 - i];
    const c = (b / f) | 0;
    b %= f;
    seq[i] = avail.splice(c, 1)[0];
  }
  return seq;
}

/** A permutation coordinate: {size, k, n, get(cube), set(cube, index)} where
 *  the coordinate tracks the cubies lo..hi of the corners (corners=true) or
 *  the edges. `high` picks the combination direction (see comboIndex): true
 *  only for the slice edges. get/set are exact inverses; set leaves the other
 *  cubies at -1. */
function permCoord(corners, lo, hi, high = false) {
  const n = corners ? 8 : 12;
  const k = hi - lo + 1;
  const size = CNK(n, k) * FACT[k];
  const name = corners ? 'cp' : 'ep';
  return {
    size, k, n,
    get(cube) {
      const perm = cube[name];
      const a = comboIndex(perm, lo, hi, n, high);
      const seq = [];
      for (let j = 0; j < n; j++) if (lo <= perm[j] && perm[j] <= hi) seq.push(perm[j]);
      return a * FACT[k] + lehmerRank(seq, lo);
    },
    set(cube, index) {
      const b = index % FACT[k];
      const a = (index / FACT[k]) | 0;
      const slots = comboSlots(a, k, n, high);
      const seq = lehmerSeq(b, k, lo);
      const perm = cube[name];
      for (let j = 0; j < n; j++) perm[j] = -1;
      for (let i = 0; i < k; i++) perm[slots[i]] = seq[i];
      return cube;
    },
  };
}

const twistCoord = {
  size: 2187,
  get(c) { let v = 0; for (let i = 0; i < 7; i++) v = 3 * v + c.co[i]; return v; },
  set(c, v) {
    let parity = 0;
    for (let i = 6; i >= 0; i--) { const o = v % 3; v = (v / 3) | 0; c.co[i] = o; parity += o; }
    c.co[7] = (3 - (parity % 3)) % 3;
    return c;
  },
};
const flipCoord = {
  size: 2048,
  get(c) { let v = 0; for (let i = 0; i < 11; i++) v = 2 * v + c.eo[i]; return v; },
  set(c, v) {
    let parity = 0;
    for (let i = 10; i >= 0; i--) { const o = v % 2; v = (v / 2) | 0; c.eo[i] = o; parity += o; }
    c.eo[11] = (2 - (parity % 2)) % 2;
    return c;
  },
};

const COORDS = {
  twist: twistCoord,
  flip: flipCoord,
  slice: permCoord(false, 8, 11, true), // FRtoBR, 11880 (high: slice is top)
  corners6: permCoord(true, 0, 5),   // URFtoDLF, 20160
  edges6: permCoord(false, 0, 5),    // URtoDF, 20160
  edges3a: permCoord(false, 0, 2),   // URtoUL, 1320
  edges3b: permCoord(false, 3, 5),   // UBtoDF, 1320
};
export { COORDS };
const N_TWIST = 2187, N_FLIP = 2048, N_SLICE = 495, N_SLICE_B = 24;
const N_C6 = 20160, N_E6 = 20160, N_E3 = 1320;

/** Corner permutation parity (0 even, 1 odd) of a cubie cube. */
function cornerParity(c) {
  let s = 0;
  for (let i = 7; i >= 1; i--) for (let j = i - 1; j >= 0; j--) if (c.cp[j] > c.cp[i]) s++;
  return s % 2;
}

// ---------------------------------------------------------------- tables
//
// Move tables: table[coord * 18 + move] = the coordinate after the move.
// Pruning tables: the fewest moves to the goal in a projected space, built by
// breadth-first search from 0. Phase 1 projects on (slice, flip) and
// (slice, twist); phase 2 on (corners6, slice-edge order, parity) and
// (edges6, slice-edge order, parity). In phase 2 the slice edges stay in the
// slice, so the slice coordinate is just their order (24 values).

const MOVES2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16]; // U U2 U' R2 F2 D D2 D' L2 B2
const IN_MOVES2 = new Uint8Array(18);
for (const m of MOVES2) IN_MOVES2[m] = 1;
// After a move of face f, the faces allowed next: never the same face twice,
// and opposite faces only in the order U D, R L, F B (each unordered pair of
// commuting faces is tried once).
const NEXT1 = [];
const NEXT2 = [];
for (let last = 0; last < 7; last++) {
  const a = [], b = [];
  for (let face = 0; face < 6; face++) {
    if (last === 6 || (face !== last && face !== last - 3)) {
      for (let p = 0; p < 3; p++) a.push(face * 3 + p);
    }
  }
  for (const m of MOVES2) {
    const face = (m / 3) | 0;
    if (last === 6 || (face !== last && face !== last - 3)) b.push(m);
  }
  NEXT1.push(Int8Array.from(a));
  NEXT2.push(Int8Array.from(b));
}
// A quarter turn flips the corner parity; a half turn does not.
const PARITY_AFTER = Array.from({ length: 18 }, (_, m) => ((m % 3) === 1 ? 0 : 1));

/** Move table for a coordinate: table[coord * 18 + move]. Only `rows` rows are
 *  built (the whole coordinate by default); the edges6 table needs just its
 *  first 20160 rows, the states phase 2 can be in. */
function buildMoveTable(coord, rows = coord.size) {
  const table = new Int32Array(rows * 18);
  const cube = new Cubie();
  for (let i = 0; i < rows; i++) {
    coord.set(cube, i);
    for (let face = 0; face < 6; face++) {
      for (let p = 0; p < 3; p++) {
        cube.turnFace(face);
        table[i * 18 + face * 3 + p] = coord.get(cube);
      }
      cube.turnFace(face); // back to the start orientation for the next face
    }
  }
  return table;
}

function buildPruningTable(size, moves, next) {
  const table = new Uint8Array(size).fill(255);
  table[0] = 0;
  let done = 1;
  const queue = new Int32Array(size);
  queue[0] = 0;
  let head = 0, tail = 1;
  while (head < tail) {
    const i = queue[head++];
    const d = table[i] + 1;
    for (let k = 0; k < moves.length; k++) {
      const j = next(i, moves[k]);
      if (table[j] === 255) {
        table[j] = d;
        queue[tail++] = j;
        done++;
      }
    }
  }
  if (done !== size) throw new Error(`pruning table incomplete: ${done}/${size}`);
  return table;
}

let T = null;
/** Build every table once (about a second or two). */
export function initTables() {
  if (T) return T;
  const t = {};
  t.twist = buildMoveTable(COORDS.twist);
  t.flip = buildMoveTable(COORDS.flip);
  t.slice = buildMoveTable(COORDS.slice);
  t.corners6 = buildMoveTable(COORDS.corners6);
  t.edges6 = buildMoveTable(COORDS.edges6, N_E6); // rows phase 2 can reach
  t.edges3a = buildMoveTable(COORDS.edges3a);
  t.edges3b = buildMoveTable(COORDS.edges3b);
  // Merge the two 3-edge coordinates into the 6-edge one: in the subgroup the
  // six non-slice edges sit in the eight non-slice slots, so each 3-edge
  // coordinate is one of 336 values (choose 3 of 8 slots, order them); the
  // merge is -1 when the two triples would collide.
  t.merge = new Int32Array(336 * 336);
  const a = new Cubie(), b = new Cubie();
  for (let x = 0; x < 336; x++) {
    for (let y = 0; y < 336; y++) {
      COORDS.edges3a.set(a, x);
      COORDS.edges3b.set(b, y);
      let bad = false;
      for (let i = 0; i < 12; i++) {
        if (a.ep[i] !== -1) {
          if (b.ep[i] !== -1) { bad = true; break; }
          b.ep[i] = a.ep[i];
        }
      }
      t.merge[x * 336 + y] = bad ? -1 : COORDS.edges6.get(b);
    }
  }
  const all = Array.from({ length: 18 }, (_, m) => m);
  // Phase 1: index = coord * 495 + slice, where slice is the combination part
  // of the slice coordinate (the slice edges' slots), 0 when they sit in the
  // slice.
  t.prunSliceFlip = buildPruningTable(N_FLIP * N_SLICE, all, (i, m) => {
    const slice = i % N_SLICE, flip = (i / N_SLICE) | 0;
    return t.flip[flip * 18 + m] * N_SLICE + ((t.slice[(slice * N_SLICE_B) * 18 + m] / N_SLICE_B) | 0);
  });
  t.prunSliceTwist = buildPruningTable(N_TWIST * N_SLICE, all, (i, m) => {
    const slice = i % N_SLICE, twist = (i / N_SLICE) | 0;
    return t.twist[twist * 18 + m] * N_SLICE + ((t.slice[(slice * N_SLICE_B) * 18 + m] / N_SLICE_B) | 0);
  });
  // Phase 1, third bound: the joint (flip, twist) distance, ignoring the
  // slice — strong exactly where the slice tables are weak (slice near 0).
  t.prunFlipTwist = buildPruningTable(N_FLIP * N_TWIST, all, (i, m) => {
    const twist = i % N_TWIST, flip = (i / N_TWIST) | 0;
    return t.flip[flip * 18 + m] * N_TWIST + t.twist[twist * 18 + m];
  });
  // The slice-only move table: sliceMove[slice * 18 + move] = the slice after
  // the move (the slice part of the full slice coordinate; the permutation
  // part cannot change it). Avoids a division in the phase-1 inner loop.
  t.sliceMove = new Int32Array(N_SLICE * 18);
  for (let s = 0; s < N_SLICE; s++) {
    for (let m = 0; m < 18; m++) t.sliceMove[s * 18 + m] = (t.slice[(s * N_SLICE_B) * 18 + m] / N_SLICE_B) | 0;
  }
  // Phase 2: index = (coord * 24 + order) * 2 + parity, where order is the
  // order of the four slice edges (the slice coordinate's permutation part).
  t.prunCorners = buildPruningTable(N_C6 * N_SLICE_B * 2, MOVES2, (i, m) => {
    const parity = i % 2, order = ((i / 2) | 0) % N_SLICE_B, c = (i / (2 * N_SLICE_B)) | 0;
    return (t.corners6[c * 18 + m] * N_SLICE_B + t.slice[order * 18 + m]) * 2 + (parity ^ PARITY_AFTER[m]);
  });
  t.prunEdges = buildPruningTable(N_E6 * N_SLICE_B * 2, MOVES2, (i, m) => {
    const parity = i % 2, order = ((i / 2) | 0) % N_SLICE_B, c = (i / (2 * N_SLICE_B)) | 0;
    return (t.edges6[c * 18 + m] * N_SLICE_B + t.slice[order * 18 + m]) * 2 + (parity ^ PARITY_AFTER[m]);
  });
  T = t;
  return t;
}

// ------------------------------------------------------------- symmetries
//
// The 48 symmetries of the cube (24 rotations, 24 reflections) as signed
// permutation matrices over (x, y, z): x to R, y to U, z to F. Conjugating a
// cube by a symmetry relabels its facelets and maps moves to moves of the
// same length, so a solution of the conjugated cube maps back to a solution
// of the original. The two-phase search is not symmetry-invariant — its
// phase-1 subgroup picks the UD axis and its move order is fixed — so the
// 48 conjugates ("views") give 48 genuinely different searches for the same
// optimal length, and the best of them is far shorter than any single view
// finds within a node budget.

const FACE_NORMAL = [[0, 1, 0], [1, 0, 0], [0, 0, 1], [0, -1, 0], [-1, 0, 0], [0, 0, -1]];
// Facelet index -> (position, normal). Within a face, index = 9*face + 3r + c.
function faceletGeom(i) {
  const f = (i / 9) | 0, r = ((i % 9) / 3) | 0, c = i % 3;
  switch (f) {
    case 0: return [[c - 1, 1, r - 1], FACE_NORMAL[0]]; // U: F at the bottom
    case 1: return [[1, 1 - r, 1 - c], FACE_NORMAL[1]]; // R: F on the left
    case 2: return [[c - 1, 1 - r, 1], FACE_NORMAL[2]]; // F
    case 3: return [[c - 1, -1, 1 - r], FACE_NORMAL[3]]; // D: F at the top
    case 4: return [[-1, 1 - r, c - 1], FACE_NORMAL[4]]; // L: F on the right
    default: return [[1 - c, 1 - r, -1], FACE_NORMAL[5]]; // B: R on the left
  }
}
const GEOM_INDEX = new Map();
for (let i = 0; i < 54; i++) {
  const [p, n] = faceletGeom(i);
  GEOM_INDEX.set(p.join(',') + '|' + n.join(','), i);
}

/** All 48 symmetries: {perm (facelet image), moveMap, moveMapInv, det}.
 *  perm[i] is where the sticker at facelet i lands after the symmetry;
 *  moveMap sends an original move to the move that does the same thing on
 *  the conjugated cube; moveMapInv sends it back. */
function buildSymmetries() {
  const syms = [];
  const axes = [0, 1, 2];
  const perms = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]];
  const permSign = (p) => {
    let s = 1;
    for (let i = 0; i < 3; i++) for (let j = i + 1; j < 3; j++) if (p[i] > p[j]) s = -s;
    return s;
  };
  for (const p of perms) {
    for (let mask = 0; mask < 8; mask++) {
      const sign = [0, 1, 2].map((k) => (mask & (1 << k)) ? -1 : 1);
      // M v: (Mv)[p[k]] = sign[k] * v[k].
      const apply = (v) => {
        const w = [0, 0, 0];
        for (let k = 0; k < 3; k++) w[p[k]] = sign[k] * v[k];
        return w;
      };
      const det = permSign(p) * sign[0] * sign[1] * sign[2];
      const perm = new Int8Array(54);
      for (let i = 0; i < 54; i++) {
        const [pos, nor] = faceletGeom(i);
        perm[i] = GEOM_INDEX.get(apply(pos).join(',') + '|' + apply(nor).join(','));
      }
      // Face map: the face whose normal is M applied to this face's normal.
      const faceMap = new Int8Array(6), faceMapInv = new Int8Array(6);
      for (let f = 0; f < 6; f++) {
        const w = apply(FACE_NORMAL[f]);
        const g = FACE_NORMAL.findIndex((n) => n[0] === w[0] && n[1] === w[1] && n[2] === w[2]);
        faceMap[f] = g;
        faceMapInv[g] = f;
      }
      const mapMove = (fm) => (m) => {
        const turns = (m % 3) + 1;
        const t2 = det > 0 ? turns : 4 - turns;
        return fm[(m / 3) | 0] * 3 + (t2 - 1);
      };
      syms.push({
        perm, det, faceMap, faceMapInv,
        moveMap: Int8Array.from({ length: 18 }, (_, m) => mapMove(faceMap)(m)),
        moveMapInv: Int8Array.from({ length: 18 }, (_, m) => mapMove(faceMapInv)(m)),
      });
    }
  }
  // Identity first, then rotations, then reflections.
  syms.sort((a, b) => {
    const idA = a.perm.every((v, i) => v === i) ? 0 : 1;
    const idB = b.perm.every((v, i) => v === i) ? 0 : 1;
    return idA - idB || b.det - a.det;
  });
  return syms;
}
let SYMS = null;
export function symmetries() {
  if (!SYMS) SYMS = buildSymmetries();
  return SYMS;
}

/** The facelet string of the cube conjugated by symmetry s: stickers move
 *  by the symmetry and colours are relabelled by it too, so the centres
 *  stay on their faces (conjugation M C M^-1, not a bare rotation). */
export function conjugateFacelets(facelets, s) {
  const out = new Array(54);
  for (let i = 0; i < 54; i++) out[s.perm[i]] = FACES[s.faceMap[FACES.indexOf(facelets[i])]];
  return out.join('');
}

// ---------------------------------------------------------------- search
//
// Per view, a bounded two-phase search for a solution of total length at
// most T: phase 1 enumerates subgroup endpoints by increasing depth d1,
// pruned by d1 + (phase-2 lower bound at the endpoint) <= T; phase 2 is an
// exact IDA* inside the subgroup. The outer loop raises T from the best
// lower bound over all views, so the first solution found sits at the
// smallest T any view could reach within its node cap. Everything is
// bounded by node counts, never the clock: two runs write identical bytes.

function viewCoords(cube) {
  const sliceFull = COORDS.slice.get(cube);
  return {
    flip: COORDS.flip.get(cube),
    twist: COORDS.twist.get(cube),
    sliceFull,
    slice: (sliceFull / N_SLICE_B) | 0,
    parity: cornerParity(cube),
    c6: COORDS.corners6.get(cube),
    e3a: COORDS.edges3a.get(cube),
    e3b: COORDS.edges3b.get(cube),
  };
}

/**
 * Solve `cube` (a Cubie) to the shortest solution the view search finds
 * within `nodes` search nodes and `maxLength` moves. Returns {moves, nodes};
 * moves is null only when even the fallback finds nothing (not expected for
 * any solvable cube at these budgets).
 */
export function solve(cube, { maxLength = 22, nodes = Infinity } = {}) {
  const w = initWasm();
  const facelets = cubeToFacelets(cube);
  const syms = symmetries();
  let spent = 0;
  let best = null;
  let bestLen = maxLength + 1;

  const inc = solvePlain(cube, { maxLength, nodes: Math.min(nodes, 2000000) });
  spent += inc.nodes;
  if (inc.moves) { best = inc.moves; bestLen = best.length; }

  const axisViews = [syms[0]];
  for (const ax of [1, 2]) {
    const s = syms.find((v) => v.det > 0 && v.faceMapInv[0] % 3 === ax);
    if (s) axisViews.push(s);
  }
  const shares = [0.45, 0.27, 0.18];
  for (let vi = 0; vi < axisViews.length && spent < nodes; vi++) {
    const s = axisViews[vi];
    const c = cubeFromFacelets(conjugateFacelets(facelets, s));
    const vc = viewCoords(c);
    const budget = Math.min(nodes - spent, Math.floor(nodes * shares[vi]));
    if (budget <= 0) continue;
    const outLen = w.searchView(vc.flip, vc.twist, vc.slice, vc.sliceFull, vc.c6, vc.e3a, vc.e3b, vc.parity, bestLen, budget);
    spent += w.spent();
    if (outLen > 0 && outLen < bestLen) {
      const mv = w.readMoves(outLen);
      best = mv.map((m) => s.moveMapInv[m]);
      bestLen = best.length;
    }
  }
  if (spent < nodes) {
    const rest = solvePlain(cube, { maxLength, nodes: nodes - spent });
    spent += rest.nodes;
    if (rest.moves && rest.moves.length < bestLen) best = rest.moves;
  }
  return { moves: best, nodes: spent };
}


// ------------------------------------------------------- WASM host
//
// The search core runs in WebAssembly (AssemblyScript). The host builds the
// coordinate move tables, symmetry action tables and the e6 lookup, uploads
// them, and the module derives its pruning tables, pattern databases and
// meet-in-the-middle layers before searching.

const WASM_B64 = 'AGFzbQEAAAABbQ9gAAF/YAAAYAF/AX9gAX8AYAZ/f39/f38AYAR/f39/AGAJf39/f39/f39/AX9gAn9/AX9gA39/fwF/YAN/f38AYAJ/fwBgAnx8AXxgC39/f39/f39/f39/AGABfAF/YAp/f39/f39/f39/AX8CDQEDZW52BWFib3J0AAUDPz4HCAIECQoLBQIGDAINAgEBAQEDAgEBAAAAAAAAAAAABAADAw4AAAAAAAAAAAYAAAAAAAADAQEAAAAAAAAAAAUDAQABBtcFkAF/AUEAC38BQQALfwFBAAt/AUEAC38BQQALfwFBAAt/AUEAC38BQQALfwFBAAt/AUEAC38BQQALfwFBAAt/AUEAC38BQQALfwFBAAt/AUEAC38BQQALfwFBAAt/AUEAC38BQQALfwFBAAt/AUEAC38BQQALfwFBAAt/AUEAC38BQQALfwFBAAt/AUEAC38BQQALfwFBAAt/AUEAC38BQQALfwFBAAt/AUEAC38BQQALfwFBAAt/AUEAC38BQQALfwFBAAt/AUEAC38BQQALfwFBAAt/AUEAC38BQQALfwFBAAt/AUEAC38BQQALfwFBAAt/AUEAC38BQQALfwFBAAt/AUEAC38BQQALfwFBAAt/AUEAC38BQQALfwFBAAt/AUEAC38BQQALfwFBAAt/AUEAC38BQQALfwFBAAt/AUEAC38BQQALfwFBAAt/AUEAC38BQQALfwFBAAt/AUEAC38BQQALfwFBAAt/AUEAC38BQQALfwFBAAt/AUEAC38BQQALfwFBAAt/AUEAC38BQQALfwFBAAt/AUEAC38BQQALfwFBAAt/AUEAC38BQQALfwFBAAt/AUEAC38BQQALfwFBAAt/AUEAC38BQQALfwFBAAt/AUEAC38BQQALfwFBAAt/AUEAC38BQQALfwFBAAt/AUEAC38BQQALfwFBAAt/AUEAC38BQQALfwFBAAt/AUEAC38BQQALfwFBAAt/AUEAC38BQQALfwFBAAt/AUEAC38BQQALfwFBAAt/AUEAC38BQQALfwFBAAt/AUEAC38BQQALfwFBAAt/AUEAC38BQQALfwFBAAt/AUEAC38BQQALfwFBAAt/AUEAC38BQQALfwFBAAt/AUEAC38BQQALfwFBAAt/AUEAC38BQQALfwFBAAt/AUEAC38BQQALfwFBgKjWuQcLfwFBAAt/AUEAC38BQQALfwFBAAt/AUEAC38AQfALCwelBkkFZmxpcFQDCwZ0d2lzdFQDCQZzbGljZVQDDANjNlQDAgNlNlQDDwRlM2FUAwMEZTNiVAMFBm1lcmdlVAMgBnBydW5TRgM8BnBydW5TVAM9BnBydW5GVAM+BXBydW5DAz8FcHJ1bkUDQAdhY3RGbGlwA0EIYWN0VHdpc3QDQghhY3RTbGljZQNDBWFjdEM2A0QGYWN0RTNhA0UGYWN0RTNiA0YHYWN0RmFjZQNHBGU2T2YDaQ5zZXRTbGljZVNvbHZlZAATCG91dE1vdmVzAxUGb3V0TGVuAxYFc3BlbnQDCAhtaXRtSW5pdAAPCW1pdG1MYXllcgAODW1pdG1Tb3J0TGF5ZXIADAlidWlsZFN0ZXAANApidWlsZEV4dHJhADUIc2V0UDJDYXAAIgxhY3RGbGlwU0NQdHIAOQl0c1JhbmtQdHIAGgl0c01hc2tQdHIAGwh0c1JlcFB0cgAZDnRyYW5zVFNSYW5rUHRyAB4OdHJhbnNUU01hc2tQdHIAHwx0cmFuc1RTU0NQdHIAHQZzZXROVFMAIwttYXNrTGlzdFB0cgAsCXRzU2xvdFB0cgAYDnRyYW5zVFNTbG90UHRyABwNc2V0Tk1hc2tTbG90cwATDGJ1aWxkRXhhY3REMQA2B2ZsaXBQdHIALgh0d2lzdFB0cgAXCHNsaWNlUHRyACEFYzZQdHIAMwVlNlB0cgAvBmUzYVB0cgAyBmUzYlB0cgAxCG1lcmdlUHRyACsJcHJ1blNGUHRyACYJcHJ1blNUUHRyACUJcHJ1bkZUUHRyACcIcHJ1bkNQdHIAKQhwcnVuRVB0cgAoCmFjdEZsaXBQdHIAOgthY3RUd2lzdFB0cgA3C2FjdFNsaWNlUHRyADgIYWN0QzZQdHIAPglhY3RFM2FQdHIAPQlhY3RFM2JQdHIAPAphY3RGYWNlUHRyADsHZTZPZlB0cgAwC291dE1vdmVzUHRyACoKc2VhcmNoVmlldwAkBV9fbmV3AAEFX19waW4AFAdfX3VucGluABMJX19jb2xsZWN0ABULX19ydHRpX2Jhc2UDjwEGbWVtb3J5AgAIARIMAREK5HE+SwECfyAAQez///8DSwRAQZAJQdAJQdYAQR4QAAALIABBEGoQCSIDQQRrIgJBADYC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';
let WASM = null;
function initWasm() {
  if (WASM) return WASM;
  const t = initTables();
  let bytes;
  if (WASM_B64) {
    bytes = Uint8Array.from(atob(WASM_B64), (ch) => ch.charCodeAt(0));
  } else {
    const { readFileSync } = process.getBuiltinModule('node:fs');
    bytes = readFileSync(new URL('../wasm/solver.wasm', import.meta.url));
  }
  const mod = new WebAssembly.Module(bytes);
  const inst = new WebAssembly.Instance(mod, {
    env: { abort: () => { throw new Error('wasm abort'); } },
  });
  const ex = inst.exports;
  const mem = ex.memory;
  const put32 = (ptrFn, src) => { new Int32Array(mem.buffer, ex[ptrFn](), src.length).set(src); };
  const put8 = (ptrFn, src) => { new Uint8Array(mem.buffer, ex[ptrFn](), src.length).set(src); };
  put32('flipPtr', t.flip);
  put32('twistPtr', t.twist);
  put32('slicePtr', t.slice);
  put32('c6Ptr', t.corners6);
  put32('e6Ptr', t.edges6);
  put32('e3aPtr', t.edges3a);
  put32('e3bPtr', t.edges3b);
  put32('mergePtr', t.merge);
  put8('prunSFPtr', t.prunSliceFlip);
  put8('prunSTPtr', t.prunSliceTwist);
  put8('prunFTPtr', t.prunFlipTwist);
  put8('prunCPtr', t.prunCorners);
  put8('prunEPtr', t.prunEdges);
  let _t = Date.now();
  const buildHostTablesCache = buildHostTables();
  const { act, e6Of } = buildHostTablesCache;
  put32('actFlipPtr', act.flip);
  put32('actTwistPtr', act.twist);
  put32('actSlicePtr', act.slice);
  put32('actC6Ptr', act.c6);
  put32('actE3aPtr', act.e3a);
  put32('actE3bPtr', act.e3b);
  put32('actFacePtr', act.face);
  put32('e6OfPtr', e6Of);

  ex.setSliceSolved(viewCoords(new Cubie()).sliceFull);
  // Symmetry-reduced phase1 tables: (twist, sliceComb) canonical ranks and
  // the sliceComb-dependent flip action under the 16 UD symmetries.
  {
    const { conjMaps } = buildHostTablesCache;
    const u16 = (ptrFn, src) => { new Uint16Array(mem.buffer, ex[ptrFn](), src.length).set(src); };
    // actFlipSC[s][sc][f]
    const actFlipSC = new Uint16Array(16 * 495 * 2048);
    const sliceSlots = [];
    {
      const c = new Cubie();
      for (let sc = 0; sc < 495; sc++) {
        COORDS.slice.set(c, sc * 24);
        const slots = new Set();
        for (let e = 8; e < 12; e++) slots.add(c.ep.indexOf(e));
        sliceSlots.push(slots);
      }
    }
    for (let s = 0; s < 16; s++) {
      const mp = conjMaps[s];
      const deltaUD = [], deltaSL = [];
      for (let i = 0; i < 12; i++) { deltaUD.push(mp.eOri[i][0][0]); deltaSL.push(mp.eOri[i][8][0]); }
      for (let sc = 0; sc < 495; sc++) {
        const slots = sliceSlots[sc];
        for (let f = 0; f < 2048; f++) {
          let parity = 0;
          const neo = new Array(12);
          for (let i = 0; i < 12; i++) {
            let eo;
            if (i < 11) { eo = (f >> (10 - i)) & 1; parity ^= eo; } else eo = parity;
            neo[mp.ePos[i]] = eo ^ (slots.has(i) ? deltaSL[i] : deltaUD[i]);
          }
          let fp = 0;
          for (let i = 0; i < 11; i++) fp = fp * 2 + neo[i];
          actFlipSC[(s * 495 + sc) * 2048 + f] = fp;
        }
      }
    }
    u16('actFlipSCPtr', actFlipSC);
    // (twist, sliceComb) canonical ranks.
    const tsRank = new Int32Array(2187 * 495);
    const tsMask = new Uint16Array(2187 * 495);
    const rankOf = new Map();
    const tsRep = [];
    for (let t = 0; t < 2187; t++) {
      for (let sc = 0; sc < 495; sc++) {
        let bestKey = Infinity, mask = 0;
        for (let s = 0; s < 16; s++) {
          const key = act.twist[s * 2187 + t] * 495 + ((act.slice[s * 11880 + sc * 24] / 24) | 0);
          if (key < bestKey) { bestKey = key; mask = 1 << s; }
          else if (key === bestKey) mask |= 1 << s;
        }
        tsMask[t * 495 + sc] = mask;
        let rank = rankOf.get(bestKey);
        if (rank === undefined) { rank = tsRep.length; rankOf.set(bestKey, rank); tsRep.push(bestKey); }
        tsRank[t * 495 + sc] = rank;
      }
    }
    put32('tsRankPtr', tsRank);
    u16('tsMaskPtr', tsMask);
    put32('tsRepPtr', Int32Array.from(tsRep));
    ex.setNTS(tsRep.length);
    // Canonical (twist, sliceComb) transitions.
    const transTSRank = new Int32Array(tsRep.length * 18);
    const transTSMask = new Uint16Array(tsRep.length * 18);
    const transTSSC = new Uint16Array(tsRep.length * 18);
    for (let rank = 0; rank < tsRep.length; rank++) {
      const tC = (tsRep[rank] / 495) | 0, scC = tsRep[rank] % 495;
      for (let m = 0; m < 18; m++) {
        const t2 = t.twist[tC * 18 + m];
        const sc2 = (t.slice[scC * 432 + m] / 24) | 0;
        transTSRank[rank * 18 + m] = tsRank[t2 * 495 + sc2];
        transTSMask[rank * 18 + m] = tsMask[t2 * 495 + sc2];
        transTSSC[rank * 18 + m] = sc2;
      }
    }
    put32('transTSRankPtr', transTSRank);
    u16('transTSMaskPtr', transTSMask);
    u16('transTSSCPtr', transTSSC);
    // Mask slots for the cached canonical-flip table.
    {
      const slotOf = new Map();
      const maskList = [];
      const slotFor = (mask) => {
        let s = slotOf.get(mask);
        if (s === undefined) { s = maskList.length; slotOf.set(mask, s); maskList.push(mask); }
        return s;
      };
      const tsSlot = new Uint8Array(2187 * 495);
      for (let i = 0; i < tsSlot.length; i++) tsSlot[i] = slotFor(tsMask[i]);
      const transTSSlot = new Uint8Array(tsRep.length * 18);
      for (let i = 0; i < transTSSlot.length; i++) transTSSlot[i] = slotFor(transTSMask[i]);
      put8('tsSlotPtr', tsSlot);
      put8('transTSSlotPtr', transTSSlot);
      u16('maskListPtr', Uint16Array.from(maskList));
      ex.setNMaskSlots(maskList.length);
    }
  }
  ex.buildExtra();
  ex.buildExactD1();
  // (IDA* tables omitted: the shipped search is the two-phase solver.)
  WASM = {
    searchView: ex.searchView,
    spent: () => ex.spent.value,
    readMoves: (n) => Array.from(new Int32Array(mem.buffer, ex.outMovesPtr(), n)),
  };
  return WASM;
}
export { initWasm };

export function buildHostTables() {
  const syms = symmetries();
  const udSyms = syms.filter((s) => s.faceMap[0] === 0 || s.faceMap[0] === 3);
  const conjMaps = udSyms.map((s) => {
    const cPos = new Int8Array(8), ePos = new Int8Array(12);
    const cOri = [], eOri = [];
    const spotKey = (spots) => spots.slice().sort((a, b) => a - b).join(',');
    const cSpotKeys = CORNER_SPOTS.map(spotKey), eSpotKeys = EDGE_SPOTS.map(spotKey);
    for (let i = 0; i < 8; i++) cPos[i] = cSpotKeys.indexOf(spotKey(CORNER_SPOTS[i].map((f) => s.perm[f])));
    for (let i = 0; i < 12; i++) ePos[i] = eSpotKeys.indexOf(spotKey(EDGE_SPOTS[i].map((f) => s.perm[f])));
    for (let i = 0; i < 8; i++) {
      cOri.push([]);
      for (let j = 0; j < 8; j++) {
        cOri[i].push([]);
        for (let o = 0; o < 3; o++) {
          const c = new Cubie();
          c.cp[i] = j; c.cp[j] = i; c.co[i] = o; if (j !== i) c.co[j] = 0;
          const cc = cubeFromFacelets(conjugateFacelets(cubeToFacelets(c), s));
          cOri[i][j].push(cc.co[cPos[i]]);
        }
      }
    }
    for (let i = 0; i < 12; i++) {
      eOri.push([]);
      for (let j = 0; j < 12; j++) {
        eOri[i].push([]);
        for (let o = 0; o < 2; o++) {
          const c = new Cubie();
          c.ep[i] = j; c.ep[j] = i; c.eo[i] = o; if (j !== i) c.eo[j] = 0;
          const cc = cubeFromFacelets(conjugateFacelets(cubeToFacelets(c), s));
          eOri[i][j].push(cc.eo[ePos[i]]);
        }
      }
    }
    return { cPos, ePos, cOri, eOri, faceMap: s.faceMap };
  });
  const conjCubie = (c, mp) => {
    const n = new Cubie();
    for (let i = 0; i < 8; i++) { n.cp[mp.cPos[i]] = mp.cPos[c.cp[i]]; n.co[mp.cPos[i]] = mp.cOri[i][c.cp[i]][c.co[i]]; }
    for (let i = 0; i < 12; i++) { n.ep[mp.ePos[i]] = mp.ePos[c.ep[i]]; n.eo[mp.ePos[i]] = mp.eOri[i][c.ep[i]][c.eo[i]]; }
    return n;
  };
  const buildAction = (coord, size) => {
    const out = new Int32Array(16 * size);
    conjMaps.forEach((mp, si) => {
      const c = new Cubie();
      for (let v = 0; v < size; v++) {
        coord.set(c, v);
        const usedC = new Set(c.cp.filter((x) => x >= 0));
        const freeC = [0, 1, 2, 3, 4, 5, 6, 7].filter((x) => !usedC.has(x));
        for (let i = 0; i < 8; i++) { if (c.cp[i] < 0) c.cp[i] = freeC.shift(); if (c.co[i] < 0) c.co[i] = 0; }
        const usedE = new Set(c.ep.filter((x) => x >= 0));
        const freeE = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].filter((x) => !usedE.has(x));
        for (let i = 0; i < 12; i++) { if (c.ep[i] < 0) c.ep[i] = freeE.shift(); if (c.eo[i] < 0) c.eo[i] = 0; }
        out[si * size + v] = coord.get(conjCubie(c, mp));
      }
    });
    return out;
  };
  const act = {
    flip: buildAction(COORDS.flip, N_FLIP),
    twist: buildAction(COORDS.twist, N_TWIST),
    slice: buildAction(COORDS.slice, 11880),
    c6: buildAction(COORDS.corners6, N_C6),
    e3a: buildAction(COORDS.edges3a, N_E3),
    e3b: buildAction(COORDS.edges3b, N_E3),
    face: Int32Array.from(conjMaps.flatMap((mp) => Array.from(mp.faceMap))),
  };
  const e6Of = new Int32Array(N_E3 * N_E3);
  {
    const c = new Cubie();
    const posA = new Int8Array(N_E3 * 3), posB = new Int8Array(N_E3 * 3);
    for (let a = 0; a < N_E3; a++) {
      COORDS.edges3a.set(c, a);
      for (let j = 0; j < 3; j++) posA[a * 3 + j] = c.ep.indexOf(j);
    }
    for (let b = 0; b < N_E3; b++) {
      COORDS.edges3b.set(c, b);
      for (let j = 0; j < 3; j++) posB[b * 3 + j] = c.ep.indexOf(j + 3);
    }
    for (let a = 0; a < N_E3; a++) {
      for (let b = 0; b < N_E3; b++) {
        c.ep.fill(-1);
        for (let j = 0; j < 3; j++) c.ep[posA[a * 3 + j]] = j;
        for (let j = 0; j < 3; j++) c.ep[posB[b * 3 + j]] = j + 3;
        e6Of[a * N_E3 + b] = COORDS.edges6.get(c);
      }
    }
  }
  return { act, e6Of, conjMaps };
}

/** The plain single-view two-phase search (the fallback): phase 1 by
 *  iterative deepening into the subgroup, then phase 2 inside it, keeping
 *  the shortest solution found within the node budget. */
export function solvePlain(cube, { maxLength = 22, nodes = Infinity } = {}) {
  const t = initTables();
  const vc = viewCoords(cube);
  const flipT = t.flip, twistT = t.twist, sliceT = t.slice, sliceMoveT = t.sliceMove;
  const c6T = t.corners6, e6T = t.edges6, e3aT = t.edges3a, e3bT = t.edges3b;
  const mergeT = t.merge;
  const dist1 = (flip, twist, slice, togo) => {
    const a = t.prunSliceFlip[flip * N_SLICE + slice];
    const b = t.prunSliceTwist[twist * N_SLICE + slice];
    const m = a > b ? a : b;
    if (m > togo) return m;
    const c = t.prunFlipTwist[flip * N_TWIST + twist];
    return c > m ? c : m;
  };
  const dist2 = (e6, c6, order, parity) => {
    const a = t.prunEdges[(e6 * N_SLICE_B + order) * 2 + parity];
    const b = t.prunCorners[(c6 * N_SLICE_B + order) * 2 + parity];
    return a > b ? a : b;
  };
  const path = new Int8Array(64);
  let best = null;
  let bestLen = maxLength + 1;
  let spent = 0;
  let stop = false;
  function phase2(depth, togo, e6, c6, order, parity, last) {
    if (++spent > nodes) { stop = true; return false; }
    const d2 = dist2(e6, c6, order, parity);
    if (togo === 0) return d2 === 0;
    if (d2 > togo) return false;
    const next = NEXT2[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      if (phase2(depth + 1, togo - 1,
        e6T[e6 * 18 + m], c6T[c6 * 18 + m], sliceT[order * 18 + m],
        parity ^ PARITY_AFTER[m], (m / 3) | 0)) return true;
      if (stop) return false;
    }
    return false;
  }
  function startPhase2(d1) {
    let c6 = vc.c6, order = vc.sliceFull, parity = vc.parity;
    let e3a = vc.e3a, e3b = vc.e3b;
    for (let i = 0; i < d1; i++) {
      const m = path[i];
      c6 = c6T[c6 * 18 + m];
      order = sliceT[order * 18 + m];
      parity ^= PARITY_AFTER[m];
      e3a = e3aT[e3a * 18 + m];
      e3b = e3bT[e3b * 18 + m];
    }
    const e6 = mergeT[e3a * 336 + e3b];
    if (e6 < 0) return;
    const last = d1 === 0 ? 6 : (path[d1 - 1] / 3) | 0;
    const d2min = dist2(e6, c6, order, parity);
    for (let d2 = d2min; d1 + d2 < bestLen; d2++) {
      if (phase2(d1, d2, e6, c6, order, parity, last)) {
        best = Array.from(path.subarray(0, d1 + d2));
        bestLen = d1 + d2;
        return;
      }
      if (stop) return;
    }
  }
  function phase1(depth, togo, flip, twist, slice, last) {
    if (++spent > nodes) { stop = true; return; }
    if (togo === 0) {
      if (dist1(flip, twist, slice, 0) === 0 && (depth === 0 || !IN_MOVES2[path[depth - 1]])) startPhase2(depth);
      return;
    }
    if (dist1(flip, twist, slice, togo) > togo) return;
    const next = NEXT1[last];
    const fBase = flip * 18, tBase = twist * 18, sBase = slice * 18;
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      phase1(depth + 1, togo - 1,
        flipT[fBase + m], twistT[tBase + m], sliceMoveT[sBase + m], (m / 3) | 0);
      if (stop) return;
    }
  }
  for (let d1 = 0; d1 < bestLen && !stop; d1++) phase1(0, d1, vc.flip, vc.twist, vc.slice, 6);
  return { moves: best, nodes: Math.min(spent, nodes) };
}

/** Verify a move list solves a facelet string (replay on the cubie model). */
export function verifySolution(facelets, moves) {
  const c = cubeFromFacelets(facelets);
  if (c === null) return false;
  c.apply(moves);
  return c.isSolved();
}
