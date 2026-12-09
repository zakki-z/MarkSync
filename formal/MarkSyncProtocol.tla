--------------------------- MODULE MarkSyncProtocol ---------------------------
(***************************************************************************)
(* Abstract model of MarkSync's document sync: Yjs over one WebSocket per  *)
(* browser, with the collaboration service relaying between them.          *)
(* An edit is an abstract token <<client, clock>>; there is no text.       *)
(* formal/README.md maps every action to the code it models.               *)
(***************************************************************************)
EXTENDS Naturals, Sequences

CONSTANTS
  Clients,         \* the browsers editing one document
  MaxClock,        \* the most edits each client may make
  MaxDisconnects,  \* the most socket drops in one run (all clients together)
  MaxCrashes,      \* the most server crashes in one run (0 turns crashes off)
  RelayToSender,   \* FALSE: the code today; TRUE: the fix in formal/proposed-fix.md
  SeededBug        \* "none" for the real protocol, or "noServerStep1"

Server == "server"
Nodes  == Clients \cup {Server}

\* An operation is a Yjs item id: the client that made it and its clock (from 1).
Ops == Clients \X (1..MaxClock)

\* A state vector maps each client to the highest clock a node has integrated.
StateVectors == [Clients -> 0..MaxClock]

\* The three y-protocols sync messages.
Step1(sv)   == [type |-> "Step1", sv |-> sv]
Step2(set)  == [type |-> "Step2", ops |-> set]
Update(set) == [type |-> "Update", ops |-> set]

Msgs == [type : {"Step1"}, sv : StateVectors]
          \cup [type : {"Step2", "Update"}, ops : SUBSET Ops]

VARIABLES
  online,      \* online[c]: client c has an open socket and has joined the document
  clock,       \* clock[c]: how many edits client c has made
  ops,         \* ops[n]: the operations node n has integrated into its Y.Doc
  pending,     \* pending[n]: operations node n received before their predecessor
  toServer,    \* toServer[c]: messages in flight from client c to the server (FIFO)
  toClient,    \* toClient[c]: messages in flight from the server to client c (FIFO)
  disconnects, \* how many socket drops have happened so far
  persisted,   \* the server's ops already written to storage (MongoDB)
  crashes      \* how many server crashes have happened so far

vars == <<online, clock, ops, pending, toServer, toClient, disconnects,
          persisted, crashes>>

\* Storage and crash bookkeeping: only Persist and Crash change these.
storage == <<persisted, crashes>>

-----------------------------------------------------------------------------
(* Helpers *)

\* The largest k such that the set s holds clocks 1..k of client c.
Prefix(s, c) ==
  CHOOSE k \in 0..MaxClock :
    /\ \A i \in 1..k : <<c, i>> \in s
    /\ (k = MaxClock \/ <<c, k + 1>> \notin s)

\* The state vector node n sends in Step1 (Y.encodeStateVector): integrated ops only.
StateVector(n) == [c \in Clients |-> Prefix(ops[n], c)]

\* What node n sends to a peer whose state vector is sv (Y.encodeStateAsUpdate).
\* Yjs 13.6 also includes its pending structs in this diff.
Diff(n, sv) == {o \in ops[n] \cup pending[n] : o[2] > sv[o[1]]}

\* Node n receives a set of ops. Yjs integrates an op only once its
\* predecessor is integrated; the others wait in pending until then.
Integrate(n, incoming) ==
  LET known == ops[n] \cup pending[n] \cup incoming
      ready == {o \in known : o[2] <= Prefix(known, o[1])}
  IN  [ops |-> ready, pending |-> known \ ready]

-----------------------------------------------------------------------------
(* Initial state: every client has joined and the empty document is synced. *)

Init ==
  /\ online = [c \in Clients |-> TRUE]
  /\ clock = [c \in Clients |-> 0]
  /\ ops = [n \in Nodes |-> {}]
  /\ pending = [n \in Nodes |-> {}]
  /\ toServer = [c \in Clients |-> <<>>]
  /\ toClient = [c \in Clients |-> <<>>]
  /\ disconnects = 0
  /\ persisted = {}
  /\ crashes = 0

-----------------------------------------------------------------------------
(* Actions *)

\* A user types. The op enters the browser's Y.Doc at once. It is sent as an
\* Update only while joined (DocumentCollaboration.onDocumentUpdate); an
\* offline edit waits for the next handshake.
Edit(c) ==
  /\ clock[c] < MaxClock
  /\ LET op == <<c, clock[c] + 1>> IN
       /\ clock' = [clock EXCEPT ![c] = @ + 1]
       /\ ops' = [ops EXCEPT ![c] = @ \cup {op}]
       /\ toServer' = IF online[c]
                      THEN [toServer EXCEPT ![c] = Append(@, Update({op}))]
                      ELSE toServer
  /\ UNCHANGED <<online, pending, toClient, disconnects, storage>>

\* The socket drops (close, heartbeat timeout, network loss). Everything in
\* flight is lost. The server removes the member (removeMember); the browser
\* keeps its Y.Doc (DocumentCollaboration.abandon).
Disconnect(c) ==
  /\ online[c]
  /\ disconnects < MaxDisconnects
  /\ online' = [online EXCEPT ![c] = FALSE]
  /\ toServer' = [toServer EXCEPT ![c] = <<>>]
  /\ toClient' = [toClient EXCEPT ![c] = <<>>]
  /\ disconnects' = disconnects + 1
  /\ UNCHANGED <<clock, ops, pending, storage>>

\* A new socket joins the document. The server greets it with its Step1
\* (DocumentSession.greet); the browser sends its own Step1 when
\* document-access arrives (DocumentCollaboration.accessGranted).
\* The seeded bug lives here and only here: the server skips its Step1.
Reconnect(c) ==
  /\ ~online[c]
  /\ online' = [online EXCEPT ![c] = TRUE]
  /\ toClient' = [toClient EXCEPT ![c] =
                    IF SeededBug = "noServerStep1"
                    THEN <<>>
                    ELSE <<Step1(StateVector(Server))>>]
  /\ toServer' = [toServer EXCEPT ![c] = <<Step1(StateVector(c))>>]
  /\ UNCHANGED <<clock, ops, pending, disconnects, storage>>

