import * as Y from 'yjs';

/*
 * Poll votes live in the same Y.Doc as the Markdown, but in their own shared type: a Y.Map next to
 * the Y.Text. Votes never touch the text, so voting cannot conflict with typing, and they sync,
 * persist and survive reconnects through exactly the same Yjs channel as the document.
 *
 * The map is flat. Each entry is one person's ballot in one poll:
 *
 *   key   "<pollId>:<userId>"   (userId is the authenticated account id)
 *   value "<option label>"
 *
 * One key per user per poll is what makes "one vote each" hold by construction: changing a vote
 * overwrites the same key, and two tabs of the same user voting at once still write one key, so
 * Yjs keeps one of the two values (the same one on every replica). A shared integer counter would
 * lose increments in races; a nested map per poll would let two people who create the same poll's
 * map at once overwrite each other's whole map. The server also refuses writes to someone else's
 * key (backend/collaboration-service/src/documents/poll-guard.ts).
 *
 * The label is stored instead of the option's position, so reordering options in the text keeps
 * every vote on the option it was cast for. A vote for a label that is no longer in the poll is
 * kept but not counted, and counts again if the option comes back.
 */

export const POLL_VOTES_FIELD = 'pollVotes';

/** Origin of local vote transactions; the provider sends these even for read-only members. */
export const VOTE_ORIGIN = Symbol('poll-vote');

export const voteKey = (pollId: string, userId: number) => `${pollId}:${userId}`;

export type PollTally = {
  /** Votes per option, in the order of `options`. */
  counts: number[];
  /** Votes counted (votes for removed options are left out). */
  total: number;
  /** The current user's option, if they voted for one that still exists. */
  mine?: string;
};

/** Counts one poll. O(entries in the map); fine for the handful of polls a document has. */
export function tallyPoll(
  votes: Y.Map<unknown>,
  pollId: string,
  options: readonly string[],
  userId?: number,
): PollTally {
  const prefix = `${pollId}:`;
  const index = new Map(options.map((option, i) => [option, i]));
  const counts = options.map(() => 0);
  let total = 0;
  let mine: string | undefined;
  for (const [key, value] of votes.entries()) {
    if (!key.startsWith(prefix) || typeof value !== 'string') continue;
    const at = index.get(value);
    if (at === undefined) continue;
    counts[at]++;
    total++;
    if (userId !== undefined && key === prefix + userId) mine = value;
  }
  return { counts, total, mine };
}

/**
 * Casts, changes or withdraws (`option` undefined) the user's vote. One transaction, one small
 * Yjs update. Voting for the option already chosen withdraws it, like a toggle.
 */
export function castVote(doc: Y.Doc, pollId: string, userId: number, option: string | undefined) {
  const votes = doc.getMap<unknown>(POLL_VOTES_FIELD);
  const key = voteKey(pollId, userId);
  doc.transact(() => {
    if (option === undefined || votes.get(key) === option) votes.delete(key);
    else votes.set(key, option);
  }, VOTE_ORIGIN);
}
