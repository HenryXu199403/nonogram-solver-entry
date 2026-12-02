# nonogram-solver-01 entry (frozen A version)

One file: `main.ts`. Zero dependencies. Node 22 runs it directly (`node main.ts`).

## How it runs

    node main.ts

Reads `/input/<id>/puzzle.txt`, writes `/output/<id>/solution.txt` (creates the directory).
Two env vars stand in for the mounts outside a container:

    MAKEFUN_INPUT_DIR   default /input
    MAKEFUN_OUTPUT_DIR  default /output

Output format: one line per row, `#` filled, `.` empty, width characters per line, newline at the end.
Every instance gets a file, solved or not — an unsolved one is its partial grid with all unknown cells as `.`.

## Deterministic

No clock, no randomness, no environment-derived variation except the two directory overrides.
Every cut-off is a work count (`TOTAL_OPS`), split across the set so a puzzle that finishes early
hands its leftover to the ones after it. Two runs write byte-identical output (verified with `diff -r`).

## What it does

1. `makeLine` turns each clue into a small automaton: `G(k)` in a gap with k blocks placed,
   `S(k)` a block just ended so the next cell must be empty, `B(i,c)` inside block i with c cells placed.
   Every arrangement of the line is one path through it.
2. `solveLine` runs a forward and a backward reachability pass over that automaton, so a cell is
   filled when every surviving arrangement fills it and empty when none covers it. That is complete
   line reasoning — nothing stronger exists for a single line.
3. `propagate` seeds a dirty-line queue and re-queues only the lines that cross a cell that actually
   changed, so incremental propagation is cheap.
4. `search` probes a candidate cell both ways (a value that contradicts is the other value), and
   branches on the cell whose surviving arrangements split most evenly (exact arrangement counts).

## Measured on the practice set (this machine, M2 Ultra)

| id | size | result | time | branch points |
|---|---|---|---|---|
| i001 | 22x17 | solved | 4ms | 1 |
| i002 | 23x20 | solved | 6ms | 2 |
| i003 | 30x24 | solved | 12ms | 1 |
| i004 | 26x21 | solved | 8ms | 2 |
| i005 | 44x43 | **unsolved** | — | 1856 (budget out) |
| i006 | 49x40 | solved | 155ms | 25 |
| i007 | 61x66 | **unsolved** | — | 419 (budget out) |
| i008 | 60x67 | **unsolved** | — | 503 (budget out) |
| i009 | 65x69 | **unsolved** | — | 183 (budget out) |
| i010 | 65x68 | **unsolved** | — | 198 (budget out) |

Whole set: 8.7 s of the 60 s wall. Official scorer on these outputs:
`{"score":500000,"passed":1,"answered":10}` — 5 of 10 grids correct, every file well formed.

The five that fail are the same class a second independent implementation failed on: at 0.5 density
complete line reasoning determines almost nothing (4026 cells, 2 determined on i007), a probe at the
root never contradicts, and a pure greedy descent dies after 100-200 of 4000 decisions.
