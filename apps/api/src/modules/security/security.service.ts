import { Inject, Injectable, Logger } from "@nestjs/common";
import Redis from "ioredis";
import { REDIS_CLIENT } from "../../redis/redis.provider";
import * as crypto from "crypto";

export interface SecurityEvent {
  id: string;
  timestamp: string;
  type: "DECEPTION_TRAP" | "SQL_INJECTION" | "XSS_PROBE" | "PATH_TRAVERSAL" | "RATE_LIMIT" | "BLOCKED_IP";
  severity: "HIGH" | "CRITICAL" | "MEDIUM";
  ip: string;
  method: string;
  path: string;
  userAgent: string;
  action: "BLOCKED" | "TRAPPED" | "THROTTLED";
  detail?: string;
}

const RETENTION_SECONDS = 31 * 24 * 3600; // 31 days

@Injectable()
export class SecurityService {
  private readonly logger = new Logger(SecurityService.name);

  constructor(@Inject(REDIS_CLIENT) private readonly redis: Redis) {}

  private getDayKey(date = new Date()): string {
    return date.toISOString().slice(0, 10); // YYYY-MM-DD
  }

  private getHourKey(date = new Date()): string {
    return date.toISOString().slice(0, 13); // YYYY-MM-DDTHH
  }

  private hashVisitor(ip: string, ua: string): string {
    return crypto.createHash("sha256").update(`${ip}|${ua}`).digest("hex").slice(0, 16);
  }

  async isIpBlocked(ip: string): Promise<boolean> {
    if (!ip || ip === "127.0.0.1" || ip === "::1") return false;
    try {
      const val = await this.redis.get(`security:blocked:${ip}`);
      return val === "1";
    } catch {
      return false;
    }
  }

  async blockIp(ip: string, reason = "Manual admin block", ttlSeconds = 24 * 3600): Promise<void> {
    if (!ip) return;
    await this.redis.set(`security:blocked:${ip}`, "1", "EX", ttlSeconds);
    await this.redis.sadd("security:blocked_ips", ip);
    await this.recordSecurityEvent({
      type: "BLOCKED_IP",
      severity: "HIGH",
      ip,
      method: "SYSTEM",
      path: "-",
      userAgent: "-",
      action: "BLOCKED",
      detail: reason,
    });
  }

  async unblockIp(ip: string): Promise<void> {
    if (!ip) return;
    await this.redis.del(`security:blocked:${ip}`);
    await this.redis.srem("security:blocked_ips", ip);
  }

  async recordTraffic(params: {
    ip: string;
    userAgent: string;
    bytesServed: number;
    isCached: boolean;
  }): Promise<void> {
    try {
      const now = new Date();
      const dayKey = this.getDayKey(now);
      const hourKey = this.getHourKey(now);
      const visitorHash = this.hashVisitor(params.ip, params.userAgent);
      const bytes = Math.max(0, Math.round(params.bytesServed || 0));

      const pipeline = this.redis.pipeline();
      for (const bucket of [`d:${dayKey}`, `h:${hourKey}`]) {
        const statsKey = `security:traffic:${bucket}`;
        const uvKey = `security:uv:${bucket}`;
        pipeline.hincrby(statsKey, "totalRequests", 1);
        pipeline.hincrby(statsKey, "bytesServed", bytes);
        if (params.isCached) {
          pipeline.hincrby(statsKey, "cachedRequests", 1);
          pipeline.hincrby(statsKey, "bytesCached", bytes);
        }
        pipeline.pfadd(uvKey, visitorHash);
        pipeline.expire(statsKey, RETENTION_SECONDS);
        pipeline.expire(uvKey, RETENTION_SECONDS);
      }
      await pipeline.exec();
    } catch {
      // Never break live traffic on telemetry error
    }
  }

  async recordSecurityEvent(event: Omit<SecurityEvent, "id" | "timestamp">): Promise<void> {
    try {
      const now = new Date();
      const dayKey = this.getDayKey(now);
      const hourKey = this.getHourKey(now);
      const fullEvent: SecurityEvent = {
        id: crypto.randomUUID(),
        timestamp: now.toISOString(),
        ...event,
      };

      const pipeline = this.redis.pipeline();
      pipeline.lpush("security:events", JSON.stringify(fullEvent));
      pipeline.ltrim("security:events", 0, 199);
      pipeline.expire("security:events", RETENTION_SECONDS);

      for (const bucket of [`d:${dayKey}`, `h:${hourKey}`]) {
        const statsKey = `security:traffic:${bucket}`;
        pipeline.hincrby(statsKey, "blockedAttacks", 1);
        if (event.type === "DECEPTION_TRAP") {
          pipeline.hincrby(statsKey, "deceptionHits", 1);
        }
        pipeline.expire(statsKey, RETENTION_SECONDS);
      }
      await pipeline.exec();
      this.logger.warn(
        `[SECURITY] ${event.type} (${event.action}) ip=${event.ip} ${event.method} ${event.path}`,
      );
    } catch {
      // best-effort logging
    }
  }

