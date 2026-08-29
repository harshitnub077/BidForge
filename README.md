<div align="center">

# BidForge

**Proposal generation for bid teams**

*Ingest an RFP, generate a formatted proposal, export it as PDF or DOCX.*

</div>

BidForge takes a Request for Proposal, indexes it for retrieval, and generates a
complete proposal document — narrative sections plus a compliance matrix, a
delivery timeline, a pricing table and an architecture diagram — which it exports
as a paginated PDF or a styled DOCX.

## How generation works

The pipeline runs in three phases. The third is the one that matters most for
output quality.

```mermaid
flowchart TB
    subgraph P1["Phase A — Intelligence, in parallel"]
        S[Strategy profile]
        M[Sector failure modes]
        R[Red-team critique]
    end

    subgraph P2["Phase B — Generation, in parallel"]
        N[Narrative, streamed]
        F[Structured facts, JSON schema enforced]
    end

    subgraph P3["Phase C — Assembly, deterministic"]
        T[Tables rendered from JSON]
        D[Mermaid diagrams rendered from JSON]
        V[Validation and warnings]
    end

    P1 --> P2 --> P3 --> X[PDF / DOCX]
```

**Phase A** runs three prompts concurrently with `asyncio.gather`: a strategy
profile for this client, the failure modes that sector complains about, and a
red-team critique of our own position.

**Phase B** runs two calls concurrently. One streams the prose to the browser
token by token. The other returns *only* structured data — compliance items,
timeline phases, pricing lines, team roles — under
`response_format={"type": "json_object"}`.

**Phase C** is the important part: **our own Python renders every table and every
diagram** from that validated JSON. A model asked to emit a pipe-aligned Markdown
table in the middle of a 4,000-token stream produces broken tables — misaligned
delimiters, dropped cells, a header row that doesn't match its columns. Code does
not. The same applies to mermaid syntax. Nothing structural in the finished
document was typed by the model.

The red-team win score is **not** written into the document. It is reported
separately in the review panel, badged as internal, because it is an assessment of
the bid rather than part of what the client should read.

## Output rendering

One Markdown parser produces a block model, and two renderers consume it, so the
PDF and the DOCX agree with each other.

| | PDF | DOCX |
|---|---|---|
| Engine | WeasyPrint | python-docx / OOXML |
| Cover | named `@page cover` | `different_first_page_header_footer` |
| Contents | `leader(".")` + `target-counter()` | live `TOC \o "1-3" \h \z \u` field |
| Page numbers | `@bottom-center` margin box | `PAGE` / `NUMPAGES` fields |
| Table headers | `display: table-header-group` | `w:tblHeader` |
| Keep-together | `break-inside: avoid` | `w:cantSplit` |

Mermaid only renders in a browser, so the client re-renders each diagram off-DOM
against a **light print palette** — not a screenshot of the dark editor canvas —
and posts the PNGs alongside the Markdown. Diagrams are matched to their source by
a hash of the normalised mermaid text.

## Stack

```mermaid
graph TD
    subgraph Frontend
        Next["Next.js 16 App Router"]
        Tip["TipTap 3 editor"]
        TW["Tailwind CSS 4"]
    end

    subgraph API
        FA["FastAPI + Uvicorn"]
        SA["SlowAPI rate limiting"]
    end

    subgraph AI
        Groq["Groq · openai/gpt-oss-120b"]
        Emb["Gemini · text-embedding-004"]
    end

    subgraph Data
        PG[("PostgreSQL + RLS")]
        VEC[("pgvector, 768-dim")]
    end

    Next --> FA
    FA --> Groq
    FA --> Emb
    FA --> PG
    FA --> VEC
```

Generation runs on Groq. Embeddings run on Gemini's `text-embedding-004`, because
Groq has no embeddings endpoint and 768 dimensions is what the `documents.embedding
vector(768)` column expects.

### Dependencies

- **Frontend**: React 19, TypeScript 5, TipTap 3, Mermaid 11, Recharts.
  Export is entirely server-side — there is no client-side PDF or DOCX library.
- **Backend**: Python 3.11, FastAPI, Uvicorn, WeasyPrint, python-docx, MarkItDown,
  Supabase SDK, SlowAPI.

## Running it locally

### Prerequisites

- Node.js ≥ 18
- Python ≥ 3.11
- A Supabase project
- On macOS, Homebrew for WeasyPrint's C libraries

### Environment

**`backend/.env`**

```env
SUPABASE_URL=https://[YOUR_PROJECT].supabase.co
SUPABASE_KEY=[YOUR_SERVICE_KEY]
GROQ_API_KEY=[YOUR_GROQ_KEY]       # generation
GEMINI_API_KEY=[YOUR_GEMINI_KEY]   # embeddings only
```

**`frontend/.env.local`**

```env
NEXT_PUBLIC_SUPABASE_URL=https://[YOUR_PROJECT].supabase.co
NEXT_PUBLIC_SUPABASE_ANON_KEY=[YOUR_ANON_KEY]
NEXT_PUBLIC_API_URL=http://localhost:8000
```

### 1. Database

In the Supabase SQL editor, run **both** of these, in order:

1. `backend/supabase_schema.sql` — tables, the pgvector extension, the base
   policies.
2. `backend/migrations/001_finalise_schema.sql` — **required.** It enables row
   level security on `rfp_questions`, `templates` and `usage_events`, which the
   original schema left unprotected; widens the `proposals` status constraint to
   accept `submitted`; scopes the storage policy to the organisation's own path
   prefix; and adds the indexes the dashboard queries need.

### 2. API

```bash
cd backend
python3 -m venv venv
source venv/bin/activate
pip install -r requirements.txt
brew install pango gobject-introspection   # macOS only, for WeasyPrint
uvicorn main:app --reload
```

The API comes up on **http://localhost:8000**. `GET /health` reports whether
generation, embeddings and each export renderer are actually available, and the
UI disables the export buttons when they are not.

### 3. Web client

```bash
cd frontend
npm install
npm run dev
```

The app comes up on **http://localhost:3000**.

## Security

- **Tenant isolation** is enforced by PostgreSQL row level security, not by
  application code. Every org-scoped table carries a policy keyed on
  `current_org_id()`, which reads the caller's `profiles.org_id` under
  `auth.uid()`.
- **The organisation is never taken from the request.** `org_id` is resolved
  server-side from the authenticated caller's profile; a caller without a profile
  gets a 409 rather than having a client-supplied value trusted.
- **Prompt injection**: uploaded RFP text is sanitised and fenced before it
  reaches a model prompt.
- **Rate limiting**: 100 requests per minute per source IP, via SlowAPI.

BidForge holds no security certifications. The above describes what the code
enforces, and nothing more.

## License

Proprietary and confidential. All rights reserved.
