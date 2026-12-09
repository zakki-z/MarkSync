# Proposed fix: a collaborator can permanently miss an edit after a server crash

**Status:** proposed, not applied. No file in `backend/` or `frontend/` was changed.

## The flaw in one paragraph

When the server applies a sync message, Yjs may also release an update it had held back because
that update's predecessor was missing. Both happen in one transaction whose origin is the
connection that sent the message. `DocumentSession.onUpdate` relays the change to every member
**except that origin connection**
(`backend/collaboration-service/src/documents/document-session.ts`, lines 166 to 173). So the
member whose message released the held-back update never receives it. Nothing sends it later
either: that member's handshake is already over. The member stays behind until its next reconnect.
Yjs applies one client's ops in clock order, so every later edit by the same author is also held
back on that member. Until it reconnects, the member sees none of that author's edits.

## When it happens

All of these are needed, and the model found the shortest such run:

1. The server loses edits that a browser still holds. This happens after a crash inside the
   1 s / 5 s write delay (`DEFAULT_PERSISTENCE` in `src/app.ts`, `DocumentSession.buffer` and
   `write`), or after a failed write followed by a stop. ADR-006 accepts this loss because the
   handshake restores those edits, and for the author it does.
2. After the restart, the author types in the short window between sending its Step1 (on
   `document-access`) and handling the server's Step1. That edit goes out as a live Update and
   reaches the server before its predecessor. Yjs holds it back.
3. Another member, which got the predecessor through the relay before the crash, sends it in its
   Step2 first. That releases the held-back edit under the other member's origin.

Without a crash (or lost writes) the model finds no violation: the server never lacks an op that a
browser got from it.

## The counterexample, step by step

Full trace: [`logs/tlc-crash-counterexample.log`](logs/tlc-crash-counterexample.log), produced by
`MC_Crash.cfg`. Here c2 is the author and c1 is the member who ends up behind.

| States | What happens | Real code |
| --- | --- | --- |
| 2 | c2 types op `<<c2,1>>`; it is sent as a live Update. | `DocumentCollaboration.onDocumentUpdate` |
| 3 to 4 | The server applies it, buffers it for storage and relays it to c1, which applies it. | `DocumentSession.receiveSync`, `onUpdate`; `DocumentCollaboration.receiveFrame` |
| 5 | The server crashes before the buffered write. Nothing was stored. Both sockets close; both browsers keep their Y.Doc. | `DocumentSession.buffer`/`write` never ran; `DocumentCollaboration.abandon` |
| 6 to 7 | Both rejoin. The server greets each with Step1 (empty state vector); each browser sends its Step1. | `DocumentJoinHandler.handle`, `DocumentSession.greet`; `DocumentCollaboration.accessGranted` |
| 8 | The server answers c1's Step1 with an empty Step2: it has nothing. | `DocumentSession.replyToStateRequest` |
| 9 | c2 types `<<c2,2>>` before handling the server's Step1. It is joined, so the edit is queued as a live Update behind its Step1. | `DocumentCollaboration.onDocumentUpdate` |
| 10 to 11 | c1 answers the server's Step1 with Step2 = `{<<c2,1>>}` (which it holds from the relay), then applies the empty Step2. | `y-protocols` `readSyncMessage` |
| 12 | The server answers c2's Step1 with an empty Step2. | `replyToStateRequest` |
| 13 | The server receives `<<c2,2>>` from c2. Its predecessor is missing, so Yjs holds it back. No `update` event fires, so nothing is relayed. | `Y.applyUpdate` (Yjs pending structs) |
| 14 | The server receives c1's Step2 with `<<c2,1>>`. Yjs integrates it **and** releases `<<c2,2>>` in the same transaction, with origin c1. `onUpdate` relays both ops to every member except c1, so only c2 gets them, and c2 already has them. | `readUpdateV2` retry inside the transaction; `onUpdate` skips `origin` |
| 15 to 18 | c2's Step2 brings nothing new, so nothing is relayed. The remaining messages are delivered. | |
| end | Everyone is online, nothing is in flight, nothing is pending, and c1 still lacks `<<c2,2>>`. `QuiescentConvergence` is violated. | |

## Why this is a real flaw, not a modelling mistake

- **Yjs behaviour (read, not assumed).** In `yjs` 13.6.33, `readUpdateV2` calls `applyUpdateV2`
  on the held-back structs from inside the outer `transact` callback. The nested call joins the
  outer transaction, so one `update` event carries the released ops, with the outer origin. The same
  version is installed in `frontend/` and `backend/collaboration-service/`.
- **Relay rule.** `document-session.ts:171-172` sends to every member `if (connection !== origin)`.
- **No other path.** A browser sends Step1 once per connection (`DocumentCollaboration.ts:205-207`).
  The server sends it only relays and Step2 answers. Nothing re-syncs a joined member.
- **Reproduced with the real class.** A scratch script (kept outside the repo, so it is reproduced as
  the regression test below) drove the real `DocumentSession` with fake connections and the repo's
  own `yjs`. In this script c1 is the author and c2 the member left behind:

  ```text
  after <<c1,2>> from c1: server text = "" | pending held back = true | frames to c1/c2 = 0 0
  after <<c1,1>> from c2: server text = "AB" | frames to c1/c2 = 1 0
  c2 text = "A" | server text = "AB" | c2 misses <<c1,2>> = true
  with the frame also sent to c2: c2 text = "AB" | echo to c1 changed nothing = true
  ```

  A second scratch check confirmed the follow-on effect. A member that missed op 2 of an author holds
  that author's op 3 back too (its text stayed `"A"`).
