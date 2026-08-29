import { Extension, Node, mergeAttributes } from '@tiptap/core';
import { Plugin } from '@tiptap/pm/state';
import type { Node as PMNode, Schema } from '@tiptap/pm/model';
import {
  addColumnAfter,
  addColumnBefore,
  addRowAfter,
  addRowBefore,
  deleteColumn,
  deleteRow,
  deleteTable,
  fixTables,
  goToNextCell,
  isInTable,
  mergeCells,
  splitCell,
  tableEditing,
  toggleHeaderRow,
} from '@tiptap/pm/tables';

/**
 * Table support for the proposal canvas.
 *
 * Every generated proposal contains tables -- the compliance matrix, the pricing
 * schedule, the timeline. StarterKit has no table nodes, so ProseMirror was
 * dropping all of them on load: the user saw the tables stream in, then watched
 * them vanish the moment the editor took over, and the export shipped a document
 * with the matrix missing.
 *
 * This is built on `prosemirror-tables`, which already ships inside `@tiptap/pm`,
 * so it adds no dependency. Column resizing is deliberately left out: widths are
 * discarded when the document is serialised back to Markdown for export, so it
 * would be a control that silently does nothing.
 */

const ROLES: Record<string, string> = {
  table: 'table',
  tableRow: 'row',
  tableHeader: 'header_cell',
  tableCell: 'cell',
};

/** `prosemirror-tables` locates tables by a `tableRole` field on the NodeSpec. */
const TableSchemaRoles = Extension.create({
  name: 'tableSchemaRoles',
  extendNodeSchema(extension) {
    const role = ROLES[extension.name];
    return role ? { tableRole: role } : {};
  },
});

const cellAttributes = {
  colspan: {
    default: 1,
    parseHTML: (element: HTMLElement) => Number(element.getAttribute('colspan')) || 1,
  },
  rowspan: {
    default: 1,
    parseHTML: (element: HTMLElement) => Number(element.getAttribute('rowspan')) || 1,
  },
  // Unused by the renderer, but `addColSpan`/`removeColSpan` read it.
  colwidth: {
    default: null as number[] | null,
    parseHTML: () => null,
    renderHTML: () => ({}),
  },
  /** Column alignment. Kept so that `| ---: |` survives an edit and re-export —
   *  a pricing column that loses its right alignment looks like a mistake. */
  textAlign: {
    default: 'left',
    parseHTML: (element: HTMLElement) => {
      const value = (element.style.textAlign || '').toLowerCase();
      return value === 'center' || value === 'right' ? value : 'left';
    },
    renderHTML: (attributes: Record<string, unknown>) =>
      attributes.textAlign && attributes.textAlign !== 'left'
        ? { style: `text-align:${attributes.textAlign}` }
        : {},
  },
};

export const TableRow = Node.create({
  name: 'tableRow',
  content: '(tableCell | tableHeader)*',
  parseHTML() {
    return [{ tag: 'tr' }];
  },
  renderHTML({ HTMLAttributes }) {
    return ['tr', mergeAttributes(HTMLAttributes), 0];
  },
});

export const TableCell = Node.create({
  name: 'tableCell',
  content: 'block+',
  isolating: true,
  addAttributes() {
    return cellAttributes;
  },
  parseHTML() {
    return [{ tag: 'td' }];
  },
  renderHTML({ HTMLAttributes }) {
    return ['td', mergeAttributes(HTMLAttributes), 0];
  },
});

export const TableHeader = Node.create({
  name: 'tableHeader',
  content: 'block+',
  isolating: true,
  addAttributes() {
    return cellAttributes;
  },
  parseHTML() {
    return [{ tag: 'th' }];
  },
  renderHTML({ HTMLAttributes }) {
    return ['th', mergeAttributes(HTMLAttributes), 0];
  },
});

