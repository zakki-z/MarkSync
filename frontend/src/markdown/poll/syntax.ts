import { markdownLineEnding, markdownSpace } from 'micromark-util-character';
import type {
  Code,
  Construct,
  Effects,
  Extension,
  State,
  TokenizeContext,
  TokenType,
} from 'micromark-util-types';

/** Registers the poll tokens with micromark's typings, the documented way for extensions. */
declare module 'micromark-util-types' {
  interface TokenTypeMap {
    pollBlock: 'pollBlock';
    pollFence: 'pollFence';
    pollFenceSequence: 'pollFenceSequence';
    pollFenceName: 'pollFenceName';
    pollQuestion: 'pollQuestion';
    pollQuestionMarker: 'pollQuestionMarker';
    pollQuestionValue: 'pollQuestionValue';
    pollOption: 'pollOption';
    pollOptionMarker: 'pollOptionMarker';
    pollOptionValue: 'pollOptionValue';
  }
}

/*
 * The lexer half of the :::poll block: a micromark *flow construct*. micromark calls it whenever a
 * line inside the flow (top level, or inside a quote or list item) starts with ':'. It reads the
 * characters one at a time and emits tokens; it never touches the source string as a whole, so
 * there is no regular expression run over the document and nothing is replaced before parsing.
 *
 * Grammar (one line each):
 *
 *   pollBlock  = open  *( blank | option )  close
 *   open       = ":::" "poll" 1*space DQUOTE question DQUOTE *space EOL
 *   question   = 1*( escaped / any char except DQUOTE, "\" and EOL )   ; \" and \\ are escapes
 *   option     = *space ( "-" / "*" / "+" ) [ 1*space text ] EOL
 *   close      = *space 3*":" *space ( EOL / EOF )
 *
 * Anything else inside the block (a plain line, a missing closing fence, a lazy line that falls
 * out of the enclosing quote) makes the construct fail. micromark then rewinds to the opening
 * line and parses the text as ordinary Markdown, so a half-typed poll is shown as the text it is
 * instead of swallowing the rest of the document. That matters in a live editor: while someone
 * is still typing the block, everyone sees plain text until the closing ::: arrives.
 */

const COLON = 58;
const QUOTE = 34;
const BACKSLASH = 92;
const DASH = 45;
const ASTERISK = 42;
const PLUS = 43;
const NAME = [112, 111, 108, 108]; // "poll"

/** Token names. They only exist between the tokenizer and the mdast handlers in from-markdown.ts. */
export const PollToken = {
  block: 'pollBlock',
  fence: 'pollFence',
  fenceSequence: 'pollFenceSequence',
  fenceName: 'pollFenceName',
  question: 'pollQuestion',
  questionMarker: 'pollQuestionMarker',
  questionValue: 'pollQuestionValue',
  option: 'pollOption',
  optionMarker: 'pollOptionMarker',
  optionValue: 'pollOptionValue',
  whitespace: 'whitespace',
  linePrefix: 'linePrefix',
  lineEnding: 'lineEnding',
} as const;

/** Is the next line part of the same container (not a lazy continuation of a quote)? */
const nonLazyContinuation: Construct = {
  partial: true,
  tokenize(this: TokenizeContext, effects: Effects, ok: State, nok: State): State {
    // Arrow functions keep `this`, the tokenizer context, which knows which lines are lazy.
    const lineStart: State = (code) => (this.parser.lazy[this.now().line] ? nok(code) : ok(code));
    return (code) => {
      if (code === null) return nok(code);
      effects.enter(PollToken.lineEnding);
      effects.consume(code);
      effects.exit(PollToken.lineEnding);
      return lineStart;
    };
  },
};

