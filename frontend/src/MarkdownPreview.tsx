import { memo } from 'react';
import { compileMarkdownToAst } from '@/src/dsl/pollCompiler';
import { renderAst } from '@/src/dsl/renderAst';


export const MarkdownPreview = memo(function MarkdownPreview({ markdown }: { markdown: string }) {
  if (!markdown.trim()) {
    return <p className="preview-empty">Your Markdown preview will appear here as you type.</p>;
  }
  const tree = compileMarkdownToAst(markdown);
  return <article className="markdown-content">{renderAst(tree)}</article>;
});