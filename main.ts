// Entry point: Node 22 runs `node /bot/main.ts` with the repository mounted at
// /bot. Reads MAKEFUN_INPUT_DIR/<id>/cube.txt (a 54-letter facelet string) and
// writes MAKEFUN_OUTPUT_DIR/<id>/solution.txt (moves separated by spaces) for
// every instance. One CPU, 512 MB, 60 s wall for the whole set; two runs must
// write identical bytes, so the search is bounded by fixed NODE budgets,
// never by the clock.
//
// Two passes: every cube first gets a modest budget; the remaining budget is
// then spent on the cubes with the longest current solutions (score loss is
// quadratic in length, so the longest cubes gain the most per move saved).

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { cubeFromFacelets, solve, verifySolution, moveName, initTables } from './solver.mjs';

const TOTAL_NODES = 100000000;
const PASS1_NODES = 5000000;
const MAX_LENGTH = 22;

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

initTables();

const ids = readdirSync(I).sort();
const results = new Map();
let spent = 0;
for (const id of ids) {
  const facelets = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
  const cube = cubeFromFacelets(facelets);
  let moves = null;
  if (cube !== null) {
    const found = solve(cube, { maxLength: MAX_LENGTH, nodes: PASS1_NODES });
    moves = found.moves;
    spent += found.nodes;
    if (moves === null) {
      const retry = solve(cubeFromFacelets(facelets), { maxLength: 26, nodes: 5000000 });
      moves = retry.moves;
      spent += retry.nodes;
    }
    if (moves !== null && !verifySolution(facelets, moves)) moves = null;
  }
  results.set(id, { facelets, moves });
}
// Pass 2: longest solutions first, geometric shares of the remaining budget.
const order = ids.slice().sort((a, b) => {
  const la = results.get(a).moves?.length ?? 99;
  const lb = results.get(b).moves?.length ?? 99;
  return lb - la;
});
for (const id of order) {
  const remaining = TOTAL_NODES - spent;
  if (remaining <= 1000000) break;
  const entry = results.get(id);
  if (entry.moves !== null && entry.moves.length <= 16) continue;
  const budget = Math.max(2000000, Math.floor(remaining / 2));
  const found = solve(cubeFromFacelets(entry.facelets), { maxLength: MAX_LENGTH, nodes: budget });
  spent += found.nodes;
  if (found.moves !== null && verifySolution(entry.facelets, found.moves) &&
      (entry.moves === null || found.moves.length < entry.moves.length)) {
    entry.moves = found.moves;
  }
}
for (const id of ids) {
  const { moves } = results.get(id);
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), (moves ?? []).map(moveName).join(' ') + '\n');
}