function tokenizePoll(this: TokenizeContext, effects: Effects, ok: State, nok: State): State {
  let fenceSize = 0;
  let nameIndex = 0;
  let questionLength = 0;
  let options = 0;

  /** Consumes a run of spaces or tabs as one token, then continues with `next`. */
  const spaces = (type: TokenType, next: State): State => {
    const inside: State = (code) => {
      if (markdownSpace(code)) {
        effects.consume(code);
        return inside;
      }
      effects.exit(type);
      return next(code);
    };
    return (code) => {
      if (!markdownSpace(code)) return next(code);
      effects.enter(type);
      return inside(code);
    };
  };

  // ---- opening line: :::poll "question" -------------------------------------------------------

  const start: State = (code) => {
    if (code !== COLON) return nok(code);
    effects.enter(PollToken.block);
    effects.enter(PollToken.fence);
    effects.enter(PollToken.fenceSequence);
    return openSequence(code);
  };

  const openSequence: State = (code) => {
    if (code === COLON && fenceSize < 3) {
      fenceSize++;
      effects.consume(code);
      return openSequence;
    }
    // Exactly three colons, so ::::poll is not a poll.
    if (fenceSize !== 3 || code !== NAME[0]) return nok(code);
    effects.exit(PollToken.fenceSequence);
    effects.enter(PollToken.fenceName);
    return name(code);
  };

  const name: State = (code) => {
    if (nameIndex < NAME.length) {
      if (code !== NAME[nameIndex]) return nok(code);
      nameIndex++;
      effects.consume(code);
      return name;
    }
    effects.exit(PollToken.fenceName);
    // At least one space between the name and the question: ":::pollster" is not a poll.
    if (!markdownSpace(code)) return nok(code);
    return spaces(PollToken.whitespace, questionStart)(code);
  };

  const questionStart: State = (code) => {
    if (code !== QUOTE) return nok(code);
    effects.enter(PollToken.question);
    effects.enter(PollToken.questionMarker);
    effects.consume(code);
    effects.exit(PollToken.questionMarker);
    effects.enter(PollToken.questionValue);
    return question;
  };

  const question: State = (code) => {
    if (code === null || markdownLineEnding(code)) return nok(code);
    if (code === QUOTE) {
      if (questionLength === 0) return nok(code);
      effects.exit(PollToken.questionValue);
      effects.enter(PollToken.questionMarker);
      effects.consume(code);
      effects.exit(PollToken.questionMarker);
      effects.exit(PollToken.question);
      return spaces(PollToken.whitespace, openEnd);
    }
    questionLength++;
    effects.consume(code);
    return code === BACKSLASH ? escaped : question;
  };

  /** After a backslash: the next character is part of the question, even a quote. */
  const escaped: State = (code) => {
    if (code === null || markdownLineEnding(code)) return nok(code);
    effects.consume(code);
    return question;
  };

  const openEnd: State = (code) => {
    // Nothing but spaces may follow the closing quote, and the block needs a body and a close.
    if (code === null || !markdownLineEnding(code)) return nok(code);
    effects.exit(PollToken.fence);
    return lineBreak(code);
  };

  // ---- body: option lines and blank lines, until the closing fence -----------------------------

  /** At a line ending inside the block: the next line must still belong to this container. */
  const lineBreak: State = (code) => effects.check(nonLazyContinuation, nextLine, nok)(code);

  const nextLine: State = (code) => {
    effects.enter(PollToken.lineEnding);
    effects.consume(code);
    effects.exit(PollToken.lineEnding);
    return spaces(PollToken.linePrefix, lineContent);
  };

  const lineContent: State = (code) => {
    if (code === null) return nok(code); // the document ended before the closing fence
    if (markdownLineEnding(code)) return lineBreak(code); // a blank line
    if (code === COLON) {
      fenceSize = 0;
      effects.enter(PollToken.fence);
      effects.enter(PollToken.fenceSequence);
      return closeSequence(code);
    }
    if (code === DASH || code === ASTERISK || code === PLUS) {
      effects.enter(PollToken.option);
      effects.enter(PollToken.optionMarker);
      effects.consume(code);
      effects.exit(PollToken.optionMarker);
      return optionAfterMarker;
    }
    return nok(code); // any other line means this is not a poll
  };

  const optionAfterMarker: State = (code) => {
    if (code === null || markdownLineEnding(code)) {
      // A bare "-" while the next option is being typed: an empty option, ignored later.
      effects.exit(PollToken.option);
      return lineContentEnd(code);
    }
    // "-Go" is not a list item in Markdown, so it is not an option either.
    if (!markdownSpace(code)) return nok(code);
    return spaces(PollToken.whitespace, optionValueStart)(code);
  };

  const optionValueStart: State = (code) => {
    if (code === null || markdownLineEnding(code)) {
      effects.exit(PollToken.option);
      return lineContentEnd(code);
    }
    effects.enter(PollToken.optionValue);
    options++;
    return optionValue(code);
  };

  const optionValue: State = (code) => {
    if (code === null || markdownLineEnding(code)) {
      effects.exit(PollToken.optionValue);
      effects.exit(PollToken.option);
      return lineContentEnd(code);
    }
    effects.consume(code);
    return optionValue;
  };

  const lineContentEnd: State = (code) => (code === null ? nok(code) : lineBreak(code));

  // ---- closing line: ::: -----------------------------------------------------------------------

  const closeSequence: State = (code) => {
    if (code === COLON) {
      fenceSize++;
      effects.consume(code);
      return closeSequence;
    }
    if (fenceSize < 3) return nok(code);
    effects.exit(PollToken.fenceSequence);
    return spaces(PollToken.whitespace, closeEnd)(code);
  };

  const closeEnd: State = (code: Code) => {
    if (code !== null && !markdownLineEnding(code)) return nok(code);
    // A poll needs something to vote on.
    if (options === 0) return nok(code);
    effects.exit(PollToken.fence);
    effects.exit(PollToken.block);
    return ok(code);
  };

  return start;
}

/** The construct itself. `concrete` stops lazy lines and other constructs from cutting into it. */
export const pollConstruct: Construct = {
  name: 'pollBlock',
  concrete: true,
  tokenize: tokenizePoll,
};

/** micromark syntax extension: try the poll construct at any flow line that starts with ':'. */
export function pollSyntax(): Extension {
  return { flow: { [COLON]: pollConstruct } };
}
