import { afterEach, beforeEach, describe, expect, jest, test } from 'bun:test';
import * as decoding from 'lib0/decoding';
import * as encoding from 'lib0/encoding';
import * as syncProtocol from 'y-protocols/sync';
import * as Y from 'yjs';
import { Connection } from '../src/connection';
import { decodeFrame, FrameKind } from '../src/document-frames';
import {
  DocumentSessionManager,
  type DocumentGrant,
} from '../src/documents/document-session-manager';
import type { DocumentSession, PersistenceOptions } from '../src/documents/document-session';
import { POLL_VOTES_FIELD, voteAllowed, voteOwner } from '../src/documents/poll-guard';
import { markdownOf } from '../src/documents/yjs-content';
import { InMemoryDocumentPersistence } from './fakes/in-memory-persistence';
import { FakeTransport } from './support';

/*
 * Task 4: poll votes are a Y.Map "pollVotes" of "<pollId>:<userId>" → option label, synced through
 * the same session as the text. These tests drive the session the way a browser would, with
 * y-protocols update messages built from a client-side Y.Doc.
 */

const OPTIONS: PersistenceOptions = {
  debounceMs: 1000,
  maxWaitMs: 5000,
  retryMs: 2000,
  compactAfter: 5,
};
const POLL = 'abc123';

let counter = 0;
const connect = (userId: number) => {
  const transport = new FakeTransport();
  const connection = new Connection(
    `p${++counter}`,
    { id: userId, displayName: `user${userId}` },
    `token${userId}`,
    transport,
    0,
  );
  return { connection, transport };
};

let manager: DocumentSessionManager;
beforeEach(() => {
  jest.useFakeTimers();
  manager = new DocumentSessionManager(new InMemoryDocumentPersistence(), OPTIONS, () => {});
});
afterEach(() => jest.useRealTimers());

const grant = (canEdit: boolean): DocumentGrant => ({ canEdit, markdown: '# Poll doc' });

/** A browser replica that starts from the server's state, like after the sync handshake. */
function replicaOf(session: DocumentSession) {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(session.doc));
  return doc;
}

/** Runs `change` on the replica and sends the resulting update to the server as `connection`. */
function send(session: DocumentSession, connection: Connection, doc: Y.Doc, change: () => void) {
  const before = Y.encodeStateVector(doc);
  doc.transact(change);
  const update = Y.encodeStateAsUpdate(doc, before);
  const encoder = encoding.createEncoder();
  syncProtocol.writeUpdate(encoder, update);
  session.receiveSync(connection, encoding.toUint8Array(encoder));
}

/** Applies every sync frame a connection was sent to its replica, as the browser would. */
function receiveAll(transport: FakeTransport, doc: Y.Doc, from = 0) {
  for (const raw of transport.binary.slice(from)) {
    const frame = decodeFrame(raw);
    if (frame?.kind !== FrameKind.Sync) continue;
    syncProtocol.readSyncMessage(
      decoding.createDecoder(frame.payload),
      encoding.createEncoder(),
      doc,
      'server',
    );
  }
}

const votesOf = (doc: Y.Doc) => doc.getMap<string>(POLL_VOTES_FIELD).toJSON();

describe('vote keys', () => {
  test('a key names its poll and the user it belongs to', () => {
    expect(voteOwner(`${POLL}:42`)).toBe(42);
    expect(voteOwner(`${POLL}-1:7`)).toBe(7);
    expect(voteOwner('no-user')).toBeUndefined();
    expect(voteOwner(`${POLL}:42:43`)).toBeUndefined();
    expect(voteOwner(':42')).toBeUndefined();
  });

  test('only the owner may write a key, and only with a short label', () => {
    expect(voteAllowed(`${POLL}:1`, 'Go', 1)).toBe(true);
    expect(voteAllowed(`${POLL}:1`, undefined, 1)).toBe(true); // withdrawing
    expect(voteAllowed(`${POLL}:2`, 'Go', 1)).toBe(false);
    expect(voteAllowed(`${POLL}:1`, 5, 1)).toBe(false);
    expect(voteAllowed(`${POLL}:1`, 'x'.repeat(301), 1)).toBe(false);
  });
});

