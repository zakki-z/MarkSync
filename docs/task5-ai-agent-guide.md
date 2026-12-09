# MarkSync — Integrated AI Agent Guide (Task 5 Part A)

## Environment Configuration
Set `GEMINI_API_KEY` in the server environment (e.g. `.env` / Docker Compose `frontend` service environment, or `frontend/.env.local` for local development). Optionally set `GEMINI_MODEL` (defaults to `gemini-3.5-flash-lite`). The key is read strictly server-side by `/api/ai/agent` and is never exposed to the browser.

## How to Trigger the AI Agent
1. Sign in to MarkSync and open any document where you have edit access (Owner or Editor) in **Split** or **Edit** mode.
2. Write or paste Markdown content into the editor:
   - **To test Unstructured-to-DSL Synthesiser**: paste messy meeting notes with a debate (e.g. *"We still haven't decided whether to deploy on AWS, Fly.io, or Railway for the demo next week."*).
   - **To test Semantic Security Audit**: paste text containing a mock credential (e.g. `AWS_KEY=AKIAIOSFODNN7EXAMPLE`), a legacy non-inclusive term (e.g. `master/slave`), or an incomplete ADR.
3. Click the **AI Agent** button in the top toolbar and choose either:
   - **Synthesise Poll from Notes** — calls Gemini with a strict JSON Schema (`responseSchema`), validates the structured payload programmatically, and injects a verified Task 4 `::: poll` block into the Yjs CRDT document state (which renders immediately as an interactive live poll in the preview pane for all collaborators).
   - **Semantic Security Audit** — reviews the document semantically for secrets/PII, non-inclusive terminology, or missing ADR sections, validates the structured findings, and injects formatted Markdown warning callouts into the Yjs CRDT state.
4. Because injection runs inside a single Yjs `doc.transact(...)` call, all connected collaborators receive the update in real time and `Ctrl/Cmd + Z` cleanly reverts it.