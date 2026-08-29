"use client";

import { useId } from "react";
import { Building2, DollarSign, Mail, Target, Wand2 } from "lucide-react";
import { cn } from "@/lib/utils";

export interface BriefFields {
  client_name: string;
  industry: string;
  rfp_title: string;
  org_name: string;
  deal_size: string;
  pain_points: string;
  differentiators: string;
  case_studies: string;
  compliance_reqs: string;
  contact_name: string;
  contact_email: string;
  contact_phone: string;
  proposal_date: string;
}

export const EMPTY_BRIEF: BriefFields = {
  client_name: "",
  industry: "",
  rfp_title: "",
  org_name: "",
  deal_size: "",
  pain_points: "",
  differentiators: "",
  case_studies: "",
  compliance_reqs: "",
  contact_name: "",
  contact_email: "",
  contact_phone: "",
  proposal_date: "",
};

/** Fields the RFP extractor can populate. Contact details are ours, never theirs. */
export const AUTOFILLABLE: (keyof BriefFields)[] = [
  "client_name",
  "industry",
  "rfp_title",
  "deal_size",
  "pain_points",
  "compliance_reqs",
  "differentiators",
  "case_studies",
];

export function briefErrors(brief: BriefFields): Partial<Record<keyof BriefFields, string>> {
  const errors: Partial<Record<keyof BriefFields, string>> = {};
  if (!brief.client_name.trim()) errors.client_name = "Required — the document is addressed to them.";
  if (!brief.rfp_title.trim()) errors.rfp_title = "Required — this titles the proposal.";
  if (brief.contact_email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(brief.contact_email.trim())) {
    errors.contact_email = "That does not look like an email address.";
  }
  return errors;
}

interface FieldProps {
  label: string;
  name: keyof BriefFields;
  value: string;
  onChange: (name: keyof BriefFields, value: string) => void;
  placeholder?: string;
  hint?: string;
  error?: string;
  required?: boolean;
  rows?: number;
  type?: string;
  inferred?: boolean;
  maxLength?: number;
}

