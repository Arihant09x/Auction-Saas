import { Body, Controller, Delete, Get, Param, Post, Query, UseGuards } from "@nestjs/common";
import { AuthGuard } from "@nestjs/passport";
import { RolesGuard } from "../../common/guards/roles.guard";
import { Roles } from "../../common/decorators/roles.decorator";
import { SecurityService } from "./security.service";

@Controller("admin/security")
@UseGuards(AuthGuard("firebase-jwt"), RolesGuard)
@Roles("SUPER_ADMIN", "ADMIN")
export class SecurityController {
  constructor(private readonly securityService: SecurityService) {}

  @Get("overview")
  getOverview(@Query("range") range?: "24h" | "7d" | "30d") {
    const safeRange = range === "24h" || range === "30d" ? range : "7d";
    return this.securityService.getSecurityOverview(safeRange);
  }

  @Post("block-ip")
  async blockIp(@Body() body: { ip: string; reason?: string }) {
    await this.securityService.blockIp(body.ip, body.reason || "Blocked by admin");
    return { blocked: true, ip: body.ip };
  }

  @Delete("block-ip/:ip")
  async unblockIp(@Param("ip") ip: string) {
    await this.securityService.unblockIp(ip);
    return { unblocked: true, ip };
  }
}
