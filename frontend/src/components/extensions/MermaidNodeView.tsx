import React, { useEffect, useState } from 'react';
import { NodeViewWrapper, NodeViewProps } from '@tiptap/react';
import mermaid from 'mermaid';

mermaid.initialize({
  startOnLoad: false,
  theme: 'dark',
  securityLevel: 'loose',
});

export default function MermaidNodeView({ node }: NodeViewProps) {
    const code = node.attrs.code;
  const [svgCode, setSvgCode] = useState<string>('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let isMounted = true;

    const renderMermaid = async () => {
      if (!code) return;
      try {
        // Generate a random ID for this diagram
        const id = `mermaid-svg-${Math.random().toString(36).substring(2, 9)}`;
        const { svg } = await mermaid.render(id, code);
        
        if (isMounted) {
          setSvgCode(svg);
          setError(null);
        }
      } catch (err: unknown) {
        if (isMounted) {
          console.error('Mermaid rendering failed', err);
          setError((err as Error).message || 'Syntax error in Mermaid diagram');
        }
      }
    };

    renderMermaid();

    return () => {
      isMounted = false;
    };
  }, [code]);

  return (
    <NodeViewWrapper className="mermaid-node my-6 flex justify-center">
      <div className="w-full bg-[#1e1e24] p-4 rounded-xl border border-[#27272a] shadow-md flex items-center justify-center overflow-x-auto min-h-[100px]">
        {error ? (
          <div className="text-red-400 font-mono text-sm p-4 text-center">
            <strong>Mermaid Error:</strong><br />
            {error}
          </div>
        ) : svgCode ? (
          <div dangerouslySetInnerHTML={{ __html: svgCode }} className="w-full max-w-full flex justify-center [&>svg]:max-w-full" />
        ) : (
          <div className="text-zinc-500 text-sm animate-pulse">Rendering diagram...</div>
        )}
      </div>
    </NodeViewWrapper>
  );
}
