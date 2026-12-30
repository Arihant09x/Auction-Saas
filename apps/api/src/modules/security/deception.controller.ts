import { All, Controller, HttpCode, HttpStatus, Req, Res } from "@nestjs/common";
import type { Request, Response } from "express";
import { SkipThrottle } from "@nestjs/throttler";
import { SecurityService } from "./security.service";

/**
 * DeceptionController — Decepticon-inspired honeypot decoy endpoints.
 * Any external scanner or attacker probing these paths is logged and auto-blocked.
 */
@SkipThrottle()
@Controller()
export class DeceptionController {
  constructor(private readonly securityService: SecurityService) {}

  @All([
    "wp-login.php",
    "wp-admin",
    "wp-admin/*path",
    ".env",
    ".git/config",
    "phpmyadmin",
    "phpmyadmin/*path",
    "xmlrpc.php",
    "actuator/env",
    "api/v1/internal-secrets",
  ])
  @HttpCode(HttpStatus.FORBIDDEN)
  async handleTrap(@Req() req: Request, @Res() res: Response) {
    const forwarded = req.headers["x-forwarded-for"];
    const ip =
      typeof forwarded === "string" && forwarded.length > 0
        ? forwarded.split(",")[0]?.trim() || req.ip || "unknown"
        : req.ip || req.socket?.remoteAddress || "unknown";
    const userAgent = String(req.headers["user-agent"] || "unknown").slice(0, 200);
    const path = req.originalUrl || req.url || "/";

    await this.securityService.recordSecurityEvent({
      type: "DECEPTION_TRAP",
      severity: "HIGH",
      ip,
      method: req.method,
      path: path.slice(0, 200),
      userAgent,
      action: "TRAPPED",
      detail: "Decoy honeypot endpoint probed",
    });

    // Auto-block IP for 1 hour after hitting a deception trap
    await this.securityService.blockIp(ip, `Triggered deception trap: ${path}`, 3600);

    return res.status(403).json({
      success: false,
      statusCode: 403,
      message: "Forbidden",
    });
  }
}
