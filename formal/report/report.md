# MarkSync — Task 3: Formal Specification and Verification of the Sync Protocol

**Date:** 8 December 2026 · **Files:** `formal/` in the repository

The report presents our TLA+ specification of the document synchronisation by MarkSync and TLC
evaluations, a flaw in our server code that the model revealed, and our analysis of using the LLM to generate
it. All findings are limited to the specified scope: the model checking evaluates all states of a
particular size.

## 1. Formal abstractions

MarkSync relies on Yjs, a CRDT library and we believe that Yjs merges any collection of operations
into the exact same text no matter what. The code which we have written and that which could break,
is the messaging protocol around that: how the browsers and the server communicate the state of the
document via sockets, how the live editing works, how the offline edits are handled and what gets lost
when there is disconnection of sockets and the crash of the server. Thus, the model takes out text
altogether and retains only causal tokens, clocks, state vectors and message queues.

Every browser and the server is a node. An operation is an abstract token `<<client, clock>>`, just as
the id of an item in Yjs. Every node stores the operations which it has merged (`ops[n]` and its
`Y.Doc`) and the operations which it has received but not their predecessors yet (`pending[n]`, Yjs
pending structures). Every browser has one FIFO channel in each direction, carrying the
messages of y-protocols: `Step1(state vector)`, `Step2(ops)`, `Update(ops)` and the server may persist
its own ops to the storage (`persisted`, MongoDB updates).

If `Edit` generates an op, it sends it as an update to the server if the browser is online. The
`Disconnect` operation clears both channels, so messages in flight are lost, but the browser keeps
its document and its pending ops. When reconnecting, the browser and server each send a `Step1`. The
`ServerReceive` function responds to the `Step1` by sending the ops the client is missing, combines
`Step2` and the `Update`, then forwards the integrated operations to other active participants.
Similarly, `ClientReceive` answers a `Step1` with a `Step2` and integrates `Step2` and `Update`
without sending them back. `Persist` stores
the ops in the server and `Crash` restores the server to its persisted state and all clients go
offline.

The integration of an op depends on the prior op's integration and this explains how Yjs buffers
out-of-order updates. We omitted the text, merge, joining, read-only clients, multiple
servers/documents and awareness/heartbeats since they do not affect the set of ops at a node.

## 2. Invariants and model-checker results

`TypeOK` asserts that every variable is assigned with the appropriate type. `ClockMonotonic` implies
that the clock on any client does not revert, while `KnowledgeMonotonic` specifies that no node ever
loses an op it already has, except the server in a crash step. `SameOpsSameState`
asserts that two nodes which are known to have identical ops will have identical states; because state
is defined in terms of ops in this abstraction, this is obviously true. The meaningful property is
`QuiescentConvergence`, which states that once all the clients are up, with nothing in flight or
pending, each node knows of the exact same ops as the server.

| Config | Bounds | Distinct states | Result |
| --- | --- | --- | --- |
| `MC` | 2 clients, MaxClock 2 | 6,044 | No violation |
| `MC_Clock5` | 2 clients + server, MaxClock 5 | 1,052,520 | No violation |
| `MC_Large` | 3 clients, MaxClock 2 | 2,690,703 | No violation |
| `MC_SeededBug` | server skips its `Step1` | stopped early | Violated, as expected |
| `MC_Witness` | as `MC` | stopped early | Violated, as expected |
| `MC_Crash` | 2 clients, MaxClock 2, 1 crash | stopped early | **Violated: real flaw** |
| `MC_CrashFixed` | as `MC_Crash`, relay fixed | 722,604 | No violation |

All experiments were run exhaustively with one disconnect per run allowed. `MC_Clock5.cfg` is
precisely the brief's "3 nodes, max clock 5." From the logs:

```text
tlc-clock5.log: Model checking completed. No error has been found.
  4017413 states generated, 1052520 distinct states found, 0 states left on queue.
tlc-crash.log:  Error: Invariant QuiescentConvergence is violated.
```

With the seeded bug, TLC finds a 6-state trace that violates `QuiescentConvergence`: the edit gets lost due to disconnection from the socket and without
the server itself performing `Step1` no one will request it.

**Counterexample with one crash.** With the possibility of one crash, TLC found an 18-state trace where
`c2` does an edit which the server forwards to `c1` and crashes before persisting it. Both members
reconnect and `c2` does another edit before completing the handshake and thus it is received by the
server before the previous one, which it blocks with Yjs and after completing the handshake of `c1`,
the first edit becomes available and Yjs integrates it and delivers the previously blocked one in one
transaction originating from the `c1`'s connection. The server then forwards both edits to all members
except the originator of the transaction, so `c1` never receives the second edit and it is not
forwarded any time later. All this was checked in detail in relation with the actual code and Yjs
13.6.33 and we could reproduce it using a script driving the actual `DocumentSession` class (server
ends with "AB", other member ends with "A"). This is a true bug: a rare case but silent and persistent.

**Fix.** Requiring that the server forwards the transaction to all members including the origin
(`RelayToSender = TRUE`) passes the same bounds. The one-line code fix and a regression test are
described in `formal/proposed-fix.md`, but it hasn't been applied yet.

## 3. AI translation critique

The specification was generated by an LLM agent (Claude Code with Claude Opus 5.5) in two passes, both
using a single long prompt for each pass that set the abstraction, actions, properties and bug seed
and had the agent read the code base first. Both prompts can be found in `formal/ai-prompt-log.md`.

**Causality and concurrency.** The causal reasoning process was right from the first version of the
model and no TLC execution pointed out any flaws in the modelling. The code review prior to modelling
found four details that differed from our description, such as the fact that the browser sends the `Step1`
message upon access permission and not upon establishing the socket. It verified the way the updates
are deferred in the installed version of Yjs instead of just taking that for granted and performed two
vacuity checks proactively. But it did not detect the flaw causing the crash by reasoning, because
there was no crash in the initial model, despite the fact that the design documents talked about it.

TLC was able to generate a trace only after the second prompt explicitly asked for the interaction.
What the agent did well with this trace was to treat it as a hypothesis to be tested on the actual
code and that it explicitly stated that `SameOpsSameState` holds by construction.

**Syntax in TLA+.** Syntax did not present any problem. Parsing by SANY for both was successful in one
attempt, after which only an unused import had to be removed. The only problems were in the tools
around the specification, a loop in a shell script and a `sed` script that duplicated lines. Both were
identified before affecting any output.

**Why this was easier than Task 2.** This specification has around 260 lines of pure definition
without sockets, timers, retries or any other API libraries. Non-determinism is an overt feature of
this as TLC exhaustively examines all possible interleavings, but for executable code we only have one
particular ordering, hoping that our tests will eventually cover the rare cases. These factors make
this outcome susceptible to be easily trusted too much, because a specification can only test what is
contained within it, as seen from the crash bug.
