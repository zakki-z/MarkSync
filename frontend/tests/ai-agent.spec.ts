import { expect, test } from '@playwright/test';
import * as Y from 'yjs';
import {
  formatAuditCallouts,
  formatPollBlock,
  injectAgentMarkdown,
  validateAuditPayload,
  validatePollPayload,
} from '../src/ai/agent';
import { compileMarkdownToAst, extractPollsFromAst } from '../src/dsl/pollCompiler';

test.describe('Task 5 AI Agent structured validation and CRDT injection', () => {
  test('validates poll output, sanitises DSL characters, and formats Task 4 syntax', () => {
    const validated = validatePollPayload({
      found: true,
      summary: 'Detected database choice debate.',
      question: 'Which "database" should we ::: adopt?\nNext line',
      options: ['PostgreSQL', 'MongoDB', 'postgresql', '  Redis :::  '],
    });

    expect(validated.found).toBe(true);
    expect(validated.question).toBe("Which 'database' should we adopt? Next line");
    expect(validated.options).toEqual(['PostgreSQL', 'MongoDB', 'Redis']);

    const block = formatPollBlock(validated);
    expect(block).toBe(
      ':::poll "Which \'database\' should we adopt? Next line"\n- PostgreSQL\n- MongoDB\n- Redis\n:::',
    );
    // What the agent writes must parse back to the same poll.
    const [poll] = extractPollsFromAst(compileMarkdownToAst(block!));
    expect(poll?.question).toBe(validated.question);
    expect(poll?.options).toEqual(validated.options);
  });

  test('rejects malformed or insufficient poll payloads before state injection', () => {
    expect(() => validatePollPayload('Sure! Here is your poll:')).toThrow();
    expect(() =>
      validatePollPayload({
        found: true,
        summary: 'Only one option',
        question: 'Pick one',
        options: ['Only option'],
      }),
    ).toThrow();
  });

  test('validates semantic audit findings and formats Markdown warning callouts', () => {
    const clean = validateAuditPayload({ summary: 'No issues found.', findings: [] });
    expect(formatAuditCallouts(clean)).toBeNull();

    const risky = validateAuditPayload({
      summary: 'Found one high-severity issue.',
      findings: [
        {
          severity: 'high',
          category: 'Secrets/PII',
          excerpt: 'AKIA...REDACTED',
          warning: 'Possible AWS access key committed in plain text.',
          suggestion: 'Rotate the key and store it in environment variables.',
        },
      ],
    });

    const callout = formatAuditCallouts(risky);
    expect(callout).toContain('> **[AI Semantic Audit]** Found one high-severity issue.');
    expect(callout).toContain('**[HIGH · Secrets/PII]**');
    expect(callout).toContain('`AKIA...REDACTED`');
  });

  test('injects formatted Markdown atomically into Yjs CRDT state and converges replicas', () => {
    const docA = new Y.Doc();
    const docB = new Y.Doc();
    const textA = docA.getText('content');
    const textB = docB.getText('content');

    textA.insert(0, '# Meeting Notes\n\nShould we deploy on Friday or Monday?');
    Y.applyUpdate(docB, Y.encodeStateAsUpdate(docA));

    const pollBlock = formatPollBlock(
      validatePollPayload({
        found: true,
        summary: 'Detected deployment day debate.',
        question: 'When should we deploy?',
        options: ['Friday', 'Monday'],
      }),
    );
    expect(pollBlock).not.toBeNull();

    const injected = injectAgentMarkdown(docA, textA, pollBlock!);
    expect(injected).toBe(true);

    Y.applyUpdate(docB, Y.encodeStateAsUpdate(docA));
    expect(textB.toString()).toBe(textA.toString());
    expect(textB.toString()).toContain(':::poll "When should we deploy?"\n- Friday\n- Monday\n:::');
  });
});