describe('editors voting', () => {
  test('a vote is applied, relayed and stored like any edit', async () => {
    const ada = connect(1);
    const bob = connect(2);
    const session = (await manager.join(ada.connection, 1, grant(true)))!;
    await manager.join(bob.connection, 1, grant(true));
    const before = bob.transport.binary.length;

    const adaDoc = replicaOf(session);
    send(session, ada.connection, adaDoc, () =>
      adaDoc.getMap(POLL_VOTES_FIELD).set(`${POLL}:1`, 'Go'),
    );

    expect(votesOf(session.doc)).toEqual({ [`${POLL}:1`]: 'Go' });
    expect(bob.transport.binary.length).toBeGreaterThan(before);
  });

  test('changing a vote overwrites it: one key, one vote, however often they click', async () => {
    const ada = connect(1);
    const session = (await manager.join(ada.connection, 1, grant(true)))!;
    const doc = replicaOf(session);
    const votes = doc.getMap(POLL_VOTES_FIELD);
    for (const option of ['Go', 'Python', 'Go', 'Node.js'])
      send(session, ada.connection, doc, () => votes.set(`${POLL}:1`, option));
    expect(votesOf(session.doc)).toEqual({ [`${POLL}:1`]: 'Node.js' });
  });

  test('two tabs of the same user voting at once still leave one vote', async () => {
    const tab1 = connect(1);
    const tab2 = connect(1);
    const session = (await manager.join(tab1.connection, 1, grant(true)))!;
    await manager.join(tab2.connection, 1, grant(true));
    const doc1 = replicaOf(session);
    const doc2 = replicaOf(session);
    // Both edit before either has seen the other's vote.
    send(session, tab1.connection, doc1, () =>
      doc1.getMap(POLL_VOTES_FIELD).set(`${POLL}:1`, 'Go'),
    );
    send(session, tab2.connection, doc2, () =>
      doc2.getMap(POLL_VOTES_FIELD).set(`${POLL}:1`, 'Python'),
    );
    // Every replica converges on the same single value.
    Y.applyUpdate(doc1, Y.encodeStateAsUpdate(session.doc));
    Y.applyUpdate(doc2, Y.encodeStateAsUpdate(session.doc));
    const votes = votesOf(session.doc);
    expect(Object.keys(votes)).toEqual([`${POLL}:1`]);
    expect(votesOf(doc1)).toEqual(votes);
    expect(votesOf(doc2)).toEqual(votes);
  });

  test('a vote cast under someone else’s id is undone, and the undo reaches everyone', async () => {
    const mallory = connect(9);
    const bob = connect(2);
    const session = (await manager.join(mallory.connection, 1, grant(true)))!;
    await manager.join(bob.connection, 1, grant(true));
    const bobDoc = replicaOf(session);
    send(session, bob.connection, bobDoc, () =>
      bobDoc.getMap(POLL_VOTES_FIELD).set(`${POLL}:2`, 'Go'),
    );

    const evil = replicaOf(session);
    const seen = mallory.transport.binary.length;
    send(session, mallory.connection, evil, () => {
      const votes = evil.getMap(POLL_VOTES_FIELD);
      votes.set(`${POLL}:2`, 'Python'); // overwrite Bob's vote
      votes.set(`${POLL}:3`, 'Python'); // vote as Carol
      votes.set(`${POLL}:9`, 'Python'); // and once legitimately
    });

    expect(votesOf(session.doc)).toEqual({ [`${POLL}:2`]: 'Go', [`${POLL}:9`]: 'Python' });
    // Every replica is corrected, the forger's included: the repair is a server change, so it is
    // relayed to all members.
    receiveAll(mallory.transport, evil, seen);
    receiveAll(bob.transport, bobDoc);
    expect(votesOf(evil)).toEqual(votesOf(session.doc));
    expect(votesOf(bobDoc)).toEqual(votesOf(session.doc));
  });

  test('deleting someone else’s vote is undone; a non-string value is removed', async () => {
    const bob = connect(2);
    const mallory = connect(9);
    const session = (await manager.join(bob.connection, 1, grant(true)))!;
    await manager.join(mallory.connection, 1, grant(true));
    const bobDoc = replicaOf(session);
    send(session, bob.connection, bobDoc, () =>
      bobDoc.getMap(POLL_VOTES_FIELD).set(`${POLL}:2`, 'Go'),
    );
    const evil = replicaOf(session);
    send(session, mallory.connection, evil, () => {
      evil.getMap(POLL_VOTES_FIELD).delete(`${POLL}:2`);
      evil.getMap(POLL_VOTES_FIELD).set(`${POLL}:9`, 1000 as unknown as string);
    });
    expect(votesOf(session.doc)).toEqual({ [`${POLL}:2`]: 'Go' });
  });

  test('text in the same update as a forged vote is still applied', async () => {
    const mallory = connect(9);
    const session = (await manager.join(mallory.connection, 1, grant(true)))!;
    const doc = replicaOf(session);
    send(session, mallory.connection, doc, () => {
      doc.getText('content').insert(doc.getText('content').length, '!');
      doc.getMap(POLL_VOTES_FIELD).set(`${POLL}:1`, 'Go');
    });
    expect(markdownOf(session.doc)).toBe('# Poll doc!');
    expect(votesOf(session.doc)).toEqual({});
  });
});