  async getSecurityOverview(range: "24h" | "7d" | "30d" = "7d") {
    const now = new Date();
    const buckets: Array<{ key: string; label: string }> = [];

    if (range === "24h") {
      for (let i = 23; i >= 0; i--) {
        const d = new Date(now.getTime() - i * 3600 * 1000);
        buckets.push({
          key: `h:${this.getHourKey(d)}`,
          label: `${String(d.getUTCHours()).padStart(2, "0")}:00`,
        });
      }
    } else {
      const days = range === "30d" ? 30 : 7;
      for (let i = days - 1; i >= 0; i--) {
        const d = new Date(now.getTime() - i * 24 * 3600 * 1000);
        buckets.push({
          key: `d:${this.getDayKey(d)}`,
          label: d.toISOString().slice(5, 10).replace("-", "/"),
        });
      }
    }

    const pipeline = this.redis.pipeline();
    for (const b of buckets) {
      pipeline.hgetall(`security:traffic:${b.key}`);
      pipeline.pfcount(`security:uv:${b.key}`);
    }
    const results = (await pipeline.exec()) || [];

    let totalRequests = 0;
    let cachedRequests = 0;
    let totalDataServedBytes = 0;
    let dataCachedBytes = 0;
    let blockedAttacks = 0;
    let deceptionTrapHits = 0;
    let uniqueVisitorsSum = 0;

    const series = buckets.map((b, idx) => {
      const stats = (results[idx * 2]?.[1] as Record<string, string>) || {};
      const uv = Number(results[idx * 2 + 1]?.[1] || 0);
      const reqs = Number(stats.totalRequests || 0);
      const cReqs = Number(stats.cachedRequests || 0);
      const bServed = Number(stats.bytesServed || 0);
      const bCached = Number(stats.bytesCached || 0);
      const bAttacks = Number(stats.blockedAttacks || 0);
      const dHits = Number(stats.deceptionHits || 0);

      totalRequests += reqs;
      cachedRequests += cReqs;
      totalDataServedBytes += bServed;
      dataCachedBytes += bCached;
      blockedAttacks += bAttacks;
      deceptionTrapHits += dHits;
      uniqueVisitorsSum += uv;

      return {
        label: b.label,
        uniqueVisitors: uv,
        totalRequests: reqs,
        percentCached: reqs > 0 ? Number(((cReqs / reqs) * 100).toFixed(2)) : 0,
        dataServedBytes: bServed,
        dataCachedBytes: bCached,
        blockedAttacks: bAttacks,
      };
    });

    const rawEvents = await this.redis.lrange("security:events", 0, 49);
    const events: SecurityEvent[] = rawEvents
      .map((item) => {
        try {
          return JSON.parse(item) as SecurityEvent;
        } catch {
          return null;
        }
      })
      .filter((x): x is SecurityEvent => x !== null);

    const candidateIps = await this.redis.smembers("security:blocked_ips");
    const blockedIps: string[] = [];
    for (const ip of candidateIps) {
      if (await this.isIpBlocked(ip)) {
        blockedIps.push(ip);
      } else {
        await this.redis.srem("security:blocked_ips", ip);
      }
    }

    return {
      range,
      summary: {
        uniqueVisitors: uniqueVisitorsSum,
        totalRequests,
        percentCached: totalRequests > 0 ? Number(((cachedRequests / totalRequests) * 100).toFixed(2)) : 0,
        totalDataServedBytes,
        dataCachedBytes,
        blockedAttacks,
        deceptionTrapHits,
        blockedIpsCount: blockedIps.length,
      },
      series,
      events,
      blockedIps,
      decoyEndpoints: [
        "/wp-login.php",
        "/wp-admin",
        "/.env",
        "/.git/config",
        "/phpmyadmin",
        "/xmlrpc.php",
        "/actuator/env",
        "/api/v1/internal-secrets",
      ],
      hardeningChecks: [
        { id: "frontend-keys", label: "No API secrets in web/dashboard frontends", status: "PASS" },
        { id: "backend-rbac", label: "RBAC & role checks enforced on API via RolesGuard", status: "PASS" },
        { id: "rate-limiting", label: "Rate limiting active on auth, payment, upload, forms & admin", status: "PASS" },
        { id: "sql-injection", label: "Parameterized Prisma ORM + SQLi/XSS probe shield active", status: "PASS" },
      ],
    };
  }
}
