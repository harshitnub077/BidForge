"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import type { Session } from "@supabase/supabase-js";
import { AlertTriangle, ArrowUpRight, Briefcase, Building2, Plus, RefreshCw, Search } from "lucide-react";
import Link from "next/link";
import { supabase } from "@/lib/supabase";
import { ApiError, apiJson } from "@/lib/api";

interface Client {
  name: string;
  proposals_count: number;
  won_count: number;
  industry: string;
  last_activity: string | null;
}

function initials(name: string | undefined | null): string {
  const words = (name || "").trim().split(/\s+/).filter(Boolean);
  if (!words.length) return "—";
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return (words[0][0] + words[1][0]).toUpperCase();
}

function relativeDate(iso: string | null): string {
  if (!iso) return "No activity recorded";
  const then = new Date(iso);
  if (Number.isNaN(then.getTime())) return "No activity recorded";

  const days = Math.floor((Date.now() - then.getTime()) / 86_400_000);
  if (days <= 0) return "Today";
  if (days === 1) return "Yesterday";
  if (days < 30) return `${days} days ago`;
  if (days < 365) return `${Math.round(days / 30)} months ago`;
  return then.toLocaleDateString();
}

export default function ClientsPage() {
  const [session, setSession] = useState<Session | null>(null);
  const [clients, setClients] = useState<Client[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => setSession(data.session));
  }, []);

  const load = useCallback(async () => {
    if (!session) return;
    setLoading(true);
    setError(null);
    try {
      const data = await apiJson<Client[]>("/dashboard/clients", {
        token: session.access_token,
      });
      setClients(Array.isArray(data) ? data : []);
    } catch (caught) {
      setError(
        caught instanceof ApiError
          ? caught.message
          : "Could not reach the API. Is the backend running on port 8000?",
      );
      setClients([]);
    } finally {
      setLoading(false);
    }
  }, [session]);

  useEffect(() => {
    if (!session) return;
    let active = true;
    apiJson<Client[]>("/dashboard/clients", {
      token: session.access_token,
    })
      .then((data) => {
        if (active) setClients(Array.isArray(data) ? data : []);
      })
      .catch((caught) => {
        if (!active) return;
        setError(
          caught instanceof ApiError
            ? caught.message
            : "Could not reach the API. Is the backend running on port 8000?",
        );
        setClients([]);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [session]);

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return clients;
    return clients.filter(
      (client) =>
        (client.name || "").toLowerCase().includes(needle) ||
        (client.industry || "").toLowerCase().includes(needle),
    );
  }, [clients, query]);

  const totalProposals = clients.reduce((sum, client) => sum + (client.proposals_count || 0), 0);
  const totalWon = clients.reduce((sum, client) => sum + (client.won_count || 0), 0);
  const repeatClients = clients.filter((client) => (client.proposals_count || 0) > 1).length;

  return (
    <div className="relative z-10 w-full">
      <header className="mb-6 flex flex-col justify-between gap-3 border-b border-[#27272a] pb-4 sm:flex-row sm:items-center">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-white">Clients</h1>
          <p className="mt-0.5 text-xs text-zinc-400">
            Every organisation you have bid to, derived from your proposal history.
          </p>
        </div>

        <div className="flex items-center gap-2 self-start sm:self-auto">
          <button
            type="button"
            onClick={() => void load()}
            disabled={loading || !session}
            className="focus-ring inline-flex items-center gap-1.5 rounded-md border border-[#27272a] bg-[#18181b] px-2.5 py-1.5 text-xs font-medium text-zinc-300 transition-colors hover:bg-[#222226] disabled:opacity-40"
          >
            <RefreshCw size={12} className={loading ? "animate-spin" : ""} />
            Refresh
          </button>
          <Link
            href="/"
            className="focus-ring inline-flex items-center gap-1.5 rounded-md bg-white px-3 py-1.5 text-xs font-semibold whitespace-nowrap text-zinc-950 transition-colors hover:bg-zinc-200"
          >
            <Plus size={13} className="stroke-[2.5]" />
            <span>New proposal</span>
          </Link>
        </div>
      </header>

      {error && (
        <div className="mb-6 flex items-start gap-2.5 rounded-lg border border-amber-500/25 bg-amber-500/[0.05] p-4">
          <AlertTriangle size={15} className="mt-px shrink-0 text-amber-400" />
          <div>
            <p className="text-xs font-semibold text-amber-300">Client list unavailable</p>
            <p className="mt-0.5 text-[11px] leading-4 text-zinc-400">{error}</p>
          </div>
        </div>
      )}

      {/* Three counts, all of them derived from the same rows below. The previous
          version showed a "94.8% Portfolio Retention" figure nothing computed. */}
      <div className="mb-6 grid grid-cols-2 gap-3 md:grid-cols-3">
        <div className="surface-card p-3.5">
          <span className="block font-mono text-[10px] tracking-wider text-zinc-400 uppercase">
            Clients
          </span>
          <span className="mt-1 block text-xl font-bold text-white">
            {loading ? "—" : clients.length}
          </span>
        </div>
        <div className="surface-card p-3.5">
          <span className="block font-mono text-[10px] tracking-wider text-zinc-400 uppercase">
            Proposals sent
          </span>
          <span className="mt-1 block text-xl font-bold text-sky-400">
            {loading ? "—" : totalProposals}
          </span>
        </div>
        <div className="surface-card p-3.5">
          <span className="block font-mono text-[10px] tracking-wider text-zinc-400 uppercase">
            Repeat clients
          </span>
          <span className="mt-1 block text-xl font-bold text-emerald-400">
            {loading ? "—" : repeatClients}
          </span>
          <span className="mt-0.5 block text-[10px] text-zinc-500">
            {loading ? "" : `${totalWon} bid${totalWon === 1 ? "" : "s"} won overall`}
          </span>
        </div>
      </div>

      <div className="surface-card mb-5 flex items-center justify-between gap-3 p-2.5">
        <div className="relative w-full md:w-72">
          <Search size={13} className="absolute top-1/2 left-3 -translate-y-1/2 text-zinc-500" />
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search by client or industry…"
            aria-label="Search clients"
            className="focus-ring w-full rounded border border-[#27272a] bg-[#09090b] py-1.5 pr-3 pl-8 text-xs text-white placeholder:text-zinc-500 focus:border-zinc-500 focus:outline-none"
          />
        </div>
        <div className="hidden font-mono text-[11px] text-zinc-500 sm:block">
          {filtered.length} shown
        </div>
      </div>

      {loading ? (
        <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {Array.from({ length: 4 }).map((_, index) => (
            <div key={index} className="surface-card rounded-lg p-4">
              <div className="shimmer-line mb-3 h-8 w-8 rounded" />
              <div className="shimmer-line mb-2 h-3.5 w-3/4 rounded" />
              <div className="shimmer-line h-3 w-1/2 rounded" />
            </div>
          ))}
        </div>
      ) : filtered.length === 0 ? (
        <div className="surface-card flex flex-col items-center rounded-lg border-dashed border-[#27272a] p-12 text-center">
          <Building2 size={24} className="mb-2 text-zinc-600" />
          <h3 className="mb-1 text-sm font-semibold text-white">
            {query ? "No matching clients" : "No clients yet"}
          </h3>
          <p className="mb-4 max-w-sm text-xs text-zinc-400">
            {query
              ? "Nothing matches that search."
              : "A client appears here as soon as you generate a proposal addressed to them."}
          </p>
          {!query && (
            <Link
              href="/"
              className="focus-ring rounded-md bg-white px-3.5 py-1.5 text-xs font-semibold text-zinc-950 transition-colors hover:bg-zinc-200"
            >
              Open the studio
            </Link>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {filtered.map((client) => (
            <div
              key={client.name}
              className="surface-card flex flex-col justify-between rounded-lg p-4"
            >
              <div>
                <div className="mb-3 flex items-start justify-between gap-2">
                  <div className="flex h-8 w-8 items-center justify-center rounded border border-[#27272a] bg-[#18181b] font-mono text-xs font-bold text-white">
                    {initials(client.name)}
                  </div>
                  {client.won_count > 0 && (
                    <span className="rounded border border-emerald-500/20 bg-emerald-500/10 px-2 py-0.5 font-mono text-[10px] font-medium tracking-wider text-emerald-400 uppercase">
                      {client.won_count} won
                    </span>
                  )}
                </div>

                <h3 className="mb-1 truncate text-sm font-semibold text-white" title={client.name}>
                  {client.name}
                </h3>
                {client.industry && (
                  <p className="mb-1.5 truncate text-[11px] text-zinc-500" title={client.industry}>
                    {client.industry}
                  </p>
                )}
                <p className="flex items-center gap-1.5 text-xs text-zinc-400">
                  <Briefcase size={12} className="text-zinc-500" />
                  <span>
                    {client.proposals_count} proposal{client.proposals_count === 1 ? "" : "s"}
                  </span>
                </p>
              </div>

              <div className="mt-4 flex items-center justify-between border-t border-[#27272a] pt-3 text-xs">
                <span className="font-mono text-[10px] text-zinc-500">
                  {relativeDate(client.last_activity)}
                </span>
                <Link
                  href="/"
                  className="focus-ring flex items-center gap-1 text-xs font-medium text-zinc-200 hover:text-white hover:underline"
                >
                  <span>New bid</span>
                  <ArrowUpRight size={12} />
                </Link>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
