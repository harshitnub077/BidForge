import React, { useEffect, useId, useMemo, useState } from 'react';
import { NodeViewWrapper, NodeViewProps } from '@tiptap/react';
import mermaid from 'mermaid';

mermaid.initialize({
  startOnLoad: false,
  theme: 'dark',
  securityLevel: 'loose',
  fontFamily: 'var(--font-sans, ui-sans-serif), system-ui, sans-serif',
  themeVariables: {
    background: '#18181b',
    primaryColor: '#27272a',
    primaryTextColor: '#f4f4f5',
    primaryBorderColor: '#3f3f46',
    lineColor: '#71717a',
    secondaryColor: '#064e3b',
    tertiaryColor: '#1c1c20',
    taskBkgColor: '#059669',
    taskTextColor: '#ffffff',
    gridColor: '#3f3f46',
  },
});

type RenderState =
  | { kind: 'pending' }
  | { kind: 'ready'; svg: string }
  | { kind: 'error'; message: string };

export default function MermaidNodeView({ node }: NodeViewProps) {
  const code = String(node.attrs.code ?? '');
  const alt = String(node.attrs.alt ?? '');
  const reactId = useId();
  const domId = useMemo(
    () => `mermaid-${reactId.replace(/[^a-zA-Z0-9]/g, '')}`,
    [reactId],
  );

  const [state, setState] = useState<RenderState>(() =>
    !code.trim() ? { kind: 'error', message: 'This diagram has no source.' } : { kind: 'pending' }
  );
  const [showSource, setShowSource] = useState(false);

  useEffect(() => {
    let active = true;
    if (!code.trim()) {
      return;
    }

    mermaid
      .render(domId, code)
      .then(({ svg }) => {
        if (active) setState({ kind: 'ready', svg });
      })
      .catch((error: unknown) => {
        if (!active) return;
        setState({
          kind: 'error',
          message:
            error instanceof Error ? error.message : 'The diagram source is not valid mermaid.',
        });
      });

    return () => {
      active = false;
      // mermaid leaves its measuring element behind when a render throws.
      document.getElementById(`d${domId}`)?.remove();
    };
  }, [code, domId]);

  return (
    <NodeViewWrapper className="mermaid-node my-7">
      <figure className="overflow-hidden rounded-xl border border-[#27272a] bg-[#141417]">
        <div className="flex min-h-[120px] items-center justify-center overflow-x-auto p-5">
          {state.kind === 'ready' ? (
            <div
              className="flex w-full max-w-full justify-center [&>svg]:h-auto [&>svg]:max-w-full"
              dangerouslySetInnerHTML={{ __html: state.svg }}
            />
          ) : state.kind === 'error' ? (
            <div className="w-full space-y-2 text-center">
              <p className="text-[13px] font-medium text-amber-400">
                This diagram could not be drawn
              </p>
              <p className="text-[11px] text-zinc-500">{state.message}</p>
              <button
                type="button"
                onClick={() => setShowSource((value) => !value)}
                className="text-[11px] text-zinc-400 underline decoration-dotted underline-offset-2 hover:text-zinc-200"
              >
                {showSource ? 'Hide source' : 'Show source'}
              </button>
              {showSource && (
                <pre className="mt-2 max-h-48 overflow-auto rounded-lg border border-[#27272a] bg-[#0f0f11] p-3 text-left font-mono text-[11px] leading-relaxed text-zinc-400">
                  {code}
                </pre>
              )}
            </div>
          ) : (
            <div className="animate-pulse text-[12px] text-zinc-500">Drawing diagram…</div>
          )}
        </div>
        {alt && state.kind === 'ready' && (
          <figcaption className="border-t border-[#27272a] px-5 py-2.5 text-[11px] tracking-wide text-zinc-500">
            {alt}
          </figcaption>
        )}
      </figure>
    </NodeViewWrapper>
  );
}
