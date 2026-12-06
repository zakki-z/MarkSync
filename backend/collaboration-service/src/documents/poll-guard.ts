import * as Y from 'yjs';

/*
 * Server-side rules for poll votes. Votes are a Y.Map beside the document text (see the frontend's
 * src/collab/pollVotes.ts): key "<pollId>:<userId>", value the chosen option's label. One key per
 * user per poll already makes "one vote each" hold for honest clients. These rules make it hold
 * for a modified client too: a connection may only write or delete keys that end in its own
 * authenticated user id, and only short string values.
 */

export const POLL_VOTES_FIELD = 'pollVotes';

const MAX_POLL_ID = 64;
const MAX_LABEL = 300;
const KEY = /^([A-Za-z0-9-]{1,64}):(\d{1,15})$/;

/** The user a vote key belongs to, or undefined if the key is not a well-formed vote key. */
export function voteOwner(key: string): number | undefined {
  const match = KEY.exec(key);
  const [, pollId, userId] = match ?? [];
  if (!pollId || !userId || pollId.length > MAX_POLL_ID) return undefined;
  return Number(userId);
}

export const isValidVote = (value: unknown) =>
  typeof value === 'string' && value.length > 0 && value.length <= MAX_LABEL;

/** May `userId` leave `key` holding `value` (undefined: deleted)? */
export function voteAllowed(key: string, value: unknown, userId: number) {
  return voteOwner(key) === userId && (value === undefined || isValidVote(value));
}

type Correction = { key: string; restore: unknown };

/**
 * Watches the votes map of one document. Every change made by a connection's update is checked
 * against that connection's user; anything not allowed is collected and then undone by `repair`,
 * in a server transaction that is relayed to everyone, so all replicas end up without it.
 *
 * Undoing after the fact (instead of refusing the update) is needed because one Yjs update from an
 * editor can carry both text and votes, and the text part must still be applied. A forged vote is
 * therefore visible for one round trip before the correction arrives.
 */
export class PollGuard {
  private readonly votes: Y.Map<unknown>;
  private corrections: Correction[] = [];

  constructor(
    private readonly doc: Y.Doc,
    /** The authenticated user behind a transaction origin, or undefined for the server itself. */
    private readonly userOf: (origin: unknown) => number | undefined,
  ) {
    this.votes = doc.getMap(POLL_VOTES_FIELD);
    this.votes.observe(this.onChange);
  }

  private readonly onChange = (event: Y.YMapEvent<unknown>) => {
    const userId = this.userOf(event.transaction.origin);
    if (userId === undefined) return; // the server's own writes (loading, repairs)
    for (const [key, change] of event.changes.keys) {
      if (voteAllowed(key, this.votes.get(key), userId)) continue;
      this.corrections.push({ key, restore: change.oldValue });
    }
  };

  /** Undoes everything collected since the last call. Returns how many keys were put back. */
  repair(): number {
    const corrections = this.corrections;
    if (corrections.length === 0) return 0;
    this.corrections = [];
    this.doc.transact(() => {
      for (const { key, restore } of corrections) {
        // Put back what an honest client last wrote there; drop it if that was not valid either.
        if (restore !== undefined && voteOwner(key) !== undefined && isValidVote(restore))
          this.votes.set(key, restore);
        else this.votes.delete(key);
      }
    }, this);
    return corrections.length;
  }

  destroy() {
    this.votes.unobserve(this.onChange);
  }
}

/**
 * For members who may only read: would applying `update` change nothing but this user's own,
 * valid votes? Tried on a scratch copy of the document, so the real one is untouched if not.
 * An update whose dependencies are missing cannot be checked and is refused; the client sends it
 * again in its next sync handshake.
 */
export function onlyOwnVotes(doc: Y.Doc, update: Uint8Array, userId: number): boolean {
  const scratch = new Y.Doc({ gc: false });
  try {
    Y.applyUpdate(scratch, Y.encodeStateAsUpdate(doc));
    const votes = scratch.getMap(POLL_VOTES_FIELD);
    let allowed = true;
    scratch.on('afterTransaction', (transaction: Y.Transaction) => {
      for (const [type, keys] of transaction.changed) {
        if (type !== (votes as unknown)) {
          allowed = false; // the text or any other shared type
          continue;
        }
        for (const key of keys) {
          if (key === null || !voteAllowed(key, votes.get(key), userId)) allowed = false;
        }
      }
    });
    Y.applyUpdate(scratch, update);
    const store = scratch.store as unknown as { pendingStructs: unknown; pendingDs: unknown };
    return allowed && store.pendingStructs === null && store.pendingDs === null;
  } finally {
    scratch.destroy();
  }
}
