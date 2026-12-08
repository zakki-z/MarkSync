'use client';

import { createContext, useContext } from 'react';
import type { DocumentCollaboration } from '@/src/collab/DocumentCollaboration';

/** What a poll widget needs from the page around it. */
export type PollEnvironment = {
  /** The live shared document; the votes are stored in it. Undefined when signed out. */
  collab?: DocumentCollaboration;
  /** The signed-in user's id. Votes are saved under it, so each person has one vote. */
  userId?: number;
  /** True only for editors whose document has synced with the server. */
  canVote: boolean;
};


export const PollContext = createContext<PollEnvironment>({ canVote: false });


export function usePollEnvironment(): PollEnvironment {
  return useContext(PollContext);
}