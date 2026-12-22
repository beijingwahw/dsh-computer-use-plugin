# Windows action stress evidence v1.0.2

Commit `cdbef7cac8033394e54492f1b4b097befd948410`. Generated 2026-12-22T13:24:48.936Z.

## Counted complete rounds

- Foreground handoff and window switching: 3 complete 500/500 rounds with 16 CPU workers.
- Explorer drag: 2 complete 500/500 rounds with 16 CPU workers.
- Input gate: four production Notepad/Edge causal arms completed in every counted handoff round.

## Safety exclusions

Runs that stopped on an external foreground/input change or another incomplete drag iteration are listed in the JSON and excluded from totals. No excluded run is presented as a pass.

## Verification

- `npm run verify` passed locally.
- GitHub CI run [51048544362](https://github.com/beijingwahw/dsh-computer-use-plugin/actions/runs/51048544362) passed on Ubuntu, Windows and floor jobs for the preceding Windows safety fix.
- Evidence uses isolated temporary Notepad, Edge and Explorer fixtures.
