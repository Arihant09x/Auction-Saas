import {
  Controller,
  Post,
  Body,
  UseGuards,
  Request,
  Headers,
  HttpCode,
  HttpStatus,
  Req,
} from "@nestjs/common";
import { PaymentService } from "./payment.service";
import { AuthGuard } from "@nestjs/passport";
import { PlanTier } from "@repo/database_postgres";
import { SkipThrottle, Throttle } from "@nestjs/throttler";

@Controller("payment")
export class PaymentController {
  constructor(private readonly paymentService: PaymentService) {}

  // Step 1: Frontend calls this when user clicks "Pay"
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @Post("create-order")
  @UseGuards(AuthGuard("firebase-jwt"))
  createOrder(
    @Request() req: any,
    @Body() body: { auctionId: string; planTier: string }
  ) {
    return this.paymentService.createOrder(
      req.user.id,
      req.user.role,
      body.auctionId,
      body.planTier as PlanTier
    );
  }

  // Step 2: Frontend calls this AFTER Razorpay Popup closes successfully
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @Post("verify")
  @UseGuards(AuthGuard("firebase-jwt"))
  verifyPayment(
    @Request() req: any,
    @Body()
    body: {
      razorpayOrderId: string;
      razorpayPaymentId: string;
      razorpaySignature: string;
      auctionId: string;
      targetPlan: string;
    }
  ) {
    return this.paymentService.verifyPayment(
      req.user.id,
      req.user.role,
      body as any
    );
  }

  // Step 2b: ₹1 Live Test Order (for verifying live Razorpay keys & webhook in production without altering planTier)
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @Post("create-test-order")
  @UseGuards(AuthGuard("firebase-jwt"))
  createTestOrder(
    @Request() req: any,
    @Body() body: { auctionId: string }
  ) {
    return this.paymentService.createTestOrder(
      req.user.id,
      req.user.role,
      body.auctionId
    );
  }

  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @Post("verify-test")
  @UseGuards(AuthGuard("firebase-jwt"))
  verifyTestPayment(
    @Request() req: any,
    @Body()
    body: {
      razorpayOrderId: string;
      razorpayPaymentId: string;
      razorpaySignature: string;
      auctionId: string;
    }
  ) {
    return this.paymentService.verifyTestPayment(
      req.user.id,
      req.user.role,
      body
    );
  }

  // Step 3: Public Razorpay Webhook endpoint (bypasses Firebase Auth; verified via HMAC signature on rawBody)
  @SkipThrottle()
  @Post("webhook")
  @HttpCode(HttpStatus.OK)
  handleWebhook(
    @Headers("x-razorpay-signature") signature: string,
    @Req() req: any,
    @Body() body: any
  ) {
    const rawBody = req.rawBody ?? JSON.stringify(body);
    return this.paymentService.processWebhook(signature, rawBody, body);
  }
}
