"use client";

import React, { useCallback, useEffect, useState } from "react";
import { useAuthStore } from "../../../store/auth.store";
import { toast } from "sonner";
import { trackEvent } from "@/lib/gtag";
import {
  ShieldAlert,
  ShieldCheck,
  RefreshCw,
  Ban,
  CheckCircle2,
  Activity,
  Lock,
  Radar,
  Loader2,
} from "lucide-react";

interface SeriesPoint {
  label: string;
  uniqueVisitors: number;
  totalRequests: number;
  percentCached: number;
  dataServedBytes: number;
  dataCachedBytes: number;
  blockedAttacks: number;
}

interface SecurityEvent {
  id: string;
  timestamp: string;
  type: string;
  severity: "HIGH" | "CRITICAL" | "MEDIUM";
  ip: string;
  method: string;
  path: string;
  userAgent: string;
  action: string;
  detail?: string;
}

interface SecurityOverview {
  range: "24h" | "7d" | "30d";
  summary: {
    uniqueVisitors: number;
    totalRequests: number;
    percentCached: number;
    totalDataServedBytes: number;
    dataCachedBytes: number;
    blockedAttacks: number;
    deceptionTrapHits: number;
    blockedIpsCount: number;
  };
  series: SeriesPoint[];
  events: SecurityEvent[];
  blockedIps: string[];
  decoyEndpoints: string[];
  hardeningChecks: Array<{ id: string; label: string; status: string }>;
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return "0 B";
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

function formatCompact(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(2)}k`;
  return String(n);
}

function TrafficMetricRow({
  title,
  valueLabel,
  points,
  labels,
  strokeColor = "#0284c7",
  fillColor = "rgba(2, 132, 199, 0.14)",
  unitFormatter = (v: number) => formatCompact(v),
}: {
  title: string;
  valueLabel: string;
  points: number[];
  labels: string[];
  strokeColor?: string;
  fillColor?: string;
  unitFormatter?: (v: number) => string;
}) {
  const width = 760;
  const height = 110;
  const padX = 8;
  const padY = 12;
  const maxVal = Math.max(1, ...points);
  const stepX = points.length > 1 ? (width - padX * 2) / (points.length - 1) : 0;

  const coords = points.map((val, i) => {
    const x = padX + i * stepX;
    const y = height - padY - (val / maxVal) * (height - padY * 2);
    return { x, y };
  });

  const linePath = coords.map((c, idx) => `${idx === 0 ? "M" : "L"}${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(" ");
  const areaPath =
    coords.length > 0
      ? `${linePath} L${coords[coords.length - 1]!.x.toFixed(1)},${height - padY} L${coords[0]!.x.toFixed(1)},${height - padY} Z`
      : "";

  const tickIndices = labels.length > 6
    ? [0, Math.floor(labels.length / 3), Math.floor((labels.length * 2) / 3), labels.length - 1]
    : labels.map((_, i) => i);

  return (
    <div className="bg-white border border-gray-200 rounded-2xl p-5 md:p-6 shadow-sm flex flex-col md:flex-row gap-6 items-stretch">
      <div className="w-full md:w-52 shrink-0 flex flex-col justify-center border-b md:border-b-0 md:border-r border-gray-100 pb-3 md:pb-0 md:pr-4">
        <span className="text-xs font-semibold text-gray-500 uppercase tracking-wider">{title}</span>
        <span className="text-3xl font-extrabold text-gray-900 mt-1 tabular-nums">{valueLabel}</span>
      </div>

      <div className="flex-1 min-w-0 flex flex-col">
        <div className="flex justify-between text-[10px] text-gray-400 font-mono mb-1">
          <span>{unitFormatter(maxVal)}</span>
          <span>{unitFormatter(Math.round(maxVal / 2))}</span>
          <span>0</span>
        </div>
        <svg viewBox={`0 0 ${width} ${height}`} className="w-full h-28 overflow-visible">
          <line x1={padX} y1={padY} x2={width - padX} y2={padY} stroke="#f1f5f9" strokeWidth="1" />
          <line x1={padX} y1={height / 2} x2={width - padX} y2={height / 2} stroke="#f1f5f9" strokeWidth="1" />
          <line x1={padX} y1={height - padY} x2={width - padX} y2={height - padY} stroke="#e2e8f0" strokeWidth="1" />
          {areaPath && <path d={areaPath} fill={fillColor} />}
          {linePath && <path d={linePath} fill="none" stroke={strokeColor} strokeWidth="2.2" strokeLinejoin="round" />}
        </svg>
        <div className="flex justify-between text-[10px] text-gray-400 font-mono mt-1 px-1">
          {tickIndices.map((idx) => (
            <span key={idx}>{labels[idx] || ""}</span>
          ))}
        </div>
      </div>
    </div>
  );
}

export default function AdminSecurityPage() {
  const { firebaseToken } = useAuthStore();
  const [range, setRange] = useState<"24h" | "7d" | "30d">("7d");
  const [data, setData] = useState<SecurityOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [ipToBlock, setIpToBlock] = useState("");
  const [blockReason, setBlockReason] = useState("");

  const apiUrl = process.env.NEXT_PUBLIC_API_URL || "http://localhost:3000";

  const fetchOverview = useCallback(async () => {
    if (!firebaseToken) return;
    setLoading(true);
    try {
      const res = await fetch(`${apiUrl}/admin/security/overview?range=${range}`, {
        headers: { Authorization: `Bearer ${firebaseToken}` },
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.message || "Failed to load security telemetry");
      setData(json?.data ?? json);
    } catch (err: any) {
      toast.error(err?.message || "Could not load security analytics");
    } finally {
      setLoading(false);
    }
  }, [firebaseToken, apiUrl, range]);

  useEffect(() => {
    fetchOverview();
  }, [fetchOverview]);

  const handleBlockIp = async (ip: string, reason?: string) => {
    if (!ip.trim() || !firebaseToken) return;
    try {
      const res = await fetch(`${apiUrl}/admin/security/block-ip`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${firebaseToken}`,
        },
        body: JSON.stringify({ ip: ip.trim(), reason: reason || "Manual admin block" }),
      });
      if (!res.ok) throw new Error("Failed to block IP");
      toast.success(`Blocked IP ${ip.trim()}`);
      trackEvent("admin_action", { action: "block_ip" });
      setIpToBlock("");
      setBlockReason("");
      fetchOverview();
    } catch (err: any) {
      toast.error(err?.message || "Block failed");
    }
  };

  const handleUnblockIp = async (ip: string) => {
    if (!firebaseToken) return;
    try {
      const res = await fetch(`${apiUrl}/admin/security/block-ip/${encodeURIComponent(ip)}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${firebaseToken}` },
      });
      if (!res.ok) throw new Error("Failed to unblock IP");
      toast.success(`Unblocked IP ${ip}`);
      trackEvent("admin_action", { action: "unblock_ip" });
      fetchOverview();
    } catch (err: any) {
      toast.error(err?.message || "Unblock failed");
    }
  };

  const labels = (data?.series || []).map((s) => s.label);

  return (
    <div className="space-y-8 pb-16 px-4 sm:px-6 lg:px-8 pt-2">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-extrabold text-gray-900 flex items-center gap-2.0 ml-2">
            <ShieldAlert className="w-6 h-6 text-[#012972]" />
            Security, Traffic &amp; Deception Monitor
          </h1>
          <p className="text-xs text-gray-500 mt-1 ml-4">
            Cloudflare-style request telemetry, Decepticon honeypot traps and analytics.
          </p>
        </div>

        <div className="flex items-center gap-2 mr-2">
          {(["24h", "7d", "30d"] as const).map((r) => (
            <button
              key={r}
              type="button"
              onClick={() => setRange(r)}
              className={`px-3.5 py-2 rounded-xl text-xs font-bold uppercase transition-colors cursor-pointer ${range === r ? "bg-[#012972] text-white" : "bg-white border border-gray-200 text-gray-600 hover:bg-gray-50"
                }`}
            >
              {r}
            </button>
          ))}
          <button
            type="button"
            onClick={fetchOverview}
            disabled={loading}
            className="px-3.5 py-2 rounded-xl bg-white border border-gray-200 text-gray-700 hover:bg-gray-50 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
          >
            {loading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
            Refresh
          </button>
        </div>
      </div>

      {/* 4-Point Security Hardening Audit */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 px-1 sm:px-2 ">
        {(data?.hardeningChecks || []).map((chk) => (
          <div key={chk.id} className="bg-emerald-50 border border-emerald-200 rounded-xl p-3.5 flex items-start gap-2.5">
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
            <div>
              <span className="text-[10px] font-extrabold uppercase text-emerald-700 block">{chk.status}</span>
              <span className="text-xs font-semibold text-gray-800">{chk.label}</span>
            </div>
          </div>
        ))}
      </div>

      {/* Stacked Cloudflare-Style Traffic Charts */}
      {loading && !data ? (
        <div className="py-16 flex items-center justify-center text-gray-400 gap-2 px-2">
          <Loader2 className="w-6 h-6 animate-spin text-[#012972]" /> Loading security &amp; traffic metrics...
        </div>
      ) : data ? (
        <div className="space-y-5 px-1 sm:px-2">
          <TrafficMetricRow
            title="Unique Visitors"
            valueLabel={formatCompact(data.summary.uniqueVisitors)}
            points={data.series.map((s) => s.uniqueVisitors)}
            labels={labels}
            strokeColor="#0284c7"
            fillColor="rgba(2, 132, 199, 0.14)"
          />
          <TrafficMetricRow
            title="Total Requests"
            valueLabel={formatCompact(data.summary.totalRequests)}
            points={data.series.map((s) => s.totalRequests)}
            labels={labels}
            strokeColor="#2563eb"
            fillColor="rgba(37, 99, 235, 0.14)"
          />
          <TrafficMetricRow
            title="Percent Cached"
            valueLabel={`${data.summary.percentCached}%`}
            points={data.series.map((s) => s.percentCached)}
            labels={labels}
            strokeColor="#059669"
            fillColor="rgba(5, 150, 105, 0.14)"
            unitFormatter={(v) => `${v}%`}
          />
          <TrafficMetricRow
            title="Total Data Served"
            valueLabel={formatBytes(data.summary.totalDataServedBytes)}
            points={data.series.map((s) => s.dataServedBytes)}
            labels={labels}
            strokeColor="#4f46e5"
            fillColor="rgba(79, 70, 229, 0.14)"
            unitFormatter={formatBytes}
          />
          <TrafficMetricRow
            title="Data Cached"
            valueLabel={formatBytes(data.summary.dataCachedBytes)}
            points={data.series.map((s) => s.dataCachedBytes)}
            labels={labels}
            strokeColor="#0d9488"
            fillColor="rgba(13, 148, 136, 0.14)"
            unitFormatter={formatBytes}
          />
        </div>
      ) : null}

      {/* Deception & Attack Prevention Section */}
      {data && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 lg:gap-7 px-1 sm:px-2">
          {/* Left: Trap Summary & IP Blocklist */}
          <div className="bg-white border border-gray-200 rounded-2xl p-5 md:p-6 shadow-sm space-y-5">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-extrabold text-gray-900 flex items-center gap-2">
                <Radar className="w-5 h-5 text-red-600" />
                Deception &amp; Shield
              </h2>
              <span className="px-2.5 py-0.5 rounded-full bg-red-50 text-red-600 text-[10px] font-extrabold uppercase border border-red-200">
                Armed
              </span>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="p-3 rounded-xl bg-red-50 border border-red-100">
                <span className="text-[10px] uppercase font-bold text-red-600 block">Attacks Blocked</span>
                <span className="text-2xl font-black text-red-700">{data.summary.blockedAttacks}</span>
              </div>
              <div className="p-3 rounded-xl bg-amber-50 border border-amber-100">
                <span className="text-[10px] uppercase font-bold text-amber-700 block">Honeypot Hits</span>
                <span className="text-2xl font-black text-amber-800">{data.summary.deceptionTrapHits}</span>
              </div>
            </div>

            <div>
              <h3 className="text-xs font-bold uppercase text-gray-500 mb-2 flex items-center gap-1.5">
                <Lock className="w-3.5 h-3.5" /> Armed Decoy Endpoints
              </h3>
              <div className="flex flex-wrap gap-1.5">
                {data.decoyEndpoints.map((ep) => (
                  <span key={ep} className="px-2 py-0.5 rounded bg-gray-100 text-gray-700 font-mono text-[10px]">
                    {ep}
                  </span>
                ))}
              </div>
            </div>

            <div className="pt-3 border-t border-gray-100 space-y-2">
              <h3 className="text-xs font-bold uppercase text-gray-500">Block Attacker IP</h3>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={ipToBlock}
                  onChange={(e) => setIpToBlock(e.target.value)}
                  placeholder="IP address (e.g. 1.2.3.4)"
                  className="flex-1 px-3 py-1.5 text-xs border border-gray-300 rounded-lg outline-none focus:border-[#012972]"
                />
                <button
                  type="button"
                  onClick={() => handleBlockIp(ipToBlock, blockReason)}
                  className="px-3 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-bold cursor-pointer"
                >
                  Block
                </button>
              </div>
              {data.blockedIps.length > 0 && (
                <div className="space-y-1.5 pt-2">
                  <span className="text-[10px] font-bold uppercase text-gray-400">Active Blocked IPs ({data.blockedIps.length})</span>
                  {data.blockedIps.map((ip) => (
                    <div key={ip} className="flex items-center justify-between px-2.5 py-1.5 bg-red-50/70 border border-red-100 rounded-lg text-xs">
                      <span className="font-mono font-semibold text-red-700">{ip}</span>
                      <button
                        type="button"
                        onClick={() => handleUnblockIp(ip)}
                        className="text-[10px] font-bold text-gray-600 hover:text-gray-900 underline cursor-pointer"
                      >
                        Unblock
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Right: Live Attack & Deception Event Log */}
          <div className="lg:col-span-2 bg-white border border-gray-200 rounded-2xl p-5 md:p-6 shadow-sm flex flex-col">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-base font-extrabold text-gray-900 flex items-center gap-2">
                <Activity className="w-5 h-5 text-[#012972]" />
                Recent Attack &amp; Deception Events
              </h2>
              <span className="text-xs text-gray-400 font-semibold">{data.events.length} events</span>
            </div>

            {data.events.length === 0 ? (
              <div className="flex-1 flex flex-col items-center justify-center py-12 text-center text-gray-400">
                <ShieldCheck className="w-10 h-10 text-emerald-500 mb-2" />
                <p className="text-sm font-semibold text-gray-600">No attack probes or deception triggers recorded yet.</p>
                <p className="text-xs text-gray-400 mt-1">All SQLi, XSS, path traversal, rate-limit, and decoy trap events appear here in real time.</p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-gray-200 text-[10px] uppercase text-gray-500">
                      <th className="py-2 pr-3">Time</th>
                      <th className="py-2 pr-3">Type</th>
                      <th className="py-2 pr-3">IP</th>
                      <th className="py-2 pr-3">Target</th>
                      <th className="py-2 pr-3">Action</th>
                      <th className="py-2 text-right">Control</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {data.events.map((ev) => (
                      <tr key={ev.id} className="hover:bg-gray-50">
                        <td className="py-2.5 pr-3 font-mono text-[11px] text-gray-500 whitespace-nowrap">
                          {new Date(ev.timestamp).toLocaleString("en-IN")}
                        </td>
                        <td className="py-2.5 pr-3">
                          <span className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase ${ev.severity === "CRITICAL"
                            ? "bg-red-100 text-red-700"
                            : ev.severity === "HIGH"
                              ? "bg-amber-100 text-amber-800"
                              : "bg-blue-100 text-blue-700"
                            }`}>
                            {ev.type}
                          </span>
                        </td>
                        <td className="py-2.5 pr-3 font-mono text-gray-800">{ev.ip}</td>
                        <td className="py-2.5 pr-3 font-mono text-gray-600 max-w-[200px] truncate" title={ev.path}>
                          {ev.method} {ev.path}
                        </td>
                        <td className="py-2.5 pr-3 font-bold text-gray-700">{ev.action}</td>
                        <td className="py-2.5 text-right">
                          <button
                            type="button"
                            onClick={() => handleBlockIp(ev.ip, ev.type)}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded bg-red-50 hover:bg-red-100 text-red-700 text-[10px] font-bold cursor-pointer"
                          >
                            <Ban className="w-3 h-3" /> Block
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