function Field({
  label,
  name,
  value,
  onChange,
  placeholder,
  hint,
  error,
  required,
  rows,
  type = "text",
  inferred,
  maxLength,
}: FieldProps) {
  const id = useId();
  const describedBy = error ? `${id}-error` : hint ? `${id}-hint` : undefined;
  const shared = {
    id,
    name,
    value,
    placeholder,
    maxLength,
    "aria-invalid": error ? true : undefined,
    "aria-describedby": describedBy,
    onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
      onChange(name, event.target.value),
    className: cn("premium-input", error && "premium-input-error"),
  };

  return (
    <div>
      <div className="mb-1.5 flex items-baseline justify-between gap-2">
        <label htmlFor={id} className="text-[11px] font-medium text-zinc-300">
          {label}
          {required && <span className="ml-0.5 text-zinc-500">*</span>}
        </label>
        {inferred && (
          <span
            className="rounded bg-amber-500/10 px-1.5 py-px text-[9px] font-medium tracking-wide text-amber-400/90 uppercase"
            title="Inferred from the RFP rather than stated in it — check before submitting."
          >
            inferred
          </span>
        )}
      </div>

      {rows ? <textarea {...shared} rows={rows} /> : <input {...shared} type={type} />}

      {error ? (
        <p id={`${id}-error`} className="mt-1 text-[11px] text-amber-400">
          {error}
        </p>
      ) : hint ? (
        <p id={`${id}-hint`} className="mt-1 text-[11px] leading-4 text-zinc-600">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

function GroupHeading({ icon, title, note }: { icon: React.ReactNode; title: string; note?: string }) {
  return (
    <div className="flex items-baseline gap-2">
      <span className="mt-px text-zinc-500">{icon}</span>
      <div>
        <h3 className="text-[12px] font-semibold text-zinc-100">{title}</h3>
        {note && <p className="mt-0.5 text-[11px] text-zinc-600">{note}</p>}
      </div>
    </div>
  );
}

interface BriefFormProps {
  brief: BriefFields;
  errors: Partial<Record<keyof BriefFields, string>>;
  inferred: string[];
  onChange: (name: keyof BriefFields, value: string) => void;
  onAutofill: () => void;
  autofillState: "unavailable" | "ready" | "applying" | "no-data";
}

export default function BriefForm({
  brief,
  errors,
  inferred,
  onChange,
  onAutofill,
  autofillState,
}: BriefFormProps) {
  const inferredSet = new Set(inferred);
  const canAutofill = autofillState === "ready";

  const autofillLabel =
    autofillState === "applying"
      ? "Applying…"
      : autofillState === "no-data"
        ? "Nothing extracted"
        : "Fill from RFP";

  const autofillTitle =
    autofillState === "unavailable"
      ? "Upload an RFP to enable this."
      : autofillState === "no-data"
        ? "The extractor returned nothing for this document — fill the brief in by hand."
        : "Copy what the extractor found in the RFP into these fields.";

  return (
    <div className="space-y-6">
      <div className="flex items-start justify-between gap-3 border-b border-[#27272a] pb-4">
        <div>
          <h2 className="text-[13px] font-semibold text-white">Bid brief</h2>
          <p className="mt-0.5 text-[11px] leading-4 text-zinc-500">
            Everything here reaches the draft. What you leave empty, the AI leaves out
            rather than inventing.
          </p>
        </div>
        <button
          type="button"
          onClick={onAutofill}
          disabled={!canAutofill}
          title={autofillTitle}
          className={cn(
            "focus-ring inline-flex shrink-0 items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-[11px] font-medium transition-colors",
            canAutofill
              ? "cursor-pointer border-[#27272a] bg-[#18181b] text-zinc-200 hover:bg-[#222226]"
              : "cursor-not-allowed border-[#232326] bg-[#131316] text-zinc-600",
          )}
        >
          <Wand2 size={12} className={autofillState === "applying" ? "animate-spin" : ""} />
          {autofillLabel}
        </button>
      </div>

      {/* Who we are bidding to */}
      <section className="space-y-4">
        <GroupHeading icon={<Building2 size={13} />} title="The opportunity" />
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field
            label="Client organisation"
            name="client_name"
            value={brief.client_name}
            onChange={onChange}
            placeholder="Northwind Health Trust"
            required
            error={errors.client_name}
            inferred={inferredSet.has("client_name")}
            maxLength={200}
          />
          <Field
            label="Industry"
            name="industry"
            value={brief.industry}
            onChange={onChange}
            placeholder="Public healthcare"
            inferred={inferredSet.has("industry")}
            maxLength={200}
          />
        </div>
        <Field
          label="RFP title"
          name="rfp_title"
          value={brief.rfp_title}
          onChange={onChange}
          placeholder="Electronic records platform replacement"
          required
          error={errors.rfp_title}
          inferred={inferredSet.has("rfp_title")}
          maxLength={300}
        />
      </section>

      <hr className="border-[#27272a]" />

      {/* Commercials */}
      <section className="space-y-4">
        <GroupHeading icon={<DollarSign size={13} />} title="Commercials" />
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field
            label="Bidding entity"
            name="org_name"
            value={brief.org_name}
            onChange={onChange}
            placeholder="Your company name"
            hint="Appears on the cover and in the footer."
            maxLength={200}
          />
          <Field
            label="Contract value or budget"
            name="deal_size"
            value={brief.deal_size}
            onChange={onChange}
            placeholder="£1.4m over three years"
            hint="Drives the pricing table. Leave blank to omit pricing."
            inferred={inferredSet.has("deal_size")}
            maxLength={120}
          />
        </div>
      </section>

      <hr className="border-[#27272a]" />

      {/* Substance */}
      <section className="space-y-5">
        <GroupHeading
          icon={<Target size={13} />}
          title="Substance"
          note="The draft is only as specific as this section."
        />
        <Field
          label="What sets you apart"
          name="differentiators"
          value={brief.differentiators}
          onChange={onChange}
          rows={3}
          placeholder="In-house clinical safety officer; NHS-hosted deployment; migration tooling that keeps legacy records queryable during cutover"
          inferred={inferredSet.has("differentiators")}
          maxLength={4000}
        />
        <Field
          label="The problems they have stated"
          name="pain_points"
          value={brief.pain_points}
          onChange={onChange}
          rows={3}
          placeholder="Clinicians retype data across three systems; no single patient view; the incumbent contract ends in March"
          inferred={inferredSet.has("pain_points")}
          maxLength={4000}
        />
        <Field
          label="Compliance and security requirements"
          name="compliance_reqs"
          value={brief.compliance_reqs}
          onChange={onChange}
          rows={2}
          placeholder="DSPT, DCB0129, ISO 27001, UK data residency"
          hint="Each item becomes a row in the traceability matrix."
          inferred={inferredSet.has("compliance_reqs")}
          maxLength={4000}
        />
        <Field
          label="Evidence you can actually stand behind"
          name="case_studies"
          value={brief.case_studies}
          onChange={onChange}
          rows={3}
          placeholder="Two trusts migrated in 2025; 11 weeks each; zero unplanned clinical downtime"
          hint="Only cite what you can produce on request — the draft will not invent proof."
          inferred={inferredSet.has("case_studies")}
          maxLength={4000}
        />
      </section>

      <hr className="border-[#27272a]" />

      {/* Submission details — these were collected by the API but had no UI. */}
      <section className="space-y-4">
        <GroupHeading
          icon={<Mail size={13} />}
          title="Submission details"
          note="Printed on the cover page and used to replace contact placeholders in the body."
        />
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field
            label="Bid contact"
            name="contact_name"
            value={brief.contact_name}
            onChange={onChange}
            placeholder="A. Okafor, Bid Director"
            maxLength={160}
          />
          <Field
            label="Submission date"
            name="proposal_date"
            value={brief.proposal_date}
            onChange={onChange}
            type="date"
            hint="Also anchors the implementation timeline."
          />
          <Field
            label="Email"
            name="contact_email"
            value={brief.contact_email}
            onChange={onChange}
            type="email"
            placeholder="bids@yourcompany.com"
            error={errors.contact_email}
            maxLength={200}
          />
          <Field
            label="Phone"
            name="contact_phone"
            value={brief.contact_phone}
            onChange={onChange}
            type="tel"
            placeholder="+44 20 7946 0100"
            maxLength={60}
          />
        </div>
      </section>
    </div>
  );
}
