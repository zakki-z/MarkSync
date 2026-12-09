# Formal model of the MarkSync sync protocol

`MarkSyncProtocol.tla` is a small TLA+ model of how browsers and the collaboration service keep one
document's Yjs state in sync. TLC, the TLA+ model checker, explores every reachable state within
small bounds. A clean run means **no violation within these bounds**, not a proof that the protocol
is correct.

The crash runs found a real flaw in the relay. It is explained and a fix is proposed in
[`proposed-fix.md`](proposed-fix.md); the code is not changed. The report is in
[`report/report.md`](report/report.md).

## Scope

An edit is an abstract token `<<client, clock>>`; there is no text. Each node (every client plus the
server) has a set of integrated ops and a set of pending ops, which Yjs holds back until their
predecessor arrives. Each client has one FIFO channel in each direction, carrying the three
y-protocols messages `Step1(state vector)`, `Step2(ops)` and `Update(ops)`. The server can also
store its ops and crash.

| Real behaviour | Model | Code |
| --- | --- | --- |
| A user edits; the change is sent as an Update only while joined | `Edit` | `frontend/src/collab/DocumentCollaboration.ts` (`onDocumentUpdate`) |
| The socket drops; in-flight messages are lost, the browser keeps its Y.Doc, the server drops the member | `Disconnect` | `DocumentCollaboration.ts` (`abandon`, `detach`), `backend/collaboration-service/src/documents/document-session.ts` (`removeMember`) |
| A new socket joins; the server sends Step1, the browser sends Step1 when `document-access` arrives | `Reconnect` | `backend/collaboration-service/src/handlers/document-join-handler.ts` (`handle`), `document-session.ts` (`greet`), `DocumentCollaboration.ts` (`accessGranted`) |
| The server answers Step1 with Step2, applies Step2 and Update, relays new changes to the members except the origin connection | `ServerReceive` | `document-session.ts` (`receiveSync`, `replyToStateRequest`, `onUpdate`) |
| The browser answers Step1 with Step2 and applies Step2 and Update without echoing them | `ClientReceive` | `DocumentCollaboration.ts` (`receiveFrame`, `onDocumentUpdate` skips origin `this`) |
| Buffered updates are written 1 s after the last edit, at most 5 s after the first | `Persist` | `document-session.ts` (`buffer`, `write`), `backend/collaboration-service/src/app.ts` (`DEFAULT_PERSISTENCE`) |
| The process dies without its graceful flush; on restart only stored updates are loaded | `Crash` | `app.ts` (`stop` is skipped), `src/documents/document-session-manager.ts` (`load`) |
| State vector, diff, buffering of ops that arrive early | `StateVector`, `Diff`, `Integrate` | `yjs` 13.6.33 (`encodeStateVector`, `encodeStateAsUpdate`, pending structs) |

Constants: `Clients`, `MaxClock` (edits per client), `MaxDisconnects` (total), `MaxCrashes`
(0 turns crashes off), `RelayToSender` (`FALSE` is the code today, `TRUE` is the proposed fix) and
`SeededBug` (`"none"` or `"noServerStep1"`).

## Properties

| Property | Kind | Meaning |
| --- | --- | --- |
| `TypeOK` | invariant | Every variable holds a value of the expected kind. |
| `ClockMonotonic` | action property | No client's clock goes back. |
| `KnowledgeMonotonic` | action property | Clients and storage never forget an op; the server never does either, except in a crash step. |
| `SameOpsSameState` | invariant | Two nodes with the same ops have the same state. |
| `QuiescentConvergence` | invariant | Once everyone is online, no message is in flight and nothing is pending, every node has the server's ops. |
| `Witness` | invariant, expected to fail | Shows that a quiet state after at least one edit is reachable, so `QuiescentConvergence` is not vacuous. |

`SameOpsSameState` is true by construction here: a node's state is defined from its ops, because the
Yjs CRDT merge is trusted, not modelled. The real content is in `QuiescentConvergence`. A crash really
does wipe the server's memory back to storage, so `KnowledgeMonotonic` checks the server only in steps
that are not crashes.

The seeded bug `noServerStep1` removes the server's Step1 on join, so nobody asks a returning client
for its edits. TLC must report a `QuiescentConvergence` violation, which shows the property can catch
a real mistake.

## Limitations

- The join is one atomic step: the window between the socket opening and `document-access`, and a
  server still holding a dead connection, are not modelled separately.
