## 2026-12-08: first model of the sync protocol (Task 3)

- **Tool and Model:** Claude Code (desktop app), Claude Opus 5.5 (`claude-opus-5-5`)
- **Prompt (Summary):** Construct a minimal TLA+ model for MarkSync's Yjs syncing protocol that is
  tested using TLC: abstract ops `<<client, clock>>`; clients together with one server; integrated
  and pending sets for each node; one FIFO channel per direction for each client containing messages:
  Step1, Step2 and Update; operations: Edit, Disconnect, Reconnect, ServerReceive and ClientReceive;
  properties: TypeOK, ClockMonotonic, KnowledgeMonotonic, SameOpsSameState, QuiescentConvergence and
  an expected-to-fail Witness; one seeded bug: `noServerStep1`. Start by reading the actual code but
  do not modify anything outside the `formal/` directory and do not commit anything.
- **Generated files:** `MarkSyncProtocol.tla`, `MC.cfg`, `MC_SeededBug.cfg`, `MC_Witness.cfg`,
  `MC_Large.cfg`, `README.md`, this log file and its `logs/`.
- **Issues discovered and how:**
  - Read through the code revealed 4 details the model had to follow: the browser sends Step1 upon
    `document-access` rather than when the socket connects; live Updates requires `canEdit === true`;
    the Yjs 13.6.33 diff sends out pending structures as well; and the relay skips only the origin
    connection of a change, not every member. All of the above holds in the specification.
  - SANY: Import of `FiniteSets` but lack of usage led to its removal. The seeded bug and the witness
    behaved as expected during the first test.
  - Vacuity checks (scratch folder): "nothing is ever pending" failed after 7 states, while "never
    quiet after the disconnect with every edit made" failed after 14 – that means the pending buffer
    and full recovery of offline edits are reachable.
  - Bigger bounds (scratch folder), none with violation: 2 clients/MaxClock 3 (44,722 states);
    3 clients/MaxClock 1 (18,156); 2 clients/2 disconnects (83,210); 2 clients/MaxClock 3/2
    disconnects (963,975). The largest of those with 3 clients became `MC_Large.cfg`.
  - Shell loop produced no output (zsh did not separate the words properly; there is no `timeout` on
    macOS). Rerun using bash. TLC's `states/` and `*_TTrace_*` files have been cleaned up after the
    runs.
- **Fixes:** No changes in the spec were necessary. Nothing from outside of the `formal/` folder was
  changed.

## 2026-12-08: crash, larger bounds, proposed fix and report (Task 3, second session)

- **Tool & model:** Claude Code (desktop app), Claude Opus 5.5 (`claude-opus-5-5`).
- **Prompt (description):** Analyse and run the spec. Add a bounded crash in the server, persistence
  included (`MaxCrashes`, a persisted set, `Persist`, `Crash`) as `MC_Crash.cfg`. In case the issue
  occurs as expected (another member misses an edit because Yjs holds it back and `onUpdate` does
  not relay to the origin connection), explain the reason, check if it does, demonstrate that
  relaying back to the origin works and suggest a fix without implementing it. MaxClock 5 must be run
  with 2 clients. Update the README and this log, add 2 lines to `.gitignore` and write the report.
- **Produced:** constants `MaxCrashes` and `RelayToSender`, variables `persisted` and `crashes`,
  actions `Persist` and `Crash`; configs `MC_Crash.cfg`, `MC_CrashFixed.cfg`, `MC_Clock5.cfg`; logs
  for each of them and fresh ones of the previous configurations; `proposed-fix.md`; `report/`;
  README; 2 lines in `.gitignore`.
- **Problems found and how:**
  - Review: SANY and `MC.cfg` got the logged result (6,044 states). The `Prefix` (`CHOOSE`) and the
    redundant `online[c]` guards were retained, along with their comments.
  - TLC (`MC_Crash.cfg`): `QuiescentConvergence` violated after 18 states, which is the bug under
    suspicion. Validated in the real case by reading `yjs` 13.6.33 `readUpdateV2` and
    `document-session.ts:171-172`, by a scratch script driving the real `DocumentSession` (the server
    got to "AB", but the other member remained at "A") and also by a regression test on a scratch
    copy that fails without and succeeds with the fix (the existing suite has 149 passing tests).
    Another test confirmed that the member misses the subsequent operations by the author. No change
    was done in `backend/`.
  - Re-runs produced a mirror trace and different partial numbers, since TLC with 8 workers returns
    whatever violation it finds first; see README for details.
  - Editing mistakes: the `sed` invocation duplicated the newly declared constants in each config
    file (detected with `grep -c`); an additional empty line in `.gitignore` (detected with
    `git diff --stat`). Corrected.
  - A PDF of the report was first built with python-markdown and headless Chrome, since pandoc is
    missing. The team later dropped it and kept only `report/report.md`.
- **Fixes:** No modelling mistake was found. The model `RelayToSender` implements the
  proposed fix and `MC_CrashFixed.cfg` passes. `Persist` and `Crash` operate only when there is a
  possibility of crashes, so the count of crash free states remains unaffected. The exhaustive test of
  MaxClock 5 took 50 seconds.
