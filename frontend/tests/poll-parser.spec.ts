import { expect, test } from '@playwright/test';
import type { Root, RootContent } from 'mdast';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import remarkGfm from 'remark-gfm';
import remarkParse from 'remark-parse';
import { unified } from 'unified';
import * as Y from 'yjs';
import { castVote, POLL_VOTES_FIELD, tallyPoll, voteKey } from '../src/collab/pollVotes';
import { MarkdownPreview } from '../src/MarkdownPreview';
import { remarkPoll, type PollBlock } from '../src/markdown/poll/remark-poll';

/** Parses with exactly the plugins the preview uses and returns the finished tree. */
function parse(markdown: string): Root {
  const processor = unified().use(remarkParse).use(remarkGfm).use(remarkPoll);
  return processor.runSync(processor.parse(markdown)) as Root;
}

const types = (nodes: RootContent[]) => nodes.map((node) => node.type);
const polls = (tree: Root): PollBlock[] => {
  const found: PollBlock[] = [];
  const walk = (node: { type: string; children?: unknown[] }) => {
    if (node.type === 'pollBlock') found.push(node as unknown as PollBlock);
    for (const child of node.children ?? []) walk(child as typeof node);
  };
  walk(tree);
  return found;
};

const BRIEF = ':::poll "What should our backend be?"\n- Node.js\n- Go\n- Python\n:::';

test.describe(':::poll tokenizer and AST', () => {
  test('the example from the brief becomes one pollBlock node with its question and options', () => {
    const tree = parse(BRIEF);
    expect(types(tree.children)).toEqual(['pollBlock']);
    const [poll] = polls(tree);
    expect(poll).toMatchObject({
      type: 'pollBlock',
      question: 'What should our backend be?',
      options: ['Node.js', 'Go', 'Python'],
    });
    expect(poll.pollId).toMatch(/^[a-z0-9]+$/);
    // The node knows where it came from, like every other mdast node.
    expect(poll.position?.start).toMatchObject({ line: 1, column: 1 });
    expect(poll.position?.end).toMatchObject({ line: 5, column: 4 });
  });

  test('sits between ordinary Markdown without disturbing it', () => {
    const tree = parse(`# Title\n\nIntro **bold**.\n\n${BRIEF}\nAfter the poll.\n\n- a list`);
    expect(types(tree.children)).toEqual([
      'heading',
      'paragraph',
      'pollBlock',
      'paragraph',
      'list',
    ]);
  });

  test('accepts *, + and - markers, indentation, blank lines and escaped quotes', () => {
    const [poll] = polls(
      parse(':::poll "Is \\"this\\" ok?"  \n  * Yes\n\n+ No\n- \n-   Maybe  \n:::'),
    );
    expect(poll.question).toBe('Is "this" ok?');
    expect(poll.options).toEqual(['Yes', 'No', 'Maybe']);
  });

  test('works inside a quote and inside a list item (nested Markdown)', () => {
    const quoted = parse('> :::poll "In a quote"\n> - a\n> - b\n> :::');
    expect(polls(quoted).map((p) => p.question)).toEqual(['In a quote']);
    expect(types(quoted.children)).toEqual(['blockquote']);
    const listed = parse('- item\n\n  :::poll "In a list"\n  - a\n  :::');
    expect(polls(listed).map((p) => p.question)).toEqual(['In a list']);
  });

  test('can follow a paragraph directly, like a fenced code block can', () => {
    expect(types(parse(`Some text\n${BRIEF}`).children)).toEqual(['paragraph', 'pollBlock']);
  });

  test('a poll that is still being typed stays plain text and swallows nothing', () => {
    // No closing fence yet: the rest of the document must not disappear into the poll.
    const tree = parse(':::poll "Unfinished"\n- a\n- b\n\n# Next section');
    expect(polls(tree)).toHaveLength(0);
    expect(types(tree.children)).toEqual(['paragraph', 'heading']);
  });

  test('is not a poll: wrong fence, wrong name, no quotes, stray text, no options', () => {
    const notPolls = [
      '::::poll "Four colons"\n- a\n:::',
      ':::pollster "Other name"\n- a\n:::',
      ':::poll No quotes\n- a\n:::',
      ':::poll ""\n- a\n:::',
      ':::poll "Text after" extra\n- a\n:::',
      ':::poll "Stray line"\n- a\nnot an option\n:::',
      ':::poll "No options"\n:::',
      ':::poll "Marker without space"\n-a\n:::',
      '> :::poll "Lazy line leaves the quote"\n> - a\n- b\n:::',
    ];
    for (const markdown of notPolls) expect(polls(parse(markdown)), markdown).toHaveLength(0);
  });

  test('inside a code block it is code, not a poll', () => {
    const tree = parse('```\n' + BRIEF + '\n```');
    expect(types(tree.children)).toEqual(['code']);
  });

  test('duplicate options are kept once; same question twice gets two distinct ids', () => {
    const tree = parse(':::poll "Same"\n- a\n- a\n- b\n:::\n\n:::poll "Same"\n- a\n:::');
    const [first, second] = polls(tree);
    expect(first.options).toEqual(['a', 'b']);
    expect(first.pollId).not.toBe(second.pollId);
  });

  test('poll ids are stable when the document changes around the poll', () => {
    const alone = polls(parse(BRIEF))[0].pollId;
    const moved = polls(parse(`# New heading\n\nNew paragraph.\n\n${BRIEF}`))[0].pollId;
    expect(moved).toBe(alone);
  });
});

