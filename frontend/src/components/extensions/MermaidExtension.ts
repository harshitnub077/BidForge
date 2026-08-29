import { Node, mergeAttributes } from '@tiptap/core';
import { ReactNodeViewRenderer } from '@tiptap/react';
import MermaidNodeView from './MermaidNodeView';

/**
 * A mermaid diagram as an atomic block.
 *
 * The node stores the diagram source in a `code` attribute, but the HTML it
 * round-trips through carries it as `data-code`. Both directions must be spelled
 * out: without the `parseHTML`/`renderHTML` mapping below, TipTap creates the
 * node with an empty `code` and every diagram renders blank.
 */
export default Node.create({
  name: 'mermaid',
  group: 'block',
  atom: true,
  selectable: true,
  draggable: true,

  addAttributes() {
    return {
      code: {
        default: '',
        parseHTML: (element) => element.getAttribute('data-code') ?? '',
        renderHTML: (attributes) => {
          if (!attributes.code) return {};
          return { 'data-code': attributes.code };
        },
      },
      alt: {
        default: '',
        parseHTML: (element) => element.getAttribute('data-alt') ?? '',
        renderHTML: (attributes) =>
          attributes.alt ? { 'data-alt': attributes.alt } : {},
      },
    };
  },

  parseHTML() {
    return [
      { tag: 'div[data-type="mermaid"]' },
      // A fenced ```mermaid block pasted as HTML arrives as <pre><code
      // class="language-mermaid">, which the code-block extension would
      // otherwise claim first.
      {
        tag: 'pre',
        preserveWhitespace: 'full',
        getAttrs: (element) => {
          const code = (element as HTMLElement).querySelector('code');
          const language = code?.getAttribute('class') || '';
          if (!/language-(mermaid|mmd)\b/.test(language)) return false;
          return { code: code?.textContent ?? '' };
        },
      },
    ];
  },

  renderHTML({ HTMLAttributes }) {
    return ['div', mergeAttributes(HTMLAttributes, { 'data-type': 'mermaid' })];
  },

  addNodeView() {
    return ReactNodeViewRenderer(MermaidNodeView);
  },
});
