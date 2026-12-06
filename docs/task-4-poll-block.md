# Task 4: The Live Polling Block — AST Pipeline

MarkSync · Group 2 · branch `feat/task4-poll-block`

## 1. Pipeline

The preview now renders through a unified pipeline. The poll block is added where a Markdown language extension belongs: the **tokenizer** and the **tree builder**.

```
Markdown text (Y.Text)
  │ remark-parse → micromark tokenizer   + pollSyntax()          markdown/poll/syntax.ts
  ▼ tokens: pollBlock, pollFence, pollQuestionValue, pollOptionValue, …
  │ mdast-util-from-markdown             + pollFromMarkdown()    markdown/poll/remark-poll.ts
  ▼ mdast: … { type: 'pollBlock', question, options, pollId } …
  │ transformer                          + assignPollIds(tree)   markdown/poll/remark-poll.ts
  │ remark-rehype                        + pollBlockToHast       markdown/poll/to-hast.ts
  ▼ hast: <poll-block data-poll-id data-question data-options>
  │ hast-util-to-jsx-runtime (react-markdown)  components['poll-block']
  ▼ React: <PollBlockView> reads and writes Y.Map "pollVotes"    components/document/PollBlockView.tsx
```
(paths relative to `frontend/src/`)

`remarkPoll`, an ordinary unified plugin, registers both extensions and the id transformer (used in `MarkdownPreview.tsx`).

## 2. How the block is tokenized

`pollSyntax()` is a micromark **flow construct** registered for character code 58 (`:`). micromark tries it on any line starting with `:`, including inside quotes and list items, since container prefixes are stripped before flow constructs run, so polls in nested Markdown need no extra code.

It is a state machine reading one character code at a time through micromark's `effects` API (`enter`, `consume`, `exit`); no regex or replacement runs over the document. Grammar:

```
pollBlock = open *( blank | option ) close
open      = ":::" "poll" 1*space DQUOTE question DQUOTE *space EOL     ; \" and \\ escape inside the question
option    = *space ( "-" | "*" | "+" ) [ 1*space text ] EOL
close     = *space 3*":" *space ( EOL | EOF )
```

Token stream for the example from the brief (shortened):

```
pollBlock
├─ pollFence     pollFenceSequence ":::"  pollFenceName "poll"
│  pollQuestion  pollQuestionMarker '"'  pollQuestionValue "What should our backend be?"  pollQuestionMarker '"'
├─ lineEnding    pollOption  pollOptionMarker "-"  pollOptionValue "Node.js"
├─ lineEnding    pollOption  pollOptionMarker "-"  pollOptionValue "Go"
├─ lineEnding    pollOption  pollOptionMarker "-"  pollOptionValue "Python"
└─ lineEnding    pollFence   pollFenceSequence ":::"
```

Decisions that matter in a live editor:

* **All or nothing.** Any line that does not fit (plain text, no closing `:::`) returns `nok`; micromark rewinds and parses ordinary Markdown, so a half-typed poll shows as text and never swallows the rest of the document.
* **`concrete: true` and a non-lazy check** per line, like fenced code: a line that falls out of a quote cannot join the poll.
* **Strict fence.** `::::poll` and `:::pollster` are not polls; code blocks are never searched.

## 3. How the node is added to the tree

`pollFromMarkdown()` is an `mdast-util-from-markdown` extension whose handlers run on token enter/exit with the token's source slice.

| Token | Handler |
| --- | --- |
| enter `pollBlock` | `this.enter({ type: 'pollBlock', question: '', options: [] }, token)`: node on the stack, start position recorded |
| exit `pollQuestionValue` | unescape `\"`, trim, cap at 300 characters, set `question` |
| exit `pollOptionValue` | trim, skip empty options and duplicates, cap at 20 options, push to `options` |
| exit `pollBlock` | `this.exit(token)`: end position set, node attached to its parent (root, quote or list item) |

The node is a typed leaf (added to `RootContentMap`/`BlockContentMap` by module augmentation). Question and options are plain strings, never parsed as HTML, so `<script>` in a question renders as text (tested).

**Poll ids.** `assignPollIds` gives each poll `FNV-1a(question)` (plus `-1`, `-2` for repeats): every client derives the same id without coordination, and it survives edits around the poll, unlike a position-based id.

## 4. Rendering and real-time sync

`pollBlockToHast` turns the node into a `<poll-block>` element carrying its data in `data-*` properties; react-markdown maps that tag to `PollBlockView`, a widget with one button per option, live counts and the user's choice.

Votes are **not** stored in the Markdown but in a second shared type of the same Y.Doc, the Y.Map `pollVotes`:

```
"9yku8y:7"  → "Go"        (poll id : authenticated user id → option label)
"9yku8y:12" → "Python"
```

* **One vote per user by construction.** One key per user per poll: changing a vote overwrites it, clicking the same option deletes it, and two tabs voting at once still leave one value on every replica. A counter would lose increments in races; a nested map per poll could be replaced wholesale by a concurrent creator.
* **Same sync path as the text.** A click is one Yjs transaction, relayed by the Task 2 engine, stored in MongoDB and resent by the reconnect handshake; undo never takes it back.
* **Server enforcement** (`poll-guard.ts`). Each changed vote key is checked against the connection's authenticated user id; a key written under another id, or with an invalid value, is undone in a server transaction relayed to everyone. Viewers' updates are tried on a scratch copy and applied only if they touch nothing but their own vote keys.
* **Labels, not indices.** Reordering options keeps votes; a removed option's votes stop counting.

## 5. Evidence and limits

Tests: 18 parser, renderer and vote-state cases (`frontend/tests/poll-parser.spec.ts`); 2 provider cases and a browser test that votes, receives another user's vote and changes the vote (`frontend/tests/document-collaboration.spec.ts`, `collaborative-editor.spec.ts`); 12 server cases covering forged, deleted and invalid votes, viewers and offline votes (`backend/collaboration-service/tests/poll-votes.test.ts`).

Limits: a forged vote is visible for one round trip before the correction; editing the question starts a new poll; options are plain text.