test.describe('rendering', () => {
  test('a pollBlock renders as a voting widget with one button per option', () => {
    const html = renderToStaticMarkup(createElement(MarkdownPreview, { markdown: BRIEF }));
    expect(html).toContain('data-testid="poll-block"');
    expect(html).toContain('What should our backend be?');
    expect(html.match(/<button/g)).toHaveLength(3);
    // Without a live document (signed out) the buttons are shown but cannot be used.
    expect(html).toContain('disabled=""');
    expect(html).toContain('Sign in to vote.');
  });

  test('HTML in a question or option is shown as text, never run', () => {
    const html = renderToStaticMarkup(
      createElement(MarkdownPreview, {
        markdown: ':::poll "<img src=x onerror=alert(1)>"\n- <script>alert(2)</script>\n:::',
      }),
    );
    expect(html).not.toContain('<img');
    expect(html).not.toContain('<script');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
  });

  test('ordinary Markdown still renders, and unsafe links are dropped', () => {
    const html = renderToStaticMarkup(
      createElement(MarkdownPreview, {
        markdown:
          '# Hi\n\n**bold** [ok](https://example.com) [bad](javascript:alert(1))\n\n<b>raw</b>',
      }),
    );
    expect(html).toContain('<h1>Hi</h1>');
    expect(html).toContain('<strong>bold</strong>');
    expect(html).toContain('href="https://example.com"');
    expect(html).not.toContain('javascript:');
    expect(html).not.toContain('<b>raw</b>');
  });
});

test.describe('vote state (Y.Map of user id → option)', () => {
  const OPTIONS = ['Node.js', 'Go', 'Python'];

  test('one vote per user: voting again changes it, clicking the same option withdraws it', () => {
    const doc = new Y.Doc();
    const votes = doc.getMap(POLL_VOTES_FIELD);
    castVote(doc, 'p1', 7, 'Go');
    castVote(doc, 'p1', 7, 'Python');
    expect(votes.toJSON()).toEqual({ [voteKey('p1', 7)]: 'Python' });
    expect(tallyPoll(votes, 'p1', OPTIONS, 7)).toEqual({
      counts: [0, 0, 1],
      total: 1,
      mine: 'Python',
    });
    castVote(doc, 'p1', 7, 'Python');
    expect(votes.size).toBe(0);
  });

  test('concurrent votes from different users all count, in any delivery order', () => {
    const replicas = [1, 2, 3].map(() => new Y.Doc());
    castVote(replicas[0], 'p1', 1, 'Go');
    castVote(replicas[1], 'p1', 2, 'Go');
    castVote(replicas[2], 'p1', 3, 'Python');
    const updates = replicas.map((doc) => Y.encodeStateAsUpdate(doc));
    // Deliver to two fresh replicas in opposite orders.
    const a = new Y.Doc();
    const b = new Y.Doc();
    for (const update of updates) Y.applyUpdate(a, update);
    for (const update of [...updates].reverse()) Y.applyUpdate(b, update);
    for (const doc of [a, b])
      expect(tallyPoll(doc.getMap(POLL_VOTES_FIELD), 'p1', OPTIONS)).toMatchObject({
        counts: [0, 2, 1],
        total: 3,
      });
  });

  test('the same user voting in two tabs at once ends with one vote everywhere', () => {
    const tab1 = new Y.Doc();
    const tab2 = new Y.Doc();
    castVote(tab1, 'p1', 7, 'Go');
    castVote(tab2, 'p1', 7, 'Python');
    Y.applyUpdate(tab1, Y.encodeStateAsUpdate(tab2));
    Y.applyUpdate(tab2, Y.encodeStateAsUpdate(tab1));
    const t1 = tallyPoll(tab1.getMap(POLL_VOTES_FIELD), 'p1', OPTIONS, 7);
    const t2 = tallyPoll(tab2.getMap(POLL_VOTES_FIELD), 'p1', OPTIONS, 7);
    expect(t1.total).toBe(1);
    expect(t2).toEqual(t1);
  });

  test('votes are stored by label: reordering options keeps them, removed options stop counting', () => {
    const doc = new Y.Doc();
    castVote(doc, 'p1', 1, 'Go');
    castVote(doc, 'p1', 2, 'Python');
    const votes = doc.getMap(POLL_VOTES_FIELD);
    expect(tallyPoll(votes, 'p1', ['Python', 'Go']).counts).toEqual([1, 1]);
    expect(tallyPoll(votes, 'p1', ['Go', 'Rust'])).toMatchObject({ counts: [1, 0], total: 1 });
  });

  test('votes never touch the Markdown text', () => {
    const doc = new Y.Doc();
    doc.getText('content').insert(0, BRIEF);
    castVote(doc, 'p1', 1, 'Go');
    expect(doc.getText('content').toString()).toBe(BRIEF);
  });
});
