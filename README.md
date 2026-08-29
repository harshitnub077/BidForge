# BidForge

**Enterprise Proposal Engineering & Intelligent Response Studio**

BidForge is an enterprise proposal synthesis platform designed for technical bid managers, capture teams, and commercial leads. It ingests complex Requests for Proposals (RFPs), parses technical constraints, and constructs complete, submission-grade bid documents containing strategic narrative, compliance matrices, delivery roadmaps, commercials, and architectural diagrams.

Export workflows generate publication-ready PDF documents and editable Microsoft Word (DOCX) files.

---

## Architectural Principles

Most large language model workflows fail when tasked with generating formal business documentation because they attempt to emit unstructured Markdown tables, code blocks, and diagrams in a single continuous stream. This results in malformed delimiters, dropped columns, unparseable diagrams, and invented metrics.

BidForge solves this through a deterministic three-phase architecture:

```
+-----------------------------------------------------------------------------+
|                      PHASE A: INTELLIGENCE SYNTHESIS                        |
|   Concurrent multi-agent profiling (Strategy, Market Context, Red-Team)     |
+-----------------------------------------------------------------------------+
                                       |
                                       v
+-----------------------------------------------------------------------------+
|                      PHASE B: FACT & PROSE GENERATION                       |
|   Parallel execution: Real-time Prose Stream + Strict JSON Facts Extraction |
+-----------------------------------------------------------------------------+
                                       |
                                       v
+-----------------------------------------------------------------------------+
|                      PHASE C: DETERMINISTIC ASSEMBLY                        |
|   Programmatic rendering of compliance grids, pricing schedules & diagrams  |
+-----------------------------------------------------------------------------+
                                       |
                                       v
+-----------------------------------------------------------------------------+
|                      EXPORT: ENTERPRISE PDF & DOCX                          |
+-----------------------------------------------------------------------------+
```

### 1. Phase A: Strategic Intelligence
The backend dispatches concurrent prompts across isolated analytical domains:
- **Strategy Profiler**: Identifies unstated buyer risks, evaluation priorities, and value propositions.
- **Sector Intelligence**: Maps common procurement pitfalls and domain-specific delivery hazards.
- **Red-Team Evaluator**: Generates an internal bid strength assessment (win probability, vulnerability analysis, and remediation actions). This assessment remains strictly internal and is never written into the client-facing document.

### 2. Phase B: Parallel Generation
The pipeline splits execution into two concurrent operations:
- **Prose Streaming**: Narrative sections are streamed directly to the TipTap canvas in the client workspace with sub-second time-to-first-token.
- **Structured Schema Extraction**: Technical facts, compliance requirements, milestone dates, pricing structures, and team matrices are extracted under strict JSON Schema constraints.

### 3. Phase C: Deterministic Document Assembly
No structural element (tables, SLA matrices, delivery schedules, architecture diagrams) is authored by the language model. All tables and Mermaid flowcharts are constructed deterministically by Python from the validated JSON payload. This guarantees perfect cell alignment, consistent column widths, and valid syntax on every run.

---

## Export Engineering

BidForge features synchronized dual-format document generation. A unified internal document model ensures that exported PDFs and DOCX files mirror the editor canvas with complete fidelity.

| Capability | Portable Document Format (PDF) | Word Document (DOCX) |
|---|---|---|
| Engine | WeasyPrint (HTML5/CSS Paged Media) | python-docx / OOXML & HTML-to-DOCX |
| Typography | Plus Jakarta Sans & Inter | Calibri / Aptos & Helvetica |
| Layout Control | Named `@page` margins, orphans/widows | Section properties, native margins |
| Tables | `display: table-header-group`, repeated headers | `cantSplit` rows, auto-fit boundaries |
| Pagination | `@bottom-center` CSS target counters | Dynamic `PAGE` and `NUMPAGES` fields |
| Visuals | Vector SVG & rasterized print-palette diagrams | High-resolution embedded graphic runs |

### Off-DOM Diagram Rasterization
Because Mermaid flowcharts require browser layout primitives to render, the web client computes an off-DOM render against a light print palette prior to export. This prevents dark-themed editor styles from bleeding into white-page export documents. Each graphic is transmitted alongside its SHA-1 source digest to ensure deterministic placement.

---

## Security & Multi-Tenancy Architecture

```
+------------------+         +--------------------+         +-------------------+
|  Browser Client  | ------> |   FastAPI Engine   | ------> | Supabase Postgres |
|  (JWT Bearer)    |  HTTPS  | (Service Boundary) |  Pool   |  (RLS Enforced)   |
+------------------+         +--------------------+         +-------------------+
```

