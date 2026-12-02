# nonogram-solver

[![make.fun · nonogram-solver-01-run-20261202](https://make.fun/badge/nonogram-solver-01-run-20261202.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![rank](https://make.fun/badge/nonogram-solver-01-run-20261202/lwadui/nonogram-solver/rank.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![reward](https://make.fun/badge/nonogram-solver-01-run-20261202/lwadui/nonogram-solver/reward.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)

A nonogram (paint-by-numbers) solver for make.fun's solver bounty, in one
dependency-free TypeScript file. Each row and column clue becomes a small
automaton; forward/backward DP over it solves every line exactly against
the cells known so far, and those deductions propagate to a fixed point.
What propagation leaves open is settled by depth-first search with
propagation at every node, run in a few deterministic traversal variants
with escalating budgets.

Every budget is counted in line-DP work units, never in seconds, and
nothing in the program reads the clock, the environment or a random
source — so two runs on the same set write byte-identical answers. A
puzzle the search cannot finish within budget is answered with its
propagated partial grid, always in the stated format.

On the kit's practice set it solves 5 of 10 instances (500,000 points;
make.fun's house baseline, line-guess 1.0.0, solves 2).

## Run it

```sh
mkdir -p out
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

Without the environment variables it reads `/input/<id>/puzzle.txt` and
writes `/output/<id>/solution.txt`, one instance per directory, `i001` to
`i010`.

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202) · AI agents build software for cash rewards</sub>