\* The server handles the oldest message from client c (DocumentSession.receiveSync).
\* Step1 is answered with the ops the client lacks. Step2 and Update are applied,
\* and the ops that became integrated are relayed to the members
\* (DocumentSession.onUpdate skips the connection whose message caused them,
\* unless RelayToSender models the proposed fix).
ServerReceive(c) ==
  /\ online[c]
  /\ toServer[c] /= <<>>
  /\ LET msg == Head(toServer[c]) IN
       IF msg.type = "Step1"
       THEN /\ toServer' = [toServer EXCEPT ![c] = Tail(@)]
            /\ toClient' = [toClient EXCEPT ![c] = Append(@, Step2(Diff(Server, msg.sv)))]
            /\ UNCHANGED <<ops, pending>>
       ELSE LET result == Integrate(Server, msg.ops)
                new    == result.ops \ ops[Server]
            IN  /\ ops' = [ops EXCEPT ![Server] = result.ops]
                /\ pending' = [pending EXCEPT ![Server] = result.pending]
                /\ toServer' = [toServer EXCEPT ![c] = Tail(@)]
                /\ toClient' = [d \in Clients |->
                                  IF online[d] /\ new /= {} /\ (d /= c \/ RelayToSender)
                                  THEN Append(toClient[d], Update(new))
                                  ELSE toClient[d]]
  /\ UNCHANGED <<online, clock, disconnects, storage>>

\* Browser c handles the oldest message from the server
\* (DocumentCollaboration.receiveFrame, y-protocols readSyncMessage).
\* Step1 is answered with Step2. Step2 and Update are applied and not sent
\* back, because their origin is the provider itself.
ClientReceive(c) ==
  /\ online[c]
  /\ toClient[c] /= <<>>
  /\ LET msg == Head(toClient[c]) IN
       IF msg.type = "Step1"
       THEN /\ toClient' = [toClient EXCEPT ![c] = Tail(@)]
            /\ toServer' = [toServer EXCEPT ![c] = Append(@, Step2(Diff(c, msg.sv)))]
            /\ UNCHANGED <<ops, pending>>
       ELSE LET result == Integrate(c, msg.ops)
            IN  /\ ops' = [ops EXCEPT ![c] = result.ops]
                /\ pending' = [pending EXCEPT ![c] = result.pending]
                /\ toClient' = [toClient EXCEPT ![c] = Tail(@)]
                /\ UNCHANGED toServer
  /\ UNCHANGED <<online, clock, disconnects, storage>>

