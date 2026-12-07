# Rubik's Cube Solver — make.fun `rubiks-cube-solver-01-run-20261206`

[![make.fun](https://make.fun/badge.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)

A from-scratch Kociemba two-phase solver for the 3×3 cube. The search core
runs in WebAssembly (compiled from `solver.ts`, embedded in `solver.mjs` as
base64); every table is built at runtime from the cubie model — no vendored
solver code, no downloaded tables.

## Method

Phase 1 reaches the subgroup ⟨U, D, R², F², L², B²⟩; phase 2 solves inside
it. Phase 1 is an iterative-deepening DFS over Kociemba coordinates
(twist 2187, flip 2048, slice 11880, URFtoDLF 20160, URtoDF 20160, URtoUL /
UBtoDF 1320, corner parity) with:

- an **exact phase-1 distance table** built by BFS over the symmetry-reduced
  (flip, twist, slice) space under the 16 UD-axis symmetries (~140M
  canonical states), replacing the usual pair-table bound;
- pattern databases (corner/edge projections) and a joint phase-2 lower
  bound guiding child ordering and pruning;
- a canonical transposition table under the same 16 symmetries;
- three axis views (the cube conjugated so each axis pair takes the UD role);
- phase 2 resolved exactly for endpoints within 8 moves of solved via a
  meet-in-the-middle table, otherwise by bounded DFS with an endpoint cache.

The search keeps the shortest solution found and is bounded by a fixed
**node** budget, never by the clock, so two runs on one input write
identical bytes. `main.ts` runs two passes: a modest budget for every cube,
then the remaining budget on the cubes with the longest current solutions.

## Run

```
node main.ts            # reads $MAKEFUN_INPUT_DIR, writes $MAKEFUN_OUTPUT_DIR
```

## Score (practice set)

See `BENCHMARK.md`.
