'use client';

import { memo, useMemo, useSyncExternalStore } from 'react';
import { Check, Vote } from 'lucide-react';
import { tallyPoll, type PollTally } from '@/src/collab/pollVotes';
import { cn } from '@/src/lib/utils';
import { usePollEnvironment } from './PollContext';

type Props = {
  'data-poll-id'?: string;
  'data-question'?: string;
  'data-options'?: string;
};

const noSubscription = () => () => undefined;
const noVersion = () => 0;

function parseOptions(raw: string | undefined): string[] {
  try {
    const value: unknown = JSON.parse(raw ?? '[]');
    return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
  } catch {
    return [];
  }
}

/**
 * The renderer for the custom pollBlock node: a voting widget instead of text. It subscribes to
 * the document's votes by itself, so a vote re-renders this widget only, never the whole preview,
 * and typing elsewhere does not recount the votes.
 */
export const PollBlockView = memo(function PollBlockView(props: Props) {
  const pollId = props['data-poll-id'] ?? '';
  const question = props['data-question'] ?? '';
  const optionsJson = props['data-options'];
  const options = useMemo(() => parseOptions(optionsJson), [optionsJson]);
  const { collab, userId, live } = usePollEnvironment();

  const version = useSyncExternalStore(
    collab ? collab.subscribeVotes : noSubscription,
    collab ? collab.getVotesVersion : noVersion,
    noVersion,
  );
  const tally: PollTally = useMemo(
    () =>
      collab
        ? tallyPoll(collab.votes, pollId, options, userId)
        : { counts: options.map(() => 0), total: 0 },
    // `version` changes whenever any vote changes, which is when the tally must be recounted.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [collab, pollId, options, userId, version],
  );

  const canVote = !!collab && userId !== undefined && live;
  const hint = !collab
    ? 'Sign in to vote.'
    : !live
      ? 'Connecting…'
      : tally.mine
        ? 'Click your choice again to withdraw your vote.'
        : 'One vote per person. You can change it later.';

  return (
    <section
      className="poll-block my-5 rounded-2xl border border-[var(--panel-border)] bg-[var(--panel)] p-4"
      aria-label={`Poll: ${question}`}
      data-testid="poll-block"
    >
      <header className="mb-3 flex items-start gap-2">
        <Vote className="mt-0.5 size-4 shrink-0 text-[var(--accent-text)]" aria-hidden />
        <h3 className="m-0 text-[15px] font-semibold leading-snug text-[var(--foreground)]">
          {question}
        </h3>
      </header>
      <ul className="m-0 flex list-none flex-col gap-2 p-0" role="list">
        {options.map((option, i) => {
          const count = tally.counts[i] ?? 0;
          const share = tally.total ? Math.round((count / tally.total) * 100) : 0;
          const chosen = tally.mine === option;
          return (
            <li key={option} className="m-0 p-0">
              <button
                type="button"
                disabled={!canVote}
                aria-pressed={chosen}
                onClick={() =>
                  collab && userId !== undefined && collab.vote(pollId, userId, option)
                }
                className={cn(
                  'relative flex w-full items-center gap-3 overflow-hidden rounded-xl border px-3 py-2 text-left text-sm transition-colors',
                  'disabled:cursor-not-allowed disabled:opacity-70',
                  chosen
                    ? 'border-[var(--accent-ring)] text-[var(--foreground)]'
                    : 'border-[var(--panel-border)] text-[var(--foreground-secondary)] enabled:hover:border-[var(--accent-ring)]',
                )}
              >
                <span
                  aria-hidden
                  className="absolute inset-y-0 left-0 bg-[var(--accent-tint)] transition-[width] duration-300"
                  style={{ width: `${share}%` }}
                />
                <span className="relative flex size-4 shrink-0 items-center justify-center">
                  {chosen && <Check className="size-4 text-[var(--accent-text)]" aria-hidden />}
                </span>
                <span className="relative min-w-0 flex-1 truncate">{option}</span>
                <span className="relative shrink-0 tabular-nums text-[var(--muted-foreground)]">
                  {count} · {share}%
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      <footer className="mt-3 flex flex-wrap justify-between gap-2 text-xs text-[var(--muted-foreground)]">
        <span>
          {tally.total} {tally.total === 1 ? 'vote' : 'votes'}
        </span>
        <span>{hint}</span>
      </footer>
    </section>
  );
});