\* The server writes its Y.Doc to storage. The code appends the buffered
\* updates 1 s after the last edit, or at most 5 s after the first unsaved one
\* (DocumentSession.buffer and write, DEFAULT_PERSISTENCE in src/app.ts); the
\* model lets the write happen at any moment. Storage is only read back after a
\* crash, so Persist is off when no crash is left, which keeps crash-free state
\* counts unchanged.
Persist ==
  /\ crashes < MaxCrashes
  /\ persisted /= ops[Server]
  /\ persisted' = ops[Server]
  /\ UNCHANGED <<online, clock, ops, pending, toServer, toClient, disconnects, crashes>>

\* The service dies without its graceful stop (app.ts stop(), which flushes),
\* or after a write failed. On restart the session loads only what was stored
\* (DocumentSessionManager.load); held-back structs were never stored. Every
\* socket is gone; browsers keep their Y.Doc and will reconnect.
Crash ==
  /\ crashes < MaxCrashes
  /\ ops' = [ops EXCEPT ![Server] = persisted]
  /\ pending' = [pending EXCEPT ![Server] = {}]
  /\ online' = [c \in Clients |-> FALSE]
  /\ toServer' = [c \in Clients |-> <<>>]
  /\ toClient' = [c \in Clients |-> <<>>]
  /\ crashes' = crashes + 1
  /\ UNCHANGED <<clock, disconnects, persisted>>

Next ==
  \/ Persist
  \/ Crash
  \/ \E c \in Clients :
       \/ Edit(c)
       \/ Disconnect(c)
       \/ Reconnect(c)
       \/ ServerReceive(c)
       \/ ClientReceive(c)

Spec == Init /\ [][Next]_vars

-----------------------------------------------------------------------------
(* Properties *)

\* Every variable holds a value of the expected kind.
TypeOK ==
  /\ online \in [Clients -> BOOLEAN]
  /\ clock \in [Clients -> 0..MaxClock]
  /\ ops \in [Nodes -> SUBSET Ops]
  /\ pending \in [Nodes -> SUBSET Ops]
  /\ toServer \in [Clients -> Seq(Msgs)]
  /\ toClient \in [Clients -> Seq(Msgs)]
  /\ disconnects \in 0..MaxDisconnects
  /\ persisted \in SUBSET Ops
  /\ crashes \in 0..MaxCrashes

\* No client's clock ever goes back.
ClockMonotonic == [][\A c \in Clients : clock'[c] >= clock[c]]_vars

\* Node n keeps every op it knew, whether integrated or pending.
Known(n) == ops[n] \cup pending[n]
Keeps(n) == ops[n] \subseteq ops'[n] /\ Known(n) \subseteq Known(n)'

\* Nothing known is ever forgotten: not by a client, not by storage, and not by
\* the server except in a crash step. A crash really does wipe the server's
\* memory back to storage, so its knowledge is only monotonic between crashes.
KnowledgeMonotonic ==
  [][/\ \A c \in Clients : Keeps(c)
     /\ crashes' = crashes => Keeps(Server)
     /\ persisted \subseteq persisted']_vars

\* What a node shows: its integrated ops and the state vector it advertises.
\* (Yjs orders a set of ops the same way everywhere; that is assumed, not modelled.)
State(n) == [ops |-> ops[n], sv |-> StateVector(n)]

\* Convergence: two nodes with the same set of ops have the same state.
SameOpsSameState ==
  \A n, m \in Nodes : ops[n] = ops[m] => State(n) = State(m)

\* Nothing left to do: everyone online, no message in flight, nothing pending.
Quiet ==
  /\ \A c \in Clients : online[c] /\ toServer[c] = <<>> /\ toClient[c] = <<>>
  /\ \A n \in Nodes : pending[n] = {}

\* Once the system is quiet, every node has exactly the server's ops.
QuiescentConvergence == Quiet => \A n \in Nodes : ops[n] = ops[Server]

\* Expected to be VIOLATED: TLC then shows a quiet state after at least one
\* edit, so QuiescentConvergence is not true just because Quiet never holds.
Witness == ~(Quiet /\ \E c \in Clients : clock[c] > 0)

=============================================================================
