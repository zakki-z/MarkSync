import { memo, type ComponentProps } from 'react';
import ReactMarkdown, { type Components, type Options } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { PollBlockView } from '@/src/components/document/PollBlockView';
import { remarkPoll } from '@/src/markdown/poll/remark-poll';
import { POLL_ELEMENT, pollBlockToHast } from '@/src/markdown/poll/to-hast';

/*
 * The Markdown pipeline (unified):
 *
 *   text ─remark-parse + micromark─▶ mdast ─remark-rehype─▶ hast ─hast-util-to-jsx-runtime─▶ React
 *            ▲ remark-gfm (tables, strikethrough, task lists)
 *            ▲ remarkPoll: tokenizer for :::poll, builds pollBlock nodes, assigns poll ids
 *                                       ▲ pollBlockToHast: pollBlock → <poll-block data-…>
 *                                                                    ▲ components: <poll-block> → PollBlockView
 *
 * Safety: raw HTML in the Markdown is not rendered as HTML (react-markdown escapes it without
 * rehype-raw), and link and image URLs go through react-markdown's default urlTransform, which
 * drops javascript:, data: and similar schemes. Nothing uses dangerouslySetInnerHTML.
 */

export const remarkPlugins: Options['remarkPlugins'] = [remarkGfm, remarkPoll];

export const remarkRehypeOptions: Options['remarkRehypeOptions'] = {
  handlers: { pollBlock: pollBlockToHast as never },
};

function Link(props: ComponentProps<'a'> & { node?: unknown }) {
  const { node: _node, ...rest } = props;
  void _node;
  return <a {...rest} target="_blank" rel="noopener noreferrer" />;
}

export const components = {
  a: Link,
  [POLL_ELEMENT]: PollBlockView,
} as Components;

/** Memoised: the same text never parses again, whatever re-renders around it. */
export const MarkdownPreview = memo(function MarkdownPreview({ markdown }: { markdown: string }) {
  if (!markdown.trim()) {
    return <p className="preview-empty">Your Markdown preview will appear here as you type.</p>;
  }
  return (
    <article className="markdown-content">
      <ReactMarkdown
        remarkPlugins={remarkPlugins}
        remarkRehypeOptions={remarkRehypeOptions}
        components={components}
      >
        {markdown}
      </ReactMarkdown>
    </article>
  );
});
