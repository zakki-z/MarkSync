import type { Data, Root, RootContent } from 'mdast';
import type {
  CompileContext,
  Extension as FromMarkdownExtension,
  Token,
} from 'mdast-util-from-markdown';
import type { Code, Construct, Extension as MicromarkExtension, State } from 'micromark-util-types';
import remarkParse from 'remark-parse';
import { unified, type Plugin } from 'unified';
import type * as Y from 'yjs';

// 1. AST Node & Token Type Augmentations

export type AstPosition = Root['position'];

export interface PollBlockNode {
  type: 'pollBlock';
  pollId: string;
  question: string;
  options: string[];
  data?: Data;
  position?: AstPosition;
}

declare module 'mdast' {
  interface RootContentMap {
    pollBlock: PollBlockNode;
  }
  interface BlockContentMap {
    pollBlock: PollBlockNode;
  }
}

declare module 'micromark-util-types' {
  interface TokenTypeMap {
    pollBlock: 'pollBlock';
    pollFenceOpen: 'pollFenceOpen';
    pollHeaderEnd: 'pollHeaderEnd';
    pollFenceClose: 'pollFenceClose';
    pollQuestion: 'pollQuestion';
    pollOptionPrefix: 'pollOptionPrefix';
    pollOption: 'pollOption';
  }
}

// 2. Character Code Helpers (Micromark Stream Conventions)

const CODE_COLON = 58; // ':'
const CODE_QUOTE = 34; // '"'
const CODE_BACKSLASH = 92; // '\\'
const CODE_SPACE = 32; // ' '
const CODE_DASH = 45; // '-'
const CODE_ASTERISK = 42; // '*'
const CODE_PLUS = 43; // '+'
const CODE_VIRTUAL_SPACE = -1; // micromark virtualSpace
const CODE_TAB = -2; // micromark horizontalTab
const CODE_CRLF = -3; // micromark carriageReturnLineFeed
const CODE_LF = -4; // micromark lineFeed
const CODE_CR = -5; // micromark carriageReturn
const POLL_KEYWORD_CODES = [112, 111, 108, 108] as const; // 'p', 'o', 'l', 'l'

function isHorizontalSpace(code: Code): boolean {
  return code === CODE_SPACE || code === CODE_TAB || code === CODE_VIRTUAL_SPACE;
}

function isLineEnding(code: Code): boolean {
  return code === CODE_CRLF || code === CODE_LF || code === CODE_CR;
}

function isLineEndingOrEof(code: Code): boolean {
  return code === null || isLineEnding(code);
}

// 3. Micromark Lexer / Tokenizer Extension (`::: poll "..." ... :::`)

const closingFenceConstruct: Construct = {
  name: 'pollFenceClose',
  tokenize(effects, ok, nok) {
    let colons = 0;

    const start: State = (code) => {
      if (isHorizontalSpace(code) || code === CODE_COLON) {
        effects.enter('pollFenceClose');
        return leadingSpaces(code);
      }
      return nok(code);
    };

    const leadingSpaces: State = (code) => {
      if (isHorizontalSpace(code)) {
        effects.consume(code);
        return leadingSpaces;
      }
      return consumeColons(code);
    };

    const consumeColons: State = (code) => {
      if (code === CODE_COLON) {
        colons++;
        if (colons > 3) {
          return nok(code);
        }
        effects.consume(code);
        return consumeColons;
      }
      if (colons !== 3) {
        return nok(code);
      }
      return trailingSpaces(code);
    };

    const trailingSpaces: State = (code) => {
      if (isHorizontalSpace(code)) {
        effects.consume(code);
        return trailingSpaces;
      }
      if (isLineEndingOrEof(code)) {
        effects.exit('pollFenceClose');
        return ok(code);
      }
      return nok(code);
    };

    return start;
  },
};

