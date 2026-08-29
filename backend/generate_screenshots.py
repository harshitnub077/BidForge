import os
import sys
import pypdfium2 as pdfium
import subprocess
from services.document_model import parse_document, ProposalMeta
from services.pdf_renderer import _render_sync as render_pdf_sync
from services.docx_renderer import _render_sync as render_docx_sync

def generate_sample_exports():
    downloads_dir = "/Users/harshitru/Downloads"
    os.makedirs(downloads_dir, exist_ok=True)

    markdown_content = """# Executive Summary

Northwind Health Trust requires a resilient, modern Electronic Records Platform (EHR) replacement to eliminate legacy data silos, alleviate clinical administrative load, and achieve full compliance with NHS Digital Interoperability Standards and the G-Cloud 14 framework.

BidForge Systems proposes a cloud-native, microservices-based clinical records architecture deployed within an NHS-accredited UK sovereign cloud environment. Our solution guarantees **99.99% clinical uptime**, sub-second latency for patient lookups, and native FHIR/HL7 interoperability.

> [!IMPORTANT]
> All clinical records are encrypted at rest with AES-256 and protected in transit with TLS 1.3. Multi-factor biometric authentication and role-based access control (RBAC) are enforced by default across all hospital wards.

---

# Technical Architecture & Interoperability

Our platform decouples the clinical presentation layer from the underlying FHIR store, enabling continuous zero-downtime updates and modular integrations with existing pathology, radiology, and pharmacy systems.

| Component | Technology | Specification | SLA Guarantee |
| :--- | :--- | :--- | :--- |
| **Clinical API Gateway** | Envoy / Go | OpenID Connect, OAuth2, Rate-limited | 99.99% Uptime |
| **Core EHR Engine** | Rust / Axum | FHIR R4 Compliant, HL7 v2/v3 Ingestion | < 45ms P99 Latency |
| **Audit & Provenance** | Immutable Ledger | Append-only Cryptographic Hash Chain | 100% Traceability |
| **Database Cluster** | PostgreSQL HA | Multi-AZ Sync Replication with RLS | RPO = 0, RTO < 30s |

---

# Commercials & Milestone Schedule

The commercial model provides full transparency over the 36-month contract lifecycle, including turnkey data migration, clinician onboarding, and 24/7 Tier-3 support.

| Phase / Deliverable | Target Timeline | Key Milestone Deliverable | Investment (£ GBP) |
| :--- | :--- | :--- | :--- |
| **Phase 1: Ingestion & Schema Discovery** | Months 1 – 3 | Legacy data extraction, schema validation, and sandbox deployment | £280,000 |
| **Phase 2: Core Platform Rollout** | Months 4 – 12 | Primary clinical EHR deployment and pathology integration | £540,000 |
| **Phase 3: Full Ward Transition** | Months 13 – 24 | Complete hospital-wide transition and 24/7 dedicated support | £380,000 |
| **Phase 4: Optimization & Maintenance** | Months 25 – 36 | Annual maintenance, SLA guarantees, and security audits | £220,000 |
| **Total Contract Value** | **36 Months** | **Turnkey Implementation & Sovereign Hosting** | **£1,420,000** |

> [!TIP]
> Fixed-price milestone billing ensures Northwind Health Trust carries zero budgetary overrun risk throughout the phased EHR rollout.
"""

    meta = ProposalMeta(
        client_name="Northwind Health Trust",
        rfp_title="Electronic Records Platform Replacement",
        org_name="BidForge Enterprise Systems Ltd",
        proposal_date="August 2026",
        contact_name="Alexander Okafor, Chief Bid Architect",
        contact_email="a.okafor@bidforge.ai",
        contact_phone="+44 (0) 20 7946 0912",
        classification="COMMERCIAL IN CONFIDENCE",
        reference="BF-NHS-2026-08A",
        include_cover=True,
        include_toc=True,
    )

    doc = parse_document(markdown_content, meta=meta)

    # 1. Render PDF
    pdf_bytes, _ = render_pdf_sync(doc)
    pdf_path = os.path.join(downloads_dir, "06_Northwind_Health_Trust_Proposal.pdf")
    with open(pdf_path, "wb") as f:
        f.write(pdf_bytes)
    print(f"Saved PDF to: {pdf_path}")

    # 2. Render DOCX
    docx_bytes, _ = render_docx_sync(doc)
    docx_path = os.path.join(downloads_dir, "07_Northwind_Health_Trust_Proposal.docx")
    with open(docx_path, "wb") as f:
        f.write(docx_bytes)
    print(f"Saved DOCX to: {docx_path}")

    # 3. Convert PDF pages to high-res PNG images using pypdfium2
    pdf_doc = pdfium.PdfDocument(pdf_path)
    for i, page in enumerate(pdf_doc):
        image = page.render(scale=3.0).to_pil()
        page_png = os.path.join(downloads_dir, f"06_Generated_Proposal_PDF_Page_{i+1}.png")
        image.save(page_png)
        print(f"Saved PDF Page {i+1} screenshot to: {page_png}")

    # 4. QuickLook screenshot of DOCX
    subprocess.run(["qlmanage", "-t", "-s", "2048", "-o", downloads_dir, docx_path], capture_output=True)
    ql_thumb = os.path.join(downloads_dir, "07_Northwind_Health_Trust_Proposal.docx.png")
    target_docx_png = os.path.join(downloads_dir, "07_Generated_Proposal_DOCX.png")
    if os.path.exists(ql_thumb):
        os.rename(ql_thumb, target_docx_png)
        print(f"Saved DOCX screenshot to: {target_docx_png}")

if __name__ == "__main__":
    generate_sample_exports()
