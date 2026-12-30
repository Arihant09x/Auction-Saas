import { Global, Module } from "@nestjs/common";
import { SecurityService } from "./security.service";
import { SecurityController } from "./security.controller";
import { DeceptionController } from "./deception.controller";
import { SecurityMiddleware } from "./security.middleware";

@Global()
@Module({
  controllers: [SecurityController, DeceptionController],
  providers: [SecurityService, SecurityMiddleware],
  exports: [SecurityService, SecurityMiddleware],
})
export class SecurityModule {}
