import type * as Y from 'yjs';

/** Must match `POLL_VOTES_FIELD` and `encodeVoteKey` in frontend/src/dsl/pollCompiler.ts. */
export const POLL_VOTES_FIELD = 'pollVotes';
const VOTE_KEY_SEPARATOR = '::';
const MAX_OPTION_LENGTH = 200;

/**
 * Keeps poll votes honest. Votes are a shared map from "<pollId>::<userId>" to an option, and a
 * client could write any key, so the server checks every change a connection makes: a user may
 * add, change or withdraw only their own vote. Anything else is undone right after it is applied,
 * and the undo reaches every client. Changes without a user (loading, seeding) are not checked.
 */
export function enforceVoteOwnership(doc: Y.Doc, userOf: (origin: unknown) => number | undefined) {
  const votes = doc.getMap<unknown>(POLL_VOTES_FIELD);
  votes.observe((event, transaction) => {
    const userId = userOf(transaction.origin);
    if (userId === undefined) return;
    const suffix = `${VOTE_KEY_SEPARATOR}${userId}`;
    const rejected: Array<[string, { action: string; oldValue: unknown }]> = [];
    event.changes.keys.forEach((change, key) => {
      const own = key.length > suffix.length && key.endsWith(suffix);
      const value = votes.get(key);
      const valid =
        change.action === 'delete' ||
        (typeof value === 'string' && value.length > 0 && value.length <= MAX_OPTION_LENGTH);
      if (!own || !valid) rejected.push([key, change]);
    });
    if (rejected.length === 0) return;
    doc.transact(() => {
      for (const [key, change] of rejected) {
        if (change.action === 'add') votes.delete(key);
        else votes.set(key, change.oldValue);
      }
    });
  });
}
