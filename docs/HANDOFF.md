# RangeLab Handoff

Last updated: 2026-12-07

## Resume here (2026-10-11, branch fix/solver-quality)

- 2026-12-07 (same branch, latest): MODEL EV folds now come from ranges, not break-even. Each opponent combo's equity vs the bettor's range after the bet (`comboEquitiesVsRange` in `src/lib/range-equity.ts`, ~60k deals split over opponents, ~0.15 s) is compared with the call price `call/(pot+risk+call)` (`src/lib/range-folds.ts`); combos below fold, the rest become the calling range passed to `estimateSubsetEquities` (new optional `callingRanges`). Used by self-play `modelAdvice` and the postflop panel's EQUITY button (assumption text "레인지 기준"); break-even stays as fallback when a range cannot be valued. A short caller is priced on the part of the bet it can match; caller-specific equity is used whenever someone calls and someone folds (`needsCalledEquity`). Known limit: with 5+ opponents a wide range gets ~4-12 deals per combo, so combos near the price are noisy. Exploit advice unchanged (tendency-based folds). Simplifications: each opponent decides heads-up vs the bettor (other callers, later streets, implied odds ignored). Seed-33 6-way limped flop with AcJc on 2-3-2: check 0.86 > every bet (before: bets favored). The 6-way model test now takes ~1.4 s (timeout 20 s).
- 2026-12-07 (same branch, later): self play now seats 2-8 players. Up to 6 use the 6-max slots (unchanged, seeded sessions replay the same deals); 7-8 use the 8-max slots (`tableSizeFor`, `slotPositions`, `positionsOf(hand)`; 7 players leave UTG empty, APPROX TABLE). 8-max packs, range inference and the hand record follow `hand.tableSize`; `.sp-scene-8` shrinks seats for 8. Browser check (8 players, seed 7): UTG first, `pack:dcfr-8max-100bb-v1`, 5-way flop MODEL EV in 2.1 s. MODEL EV break-even fold bias found there was fixed the same day (see above).
- 2026-12-07 (branch feat/self-play-hu-cache, not pushed or merged): the three self-play TODOs. (1) 2 players play heads-up rules after the flop: the SB slot is the button and acts last (`headsUpPostflopOrder`, replay option `headsUp`, odd cent to the BB). Preflop advice and postflop ranges still come from 6-max SB vs BB data (APPROX HU / APPROX HU PREFLOP); real HU packs would need rangelab-preflop for 2 players plus training (user chose not to). (2) Per-street solve cache: dcfr-core request field `export {combos, maxNodes}` (`tools/dcfr-core/src/street.rs`) returns the street's later decision nodes for the live seats' hands; `src/lib/self-play/street-cache.ts` reuses them only when the new request would run the same solve (`streetSolveKey`: everything but hero/history/export/iterationCostNs, plus history all-in). Native export overhead measured flop +0 s (4 nodes), turn ~+0.5 s (5), river ~0 (21); export stops at budget + 1 s. Observed bets that equal a base size's chips are now encoded as that size (`encodeHistory`, also affects the main panel). Hits need both hands inside their inferred ranges or the same seat acting again. Adapter exe and wasm rebuilt; old binaries reject `export`. (3) The 3-5 player preflop APPROX label already existed. Browser E2E (next dev + native adapter, 2 players, seed 11): flop BB solve 7.2 s, then SB after the check and BB facing a 50% bet both answered from the cache in 0.0 s (cache note shown, decisions graded); the turn solved fresh (4.0 s); an off-tree 33% turn bet missed the cache and solved fresh (4.6 s); 3 solver POSTs for 6 postflop decisions, no console errors. Not done: HU preflop packs.
- 2026-11-26 (branch feat/self-play): hot-seat self play at `/self-play` (link in the lobby). One user plays 2-6 seats (6-max slots; 2 players = SB vs BB, labelled APPROX HU; empty early slots fold implicitly). Seeded deal (`src/lib/self-play/deck.ts`, hand seed = session seed + hand number). Advice uses only the acting seat's cards: preflop = pack frequencies (graded by frequency, packs have no EV); heads-up postflop = DCFR per decision (native first, wasm fallback), per-size EVs via new `details` passthrough in `wasmResponseToSolverJson`, EV-loss grading matched to the nearest solved size (`src/lib/self-play/postflop-advice.ts`). Solves run one at a time from a queue (`src/app/self-play/use-solver-advice.ts`); a decision made before its solve finished is graded later. Settlement reuses `settleHand`; busted players (<2bb) rebuy the start stack. Engine fixes found on the way: preflop BB `check` overwrote the BB contribution with 0 (limped round never ended, also in the table helper); a short stack facing a bigger postflop bet could record a `raise` below the bet (now fold/call only; a new record with that shape is rejected on save, stored records are untouched). Multiway postflop (same branch, later commit): 3-way turn/river use the native 3-way CFR when advertised (grading is per action category, flagged "사이즈 미반영"), every other multiway spot (3-way flop, 4-6 players, no native) uses MODEL EV (one-street equity vs all live public ranges, per offered size, in a Web Worker `src/workers/self-play-model.worker.ts`); stand-in answers after a solver failure can be re-solved. Native failures back off 30 s only for 429/5xx/unavailable (`isTransientNativeFailure`). Not done then: per-street solve cache, true heads-up positions (both done 2026-12-07, see above).
- 2026-11-25: CRITICAL finding: dcfr-core `bet_config()` (`tools/dcfr-core/src/solve.rs`) only fills bet sizes for the solved street, so later streets are check-only (all-in at SPR<=1). Turn solves = river checked down; flop live and flop library = turn/river checked down. Verified with a scratch probe (river root actions `[Check]`). Native Rust builds need VS2022 BuildTools `vcvars64.bat` (VS 18 Community lacks msvcrt.lib). Roadmap and fix plan: `docs/SPEC_SOLVER_ROADMAP.md` (P0-1 later-street tree first).
- 2026-11-26 (branch feat/ante-blinds): antes (P2). `src/lib/antes.ts` postAntes: engine plays stacks minus posted ante, antes are dead money (`deriveBettingState(..., deadMoney)`), seat or BB ante, set in the table UI (locked during a hand). Hand records carry optional `ante` (omitted when none so stored hashes stay stable); replay/stats/settlement use playable stacks; settlement adds antes to the main pot. Flop library skipped with antes; preflop shows APPROX ANTE. Not modelled: all-in for less than ante+blind (refused), configurable SB size.
- 2026-11-26 (branch feat/library-independent): P1-4 hand settlement (`src/lib/profiling/settle.ts`: side pots, uncalled refund, odd cent left of button, rake no-flop-no-drop) carried into "다음 핸드" (seats < 0.5bb rebuy 100bb). dcfr-core request fields `allinPotRatio` (native river = 0, always all-in; turn keeps SPR<=1 since 6.4% otherwise) and `rake {percent, capChips}`; table rake inputs (`src/lib/table-config.ts`, localStorage) feed heads-up DCFR solves and settlement; flop library skipped when raked; 3-way/TexasSolver paths warn they ignore rake. Known approximation: dcfr-solver rakes the uncalled part of a bet at fold terminals (fix needs a submodule patch). ICM calculator (`src/lib/icm/icm.ts`) + table panel. Native adapter and wasm must be rebuilt together with this frontend (old adapters reject the new fields). Not done: ante/blind config (engine + hand record schema change), ICM push/fold charts (offline compute), TexasSolver cross-check (needs exe).
- 2026-11-26 (branch feat/p1-dynamic-stack, from feat/p0-solver-accuracy): P1-1 preflop lookups use `preflopEffectiveStack` (Hero stack capped by the deepest non-folded opponent; limitation: in multiway pots the aggressor's shorter stack may matter more). P1-2 pack answers from another stack bucket or a bet size >5% off carry `approximation` and show `APPROX STACK/SIZE`. P1-3 flop library answers effective stacks within 15% (closest scenario wins, exact only below SPR 4) and labels `APPROX STACK`.
- 2026-11-26 (branch feat/p0-solver-accuracy): P0-3 known-answer tests (river polarization closed form, exploitability falls) and P0-1/P0-2 partial: request field `betSizesByStreet`; native river 33/75/150 + raise 60 (<=0.006% in 2 s); native turn now includes river betting 50/60 (0.29-0.48% in 4.5 s). Wider turn trees stay >1.6% so are not live. Flop (live + library) and wasm keep the checked-down tree, labelled `이후 스트리트 체크다운 근사`. wasm rebuilt with toolchain 1.99.0 (wasm32 target added); adapter exe rebuilt. Next: TexasSolver cross-check (needs exe), always-all-in option, flop library re-measure with later streets, P1 dynamic stacks.

- 2026-11-13: flop library finished (17/17 scenarios, all flops <=0.5% after a 90 s redo of 919 3BP flops); adapter exe rebuilt.

- 2026-10-19: 3-way turn solved with the river checked down (approximation, labelled `리버 체크다운 근사`); heads-up bias check vs dcfr-core: best action 25/29 spots, EV off up to ~0.9bb (docs/SOLVER_INTEGRATION.md). Kernel parallelized over river cards (3-5x faster); 8 s turn budget gives <= 0.46% max BR gain; browser E2E 8.3 s. Security review HIGH (unbounded turn iteration) fixed with a 20M work-unit cap; code review: river-averaging reference test added. Default adapter exe still locked by the library build (rebuild after).
- 2026-10-17: browser E2E (scratch script, playwright from the global npm root, `next dev` on port 3902 with `DCFR_ADAPTER_PATH`): CO open, BTN call, BB call, checks to the river, Hero CO -> `네이티브 3-WAY SOLVER 실행`, result `SOLVER EV · 3-WAY CFR` with `MAX BR GAIN`. Found and fixed: (1) with the library build at normal priority the live solve got 5-8 iterations (max BR gain 8.6-18%); `build-flop-library.mjs` now lowers its own priority (children inherit), after which the same solve got 305-313 iterations at 0.01%; (2) the convergence pass was skipped under load; it may now run up to 1 s past the budget (`CONVERGENCE_SLACK`). The app's default adapter exe (`tools/dcfr-adapter/target/release`) is locked by the build and lacks fix (2); rebuild it after the build finishes.
- 2026-10-17: heads-up flop live accuracy measured (12 threads, BTN/CO vs BB SRP ranges, 4 boards): 4.5 s budget 3-6 iterations at 4.6-17.9% exploitability, 9 s 8-15 iterations at 0.8-4.6% (library: <=0.5%). So the library stays the accurate path for flops; native flop budget raised to 9 s (`NATIVE_FLOP_BUDGET_MS`, answer target 10 s), turn/river stay 4.5 s. Library scenarios 3 -> 17: SRP BB vs HJ/UTG, BTN vs CO/HJ/UTG, CO vs HJ/UTG, HJ vs UTG, and 3-bet pots (3-bet to 9bb, opener calls) CO vs BTN, BTN vs SB/BB, CO vs BB/SB, HJ vs BTN (`ScenarioDef.threeBetSize`; manifest regenerated, old 3 unchanged). Build of the 14 new scenarios running since 2026-10-17 (restarted with the 3-bet pots, node PID 23084, same command and logs as before, ~15 h per scenario, ~9 days total; SRP first, then 3-bet pots). While it runs, the default adapter exe is locked: build adapters with `--target-dir %TEMP%/claude/adapter-ci-target`.
- 2026-10-17: 3-way river robustness (commit 02ae6f5): players all-in from an earlier street are solved (zero stack, `potLayers` main/side pots built from per-seat contributions), and the NLHE no-reopen rule for incomplete all-in raises replaces the reopen simplification. Reviews fixed: layer merging for folded blinds (would have rejected ordinary pots), chip rounding of contributions, no multiway solve when only Hero can bet, sized raises always full. `npm test` 379 passed, cargo tests pass. Pushed 2026-10-17 with the later commits up to daeed92; CI run 38989122013 passed all four jobs.
- 2026-10-16: native 3-player river solver (former Next TODO 2, phase 1): new crate `tools/multiway-core` (N-player rules with side pots, O(52)-per-combo 3-way showdown kernels with exact card removal, vector DCFR, best-response gains), adapter `--json-multiway` and `--capabilities`, `POST /api/solver` `multiway-json`, panel uses it for 3 players on the river (`SOLVER EV · 3-WAY CFR`, `MAX BR GAIN`). 4.5 s budget: max BR gain <= 0.019% of the pot on SRP ranges (docs/SOLVER_INTEGRATION.md). Full `npm test` with the new adapter: 376 passed, 2 skipped; cargo tests pass; lint/tsc clean. Pushed 2026-10-16 (80510a0); CI run 38912665041 passed all four jobs, including `Multiway solver tests` and the adapter integration step on ubuntu and windows (step logs not checked for skips: no gh CLI/token).
- 2026-10-14 23:30 KST: flop library build finished: 3 scenarios x 1755 flops, 0 failed, 379 MB in `public/data/flop-library` (gitignored). Exploitability median/max: BTN 0.058/0.521%, CO 0.060/0.392%, SB 0.050/0.359%.
- 2026-10-14: live turn/river on the native adapter measured (12 threads, adapter wall time, current 4.5 s budget): SRP ranges turn 4.5 s at 0.004%, river 1.2 s at <=0.002%; 100% vs 100% ranges turn 4.5 s at <=0.016%, river 1.7 s. The 10 s turn/river requirement is met without a budget change; numbers recorded in `src/lib/solver-presets.ts`. Not measured: the full UI round trip and slower CPUs (the deadline still bounds time there, only accuracy drops).
- 2026-10-12: the legacy DCFR job API now handles IP roots and validated intermediate histories through the adapter's `--json` mode (former Next TODO 1; CHANGELOG). Full `npm test` with `DCFR_ADAPTER_PATH`: 353 passed, 2 skipped; lint and tsc clean.
- 2026-10-12: CI `adapter` matrix job (ubuntu-latest, windows-latest) builds the adapter on the pinned 1.99.0 toolchain (`tools/dcfr-adapter/rust-toolchain.toml`), runs its cargo tests and the `DCFR_ADAPTER_PATH` vitest integration tests; the adapter accepts the extension-less binary name off Windows. Pushed 2026-10-12; CI run 38202332894 passed all four jobs (web, solver-wasm, adapter ubuntu, adapter windows). The matchup-export TODO was dropped (the preflop packs cover those spots).
- Local MSVC env on 2026-10-12: only `C:\Program Files\Microsoft Visual Studio\2022\Community\Common7\Tools\VsDevCmd.bat` exists (no VS 18, no onecore append needed); the VS 18 command below is out of date.
- Roadmap phases 1-4 done (see "Real-time roadmap" below). Phase 5a (multiway model EV) done. Phase 5b (flop library) code done; build in progress (5/17 scenarios on 2026-10-19). Pushed through 4682871 (3-way turn) on 2026-10-19; CI run 39266777650 passed all jobs.
- Flop library (2026-10-11 pilot): 53 BTN vs BB flops generated locally (gitignored). The 10 s budget only reached 8-10 iterations at 1.6-3.1% exploitability on these wide ranges, so the build uses `--budget-ms 30000`: 28-29 iterations, median 0.23%, max 0.39%, ~30 s and ~72 KB per flop (90 s gives 0.018%). Full build: ~15 h and ~125 MB per scenario, heaviest flops first:
  `node scripts/build-flop-library.mjs --scenarios 6max-100bb-srp-btn-bb --budget-ms 30000` (resumable; then the CO and SB scenarios).
- Full build started 2026-10-11 18:41 KST as a detached process (node PID 24692 at start): `node scripts/build-flop-library.mjs --budget-ms 30000`, all three scenarios in manifest order, ~44 h. Progress: `artifacts/flop-library/logs/<scenario>.log` (one line per flop); runner output in `artifacts/flop-library/logs/run.out`/`run.err`. To stop: end the node process and its `rangelab-dcfr-adapter.exe`. To resume after a stop or reboot: run the same command; finished flops are skipped.
- Build status 2026-10-13 10:51 KST: BTN vs BB finished (1755/1755). The run stopped 2026-10-12 ~18:02 KST at CO vs BB 4/1755 and was resumed (node PID 1032, same command and logs); CO and SB remain (~29 h at ~29 s/flop).
- Build status 2026-10-13 end of session: node PID 1032 still running, BTN done, CO ~1458/1755, SB 0/1755 (est. CO done ~2026-10-14 01:00, SB ~2026-10-14 15:00-16:00 KST at ~29 s/flop). If the PC is shut down, resume with the command below.
- Resumed 2026-10-12 08:51 KST (node PID 12944, detached, same command and logs); it continued from BTN vs BB flop 625 at ~29 s/flop. Earlier pause: 2026-10-11 ~23:20 KST for a PC shutdown: BTN vs BB at 624/1755 flops (CO and SB not started). To resume, from the repo root: `node scripts/build-flop-library.mjs --budget-ms 30000` (foreground), or detached in PowerShell: `Start-Process node -ArgumentList 'scripts/build-flop-library.mjs','--budget-ms','30000' -WorkingDirectory (Get-Location) -RedirectStandardOutput artifacts/flop-library/logs/run.out -RedirectStandardError artifacts/flop-library/logs/run.err -WindowStyle Hidden`. The flop being solved at shutdown is simply re-solved (writes are atomic).
- Dev E2E passed (scratch script, playwright from the global npm root): BTN 2.5 open / BB call / 4c3d2h / BB check shows the FLOP LIBRARY card (0.19%); the suit-permuted board 4h3s2d with AdKc gives the same answer; an uncomputed flop shows the miss reason and keeps the live solver. `next start` (checked 2026-10-12): it serves the files in `public/` when the server starts, not the ones present at build time. Files written while the server is running return 404 until it is restarted (no rebuild needed). `next dev` was not checked for this.
- 8-max packs: all five committed 2026-10-11 (see docs/DCFR_PREFLOP.md). The preflop matrix is finished.
- Exploit follow-ups: on-demand exploit re-solve with locked ranges, 3-bet bluff/defense adjustments, recalibrating priors in `src/lib/exploit/*.ts` from recorded hands.

## Current state (2026-11-25, master f9b9e09 + chore/cleanup-docs)

- `fix/solver-quality` is fully merged into `master` and pushed; `fix/input-validation` is merged too. Both branches can be deleted.
- Preflop: action engine with side pots; solved packs 6-max/8-max x 20/40/60/100/150bb up to facing a 4-bet; bundled 100bb RFI dataset and `baseline-v1` as fallbacks.
- Postflop heads-up: wasm or native DCFR at any node with solver EV; flop library (17 scenarios, 6-max 100bb SRP and 3-bet pots, <=0.5%) is local only and not backed up (1.8 GB, gitignored).
- Multiway: native 3-way river CFR, 3-way turn with river check-down approximation, model EV otherwise.
- Opponent profiling (SQLite) and exploit advice for iso raises and flop c-bets.
- Removed on 2026-11-25: unused `poker-helper.tsx`, `table-helper.tsx`, `NextTemplate`, Next template SVGs, and the dead state/validation functions in `postflop-machine.ts` (only `postflopOrder` and types remain; the UI uses `postflop-hand-state.ts`).
- Superseded sections below (Bundled preflop solve, Local DCFR counterfactual EV, Last verification) describe the 2026-08 state; see CHANGELOG.md for history.

## Bundled preflop solve

- Generator: `exinori/DCFR-SOLVER`
- Submodule: `tools/dcfr-solver`
- Pinned revision: `4ade6a9e15a841c41867afde1258b9d110cd6fb1`
- License: MIT generator; self-generated strategy output
- Run: 100,000,000 iterations, seed 42, 100bb configuration
- Result: 2,266,541 information sets at 45,822 iterations/second
- Bundled file: `src/data/dcfr-6max-100bb-rfi-v1.json`
- Coverage: UTG, HJ, CO, BTN, and SB unopened RFI; 5 spots and 845 rows
- Intermediate blueprint, chart, and matchup files remain ignored under `artifacts/dcfr-preflop/`.

The bundled dataset is installed by default. A valid browser-imported dataset overrides it, and reset restores it. Non-RFI and non-100bb contexts still fall back to the explicitly labeled `baseline-v1` heuristic.

## Local DCFR counterfactual EV

`tools/dcfr-adapter` links to the pinned solver crate without modifying the submodule. It uses `compute_action_evs()` to obtain card-removal and opponent-reach-normalized per-action EV, then converts scaled chip units to BB.

Current supported scope:

- heads-up only;
- Hero OOP or IP;
- flop, turn, or river street root or a validated intermediate action history (see docs/SOLVER_INTEGRATION.md);
- 1 to 5,000 iterations through the shared job validator.

Configure it with:

```powershell
$env:DCFR_ADAPTER_PATH="$PWD\tools\dcfr-adapter\target\release\rangelab-dcfr-adapter.exe"
$env:ALLOW_LOCAL_SOLVER_API='1'
npm run dev
```

Backend precedence is remote HTTP counterfactual backend, local DCFR adapter, then local TexasSolver. Legacy jobs go through the adapter's `--json` mode, so IP roots and validated intermediate histories are solved (2026-10-12); multiway jobs are rejected rather than mislabeled as solver EV.

On the current Windows installation, release linking required preserving the Developer Prompt SDK paths and appending the installed OneCore CRT directory:

```powershell
cmd.exe /d /v:on /s /c 'call "C:\Program Files\Microsoft Visual Studio\18\Community\Common7\Tools\VsDevCmd.bat" -arch=x64 && set "LIB=!LIB!;C:\Program Files\Microsoft Visual Studio\18\Community\VC\Tools\MSVC\14.51.36231\lib\onecore\x64" && "%USERPROFILE%\.cargo\bin\cargo.exe" build --release --manifest-path tools\dcfr-adapter\Cargo.toml'
```

The adapter binary and Cargo `target` directory are intentionally not committed.

## Last verification

- `node scripts/preflop-data.mjs validate src/data/dcfr-6max-100bb-rfi-v1.json`: 5 spots, 845 rows
- `npm test` with `DCFR_ADAPTER_PATH`: 55 passed, 1 skipped
- `npm run lint`: passed with zero warnings
- `npm run build`: passed
- Browser E2E against local TexasSolver: passed
- Browser E2E against local DCFR adapter, including `SOLVER EV` labeling: passed
- DCFR upstream library tests from the prior integration: 107 passed, 2 ignored

## Input validation fixes (2026-11-25, branch fix/input-validation, merged into master)

- Changing the Hero seat mid-hand resets the whole action history (and clears that seat's assigned player) instead of dropping only that seat's actions.
- Starting stack input commits on blur/Enter, must exceed the seat's committed amount, and is locked once the seat has acted or preflop is complete.
- `validateTexasSolverJob` additionally checks job structure, card codes (ASCII `^[2-9TJQKA][cdhs]$`), duplicates, candidate actions, numeric caps (1,000,000), range length (65,536), and array/object types for `actionHistory`/`players`.
- TexasSolver runner builds commands before creating the temp dir, so failed validation no longer leaks it.
- The DCFR CLI-args card normalization from that branch was dropped in the merge: master replaced the CLI path with the `--json` request (`dcfr-job-request.ts`), which still runs `validateTexasSolverJob`.
- Still open: the production guard in `/api/solver` is skipped when `COUNTERFACTUAL_EV_BACKEND_URL` is set.

## Real-time roadmap (agreed 2026-10-11)

Goal: on the user's PC, answer each decision in 6-max/8-max within 5 s from board, hero cards, and opponent actions; record opponent tendencies and adjust (including isolation raises). For study use.
1. 5 s answers: done (native deadline solve, wasm cost model). See docs/SOLVER_INTEGRATION.md "Time budget".
2. Preflop packs: solver, exporter, runner, and app loading done and pushed (commits 2288350, 8d0ba21; docs/DCFR_PREFLOP.md). 6-max packs committed and validated (docs/DCFR_PREFLOP.md table). Remaining: 8-max packs (matrix still running, `artifacts/preflop/logs/8max-*.log`); when done, run `npx vitest run src/lib/preflop-packs.data.test.ts`, check sizes against `MAX_PACK_CHARS` (4M), commit. Generation runs detached via `node scripts/run-preflop-matrix.mjs ...`; logs in `artifacts/preflop/logs`. Re-running the same command resumes. After it finishes, re-export all packs with the current binary if the running matrix started before the latest export fixes (the matrix was restarted 2026-10-11 ~04:20 UTC with the all-in position-tax fix, so its own exports are current).
3. Opponent profiling: done (commits 4045bb7, 3f61203, 43e5f4c; README "상대 성향 기록"). Records, stats, tendencies, SQLite store, `/api/profile/*`, seat assignment and hand recorder UI. Phase 4 should read `getPlayerStats` totals ({n,x} pairs) and shrink toward the solved strategy with `posteriorMean`.
4. Tendency-based exploits: done for iso raises (preflop) and flop c-bets with range lock (commits f93c25f, 03a889e; README "상대 성향 기반 조언"). Not built: on-demand exploit re-solve with locked ranges, 3-bet bluff / 3-bet defense adjustments, turn/river advice (no stats recorded for them), blind fold-to-steal stat. Priors in src/lib/exploit/*.ts are heuristics to recalibrate from recorded hands.
5. Multiway approximation [5a model EV done: `src/lib/multiway-ev.ts`]; flop library for instant flops [5b code done: `src/lib/flop-library`, data not generated].

## In-browser solver (2026-10-11, branch fix/solver-quality)

- Heads-up spots solve in the browser via `public/solver/rangelab_dcfr_wasm.wasm` (built by `npm run solver:wasm` from `tools/dcfr-wasm`). See docs/SOLVER_INTEGRATION.md.
- Local Rust setup on this machine: rustup default host x86_64-pc-windows-msvc (the GNU host fails to link under the non-ASCII user path), VS 2022 Community C++ tools present.
- With `DCFR_ADAPTER_PATH` set, heads-up spots solve natively and multi-threaded through the same request (`rangelab-dcfr-adapter --json`); the browser is the fallback.
- Known limits: browser flop takes one to two minutes single-threaded with wide ranges; re-raises smaller than the bet faced are not in the dcfr-solver tree. Tree memory is now capped before allocation (dcfr-core estimate).
- Done since: solve progress and cancel; reproducible wasm (path remap, strip, tools/ workspace) and CI (`.github/workflows/ci.yml`); run 38104538365 on 2026-10-11 passed both jobs, and the GitHub Windows rebuild matched the committed module byte for byte.
- Next: wasm threads (COOP/COEP) for browser flop speed; auth/rate limiting before exposing the native API beyond local use.

## Known issues (2026-10-11 solver quality review, branch fix/solver-quality)

Plan (reordered): 2a range weights (done) -> 1 presets/budget (done) -> 4 model EV (done) -> 5 equity perf (done) -> 3 observed bet sizes (done). All planned steps are committed and pushed on `fix/solver-quality`. See CHANGELOG.md.

- Native DCFR turn/river budgets were measured 2026-10-14 (see Resume here); TexasSolver/legacy DCFR budgets in `src/lib/solver-presets.ts` remain uncalibrated.
- Manual checks needing a solver binary: isomorphism=1 keeps the exact Hero combo in the dump; an observed-size tree resolves a bet -> raise -> call history end to end; solve times per street fit `SOLVER_TIMEOUT_MS`.
- Histories with more than 4 raises exceed TexasSolver's default `raise_limit=4` and will be reported as a missing size.
- Model EV is a one-street heuristic (no future betting); equity itself is not invalidated when cards change.
- Multiway solver limits (2026-10-16): 3-player CFR has no Nash guarantee (EV depends on the profile reached); a huge tree's first iteration is not interruptible (memory capped at 1 GB, the route kills the adapter at budget + 10 s); the same-origin guard is not authentication, keep `ALLOW_LOCAL_SOLVER_API` to loopback.
- Multiway model EV limits: opponents fold/call independently (real callers tighten behind a caller), no raises after the bet, no overcall/squeeze on a hero call (labeled), side pots not separated, unlikely caller subsets share one all-callers equity, the alpha^(1/k) default fold split is uncalibrated. Local solvers stay heads-up only; 3+ players show the model EV with a notice.
- Equity still runs synchronously on the main thread; ranges whose heavy combos all collide with dealt cards fall back to a full scan per sample and can freeze the UI for seconds.
- Deferred security items: no Host allowlist against DNS rebinding (would block LAN access), 512MB solver output read into memory, no request body size limit, solver error text returned to the client; the legacy DCFR job path has no `timeBudgetMs` (only `SOLVER_TIMEOUT_MS`).

## Next TODO

1. Flop library: DONE 2026-11-13. 17 scenarios x 1755 = 29835 flops, 1.8 GB in `public/data/flop-library` (gitignored, local only); after the 90 s `--redo-above 0.5` pass every flop is <=0.5% (mean 0.097%). Logon task removed; default release adapter rebuilt 2026-11-13 (capabilities report 3-way river+turn). Left: back up `public/data/flop-library` off this disk (location not chosen yet), restart the app (no `next start` was running). Next library candidates: limp pots (SB limp vs BB, iso pots), 4-bet pots, other stack depths, 8-max.
2. Multiway follow-ups: 3-way turn is done with the river checked down (4682871). Still open: flop 3-way (not feasible in 10 s; keeps MODEL EV), 4+ players (MODEL EV), turn with a played river (~3.8 s per iteration estimated; would need kernel/isomorphism optimization).

## Session startup

Start by reading `README.md`, this file, `docs/DCFR_PREFLOP.md`, and `docs/SOLVER_INTEGRATION.md`. Then inspect `git status`, initialize submodules if necessary, and run the relevant validation before changing files. Preserve any existing worktree changes.
