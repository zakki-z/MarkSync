# Features

How MarkSync behaves, and the rules each service enforces. The design reasons are in the
[ADRs](README.md#design-decisions).

## Documents and visibility

Every document belongs to a workspace and has a `visibility` of `PRIVATE` (default) or `PUBLIC`. All
access rules live in one place, `DocumentAccessPolicy` in the Document Service, so other services reuse
them instead of repeating them:

| Who | Read | Edit / delete / create |
| --- | --- | --- |
| Workspace `OWNER` or `EDITOR` | yes | yes |
| Workspace `VIEWER` | yes | no |
| Signed-in non-member | `PUBLIC` documents only | no |
| Anonymous visitor | `PUBLIC` documents only | no |

| Endpoint | Auth | Notes |
| --- | --- | --- |
| `POST /api/workspaces/{id}/documents` | member with edit rights | The server sets the author and workspace. |
| `GET /api/workspaces/{id}/documents` | any member | Lists the workspace's documents. |
| `GET /api/documents/{id}` | optional | Anonymous callers get `PUBLIC` documents only. Through the frontend, `markdown` is the live text. |
| `PUT` / `DELETE /api/documents/{id}` | member with edit rights | `PUT` changes the title and visibility only; the text is edited live. A document cannot move between workspaces. |

Denied requests return `401` for anonymous callers and `403` for signed-in ones; unknown documents return
`404`. Responses include `workspaceId`, `visibility` and `canEdit`, and the UI shows a read-only view
whenever `canEdit` is false. The Document Service gets the caller's role from the Workspace Service
(`GET /api/workspaces/{id}/membership`), with a short-lived token signed with the shared `JWT_SECRET_KEY`.

Pages: `/w/{workspaceId}` (dashboard and workspace switcher) and `/w/{workspaceId}/d/{documentId}` (open
to anonymous visitors for public documents). See [ADR-003](adr/ADR-003-workspace-document-authorization.md).

## Workspaces, roles and invitations

Each member has one role per workspace. The capabilities are defined only in the `WorkspaceRole` enum,
and the membership endpoint returns them, so clients show or hide actions from the response.

| Role | Edit documents | Manage members and invitations | Rename, delete, change visibility |
| --- | --- | --- | --- |
| `OWNER` | yes | yes | yes |
| `EDITOR` | yes | no | no |
| `VIEWER` | no | no | no |

A workspace always has at least one owner. Invitations grant `EDITOR` or `VIEWER`; owners promote
members by changing their role. An invitation goes from `PENDING` to exactly one of `ACCEPTED`,
`DECLINED` or `REVOKED` (any other change fails with `409`) and expires after `INVITATION_TTL`, 7 days by
default. There are no emails: invitations appear in the app under **Invitations**, with a count in the
sidebar.

| Endpoint (Workspace Service) | Who | Notes |
| --- | --- | --- |
| `POST /api/workspaces/{id}/invitations` | owner | Body `{identifier, role}`; the identifier is a username or email. `404` for an unknown user, `409` for a member or a pending invitation. |
| `GET /api/workspaces/{id}/invitations` | owner | Pending, unexpired invitations. |
| `DELETE /api/workspaces/{id}/invitations/{invitationId}` | owner | Revokes a pending invitation. |
| `GET /api/invitations` | any user | The caller's pending invitations. |
| `POST /api/invitations/{id}/accept`, `/decline` | the invited user | Accepting creates the membership in the same transaction. Anyone else gets `404`. |
| `GET /api/workspaces/{id}/members` | any member | Members with usernames. |
| `PATCH /api/workspaces/{id}/members/{userId}` | owner | Body `{role}`. The last owner cannot be demoted (`409`). |
| `DELETE /api/workspaces/{id}/members/{userId}` | owner | The last owner cannot be removed (`409`). |
| `DELETE /api/workspaces/{id}/membership` | any member | Leave the workspace; the last owner cannot (`409`). |

The Workspace Service stores only user ids (and the email an inviter typed, for display). It finds users
through the Auth service's authenticated `GET /auth/users/lookup?q=` and `GET /auth/users?ids=`, which
return only `id` and `username`. Pages: `/w/{workspaceId}/members` and `/invitations`. See
[ADR-004](adr/ADR-004-invitations-and-membership.md).

## Presence and messages

Members of a workspace see who else is online and can send them short messages, over one authenticated
WebSocket per browser tab (`/ws`, from Nginx to the Bun service). The dashboard and the document view show
**Online Users**, a connection indicator (**Connected**, **Reconnecting**, **Disconnected**, **Access
revoked**) and a message box. The UI only shows what the server reports.

| Rule | Behaviour |
| --- | --- |
| Handshake | Allowed Origin and the `marksync_session` cookie, checked with the Auth service before the upgrade. Otherwise `401`/`403`, or `503` if Auth is down. |
| Join | Any role may join. Every join asks the Workspace Service for the membership; non-members are refused, and so is everyone if the Workspace Service is down. |
| Messages | Delivered only to the room's members, and only from someone who joined it. |
| Tabs | A user with several tabs stays online until the last one leaves. |
| Privacy | Others see only the user id and username, never emails or tokens. |
| Heartbeat | Every 15 s; a connection silent for 3 intervals is dropped. |
| Revoked access | Every `REVALIDATE_INTERVAL_MS` each joined workspace is checked again. A removed member is told and disconnected with `4403`. |
| Reconnect | Exponential backoff with jitter (1 s up to 30 s), then joins again, except after `4401` (sign in again) or `4403` (no access). |

Close codes: `4401` unauthenticated, `4403` forbidden or access revoked, `4408` heartbeat timeout, `1012`
server restarting, `1013` try again later. State is kept in memory in one instance. The message protocol is
in [ADR-005](adr/ADR-005-workspace-presence.md) and the
[Collaboration service README](../backend/collaboration-service/README.md).

## Collaborative editing

Open a document in two browsers to edit it together: changes appear as they are typed, each person's
cursor shows with their name and color, and **Undo** only reverts your own changes. The editor shows the
connection state and whether your changes are synced. See [ADR-006](adr/ADR-006-collaborative-synchronization.md).

| Rule | Behaviour |
| --- | --- |
| Convergence | Yjs (a CRDT): edits at the same place merge the same way on every client, and none is lost. |
| Who may join | Anyone `DocumentAccessPolicy` lets read the document. The Collaboration service asks the Document Service; it holds no access rules itself. |
| Who may edit | Only users with `canEdit`. The **server drops updates from everyone else**, and the editor is read-only in the browser. |
| Role changes | A demoted editor becomes read-only at once; a removed member is disconnected with `4403`. |
| Cursors | Others see only the user id, username and a color. |
| Offline | The editor keeps working, reconnects with the presence backoff and merges what was typed meanwhile. |
| Where the text lives | Yjs updates are stored in MongoDB and compacted into snapshots. The PostgreSQL `markdown` column is only the starting text, used the first time a document is opened. REST reads return the live text. |
| Limits | One collaboration instance; frames up to 4 MiB; edits are written after about 1 s (at most 5 s). |

The preview parses CommonMark with remark/unified. Raw HTML is shown as text and unsafe link schemes are
not rendered.

## Live polls

A block like this renders as a voting widget:

```
:::poll "What should our backend be?"
- Node.js
- Go
- Python
:::
```

A custom micromark tokenizer parses it into a `pollBlock` node (`frontend/src/dsl/pollCompiler.ts`), and
`frontend/src/dsl/renderAst.tsx` renders it. Votes live in a separate Yjs map keyed by poll and user, not
in the text, so each user has one vote they can change or withdraw, and everyone sees it live. Viewers see
the results but cannot vote.

## AI agent

With `GEMINI_API_KEY` set (optionally `GEMINI_MODEL`, default `gemini-3.5-flash-lite`), editors get an
**AI Agent** menu in the document toolbar. The key is read only on the server, by `/api/ai/agent`.

- **Synthesise Poll from Notes** turns a debate in the text into a `:::poll` block.
- **Semantic Security Audit** adds warnings for secrets or personal data, non-inclusive terms and
  incomplete ADRs.

Gemini must answer in a JSON schema, and the answer is validated before anything is inserted. The result
is added to the shared Yjs document in one transaction, so every collaborator sees it at once and
`Ctrl/Cmd+Z` reverts it. Requests need a valid session and are limited to 10 a minute per user. Without
a key the agent answers `503`.

## Trying it out

With the stack running (see [Development](development.md)):

1. Open `/auth`, **Sign up** (8–128 character password; the username is optional), then log in. You arrive
   at your personal workspace.
2. Create a document and type in it (the text saves live; **Save changes** stores the title and
   visibility). Reload, then choose **Preview**.
3. In a private window, log in as the **same user**: both windows list that user once under **Online
   Users**, and closing one keeps the user online.
4. In that window, sign out and sign up a second account. As the owner, open **Members**, invite it as
   Editor, then accept as the second account under **Invitations**.
5. Open the workspace in both browsers: each lists both users and messages appear in both. Open a
   document in both and type at the same time.
6. Set one browser **Offline** in DevTools: it shows **Reconnecting** and the other stops listing it.
   Type, go back online, and the edits merge.
7. As the owner, remove the second account while it is connected: within `REVALIDATE_INTERVAL_MS` it shows
   **Access revoked**.
8. Invite a third account as Viewer: it sees documents read-only, and the server ignores any update it
   forges. A non-member sees no private documents and cannot join over `/ws`.
9. Run `docker compose restart collaboration` and reopen a document: nothing is lost.
10. AI agent: paste notes with a debate (*"AWS, Fly.io or Railway for the demo?"*) and run **Synthesise
    Poll from Notes**, or paste `AWS_KEY=AKIAIOSFODNN7EXAMPLE` and run **Semantic Security Audit**.
11. Sign out and revisit `/documents`: you return to `/auth`, and API requests return `401`.
