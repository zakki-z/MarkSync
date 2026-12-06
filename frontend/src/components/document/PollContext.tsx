'use client';

import { createContext, useContext } from 'react';
import type { DocumentCollaboration } from '@/src/collab/DocumentCollaboration';

/**
 * What a poll widget needs from the page around the preview: the live document (for the votes)
 * and who is voting. Kept out of the Markdown pipeline so a vote never re-parses the text.
 */
export type PollEnvironment = {
  collab?: DocumentCollaboration;
  /** The signed-in account; votes are keyed by it. */
  userId?: number;
  /** Synced with the server, so the counts shown are real and a click will be sent. */
  live: boolean;
};

export const PollContext = createContext<PollEnvironment>({ live: false });

export const usePollEnvironment = () => useContext(PollContext);
