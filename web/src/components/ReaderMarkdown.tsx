import Markdown, { type Components, type Options } from 'react-markdown';
import remarkGfm from 'remark-gfm';

const readerComponents: Components = {
  table: ({ children }) => <div className="reader-table"><table>{children}</table></div>,
};

export function ReaderMarkdown({ children, components, rehypePlugins }: Pick<Options, 'children' | 'components' | 'rehypePlugins'>) {
  return (
    <Markdown
      remarkPlugins={[remarkGfm]}
      rehypePlugins={rehypePlugins}
      components={{ ...readerComponents, ...components }}
      skipHtml
    >
      {children}
    </Markdown>
  );
}
