"use client";

import { useCallback, useEffect, useState } from "react";
import type { Session } from "@supabase/supabase-js";
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  FileText,
  PenLine,
  Plus,
  RefreshCw,
  ShieldCheck,
} from "lucide-react";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip as RechartsTooltip,
  XAxis,
  YAxis,
} from "recharts";
import Link from "next/link";
import { supabase } from "@/lib/supabase";
import { ApiError, apiJson } from "@/lib/api";

interface ChartPoint {
  key: string;
  name: string;
  proposals: number;
  wins: number;
  losses: number;
}

interface AnalyticsData {
  total_proposals: number;
  won_proposals: number;
  lost_proposals: number;
  in_flight: number;
  draft_proposals: number;
  /** null when nothing has been decided yet — a 0% win rate would be a lie. */
  win_rate: number | null;
  decided_proposals: number;
  chartData: ChartPoint[];
  chart_window_months: number;
  outside_window: number;
}

const TOOLTIP_STYLE = {
  backgroundColor: "#121215",
  borderColor: "#27272a",
  borderRadius: "6px",
  fontSize: "11.5px",
  color: "white",
} as const;

function Kpi({
  label,
  value,
  icon,
  tone = "text-white",
  note,
}: {
  label: string;
  value: string;
  icon: React.ReactNode;
  tone?: string;
  note: string;
}) {
  return (
    <div className="surface-card flex flex-col justify-between p-4">
      <div className="flex items-center justify-between text-zinc-400">
        <span className="font-mono text-[11px] tracking-wider uppercase">{label}</span>
        {icon}
      </div>
      <div className="my-2">
        <span className={`text-2xl font-bold tracking-tight ${tone}`}>{value}</span>
      </div>
      <div className="text-[11px] leading-4 text-zinc-500">{note}</div>
    </div>
  );
}

