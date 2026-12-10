import { describe, expect, it } from 'bun:test';
import * as fc from 'fast-check';
import * as Y from 'yjs';

interface Packet {
  fromClient: number;
  toClient: number;
  update: Uint8Array;
  deliverAt: number;
  deliveryOrder: number;
}

interface PacketFault {
  delayMs: number;
  dropped: boolean;
  deliveryOrder: number;
}

type EditOp =
  | { type: 'insert'; client: number; index: number; text: string }
  | { type: 'delete'; client: number; index: number; length: number };

class ChaosNetwork {
  private readonly clients: Y.Doc[] = [];
  private readonly texts: Y.Text[] = [];
  private queue: Packet[] = [];
  currentTime = 0;

  constructor(numClients: number) {
    for (let i = 0; i < numClients; i++) {
      const doc = new Y.Doc();
      doc.clientID = i + 1;
      this.clients.push(doc);
      this.texts.push(doc.getText('markdown'));
    }
  }

  private getClient(index: number): { doc: Y.Doc; text: Y.Text } {
    const doc = this.clients[index];
    const text = this.texts[index];
    if (!doc || !text) {
      throw new Error(`Invalid client index: ${index}`);
    }
    return { doc, text };
  }

  getText(index: number): string {
    return this.getClient(index).text.toString();
  }

  applyLocalEdit(op: EditOp, perTargetFaults: readonly PacketFault[]) {
    const { doc, text: ytext } = this.getClient(op.client);
    const capturedUpdates: Uint8Array[] = [];

    const updateHandler = (update: Uint8Array, origin: unknown) => {
      if (origin === 'local') {
        capturedUpdates.push(update);
      }
    };

    doc.on('update', updateHandler);
    doc.transact(() => {
      const currentLen = ytext.length;
      if (op.type === 'insert') {
        const safeIndex = currentLen === 0 ? 0 : op.index % (currentLen + 1);
        ytext.insert(safeIndex, op.text);
      } else if (op.type === 'delete' && currentLen > 0) {
        const safeIndex = op.index % currentLen;
        const safeLen = Math.min(op.length, currentLen - safeIndex);
        if (safeLen > 0) {
          ytext.delete(safeIndex, safeLen);
        }
      }
    }, 'local');
    doc.off('update', updateHandler);

    for (const update of capturedUpdates) {
      for (let target = 0; target < this.clients.length; target++) {
        if (target === op.client) continue;
        const fault = perTargetFaults[target];
        if (!fault || fault.dropped) continue;

        this.queue.push({
          fromClient: op.client,
          toClient: target,
          update,
          deliverAt: this.currentTime + fault.delayMs,
          deliveryOrder: fault.deliveryOrder,
        });
      }
    }

    this.currentTime += 10;
  }

  deliverUpTo(timeLimit: number) {
    const ready: Packet[] = [];
    const pending: Packet[] = [];

    for (const pkt of this.queue) {
      if (pkt.deliverAt <= timeLimit) {
        ready.push(pkt);
      } else {
        pending.push(pkt);
      }
    }

    this.queue = pending;
    ready.sort((a, b) => a.deliveryOrder - b.deliveryOrder || a.deliverAt - b.deliverAt);

    for (const pkt of ready) {
      const { doc } = this.getClient(pkt.toClient);
      Y.applyUpdate(doc, pkt.update, 'remote');
    }
  }

  settleAndSyncAll() {
    this.deliverUpTo(Infinity);

    for (let i = 0; i < this.clients.length; i++) {
      for (let j = i + 1; j < this.clients.length; j++) {
        const { doc: docI } = this.getClient(i);
        const { doc: docJ } = this.getClient(j);

        const svI = Y.encodeStateVector(docI);
        const svJ = Y.encodeStateVector(docJ);

        const diffForJ = Y.encodeStateAsUpdate(docI, svJ);
        const diffForI = Y.encodeStateAsUpdate(docJ, svI);

        Y.applyUpdate(docJ, diffForJ, 'sync');
        Y.applyUpdate(docI, diffForI, 'sync');
      }
    }
  }
}

describe('Part B: Property-Based & Chaos Testing for MarkSync CRDT', () => {
  const NUM_CLIENTS = 3;

  const editOpArb: fc.Arbitrary<EditOp> = fc.oneof(
    fc.record({
      type: fc.constant('insert' as const),
      client: fc.integer({ min: 0, max: NUM_CLIENTS - 1 }),
      index: fc.integer({ min: 0, max: 100 }),
      text: fc.string({ minLength: 1, maxLength: 8 }),
    }),
    fc.record({
      type: fc.constant('delete' as const),
      client: fc.integer({ min: 0, max: NUM_CLIENTS - 1 }),
      index: fc.integer({ min: 0, max: 100 }),
      length: fc.integer({ min: 1, max: 5 }),
    }),
  );

  const packetFaultArb: fc.Arbitrary<PacketFault> = fc.record({
    delayMs: fc.integer({ min: 0, max: 250 }),
    dropped: fc.boolean(),
    deliveryOrder: fc.integer({ min: 0, max: 1_000_000 }),
  });

  const chaosStepArb = fc.record({
    op: editOpArb,
    perTargetFaults: fc.array(packetFaultArb, {
      minLength: NUM_CLIENTS,
      maxLength: NUM_CLIENTS,
    }),
    deliverNow: fc.boolean(),
  });

  it('achieves Strong Eventual Consistency under random edits, delays, drops, and delivery order', () => {
    const rawSeed = process.env.FC_SEED;
    const parsedSeed = rawSeed !== undefined ? Number(rawSeed) : undefined;
    const seed = parsedSeed !== undefined && Number.isFinite(parsedSeed) ? parsedSeed : undefined;

    fc.assert(
      fc.property(fc.array(chaosStepArb, { minLength: 15, maxLength: 50 }), (steps) => {
        const network = new ChaosNetwork(NUM_CLIENTS);

        for (const step of steps) {
          network.applyLocalEdit(step.op, step.perTargetFaults);
          if (step.deliverNow) {
            network.deliverUpTo(network.currentTime);
          }
        }

        // Deliver remaining in-flight packets and recover dropped updates via state-vector sync.
        network.settleAndSyncAll();

        const referenceState = network.getText(0);
        for (let i = 1; i < NUM_CLIENTS; i++) {
          expect(network.getText(i)).toBe(referenceState);
        }
      }),
      seed !== undefined ? { numRuns: 100, seed } : { numRuns: 100 },
    );
  });

  it('diverges when packets are dropped and converges after state-vector sync', () => {
    const network = new ChaosNetwork(NUM_CLIENTS);
    network.applyLocalEdit({ type: 'insert', client: 0, index: 0, text: 'hello' }, [
      { delayMs: 0, dropped: true, deliveryOrder: 0 },
      { delayMs: 0, dropped: true, deliveryOrder: 1 },
      { delayMs: 0, dropped: true, deliveryOrder: 2 },
    ]);

    network.deliverUpTo(Infinity);
    expect(network.getText(0)).toBe('hello');
    expect(network.getText(1)).toBe('');
    expect(network.getText(2)).toBe('');

    network.settleAndSyncAll();
    expect(network.getText(1)).toBe('hello');
    expect(network.getText(2)).toBe('hello');
  });
});