- Every client is an editor; read-only members and permission changes are left out.
- One server and one document; no eviction, compaction or multiple instances.
- No text. The Yjs merge (the same ops give the same text) is trusted.
- An op waits only for its own client's previous op. Yjs can also make it wait for another client's op.
- Storage is a snapshot of the server's ops at some moment; write failures and retries are folded
  into "not yet persisted".
- Awareness, heartbeats, backoff delays and JSON control messages are left out.
- All bounds are small (see the table). Bounded checking is not a proof for larger sizes.

## How to run

Java 21 and `tla2tools.jar` are needed. The jar is kept outside the repository:

```bash
mkdir -p ~/tla-tools && curl -fsSL -o ~/tla-tools/tla2tools.jar https://github.com/tlaplus/tlaplus/releases/latest/download/tla2tools.jar
```

Parse the spec from the repository root:

```bash
java -cp ~/tla-tools/tla2tools.jar tla2sany.SANY formal/MarkSyncProtocol.tla
```

Run each configuration from inside `formal/`. Replace the config and log names for the other runs
in the table: `MC_SeededBug.cfg` → `tlc-seeded-bug.log`, `MC_Witness.cfg` → `tlc-witness.log`,
`MC_Crash.cfg` → `tlc-crash.log`, `MC_CrashFixed.cfg` → `tlc-crash-after-fix.log`,
`MC_Large.cfg` → `tlc-large.log`, `MC_Clock5.cfg` → `tlc-clock5.log`.

```bash
java -XX:+UseParallelGC -cp ~/tla-tools/tla2tools.jar tlc2.TLC -workers auto -config MC.cfg MarkSyncProtocol.tla 2>&1 | tee logs/tlc-main.log
```

`logs/tlc-crash-counterexample.log` is the trace part of `logs/tlc-crash.log`, from the first
`Error:` line to the end.

TLC writes a `states/` folder and, after a violation, `MarkSyncProtocol_TTrace_*` files into
`formal/`. Both are ignored by git and can be deleted.

## Results

Versions: Java 21.0.10 (Oracle), TLC `2026.12.06.053005` (rev `ee917f6`), 8 workers on an 8-core
Apple Silicon Mac (macOS 15.7.4). Every number below comes from the log named in the last column.
All runs use `MaxDisconnects = 1`.

| Config | Bounds | Distinct states | Time | Result | Log |
| --- | --- | --- | --- | --- | --- |
| `MC.cfg` | 2 clients, MaxClock 2, no crash | 6,044 | 00s | No violation within these bounds | `logs/tlc-main.log` |
| `MC_SeededBug.cfg` | as `MC.cfg`, `noServerStep1` | 214 (stopped early) | 00s | `QuiescentConvergence` violated, as expected | `logs/tlc-seeded-bug.log` |
| `MC_Witness.cfg` | as `MC.cfg` | 226 (stopped early) | 00s | `Witness` violated, as expected | `logs/tlc-witness.log` |
| `MC_Crash.cfg` | 2 clients, MaxClock 2, 1 crash | 237,230 (stopped early) | 03s | `QuiescentConvergence` violated: **real flaw**, see `proposed-fix.md` | `logs/tlc-crash.log` |
| `MC_CrashFixed.cfg` | as `MC_Crash.cfg`, `RelayToSender = TRUE` | 722,604 | 11s | No violation within these bounds | `logs/tlc-crash-after-fix.log` |
| `MC_Large.cfg` | 3 clients, MaxClock 2, no crash | 2,690,703 | 01min 13s | No violation within these bounds | `logs/tlc-large.log` |
| `MC_Clock5.cfg` | 2 clients (3 nodes), MaxClock 5, no crash | 1,052,520 | 50s | No violation within these bounds | `logs/tlc-clock5.log` |

Every run is an exhaustive breadth-first search; simulation mode was not needed. A run that finds a
violation stops at once. With 8 workers its state count depends on timing, and the trace can be a
mirror image (c1 and c2 swapped) from one run to the next. The violation itself does not change.

- **Seeded-bug trace (6 states).** `c1` edits while online, so its Update is in flight. The socket
  drops and the Update is lost. `c1` reconnects; the server never sends its Step1, so nobody asks for
  the edit.
- **Witness trace (4 states).** One client edits, the server applies and relays the edit, and the other
  client applies it. Everyone is online, nothing is in flight, and all nodes hold the op.
- **Crash trace (18 states).** After a crash loses an edit that both browsers hold, the author's next
  live edit reaches the server before its predecessor and is held back. The other browser's handshake
  supplies the predecessor, which releases the held-back edit under that browser's origin. The relay
  skips the origin, so that browser never receives the edit. `proposed-fix.md` explains it step by
  step and gives the patch.