export default function AnalyticsPage() {
  const [session, setSession] = useState<Session | null>(null);
  const [analytics, setAnalytics] = useState<AnalyticsData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => setSession(data.session));
  }, []);

  const load = useCallback(async () => {
    if (!session) return;
    setLoading(true);
    setError(null);
    try {
      setAnalytics(
        await apiJson<AnalyticsData>("/dashboard/analytics", {
          token: session.access_token,
        }),
      );
    } catch (caught) {
      setError(
        caught instanceof ApiError
          ? caught.message
          : "Could not reach the API. Is the backend running on port 8000?",
      );
      setAnalytics(null);
    } finally {
      setLoading(false);
    }
  }, [session]);

  useEffect(() => {
    if (!session) return;
    let active = true;
    apiJson<AnalyticsData>("/dashboard/analytics", {
      token: session.access_token,
    })
      .then((data) => {
        if (active) setAnalytics(data);
      })
      .catch((caught) => {
        if (!active) return;
        setError(
          caught instanceof ApiError
            ? caught.message
            : "Could not reach the API. Is the backend running on port 8000?",
        );
        setAnalytics(null);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [session]);

  const total = analytics?.total_proposals ?? 0;
  const won = analytics?.won_proposals ?? 0;
  const decided = analytics?.decided_proposals ?? 0;
  const winRate = analytics?.win_rate ?? null;
  const hasHistory = (analytics?.chartData ?? []).some((point) => point.proposals > 0);

  return (
    <div className="relative z-10 w-full">
      <header className="mb-6 flex flex-col justify-between gap-3 border-b border-[#27272a] pb-4 sm:flex-row sm:items-center">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-white">Pipeline analytics</h1>
          <p className="mt-0.5 text-xs text-zinc-400">
            Volume and outcomes for the proposals in your account. Every figure below is
            counted from your own records.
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
            <p className="text-xs font-semibold text-amber-300">Analytics unavailable</p>
            <p className="mt-0.5 text-[11px] leading-4 text-zinc-400">{error}</p>
          </div>
        </div>
      )}

      <div className="mb-6 grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-4">
        <Kpi
          label="Proposals generated"
          value={loading ? "—" : String(total)}
          icon={<FileText size={15} className="text-zinc-500" />}
          note={
            analytics && analytics.outside_window > 0
              ? `${analytics.outside_window} older than the ${analytics.chart_window_months}-month chart`
              : "All time"
          }
        />
        <Kpi
          label="Win rate"
          value={loading ? "—" : winRate === null ? "—" : `${winRate}%`}
          tone={winRate === null ? "text-zinc-400" : "text-emerald-400"}
          icon={<CheckCircle2 size={15} className="text-emerald-400" />}
          note={
            winRate === null
              ? "No bids decided yet"
              : `${won} won of ${decided} decided`
          }
        />
        <Kpi
          label="Awaiting decision"
          value={loading ? "—" : String(analytics?.in_flight ?? 0)}
          tone="text-sky-400"
          icon={<Clock size={15} className="text-sky-400" />}
          note="Submitted or under review"
        />
        <Kpi
          label="In draft"
          value={loading ? "—" : String(analytics?.draft_proposals ?? 0)}
          icon={<PenLine size={15} className="text-zinc-500" />}
          note="Not yet submitted"
        />
      </div>

      {!loading && !error && !hasHistory ? (
        <div className="surface-card flex flex-col items-center rounded-lg border-dashed border-[#27272a] p-12 text-center">
          <FileText size={24} className="mb-2 text-zinc-600" />
          <h3 className="mb-1 text-sm font-semibold text-white">Nothing to chart yet</h3>
          <p className="mb-4 max-w-sm text-xs text-zinc-400">
            Charts appear once you have generated a proposal. Nothing here is sample data.
          </p>
          <Link
            href="/"
            className="focus-ring rounded-md bg-white px-3.5 py-1.5 text-xs font-semibold text-zinc-950 transition-colors hover:bg-zinc-200"
          >
            Open the studio
          </Link>
        </div>
      ) : (
        <div className="mb-6 grid grid-cols-1 gap-5 xl:grid-cols-2">
          <div className="surface-card rounded-lg border border-[#27272a] p-4">
            <div className="mb-4 flex items-center justify-between border-b border-[#27272a] pb-2.5">
              <div>
                <h3 className="text-xs font-semibold tracking-tight text-white">
                  Proposals per month
                </h3>
                <p className="mt-0.5 text-[11px] text-zinc-400">
                  Rolling {analytics?.chart_window_months ?? 12} months to today
                </p>
              </div>
              <span className="font-mono text-[10px] text-zinc-500 uppercase">Volume</span>
            </div>

            <div className="h-[220px] w-full">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart
                  data={analytics?.chartData ?? []}
                  margin={{ top: 5, right: 5, left: -25, bottom: 0 }}
                >
                  <defs>
                    <linearGradient id="volumeGrad" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#ffffff" stopOpacity={0.2} />
                      <stop offset="95%" stopColor="#ffffff" stopOpacity={0} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" stroke="#1f1f23" vertical={false} />
                  <XAxis
                    dataKey="name"
                    stroke="#52525b"
                    fontSize={10}
                    tickLine={false}
                    axisLine={false}
                    dy={6}
                  />
                  <YAxis
                    stroke="#52525b"
                    fontSize={10}
                    tickLine={false}
                    axisLine={false}
                    allowDecimals={false}
                  />
                  <RechartsTooltip
                    contentStyle={TOOLTIP_STYLE}
                    itemStyle={{ color: "#ffffff", fontWeight: "bold" }}
                    cursor={{ stroke: "#3f3f46", strokeWidth: 1 }}
                  />
                  <Area
                    type="monotone"
                    dataKey="proposals"
                    name="Proposals"
                    stroke="#ffffff"
                    strokeWidth={1.5}
                    fillOpacity={1}
                    fill="url(#volumeGrad)"
                    activeDot={{ r: 4, fill: "#ffffff", stroke: "#09090b", strokeWidth: 2 }}
                  />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          </div>

          <div className="surface-card rounded-lg border border-[#27272a] p-4">
            <div className="mb-4 flex items-center justify-between border-b border-[#27272a] pb-2.5">
              <div>
                <h3 className="text-xs font-semibold tracking-tight text-white">
                  Decided bids
                </h3>
                <p className="mt-0.5 text-[11px] text-zinc-400">
                  Won against lost, by month decided
                </p>
              </div>
              <span className="font-mono text-[10px] text-zinc-500 uppercase">Outcome</span>
            </div>

            <div className="h-[220px] w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart
                  data={analytics?.chartData ?? []}
                  margin={{ top: 5, right: 5, left: -25, bottom: 0 }}
                >
                  <CartesianGrid strokeDasharray="3 3" stroke="#1f1f23" vertical={false} />
                  <XAxis
                    dataKey="name"
                    stroke="#52525b"
                    fontSize={10}
                    tickLine={false}
                    axisLine={false}
                    dy={6}
                  />
                  <YAxis
                    stroke="#52525b"
                    fontSize={10}
                    tickLine={false}
                    axisLine={false}
                    allowDecimals={false}
                  />
                  <RechartsTooltip contentStyle={TOOLTIP_STYLE} cursor={{ fill: "rgba(255,255,255,0.02)" }} />
                  <Bar dataKey="wins" name="Won" fill="#10b981" radius={[3, 3, 0, 0]} />
                  <Bar dataKey="losses" name="Lost" fill="#3f3f46" radius={[3, 3, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>
        </div>
      )}

      {/* Describes what the application actually enforces. The previous banner
          advertised "Enterprise SOC2 Type II", which is a certification, not a
          feature, and this project does not hold one. */}
      <div className="surface-card flex flex-col items-start justify-between gap-3 rounded-lg border border-[#27272a] p-4 sm:flex-row sm:items-center">
        <div className="flex items-center gap-2.5">
          <ShieldCheck size={18} className="shrink-0 text-emerald-400" />
          <div>
            <h4 className="text-xs font-semibold text-white">Per-organisation data isolation</h4>
            <p className="mt-0.5 text-[11px] leading-4 text-zinc-400">
              Proposals, uploaded RFPs and their embeddings are scoped to your organisation
              by Postgres row level security, enforced by the database rather than the
              application.
            </p>
          </div>
        </div>
        <span className="shrink-0 rounded border border-emerald-500/20 bg-emerald-500/10 px-2 py-0.5 font-mono text-[10px] tracking-wider text-emerald-400 uppercase">
          RLS enforced
        </span>
      </div>
    </div>
  );
}
