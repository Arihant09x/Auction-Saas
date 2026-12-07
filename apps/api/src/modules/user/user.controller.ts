import { Body, Controller, Patch, Request, UseGuards } from "@nestjs/common";
import { AuthGuard } from "@nestjs/passport";
import { CompleteProfileDto } from "./dto/complete-profile.dto";
import { UserService } from "./user.service";

@Controller("users")
@UseGuards(AuthGuard("firebase-jwt"))
export class UserController {
  constructor(private readonly userService: UserService) {}

  @Patch("me/complete-profile")
  completeProfile(@Request() req: any, @Body() dto: CompleteProfileDto) {
    return this.userService.completeProfile(req.user, dto);
  }
}