/** `-`, `*` or `+` followed by at least one space: the list marker in front of a poll option. */
const optionMarkerConstruct: Construct = {
  name: 'pollOptionMarker',
  partial: true,
  tokenize(effects, ok, nok) {
    const start: State = (code) => {
      if (code !== CODE_DASH && code !== CODE_ASTERISK && code !== CODE_PLUS) {
        return nok(code);
      }
      effects.enter('pollOptionPrefix');
      effects.consume(code);
      return requiredSpace;
    };

    const requiredSpace: State = (code) => {
      if (!isHorizontalSpace(code)) {
        return nok(code);
      }
      effects.consume(code);
      return moreSpaces;
    };

    const moreSpaces: State = (code) => {
      if (isHorizontalSpace(code)) {
        effects.consume(code);
        return moreSpaces;
      }
      effects.exit('pollOptionPrefix');
      return ok(code);
    };

    return start;
  },
};

const pollBlockConstruct: Construct = {
  name: 'pollBlock',
  concrete: true,
  tokenize(effects, ok, nok) {
    let openColons = 0;
    let keywordIndex = 0;
    let hasSpaceAfterKeyword = false;
    let escaped = false;
    let optionCount = 0;

    const start: State = (code) => {
      if (code !== CODE_COLON) {
        return nok(code);
      }
      effects.enter('pollBlock');
      effects.enter('pollFenceOpen');
      return consumeOpenColons(code);
    };

    const consumeOpenColons: State = (code) => {
      if (code === CODE_COLON) {
        openColons++;
        if (openColons > 3) {
          return nok(code);
        }
        effects.consume(code);
        return consumeOpenColons;
      }
      if (openColons !== 3) {
        return nok(code);
      }
      return spacesBeforeKeyword(code);
    };

    const spacesBeforeKeyword: State = (code) => {
      if (isHorizontalSpace(code)) {
        effects.consume(code);
        return spacesBeforeKeyword;
      }
      return matchKeyword(code);
    };

    const matchKeyword: State = (code) => {
      const expected = POLL_KEYWORD_CODES[keywordIndex];
      if (code !== expected) {
        return nok(code);
      }
      effects.consume(code);
      keywordIndex++;
      if (keywordIndex === POLL_KEYWORD_CODES.length) {
        return spacesAfterKeyword;
      }
      return matchKeyword;
    };

    const spacesAfterKeyword: State = (code) => {
      if (isHorizontalSpace(code)) {
        hasSpaceAfterKeyword = true;
        effects.consume(code);
        return spacesAfterKeyword;
      }
      if (!hasSpaceAfterKeyword || code !== CODE_QUOTE) {
        return nok(code);
      }
      // Include the opening quotation mark inside `pollFenceOpen`, then enter `pollQuestion`.
      effects.consume(code);
      effects.exit('pollFenceOpen');
      return beforeQuestionContent;
    };

    const beforeQuestionContent: State = (code) => {
      // Reject empty questions (`""`) or line breaks before the closing quote.
      if (code === null || isLineEnding(code) || code === CODE_QUOTE) {
        return nok(code);
      }
      effects.enter('pollQuestion');
      return inQuestion(code);
    };

    const inQuestion: State = (code) => {
      if (code === null || isLineEnding(code)) {
        return nok(code);
      }
      if (escaped) {
        escaped = false;
        effects.consume(code);
        return inQuestion;
      }
      if (code === CODE_BACKSLASH) {
        escaped = true;
        effects.consume(code);
        return inQuestion;
      }
      if (code === CODE_QUOTE) {
        effects.exit('pollQuestion');
        return afterQuestion(code);
      }
      effects.consume(code);
      return inQuestion;
    };

    const afterQuestion: State = (code) => {
      if (code !== CODE_QUOTE) {
        return nok(code);
      }
      effects.enter('pollHeaderEnd');
      effects.consume(code);
      return headerTrailingSpaces;
    };

    const headerTrailingSpaces: State = (code) => {
      if (isHorizontalSpace(code)) {
        effects.consume(code);
        return headerTrailingSpaces;
      }
      effects.exit('pollHeaderEnd');
      if (isLineEnding(code)) {
        effects.enter('lineEnding');
        effects.consume(code);
        effects.exit('lineEnding');
        return lineStart;
      }
      return nok(code);
    };

    const lineStart: State = (code) => {
      if (code === null) {
        // Reached EOF without a closing `:::` fence.
        return nok(code);
      }
      return effects.attempt(closingFenceConstruct, afterClose, notClosingFence)(code);
    };

    const afterClose: State = (code) => {
      if (optionCount === 0) {
        return nok(code);
      }
      effects.exit('pollBlock');
      return ok(code);
    };

    const notClosingFence: State = (code) => {
      if (isHorizontalSpace(code)) {
        effects.enter('pollOptionPrefix');
        effects.consume(code);
        return consumeOptionPrefix;
      }
      return optionStart(code);
    };

    const consumeOptionPrefix: State = (code) => {
      if (isHorizontalSpace(code)) {
        effects.consume(code);
        return consumeOptionPrefix;
      }
      effects.exit('pollOptionPrefix');
      return optionStart(code);
    };

    // A list marker (`- Go`) is syntax, not part of the option; lines without one still parse.
    const optionStart: State = (code) =>
      effects.attempt(optionMarkerConstruct, optionContentStart, optionContentStart)(code);

    const optionContentStart: State = (code) => {
      if (code === null) {
        return nok(code);
      }
      if (isLineEnding(code)) {
        // Skip empty lines inside the poll block gracefully.
        effects.enter('lineEnding');
        effects.consume(code);
        effects.exit('lineEnding');
        return lineStart;
      }
      optionCount++;
      effects.enter('pollOption');
      effects.consume(code);
      return inOption;
    };

    const inOption: State = (code) => {
      if (code === null) {
        effects.exit('pollOption');
        return nok(code);
      }
      if (isLineEnding(code)) {
        effects.exit('pollOption');
        effects.enter('lineEnding');
        effects.consume(code);
        effects.exit('lineEnding');
        return lineStart;
      }
      effects.consume(code);
      return inOption;
    };

    return start;
  },
};