- **Not covered by the tests.** `tests/convergence.test.ts` checks that a single client restores its
  own unsaved edit after a restart. No test has a second member that held a relayed edit.

## The fix

Relay every change to every member, including the connection whose message caused it. Yjs ignores
ops a client already has: applying the echo changes nothing and fires no `update` event in the
browser, so nothing is sent back.

```diff
--- a/backend/collaboration-service/src/documents/document-session.ts
+++ b/backend/collaboration-service/src/documents/document-session.ts
@@ -162,14 +162,17 @@
     this.members.clear();
   }
 
-  /** Every change is stored and sent to the other members, whoever made it. */
-  private readonly onUpdate = (update: Uint8Array, origin: unknown) => {
+  /**
+   * Every change is stored and sent to every member, including the connection whose message caused
+   * it: that message may have released an update Yjs held back, which this connection never had.
+   * Yjs ignores what a client already has, so the echo is harmless.
+   */
+  private readonly onUpdate = (update: Uint8Array) => {
     this.buffer(update);
     const frame = encodeFrame(this.documentId, FrameKind.Sync, (encoder) =>
       syncProtocol.writeUpdate(encoder, update),
     );
-    for (const connection of this.members.keys())
-      if (connection !== origin) connection.sendBinary(frame);
+    for (const connection of this.members.keys()) connection.sendBinary(frame);
   };
```

**Cost.** Each editor receives its own updates back, which roughly doubles the downstream sync
traffic of whoever is typing. A cheaper variant echoes to the origin only when the transaction
released held-back structs (for example, when `doc.store.pendingStructs` was non-null before
`applyUpdate`). It is more code and easier to get wrong, so the simple version is proposed first.

**Model check of the fix.** In the model, `RelayToSender = TRUE` is this change. `MC_CrashFixed.cfg`
uses the same bounds as `MC_Crash.cfg` and finds no violation within those bounds
(`logs/tlc-crash-after-fix.log`).

## Proposed regression test

Suggested file: `backend/collaboration-service/tests/relay-held-back.test.ts`. In a scratch copy of
the service it **fails on today's code** (`Expected: "AB"`, `Received: "A"`) and **passes with the
patch**. With the patch applied in that copy, the existing suite also passed (149 pass). The one
failure was `frontend-protocol.test.ts`, which could not load because it imports the frontend by a
relative path outside the copied folder. It fails the same way without the patch. Run the whole
suite in the real tree after applying the patch.

```ts
import { describe, expect, test } from 'bun:test';
import * as encoding from 'lib0/encoding';
import * as decoding from 'lib0/decoding';
import * as syncProtocol from 'y-protocols/sync';
import * as Y from 'yjs';
import type { Connection } from '../src/connection';
import { decodeFrame } from '../src/document-frames';
import { DocumentSession } from '../src/documents/document-session';

/** A connection that only records the binary frames it is sent. */
function recorder() {
  const frames: Uint8Array[] = [];
  const connection = { sendBinary: (f: Uint8Array) => frames.push(f), send: () => {} };
  return { connection: connection as unknown as Connection, frames };
}

function updateMessage(update: Uint8Array) {
  const encoder = encoding.createEncoder();
  syncProtocol.writeUpdate(encoder, update);
  return encoding.toUint8Array(encoder);
}

function applyFrames(doc: Y.Doc, frames: Uint8Array[]) {
  for (const frame of frames) {
    const decoder = decoding.createDecoder(decodeFrame(frame)!.payload);
    syncProtocol.readSyncMessage(decoder, encoding.createEncoder(), doc, 'server');
  }
}

describe('relaying an update that Yjs held back', () => {
  test('the member whose message releases it still receives it', () => {
    // Ada makes two edits. Bob holds the first one only, as after a server restart that lost both.
    const ada = new Y.Doc();
    const edits: Uint8Array[] = [];
    ada.on('update', (update: Uint8Array) => edits.push(update));
    ada.getText('content').insert(0, 'A');
    ada.getText('content').insert(1, 'B');
    const bob = new Y.Doc();
    Y.applyUpdate(bob, edits[0]!);

    const session = new DocumentSession(1, new Y.Doc(), 0, {
      persistence: { append: async () => {}, compact: async () => {}, load: async () => null },
      options: { debounceMs: 1e9, maxWaitMs: 1e9, retryMs: 1e9, compactAfter: 1e9 },
      report: () => {},
      onFlushed: () => {},
    } as never);
    const [adaLink, bobLink] = [recorder(), recorder()];
    session.addMember(adaLink.connection, true);
    session.addMember(bobLink.connection, true);

    session.receiveSync(adaLink.connection, updateMessage(edits[1]!)); // held back: 'A' is missing
    session.receiveSync(bobLink.connection, updateMessage(edits[0]!)); // releases 'B'

    applyFrames(bob, bobLink.frames);
    expect(session.doc.getText('content').toString()).toBe('AB');
    expect(bob.getText('content').toString()).toBe('AB');
    session.destroy();
  });
});
```

## What the fix does not cover

- It was checked only within the model's bounds (2 clients, 2 edits each, 1 disconnect, 1 crash).
- The model gives each op one dependency: its own client's previous op. In real Yjs an op can also
  wait for another client's op. The fix relays everything released, whatever it waited for, so it
  should cover that case too, but the model does not check it.
- Edits that every browser lost (a tab closed inside the write window) stay lost, as ADR-006 says.
