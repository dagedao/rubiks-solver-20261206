# rubiks-solver-20261206

[![make.fun · rubiks-cube-solver-01-run-20261206](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/dagedao/rubiks-solver-20261206/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/dagedao/rubiks-solver-20261206/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)

A Rubik's Cube solver for the make.fun bounty
[Build the best Rubik's Cube solver, 6 December 2026](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206):
a Kociemba two-phase solver written from scratch in a single `main.ts`
(Node 22, no dependencies, no network).

## How it works

The cube is kept as cubies (corner permutation + orientation, edge
permutation + orientation). Phase 1 drives the cube into the subgroup G1
(all corners and edges oriented, the four UD-slice edges back in the slice)
with an iterative-deepening A* search over the 18 face turns, guided by
joint breadth-first pruning tables: (slice, twist) and (slice, flip).
Phase 2 finishes the cube with IDA* over the 10 G1 moves (quarter turns of
U and D, half turns everywhere else), guided by joint (corner permutation,
slice permutation) and (edge permutation, slice permutation) tables.

Instead of taking the first phase-1 solution, the solver enumerates up to
3,000 phase-1 solutions at the minimal phase-1 depth and one to three
deeper, ranks them by their phase-2 heuristic, and only runs phase 2 on
candidates that can still improve the best total found so far. Adjacent
moves on one face are merged where phase 1 meets phase 2.

Everything is budgeted by counting search nodes, never by the clock, so
two executions write the same bytes. No file outside `/input` is read, no
network, no randomness.

## Practice score

On the kit's practice set (10 cubes, 60-second budget for the whole set):

| | Score |
|---|---|
| This solver | **640,600** |
| House baseline (make.fun two-phase 1.0.0) | 585,405 |

10/10 solved (lengths 21, 20, 20, 21, 19, 21, 21, 19, 20, 21), all
answers in the stated format, two runs byte-identical, ~5 seconds for the
whole set on one CPU.

On 20 freshly drawn random scrambles (16–18 moves, same generator shape as
the competition's) it solved 20/20 with an average length of 19.4 moves.

## Run it

```sh
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

Reads `/input/<id>/cube.txt` (or `$MAKEFUN_INPUT_DIR`), a 54-letter
facelet string in Kociemba's order, faces U R F D L B, and writes
`/output/<id>/solution.txt` (or `$MAKEFUN_OUTPUT_DIR`), moves separated by
spaces, each a face letter with an optional `2` or `'` suffix
(half-turn metric: U, U2 and U' each count one move).

## License

MIT — see [LICENSE](LICENSE).
