"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { EditorContent, useEditor, type Editor } from "@tiptap/react";
import { BubbleMenu } from "@tiptap/react/menus";
import StarterKit from "@tiptap/starter-kit";
import {
  Bold,
  ChevronDown,
  Columns3,
  Italic,
  Link2,
  List,
  ListOrdered,
  Loader2,
  Minus,
  Quote,
  Redo2,
  RefreshCw,
  Rows3,
  Scissors,
  Sparkles,
  Strikethrough,
  Table as TableIcon,
  Trash2,
  Undo2,
  Wand2,
} from "lucide-react";
import { toast } from "sonner";
import MermaidExtension from "./extensions/MermaidExtension";
import TableExtension from "./extensions/TableExtension";
import { markdownToHtml, proseMirrorToMarkdown } from "@/lib/markdown";
import { cn } from "@/lib/utils";

export type RefineAction = "rewrite" | "tighten" | "formalise" | "expand";

const REFINE_LABELS: Record<RefineAction, string> = {
  rewrite: "Rewrite",
  tighten: "Tighten",
  formalise: "Formalise",
  expand: "Expand",
};

interface TiptapEditorProps {
  /** Markdown. The editor owns HTML internally; Markdown is the interchange format. */
  markdown: string;
  onChange?: (markdown: string) => void;
  /** Resolve with replacement text for the selection, or throw to cancel. */
  onRefine?: (action: RefineAction, selection: string) => Promise<string>;
  editable?: boolean;
}

function ToolbarButton({
  onClick,
  active,
  disabled,
  label,
  children,
}: {
  onClick: () => void;
  active?: boolean;
  disabled?: boolean;
  label: string;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      aria-pressed={active}
      title={label}
      className={cn(
        "focus-ring flex h-7 w-7 items-center justify-center rounded-md transition-colors",
        active
          ? "bg-zinc-200 text-zinc-900"
          : "text-zinc-400 hover:bg-[#1f1f23] hover:text-zinc-100",
        disabled && "cursor-not-allowed opacity-35 hover:bg-transparent hover:text-zinc-400",
      )}
    >
      {children}
    </button>
  );
}

function Divider() {
  return <span className="mx-1 h-4 w-px shrink-0 bg-[#27272a]" aria-hidden />;
}

function BlockSelect({ editor }: { editor: Editor }) {
  const value = editor.isActive("heading", { level: 1 })
    ? "h1"
    : editor.isActive("heading", { level: 2 })
      ? "h2"
      : editor.isActive("heading", { level: 3 })
        ? "h3"
        : editor.isActive("heading", { level: 4 })
          ? "h4"
          : editor.isActive("codeBlock")
            ? "code"
            : "p";

  return (
    <div className="relative">
      <select
        value={value}
        aria-label="Block type"
        onChange={(event) => {
          const chain = editor.chain().focus();
          switch (event.target.value) {
            case "h1":
              chain.setNode("heading", { level: 1 }).run();
              break;
            case "h2":
              chain.setNode("heading", { level: 2 }).run();
              break;
            case "h3":
              chain.setNode("heading", { level: 3 }).run();
              break;
            case "h4":
              chain.setNode("heading", { level: 4 }).run();
              break;
            case "code":
              chain.setNode("codeBlock").run();
              break;
            default:
              chain.setNode("paragraph").run();
          }
        }}
        className="focus-ring h-7 cursor-pointer appearance-none rounded-md bg-transparent pr-6 pl-2 text-[12px] text-zinc-300 transition-colors hover:bg-[#1f1f23] hover:text-zinc-100"
      >
        <option value="p">Body</option>
        <option value="h1">Title</option>
        <option value="h2">Section</option>
        <option value="h3">Subsection</option>
        <option value="h4">Minor heading</option>
        <option value="code">Code</option>
      </select>
      <ChevronDown
        size={11}
        className="pointer-events-none absolute top-1/2 right-1.5 -translate-y-1/2 text-zinc-500"
      />
    </div>
  );
}

