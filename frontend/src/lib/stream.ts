/**
 * Reader for the generation stream.
 *
 * The backend emits newline-delimited JSON. The previous protocol used an inline
 * `<CLEAR>` sentinel in a plain-text stream, which breaks the moment a chunk
 * boundary lands in the middle of the marker -- and it left no room to report
 * per-agent progress or warnings.
 */

export interface StageDescriptor {
  id: string;
  label: string;
}

export type StageState = "pending" | "running" | "done" | "skipped" | "error";

export type StreamEvent =
  | { type: "start"; stages: StageDescriptor[] }
  | { type: "context"; chars: number; retrieved: boolean }
  | { type: "status"; stage: string; state: StageState; label: string; detail?: string }
  | {
      type: "review";
      win_score: number | null;
      gaps: string[];
      advice: string;
      challenge_risk: string;
    }
  | { type: "delta"; text: string }
  | {
      type: "document";
      markdown: string;
      stats: Record<string, unknown>;
      warnings: string[];
    }
  | { type: "error"; message: string; fatal?: boolean }
  | { type: "done"; proposal_id: string | null; warnings: string[] };

/** Yield each event as it arrives. Unparseable lines are skipped, not fatal. */
export async function* readEventStream(
  response: Response,
  signal?: AbortSignal,
): AsyncGenerator<StreamEvent> {
  const body = response.body;
  if (!body) throw new Error("The server returned an empty response.");

  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  try {
    while (true) {
      if (signal?.aborted) return;
      const { done, value } = await reader.read();

      if (value) {
        buffer += decoder.decode(value, { stream: true });
        let newline = buffer.indexOf("\n");
        while (newline !== -1) {
          const line = buffer.slice(0, newline).trim();
          buffer = buffer.slice(newline + 1);
          if (line) {
            const event = parseLine(line);
            if (event) yield event;
          }
          newline = buffer.indexOf("\n");
        }
      }

      if (done) break;
    }

    // A final event with no trailing newline.
    const tail = (buffer + decoder.decode()).trim();
    if (tail) {
      const event = parseLine(tail);
      if (event) yield event;
    }
  } finally {
    reader.releaseLock();
  }
}

function parseLine(line: string): StreamEvent | null {
  try {
    const parsed = JSON.parse(line);
    return typeof parsed?.type === "string" ? (parsed as StreamEvent) : null;
  } catch {
    console.warn("Skipping malformed stream line", line.slice(0, 120));
    return null;
  }
}
