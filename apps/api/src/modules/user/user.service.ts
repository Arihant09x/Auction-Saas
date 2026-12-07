import { ConflictException, Injectable, Logger, NotFoundException, UnauthorizedException } from "@nestjs/common";
import * as bcrypt from "bcrypt";
import { PrismaService } from "../../prisma/prisma.service";
import { normalizePhoneNumber } from "../auth/auth.service";
import { CompleteProfileDto } from "./dto/complete-profile.dto";

@Injectable()
export class UserService {
  private readonly logger = new Logger(UserService.name);

  constructor(private readonly prisma: PrismaService) {}

  async completeProfile(userPayload: any, dto: CompleteProfileDto) {
    const uid = userPayload?.decodedToken?.uid || userPayload?.firebaseUid;
    if (!uid && !userPayload?.id) {
      throw new UnauthorizedException("Invalid authentication token");
    }

    const existingUser = await this.prisma.prisma.user.findUnique({
      where: userPayload?.id ? { id: userPayload.id } : { firebaseUid: uid },
    });

    if (!existingUser) {
      throw new NotFoundException("User account not found");
    }

    const normalizedMobile = normalizePhoneNumber(dto.mobile);
    const updateData: Record<string, any> = {
      mobile: normalizedMobile,
      city: dto.city.trim(),
    };

    if (dto.profileUrl) {
      updateData.profileUrl = dto.profileUrl;
    }

    if (dto.password) {
      const salt = await bcrypt.genSalt(10);
      updateData.password = await bcrypt.hash(dto.password, salt);
      updateData.authProvider =
        existingUser.authProvider === "google.com"
          ? "google+email"
          : existingUser.authProvider || "email";
    }

    try {
      const updatedUser = await this.prisma.prisma.user.update({
        where: { id: existingUser.id },
        data: updateData,
      });

      const sanitized = { ...updatedUser } as any;
      delete sanitized.password;
      return sanitized;
    } catch (err: any) {
      if (err?.code === "P2002") {
        const target = err.meta?.target || [];
        const field = Array.isArray(target) ? target[0] : String(target);
        if (field === "mobile" || String(target).includes("mobile")) {
          throw new ConflictException("This mobile number is already registered with another account");
        }
        throw new ConflictException(`This ${field} is already in use`);
      }
      this.logger.error(`Failed to complete profile for user ${existingUser.id}: ${err?.message}`);
      throw err;
    }
  }
}