- **Database-Level Row Isolation (RLS)**: Tenant isolation is enforced natively within PostgreSQL through Row Level Security policies. Application code cannot bypass organizational boundaries. Every record query resolves against `auth.uid()` and the tenant's `profiles.org_id`.
- **Zero-Trust Organization Resolution**: The organization identifier is never accepted from user-submitted request bodies. The API resolves tenant context directly from the validated Supabase JWT payload.
- **Prompt Injection Defense**: Ingested RFP documents undergo sanitization to strip script markers, directive overrides, and template delimiters before entering the context window.
- **Rate-Limiting**: Edge and API protection enforce request thresholds using SlowAPI to prevent token depletion and denial-of-service vectors.

---

## Technology Stack

### Frontend Application
- **Framework**: Next.js 16 (App Router) with React 19 and TypeScript 5
- **Editor**: TipTap 3 (ProseMirror core) with custom Markdown round-trip serialization
- **Styling**: Tailwind CSS 4, Framer Motion, and GSAP
- **Visualization**: Mermaid 11 and Recharts

### Backend Infrastructure
- **Server**: FastAPI on Python 3.11 with Uvicorn ASGI
- **Document Rendering**: WeasyPrint, python-docx, pdfplumber, and MarkItDown
- **AI Orchestration**: Groq SDK (`openai/gpt-oss-120b` primary with `openai/gpt-oss-20b` failover)
- **Vector Embeddings**: Google GenAI (`gemini-embedding-2` / `text-embedding-004`, 768 dimensions)
- **Database**: PostgreSQL with `pgvector` extension via Supabase

---

## Local Development Setup

### System Prerequisites
- Node.js >= 18.17.0
- Python >= 3.11.0
- macOS or Linux with Pango/Cairo libraries (for WeasyPrint)

### 1. Environment Configuration

Create `backend/.env`:
```env
SUPABASE_URL="https://your-project.supabase.co"
SUPABASE_KEY="your-supabase-service-role-or-anon-key"
SUPABASE_JWT_SECRET="your-supabase-jwt-secret"
GROQ_API_KEY="gsk_..."
GEMINI_API_KEY="AIzaSy..."
AI_PROVIDER="groq"
```

Create `frontend/.env.local`:
```env
NEXT_PUBLIC_SUPABASE_URL="https://your-project.supabase.co"
NEXT_PUBLIC_SUPABASE_ANON_KEY="your-supabase-anon-key"
NEXT_PUBLIC_API_URL="http://localhost:8000"
```

### 2. Database Provisioning
In your Supabase SQL Editor, execute the schema definition scripts in sequential order:
1. `backend/supabase_schema.sql` (Base tables, vector extensions, RLS policies)
2. `backend/migrations/001_finalise_schema.sql` (Security hardening, usage analytics, indexes)

### 3. Backend Service Installation

On macOS:
```bash
brew install pango gobject-introspection cairo libffi
```

On Ubuntu / Debian:
```bash
sudo apt-get update && sudo apt-get install -y \
    build-essential libpango-1.0-0 libharfbuzz0b \
    libpangoft2-1.0-0 libcairo2 libgdk-pixbuf-2.0-0 libffi-dev
```

Initialize the Python virtual environment:
```bash
cd backend
python3 -m venv venv
source venv/bin/activate
pip install -r requirements.txt
uvicorn main:app --reload --port 8000
```

Verify service status:
```bash
curl -s http://localhost:8000/health
```

### 4. Frontend Application Installation

```bash
cd frontend
npm install
npm run dev
```

Access the workspace at `http://localhost:3000`.

---

## Production Deployment

### Frontend (Vercel)
1. Import the repository into Vercel.
2. Set **Root Directory** to `frontend`.
3. Set **Framework Preset** to `Next.js`.
4. Configure environment variables (`NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `NEXT_PUBLIC_API_URL`).
5. Deploy.

### Backend (Docker / Render / Railway / Cloud Run)
A production `Dockerfile` is provided in `backend/Dockerfile` with all required C-libraries pre-compiled:

```bash
cd backend
docker build -t bidforge-backend .
docker run -p 8000:8000 --env-file .env bidforge-backend
```

On platforms like Render or Railway, connect the repository, specify the `backend` directory, and deploy as a Docker web service.

---

## API Reference

### Core Endpoints

#### `GET /health`
Returns system component readiness for inference, embeddings, and export runtimes.
```json
{
  "status": "ok",
  "generation": true,
  "embeddings": true,
  "export_pdf": true,
  "export_docx": true
}
```

#### `POST /proposal/generate`
Streams proposal generation events over Server-Sent Events (SSE).

#### `POST /export/pdf`
Accepts document markdown and client metadata; returns a compiled binary PDF stream.

#### `POST /export/docx`
Accepts document markdown and client metadata; returns an OpenXML DOCX file.

#### `POST /rfp/upload`
Ingests PDF or DOCX RFP documents, chunks text, and indexes content into `pgvector`.

---

## License

Proprietary and confidential. All rights reserved.