/** Returns the micromark syntax extension that registers `pollBlockConstruct` on `:`. */
export function pollMicromarkSyntax(): MicromarkExtension {
  return {
    flow: {
      [CODE_COLON]: pollBlockConstruct,
    },
  };
}

// 4. mdast-util-from-markdown Extension (Tokens -> `pollBlock` AST Node)

function unescapePollQuestion(raw: string): string {
  return raw.replace(/\\(["\\])/g, '$1').trim();
}

export function computeBasePollId(question: string, options: readonly string[]): string {
  const canonical = `${question.trim()}\u001f${options.map((opt) => opt.trim()).join('\u001e')}`;
  let hash = 0x811c9dc5;
  for (let i = 0; i < canonical.length; i++) {
    hash ^= canonical.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return `poll_${(hash >>> 0).toString(16).padStart(8, '0')}`;
}

function getCurrentPollNode(context: CompileContext): PollBlockNode | undefined {
  const top = context.stack[context.stack.length - 1];
  return top && top.type === 'pollBlock' ? top : undefined;
}

function enterPollBlock(this: CompileContext, token: Token): void {
  const node: PollBlockNode = {
    type: 'pollBlock',
    pollId: '',
    question: '',
    options: [],
  };
  this.enter(node, token);
}

function exitPollQuestion(this: CompileContext, token: Token): void {
  const poll = getCurrentPollNode(this);
  if (!poll) return;
  poll.question = unescapePollQuestion(this.sliceSerialize(token));
}

function exitPollOption(this: CompileContext, token: Token): void {
  const poll = getCurrentPollNode(this);
  if (!poll) return;
  const option = this.sliceSerialize(token).trim();
  if (option.length > 0) {
    poll.options.push(option);
  }
}

function exitPollBlock(this: CompileContext, token: Token): void {
  const poll = getCurrentPollNode(this);
  if (poll) {
    poll.pollId = computeBasePollId(poll.question, poll.options);
  }
  this.exit(token);
}

/** Returns the mdast-util-from-markdown extension that constructs `PollBlockNode`s. */
export function pollFromMarkdown(): FromMarkdownExtension {
  return {
    enter: {
      pollBlock: enterPollBlock,
    },
    exit: {
      pollQuestion: exitPollQuestion,
      pollOption: exitPollOption,
      pollBlock: exitPollBlock,
    },
  };
}

// 5. Unified / Remark Plugin & AST Compiler Pipeline

function disambiguatePollIds(tree: Root): void {
  const seenCounts = new Map<string, number>();

  const walk = (nodes: readonly RootContent[]): void => {
    for (const node of nodes) {
      if (node.type === 'pollBlock') {
        const baseId = node.pollId || computeBasePollId(node.question, node.options);
        const count = (seenCounts.get(baseId) ?? 0) + 1;
        seenCounts.set(baseId, count);
        node.pollId = count === 1 ? baseId : `${baseId}_${count}`;
      } else if ('children' in node && Array.isArray(node.children)) {
        walk(node.children as readonly RootContent[]);
      }
    }
  };

  walk(tree.children);
}

/**
 * Remark plugin that attaches both the custom micromark tokenizer and the mdast node builder
 * to a unified processor, plus runs the AST poll-ID disambiguation transform.
 */
export const remarkPollBlock: Plugin<[], Root> = function remarkPollBlock() {
  const data = this.data();
  const micromarkExtensions = data.micromarkExtensions ?? (data.micromarkExtensions = []);
  const fromMarkdownExtensions = data.fromMarkdownExtensions ?? (data.fromMarkdownExtensions = []);

  micromarkExtensions.push(pollMicromarkSyntax());
  fromMarkdownExtensions.push(pollFromMarkdown());

  return (tree: Root) => {
    disambiguatePollIds(tree);
  };
};

/** Pre-configured unified AST processor (Markdown + `::: poll` DSL -> mdast `Root`). */
const markdownPollProcessor = unified().use(remarkParse).use(remarkPollBlock);

export function compileMarkdownToAst(markdown: string): Root {
  const normalized = markdown.replace(/\r\n?/g, '\n');
  const tree = markdownPollProcessor.parse(normalized);
  markdownPollProcessor.runSync(tree);
  return tree;
}

/** Type guard for intercepting `pollBlock` nodes inside the Part 2 React AST renderer. */
export function isPollBlockNode(node: RootContent): node is PollBlockNode {
  return node.type === 'pollBlock';
}

/** Collects all `PollBlockNode`s in document order from a compiled AST (useful for tests/tooling). */
export function extractPollsFromAst(tree: Root): PollBlockNode[] {
  const polls: PollBlockNode[] = [];

  const walk = (nodes: readonly RootContent[]): void => {
    for (const node of nodes) {
      if (node.type === 'pollBlock') {
        polls.push(node);
      } else if ('children' in node && Array.isArray(node.children)) {
        walk(node.children as readonly RootContent[]);
      }
    }
  };

  walk(tree.children);
  return polls;
}

// 6. Yjs CRDT Vote State Contract (For Part 2 UI Integration & Real-Time Sync)

export const POLL_VOTES_FIELD = 'pollVotes';

const VOTE_KEY_SEPARATOR = '::';

export interface PollTally {
  totalVotes: number;
  countsByOption: Record<string, number>;
  userVote: string | undefined;
}

export function encodeVoteKey(pollId: string, userId: string): string {
  return `${pollId}${VOTE_KEY_SEPARATOR}${userId}`;
}

export function castPollVote(
  votesMap: Y.Map<string>,
  pollId: string,
  userId: string,
  option: string,
): void {
  const trimmedUserId = userId.trim();
  const trimmedOption = option.trim();
  if (!trimmedUserId) {
    throw new Error('Cannot cast a poll vote without an authenticated userId.');
  }
  if (!trimmedOption) {
    throw new Error('Cannot cast a poll vote for an empty option.');
  }
  votesMap.set(encodeVoteKey(pollId, trimmedUserId), trimmedOption);
}

export function tallyPollVotes(
  votesMap: Y.Map<string>,
  poll: Pick<PollBlockNode, 'pollId' | 'options'>,
  currentUserId?: string,
): PollTally {
  const countsByOption: Record<string, number> = {};
  const validOptions = new Set<string>();
  for (const option of poll.options) {
    countsByOption[option] = 0;
    validOptions.add(option);
  }

  const prefix = `${poll.pollId}${VOTE_KEY_SEPARATOR}`;
  let totalVotes = 0;
  let userVote: string | undefined;

  votesMap.forEach((selectedOption, key) => {
    if (!key.startsWith(prefix)) return;
    if (!validOptions.has(selectedOption)) return;

    countsByOption[selectedOption] = (countsByOption[selectedOption] ?? 0) + 1;
    totalVotes++;

    if (currentUserId && key === encodeVoteKey(poll.pollId, currentUserId)) {
      userVote = selectedOption;
    }
  });

  return { totalVotes, countsByOption, userVote };
}
