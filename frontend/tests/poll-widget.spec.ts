import { expect, test } from '@playwright/test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import * as Y from 'yjs';
import { DocumentCollaboration } from '../src/collab/DocumentCollaboration';
import { PollContext, type PollEnvironment } from '../src/components/document/PollContext';
import { PollWidget } from '../src/components/document/PollWidget';
import { MarkdownPreview } from '../src/MarkdownPreview';
import { compileMarkdownToAst, extractPollsFromAst } from '../src/dsl/pollCompiler';

// Task 4 Part 2: our renderer, the vote() function and the poll widget.
// These run without a browser: React is rendered to an HTML string.

const POLL = ':::poll "What should our backend be?"\n- Node.js\n- Go\n- Python\n:::';
const OPTIONS = ['Node.js', 'Go', 'Python'];

// A collaboration object that never connects; enough to store and count votes.
function offlineCollab() {
  return new DocumentCollaboration({
    documentId: 1,
    createSocket: () => {
      throw new Error('not used in these tests');
    },
  });
}

// Renders one poll widget with the given environment (who is looking, can they vote).
function renderPoll(environment: PollEnvironment) {
  return renderToStaticMarkup(
    createElement(
      PollContext.Provider,
      { value: environment },
      createElement(PollWidget, { pollId: 'poll_1', question: 'Backend?', options: OPTIONS }),
    ),
  );
}

test.describe('renderer', () => {
  test('a :::poll block becomes a poll widget with one button per option', () => {
    const html = renderToStaticMarkup(createElement(MarkdownPreview, { markdown: POLL }));
    expect(html).toContain('data-testid="poll-block"');
    expect(html).toContain('What should our backend be?');
    expect(html.match(/<button/g)).toHaveLength(3);
  });

  test('the "- " list marker is not part of the option', () => {
    const [poll] = extractPollsFromAst(compileMarkdownToAst(POLL));
    expect(poll?.options).toEqual(OPTIONS);
    const [bare] = extractPollsFromAst(compileMarkdownToAst(':::poll "Q?"\nA\n* B\n+ C\n-D\n:::'));
    expect(bare?.options).toEqual(['A', 'B', 'C', '-D']);
  });

  test('normal Markdown still renders around the poll', () => {
    const html = renderToStaticMarkup(
      createElement(MarkdownPreview, { markdown: `# Title\n\nSome **bold** text.\n\n${POLL}` }),
    );
    expect(html).toContain('<h1>Title</h1>');
    expect(html).toContain('<strong>bold</strong>');
    expect(html).toContain('data-testid="poll-block"');
  });

  test('HTML is shown as text and unsafe links are not links', () => {
    const html = renderToStaticMarkup(
      createElement(MarkdownPreview, {
        markdown:
          '<script>alert(1)</script>\n\n[bad](javascript:alert(1)) [ok](https://example.com)',
      }),
    );
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('href="javascript:');
    expect(html).toContain('href="https://example.com"');
  });
});

test.describe('vote()', () => {
  test('one vote per person: voting again replaces it, clicking it again withdraws it', () => {
    const collab = offlineCollab();
    collab.vote('poll_1', 7, 'Go');
    collab.vote('poll_1', 7, 'Python');
    expect(collab.votes.toJSON()).toEqual({ 'poll_1::7': 'Python' });
    collab.vote('poll_1', 7, 'Python');
    expect(collab.votes.toJSON()).toEqual({});
    collab.dispose();
  });

  test('two people voting at the same time both count, on both screens', () => {
    const ada = offlineCollab();
    const bob = offlineCollab();
    ada.vote('poll_1', 1, 'Go');
    bob.vote('poll_1', 2, 'Python');
    // Exchange the changes, as the server would.
    Y.applyUpdate(ada.doc, Y.encodeStateAsUpdate(bob.doc));
    Y.applyUpdate(bob.doc, Y.encodeStateAsUpdate(ada.doc));
    const expected = { 'poll_1::1': 'Go', 'poll_1::2': 'Python' };
    expect(ada.votes.toJSON()).toEqual(expected);
    expect(bob.votes.toJSON()).toEqual(expected);
    ada.dispose();
    bob.dispose();
  });

  test('voting never changes the Markdown text', () => {
    const collab = offlineCollab();
    collab.text.insert(0, POLL);
    collab.vote('poll_1', 7, 'Go');
    expect(collab.text.toString()).toBe(POLL);
    collab.dispose();
  });
});

test.describe('poll widget', () => {
  test('an editor who has not voted sees no results', () => {
    const collab = offlineCollab();
    collab.vote('poll_1', 8, 'Go'); // someone else voted
    const html = renderPoll({ collab, userId: 7, canVote: true });
    expect(html).not.toContain('(100%)');
    expect(html).toContain('Vote to see the results.');
    collab.dispose();
  });

  test('after voting the editor sees the results and their choice', () => {
    const collab = offlineCollab();
    collab.vote('poll_1', 8, 'Go');
    collab.vote('poll_1', 7, 'Python');
    const html = renderPoll({ collab, userId: 7, canVote: true });
    expect(html).toContain('1 vote (50%)');
    expect(html).toContain('aria-pressed="true"');
    expect(html).toContain('You voted for &quot;Python&quot;');
    collab.dispose();
  });

  test('withdrawing hides the results again', () => {
    const collab = offlineCollab();
    collab.vote('poll_1', 7, 'Go');
    collab.vote('poll_1', 7, 'Go');
    expect(renderPoll({ collab, userId: 7, canVote: true })).toContain('Vote to see the results.');
    collab.dispose();
  });

  test('a viewer cannot vote but sees the results', () => {
    const collab = offlineCollab();
    collab.vote('poll_1', 8, 'Go');
    const html = renderPoll({ collab, userId: 9, canVote: false });
    expect(html).toContain('1 vote (100%)');
    expect(html).toContain('Only editors can vote.');
    expect(html.match(/disabled=""/g)).toHaveLength(3);
    collab.dispose();
  });
});
