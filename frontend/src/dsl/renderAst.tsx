import type { ReactNode } from 'react';
import type { Root, RootContent } from 'mdast';



function isSafeUrl(url: string): boolean {
  return /^(https?:\/\/|mailto:|\/[^/]|#)/i.test(url);
}

/** Renders a list of sibling nodes. The index is used as React's key. */
function renderChildren(nodes: readonly RootContent[]): ReactNode[] {
  return nodes.map((node, index) => renderNode(node, index));
}

/** Turns one node of the tree into React. Nodes we do not support render nothing. */
export function renderNode(node: RootContent, key: number): ReactNode {
  switch (node.type) {
    // ---- blocks ----
    case 'heading': {
      const Tag = (['h1', 'h2', 'h3', 'h4', 'h5', 'h6'] as const)[node.depth - 1];
      return <Tag key={key}>{renderChildren(node.children)}</Tag>;
    }
    case 'paragraph':
      return <p key={key}>{renderChildren(node.children)}</p>;
    case 'blockquote':
      return <blockquote key={key}>{renderChildren(node.children)}</blockquote>;
    case 'list': {
      const items = renderChildren(node.children);
      return node.ordered ? (
        <ol key={key} start={node.start ?? undefined}>
          {items}
        </ol>
      ) : (
        <ul key={key}>{items}</ul>
      );
    }
    case 'listItem':
      return <li key={key}>{renderChildren(node.children)}</li>;
    case 'code':
      return (
        <pre key={key}>
          <code>{node.value}</code>
        </pre>
      );
    case 'thematicBreak':
      return <hr key={key} />;


    case 'text':
      return node.value;
    case 'strong':
      return <strong key={key}>{renderChildren(node.children)}</strong>;
    case 'emphasis':
      return <em key={key}>{renderChildren(node.children)}</em>;
    case 'inlineCode':
      return <code key={key}>{node.value}</code>;
    case 'break':
      return <br key={key} />;
    case 'link':
      return isSafeUrl(node.url) ? (
        <a key={key} href={node.url} target="_blank" rel="noopener noreferrer">
          {renderChildren(node.children)}
        </a>
      ) : (
        <span key={key}>{renderChildren(node.children)}</span>
      );
    case 'html':

      return node.value;

    // ---- our custom node from Part 1 ----
    case 'pollBlock':
      return (
        <div key={key} className="poll-block">
          <strong>{node.question}</strong>
          <ul>
            {node.options.map((option) => (
              <li key={option}>{option}</li>
            ))}
          </ul>
        </div>
      );

    default:
      return null;
  }
}


export function renderAst(tree: Root): ReactNode[] {
  return renderChildren(tree.children);
}