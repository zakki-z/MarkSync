import type { Element } from 'hast';
import type { State } from 'mdast-util-to-hast';
import type { PollBlock } from './remark-poll';

/** The element name the renderer intercepts (MarkdownPreview maps it to <PollBlockView>). */
export const POLL_ELEMENT = 'poll-block';

/**
 * remark-rehype handler: mdast pollBlock → one hast element carrying the poll as data. The
 * question and options travel as properties, never as HTML, so the renderer gets plain strings.
 */
export function pollBlockToHast(state: State, node: PollBlock): Element {
  const element: Element = {
    type: 'element',
    tagName: POLL_ELEMENT,
    properties: {
      dataPollId: node.pollId,
      dataQuestion: node.question,
      dataOptions: JSON.stringify(node.options),
    },
    children: [],
  };
  state.patch(node, element);
  return element;
}
