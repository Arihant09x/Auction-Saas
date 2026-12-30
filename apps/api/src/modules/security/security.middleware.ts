import { Injectable, NestMiddleware } from "@nestjs/common";
import { Request, Response, NextFunction } from "express";
import { SecurityService } from "./security.service";

const SQLI_REGEX = /(\bunion\b\s+\bselect\b|\bor\b\s+['"]?\d+['"]?\s*=\s*['"]?\d+['"]?|;\s*(drop|delete|truncate|alter)\s+table|\bsleep\s*\(|\bbenchmark\s*\(|--\s*$)/i;
const XSS_REGEX = /(<\s*script\b|javascript\s*:|on(error|load|click|mouseover)\s*=)/i;
const PATH_TRAVERSAL_REGEX = /(\.\.\/|\.\.\\|\/etc\/passwd|\/proc\/self)/i;

const CACHED_READ_PATHS = ["/live-auction/", "/blogs", "/public", "/auth/firebase-config", "/api/health"];

@Injectable()
export class SecurityMiddleware implements NestMiddleware {
  constructor(private readonly securityService: SecurityService) {}

  private extractIp(req: Request): string {
    const forwarded = req.headers["x-forwarded-for"];
    if (typeof forwarded === "string" && forwarded.length > 0) {
      return forwarded.split(",")[0]?.trim() || req.ip || "unknown";
    }
    return req.ip || req.socket?.remoteAddress || "unknown";
  }

  private detectAttack(req: Request): { type: "SQL_INJECTION" | "XSS_PROBE" | "PATH_TRAVERSAL"; detail: string } | null {
    const urlToInspect = req.originalUrl || req.url || "";
    if (PATH_TRAVERSAL_REGEX.test(urlToInspect)) {
      return { type: "PATH_TRAVERSAL", detail: "Path traversal sequence in URL" };
    }

    const queryStr = JSON.stringify(req.query || {});
    const bodyStr = req.body && typeof req.body === "object" ? JSON.stringify(req.body) : "";
    const combined = `${decodeURIComponentSafe(urlToInspect)} ${queryStr} ${bodyStr}`;

    if (SQLI_REGEX.test(combined)) {
      return { type: "SQL_INJECTION", detail: "SQL injection pattern detected in request" };
    }
    if (XSS_REGEX.test(combined)) {
      return { type: "XSS_PROBE", detail: "XSS payload detected in request" };
    }
    return null;
  }

  async use(req: Request, res: Response, next: NextFunction) {
    const ip = this.extractIp(req);
    const userAgent = String(req.headers["user-agent"] || "unknown").slice(0, 200);
    const path = req.originalUrl || req.url || "/";

    // 1. Reject blocked attacker IPs (except admin security unblock calls)
    if (!path.startsWith("/admin/security") && (await this.securityService.isIpBlocked(ip))) {
      res.status(403).json({
        success: false,
        statusCode: 403,
        message: "Access blocked by security policy",
      });
      return;
    }

    // 2. Active SQLi / XSS / Path-Traversal shield
    const attack = this.detectAttack(req);
    if (attack) {
      await this.securityService.recordSecurityEvent({
        type: attack.type,
        severity: "CRITICAL",
        ip,
        method: req.method,
        path: path.slice(0, 200),
        userAgent,
        action: "BLOCKED",
        detail: attack.detail,
      });
      res.status(403).json({
        success: false,
        statusCode: 403,
        message: "Malicious request pattern blocked",
      });
      return;
    }

    // 3. Measure bytes served & cache hits on response finish
    let measuredBytes = 0;
    const origWrite = res.write.bind(res);
    const origEnd = res.end.bind(res);

    res.write = ((chunk: any, ...args: any[]) => {
      if (chunk) measuredBytes += Buffer.byteLength(chunk);
      return origWrite(chunk, ...args);
    }) as any;

    res.end = ((chunk: any, ...args: any[]) => {
      if (chunk) measuredBytes += Buffer.byteLength(chunk);
      return origEnd(chunk, ...args);
    }) as any;

    res.on("finish", () => {
      if (res.statusCode === 429) {
        void this.securityService.recordSecurityEvent({
          type: "RATE_LIMIT",
          severity: "MEDIUM",
          ip,
          method: req.method,
          path: path.slice(0, 200),
          userAgent,
          action: "THROTTLED",
          detail: "Rate limit threshold exceeded (HTTP 429)",
        });
      }

      const contentLengthHeader = Number(res.getHeader("content-length") || 0);
      const bytesServed = Math.max(measuredBytes, contentLengthHeader);
      const isCached =
        res.statusCode === 304 ||
        String(res.getHeader("x-cache") || "").toUpperCase() === "HIT" ||
        (req.method === "GET" && CACHED_READ_PATHS.some((p) => path.includes(p)));

      void this.securityService.recordTraffic({
        ip,
        userAgent,
        bytesServed,
        isCached,
      });
    });

    next();
  }
}

function decodeURIComponentSafe(val: string): string {
  try {
    return decodeURIComponent(val);
  } catch {
    return val;
  }
}