function buildTable(schema: Schema, rows: number, cols: number, withHeaderRow: boolean): PMNode {
  const { table, tableRow, tableCell, tableHeader } = schema.nodes;

  const rowNodes: PMNode[] = [];
  for (let r = 0; r < rows; r += 1) {
    const type = withHeaderRow && r === 0 ? tableHeader : tableCell;
    const cells: PMNode[] = [];
    for (let c = 0; c < cols; c += 1) {
      const cell = type.createAndFill();
      if (cell) cells.push(cell);
    }
    rowNodes.push(tableRow.createChecked(null, cells));
  }
  return table.createChecked(null, rowNodes);
}

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    proposalTable: {
      insertTable: (options?: { rows?: number; cols?: number; withHeaderRow?: boolean }) => ReturnType;
      addRowBefore: () => ReturnType;
      addRowAfter: () => ReturnType;
      deleteRow: () => ReturnType;
      addColumnBefore: () => ReturnType;
      addColumnAfter: () => ReturnType;
      deleteColumn: () => ReturnType;
      deleteTable: () => ReturnType;
      mergeCells: () => ReturnType;
      splitCell: () => ReturnType;
      toggleHeaderRow: () => ReturnType;
    };
  }
}

export const Table = Node.create({
  name: 'table',
  group: 'block',
  content: 'tableRow+',
  isolating: true,

  addExtensions() {
    return [TableSchemaRoles, TableRow, TableHeader, TableCell];
  },

  parseHTML() {
    return [{ tag: 'table' }];
  },

  renderHTML({ HTMLAttributes }) {
    // The wrapper gives a wide table its own horizontal scroll: a six-column
    // pricing schedule is wider than the canvas and would otherwise push the
    // whole page sideways. Rows sit in an explicit tbody because appending <tr>
    // straight to <table> round-trips inconsistently through innerHTML.
    return [
      'div',
      { class: 'table-scroll' },
      ['table', mergeAttributes(HTMLAttributes), ['tbody', 0]],
    ];
  },

  addCommands() {
    return {
      insertTable:
        ({ rows = 3, cols = 3, withHeaderRow = true } = {}) =>
        ({ tr, dispatch, editor }) => {
          if (!dispatch) return true;
          const node = buildTable(editor.schema, rows, cols, withHeaderRow);
          tr.replaceSelectionWith(node).scrollIntoView();
          return true;
        },
      addRowBefore:
        () =>
        ({ state, dispatch }) =>
          addRowBefore(state, dispatch),
      addRowAfter:
        () =>
        ({ state, dispatch }) =>
          addRowAfter(state, dispatch),
      deleteRow:
        () =>
        ({ state, dispatch }) =>
          deleteRow(state, dispatch),
      addColumnBefore:
        () =>
        ({ state, dispatch }) =>
          addColumnBefore(state, dispatch),
      addColumnAfter:
        () =>
        ({ state, dispatch }) =>
          addColumnAfter(state, dispatch),
      deleteColumn:
        () =>
        ({ state, dispatch }) =>
          deleteColumn(state, dispatch),
      deleteTable:
        () =>
        ({ state, dispatch }) =>
          deleteTable(state, dispatch),
      mergeCells:
        () =>
        ({ state, dispatch }) =>
          mergeCells(state, dispatch),
      splitCell:
        () =>
        ({ state, dispatch }) =>
          splitCell(state, dispatch),
      toggleHeaderRow:
        () =>
        ({ state, dispatch }) =>
          toggleHeaderRow(state, dispatch),
    };
  },

  addKeyboardShortcuts() {
    return {
      // Returning false when the cursor is outside a table leaves Tab free for
      // list indentation and for moving focus out of the editor.
      Tab: () => {
        if (!isInTable(this.editor.state)) return false;
        return this.editor.commands.command(({ state, dispatch }) =>
          goToNextCell(1)(state, dispatch),
        );
      },
      'Shift-Tab': () => {
        if (!isInTable(this.editor.state)) return false;
        return this.editor.commands.command(({ state, dispatch }) =>
          goToNextCell(-1)(state, dispatch),
        );
      },
    };
  },

  addProseMirrorPlugins() {
    return [
      tableEditing({ allowTableNodeSelection: true }),
      // A malformed pasted table throws inside TableMap; this repairs the shape
      // before anything else reads it.
      new Plugin({
        appendTransaction: (_transactions, _oldState, newState) => fixTables(newState) ?? null,
      }),
    ];
  },
});

export default Table;