export default function TiptapEditor({
  markdown,
  onChange,
  onRefine,
  editable = true,
}: TiptapEditorProps) {
  /** The Markdown we last pushed in. Comparing against this — rather than against
   *  the live editor HTML — stops the incoming prop from fighting the user's
   *  keystrokes and resetting the cursor mid-sentence. */
  const pushedRef = useRef<string | null>(null);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [refining, setRefining] = useState<RefineAction | null>(null);

  const emit = useCallback(
    (editor: Editor) => {
      if (!onChange) return;
      if (debounceRef.current) clearTimeout(debounceRef.current);
      debounceRef.current = setTimeout(() => {
        const next = proseMirrorToMarkdown(editor.getJSON());
        pushedRef.current = next;
        onChange(next);
      }, 220);
    },
    [onChange],
  );

  const editor = useEditor({
    immediatelyRender: false,
    editable,
    extensions: [
      StarterKit.configure({
        heading: { levels: [1, 2, 3, 4] },
        link: { openOnClick: false, autolink: true, HTMLAttributes: { rel: "noopener noreferrer" } },
      }),
      TableExtension,
      MermaidExtension,
    ],
    content: markdownToHtml(markdown),
    editorProps: {
      attributes: {
        class: "doc-prose w-full max-w-none focus:outline-none",
        spellcheck: "true",
      },
    },
    onUpdate: ({ editor }) => emit(editor),
  });

  // Adopt content that came from outside (a fresh generation, a reset).
  useEffect(() => {
    if (!editor) return;
    if (pushedRef.current === markdown) return;
    pushedRef.current = markdown;
    editor.commands.setContent(markdownToHtml(markdown), { emitUpdate: false });
  }, [markdown, editor]);

  useEffect(() => {
    if (editor) editor.setEditable(editable);
  }, [editable, editor]);

  useEffect(
    () => () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    },
    [],
  );

  const runRefine = async (action: RefineAction) => {
    if (!editor || !onRefine || refining) return;
    const { from, to } = editor.state.selection;
    const selection = editor.state.doc.textBetween(from, to, "\n\n", " ").trim();
    if (selection.length < 12) {
      toast.error("Select a sentence or more to refine.");
      return;
    }

    setRefining(action);
    try {
      const replacement = await onRefine(action, selection);
      if (!replacement.trim()) throw new Error("The model returned nothing.");
      editor
        .chain()
        .focus()
        .insertContentAt({ from, to }, markdownToHtml(replacement), {
          parseOptions: { preserveWhitespace: false },
        })
        .run();
      toast.success(`${REFINE_LABELS[action]} applied`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : `${REFINE_LABELS[action]} failed`);
    } finally {
      setRefining(null);
    }
  };

  if (!editor) {
    return (
      <div className="space-y-3 py-8" aria-busy>
        <div className="shimmer-line h-4 w-1/3 rounded" />
        <div className="shimmer-line h-3 w-full rounded" />
        <div className="shimmer-line h-3 w-5/6 rounded" />
      </div>
    );
  }

  const inTable = editor.isActive("table");

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* Formatting toolbar */}
      <div className="sticky top-0 z-10 -mx-6 mb-6 flex flex-wrap items-center gap-0.5 border-b border-[#27272a] bg-[#09090b]/95 px-6 py-2 backdrop-blur md:-mx-8 md:px-8">
        <ToolbarButton
          label="Undo"
          onClick={() => editor.chain().focus().undo().run()}
          disabled={!editor.can().undo()}
        >
          <Undo2 size={13} />
        </ToolbarButton>
        <ToolbarButton
          label="Redo"
          onClick={() => editor.chain().focus().redo().run()}
          disabled={!editor.can().redo()}
        >
          <Redo2 size={13} />
        </ToolbarButton>

        <Divider />
        <BlockSelect editor={editor} />
        <Divider />

        <ToolbarButton
          label="Bold"
          active={editor.isActive("bold")}
          onClick={() => editor.chain().focus().toggleBold().run()}
        >
          <Bold size={13} />
        </ToolbarButton>
        <ToolbarButton
          label="Italic"
          active={editor.isActive("italic")}
          onClick={() => editor.chain().focus().toggleItalic().run()}
        >
          <Italic size={13} />
        </ToolbarButton>
        <ToolbarButton
          label="Strikethrough"
          active={editor.isActive("strike")}
          onClick={() => editor.chain().focus().toggleStrike().run()}
        >
          <Strikethrough size={13} />
        </ToolbarButton>
        <ToolbarButton
          label={editor.isActive("link") ? "Remove link" : "Add link"}
          active={editor.isActive("link")}
          onClick={() => {
            if (editor.isActive("link")) {
              editor.chain().focus().unsetLink().run();
              return;
            }
            const href = window.prompt("Link URL");
            if (!href) return;
            if (!/^(https?:\/\/|mailto:|tel:)/i.test(href)) {
              toast.error("Use an http(s), mailto: or tel: address.");
              return;
            }
            editor.chain().focus().setLink({ href }).run();
          }}
        >
          <Link2 size={13} />
        </ToolbarButton>

        <Divider />

        <ToolbarButton
          label="Bulleted list"
          active={editor.isActive("bulletList")}
          onClick={() => editor.chain().focus().toggleBulletList().run()}
        >
          <List size={13} />
        </ToolbarButton>
        <ToolbarButton
          label="Numbered list"
          active={editor.isActive("orderedList")}
          onClick={() => editor.chain().focus().toggleOrderedList().run()}
        >
          <ListOrdered size={13} />
        </ToolbarButton>
        <ToolbarButton
          label="Quote"
          active={editor.isActive("blockquote")}
          onClick={() => editor.chain().focus().toggleBlockquote().run()}
        >
          <Quote size={13} />
        </ToolbarButton>
        <ToolbarButton
          label="Divider"
          onClick={() => editor.chain().focus().setHorizontalRule().run()}
        >
          <Minus size={13} />
        </ToolbarButton>

        <Divider />

        <ToolbarButton
          label="Insert table"
          onClick={() => editor.chain().focus().insertTable({ rows: 3, cols: 3 }).run()}
        >
          <TableIcon size={13} />
        </ToolbarButton>

        {inTable && (
          <>
            <ToolbarButton
              label="Add row below"
              onClick={() => editor.chain().focus().addRowAfter().run()}
            >
              <Rows3 size={13} />
            </ToolbarButton>
            <ToolbarButton
              label="Add column right"
              onClick={() => editor.chain().focus().addColumnAfter().run()}
            >
              <Columns3 size={13} />
            </ToolbarButton>
            <ToolbarButton
              label="Merge or split cells"
              onClick={() =>
                editor.can().mergeCells()
                  ? editor.chain().focus().mergeCells().run()
                  : editor.chain().focus().splitCell().run()
              }
            >
              <Scissors size={13} />
            </ToolbarButton>
            <ToolbarButton
              label="Delete table"
              onClick={() => editor.chain().focus().deleteTable().run()}
            >
              <Trash2 size={13} />
            </ToolbarButton>
          </>
        )}
      </div>

      {/* Selection menu: formatting plus the AI actions */}
      <BubbleMenu editor={editor} options={{ placement: "top" }}>
        <div className="flex items-center gap-0.5 rounded-lg border border-[#27272a] bg-[#141417] p-1 shadow-xl shadow-black/40">
          <ToolbarButton
            label="Bold"
            active={editor.isActive("bold")}
            onClick={() => editor.chain().focus().toggleBold().run()}
          >
            <Bold size={12} />
          </ToolbarButton>
          <ToolbarButton
            label="Italic"
            active={editor.isActive("italic")}
            onClick={() => editor.chain().focus().toggleItalic().run()}
          >
            <Italic size={12} />
          </ToolbarButton>

          {onRefine && (
            <>
              <Divider />
              {(
                [
                  ["rewrite", RefreshCw],
                  ["tighten", Scissors],
                  ["formalise", Wand2],
                  ["expand", Sparkles],
                ] as const
              ).map(([action, Icon]) => (
                <button
                  key={action}
                  type="button"
                  onClick={() => void runRefine(action)}
                  disabled={refining !== null}
                  className="focus-ring inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-zinc-300 transition-colors hover:bg-[#1f1f23] hover:text-white disabled:opacity-40"
                >
                  {refining === action ? (
                    <Loader2 size={11} className="animate-spin" />
                  ) : (
                    <Icon size={11} />
                  )}
                  {REFINE_LABELS[action]}
                </button>
              ))}
            </>
          )}
        </div>
      </BubbleMenu>

      <EditorContent editor={editor} className="min-h-0 flex-1 overflow-y-auto pb-24" />
    </div>
  );
}