describe('read-only members voting', () => {
  test('may cast and change their own vote', async () => {
    const viewer = connect(5);
    const session = (await manager.join(viewer.connection, 1, grant(false)))!;
    const doc = replicaOf(session);
    send(session, viewer.connection, doc, () =>
      doc.getMap(POLL_VOTES_FIELD).set(`${POLL}:5`, 'Go'),
    );
    send(session, viewer.connection, doc, () =>
      doc.getMap(POLL_VOTES_FIELD).set(`${POLL}:5`, 'Python'),
    );
    expect(votesOf(session.doc)).toEqual({ [`${POLL}:5`]: 'Python' });
    // Accepted silently: no "you may only read" reply, which is what a refused update gets.
    expect(viewer.transport.of('document-access')).toHaveLength(0);
  });

  test('may not edit the text, even hidden inside a vote', async () => {
    const viewer = connect(5);
    const session = (await manager.join(viewer.connection, 1, grant(false)))!;
    const doc = replicaOf(session);
    send(session, viewer.connection, doc, () => {
      doc.getText('content').insert(0, 'hacked ');
      doc.getMap(POLL_VOTES_FIELD).set(`${POLL}:5`, 'Go');
    });
    expect(markdownOf(session.doc)).toBe('# Poll doc');
    expect(votesOf(session.doc)).toEqual({});
    expect(viewer.transport.lastDocumentAccess?.canEdit).toBe(false); // told: read only
  });

  test('may not vote for anyone else', async () => {
    const viewer = connect(5);
    const session = (await manager.join(viewer.connection, 1, grant(false)))!;
    const doc = replicaOf(session);
    send(session, viewer.connection, doc, () =>
      doc.getMap(POLL_VOTES_FIELD).set(`${POLL}:6`, 'Go'),
    );
    expect(votesOf(session.doc)).toEqual({});
  });

  test('an offline vote arrives with the reconnect handshake (sync step 2)', async () => {
    const viewer = connect(5);
    const session = (await manager.join(viewer.connection, 1, grant(false)))!;
    const doc = replicaOf(session);
    const serverVector = Y.encodeStateVector(session.doc);
    doc.getMap(POLL_VOTES_FIELD).set(`${POLL}:5`, 'Go'); // while disconnected
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, syncProtocol.messageYjsSyncStep2);
    encoding.writeVarUint8Array(encoder, Y.encodeStateAsUpdate(doc, serverVector));
    session.receiveSync(viewer.connection, encoding.toUint8Array(encoder));
    expect(votesOf(session.doc)).toEqual({ [`${POLL}:5`]: 'Go' });
  });
});
