import type { Root } from 'mdast';
import type {
  CompileContext,
  Extension as FromMarkdownExtension,
  Token,
} from 'mdast-util-from-markdown';
import type { Processor } from 'unified';
import { visit } from 'unist-util-visit';
import { PollToken, pollSyntax } from './syntax';

/**
 * The custom node the parser puts in the tree for every :::poll block. It is a leaf: the question
 * and options are plain strings, never Markdown, so nothing in them can become HTML.
 */
export interface PollBlock {
  type: 'pollBlock';
  question: string;
  options: string[];
  /** Stable id of this poll within the document; votes are stored under it. Set by remarkPoll. */
  pollId: string;
  position?: import('unist').Position;
  data?: import('mdast').Data;
}

declare module 'mdast' {
  interface RootContentMap {
    pollBlock: PollBlock;
  }
  interface BlockContentMap {
    pollBlock: PollBlock;
  }
}

/** Longest question or option kept; longer text is cut so a pasted essay cannot flood the UI. */
export const MAX_POLL_TEXT = 300;
/** Most options kept per poll. */
export const MAX_POLL_OPTIONS = 20;

const clip = (text: string) => text.trim().slice(0, MAX_POLL_TEXT);

/** `\"` → `"` and `\\` → `\`; any other backslash stays as typed. */
export const unescapeQuestion = (raw: string) => raw.replace(/\\(["\\])/g, '$1');

function current(context: CompileContext): PollBlock {
  return context.stack[context.stack.length - 1] as unknown as PollBlock;
}

/*
 * The tree-building half: turns the tokens from syntax.ts into one pollBlock node. Each handler
 * runs when the tokenizer enters or exits a token, with the exact source slice of that token.
 */
export function pollFromMarkdown(): FromMarkdownExtension {
  return {
    enter: {
      [PollToken.block](this: CompileContext, token: Token) {
        const node: PollBlock = { type: 'pollBlock', question: '', options: [], pollId: '' };
        this.enter(node as never, token);
      },
    },
    exit: {
      [PollToken.questionValue](this: CompileContext, token: Token) {
        current(this).question = clip(unescapeQuestion(this.sliceSerialize(token)));
      },
      [PollToken.optionValue](this: CompileContext, token: Token) {
        const node = current(this);
        const option = clip(this.sliceSerialize(token));
        // The same label twice would be one vote target shown twice; keep the first.
        if (option && !node.options.includes(option) && node.options.length < MAX_POLL_OPTIONS)
          node.options.push(option);
      },
      [PollToken.block](this: CompileContext, token: Token) {
        this.exit(token);
      },
    },
  };
}

/** FNV-1a, 32 bit: a short, stable, dependency-free hash of the question. */
function hash(text: string) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

/**
 * Poll ids come from the question, plus a counter for repeated questions. Every client derives
 * the same id from the same text without talking to anyone, and the id survives edits anywhere
 * else in the document (a position-based id would shift whenever a poll is added above).
 * Changing the question starts a fresh poll, which is what a different question should do.
 */
export function assignPollIds(tree: Root) {
  const seen = new Map<string, number>();
  visit(tree, 'pollBlock', (node: PollBlock) => {
    const base = hash(node.question);
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    node.pollId = n === 0 ? base : `${base}-${n}`;
  });
}

type Data = {
  micromarkExtensions?: unknown[];
  fromMarkdownExtensions?: unknown[];
};

/**
 * The unified/remark plugin: registers the tokenizer and the tree builder with remark-parse, and
 * numbers the polls once the tree is built. Use it like any other remark plugin.
 */
export function remarkPoll(this: Processor) {
  const data = this.data() as Data;
  (data.micromarkExtensions ??= []).push(pollSyntax());
  (data.fromMarkdownExtensions ??= []).push(pollFromMarkdown());
  return (tree: Root) => assignPollIds(tree);
}
