'use client';

import { useSyncExternalStore } from 'react';
import { tallyPollVotes } from '@/src/dsl/pollCompiler';
import { usePollEnvironment } from './PollContext';

type Props = {
  pollId: string;
  question: string;
  options: string[];
};

// Used when there is no live document (signed out): nothing to subscribe to, nothing changes.
const noSubscription = () => () => {};
const noVersion = () => 0;

// Task 4 Part 2: what a pollBlock node looks like on screen. Editors vote by clicking an option;
// results appear only once they have voted. Viewers cannot vote, so they see the results.
export function PollWidget({ pollId, question, options }: Props) {
  const { collab, userId, canVote } = usePollEnvironment();

  // Re-draw this widget whenever any vote changes (ours or someone else's), and only then.
  useSyncExternalStore(
    collab ? collab.subscribeVotes : noSubscription,
    collab ? collab.getVotesVersion : noVersion,
    noVersion,
  );

  const tally = collab
    ? tallyPollVotes(collab.votes, { pollId, options }, userId?.toString())
    : { totalVotes: 0, countsByOption: {} as Record<string, number>, userVote: undefined };

  const hasVoted = tally.userVote !== undefined;
  // Editors see results after voting; viewers can never vote, so they always see them.
  const showResults = hasVoted || !canVote;

  let message: string;
  if (!collab) message = 'Sign in to vote.';
  else if (!canVote) message = 'Only editors can vote.';
  else if (!hasVoted) message = 'Vote to see the results.';
  else message = `You voted for "${tally.userVote}". Click it again to withdraw your vote.`;

  return (
    <section className="poll-block" aria-label={`Poll: ${question}`} data-testid="poll-block">
      <p className="poll-question">{question}</p>
      <ul>
        {options.map((option) => {
          const count = tally.countsByOption[option] ?? 0;
          const percent = tally.totalVotes ? Math.round((count / tally.totalVotes) * 100) : 0;
          const chosen = tally.userVote === option;
          return (
            <li key={option}>
              <button
                type="button"
                disabled={!canVote}
                aria-pressed={chosen}
                onClick={() => {
                  if (collab && userId !== undefined) collab.vote(pollId, userId, option);
                }}
              >
                {chosen ? '✓ ' : ''}
                {option}
              </button>
              {showResults && (
                <span className="poll-result">
                  {count} {count === 1 ? 'vote' : 'votes'} ({percent}%)
                </span>
              )}
            </li>
          );
        })}
      </ul>
      <p className="poll-footer">
        {showResults && `${tally.totalVotes} ${tally.totalVotes === 1 ? 'vote' : 'votes'} · `}
        {message}
      </p>
    </section>
  );
}
