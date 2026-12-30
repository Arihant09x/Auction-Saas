const test = require("node:test");
const assert = require("node:assert/strict");
const { BadRequestException } = require("@nestjs/common");
const { PlayerService } = require("../dist/modules/player/player.service.js");
const { LiveAuctionService } = require("../dist/modules/live-auction/live-auction.service.js");

test("Auction End Warnings, First-Auction Feedback & Bulk Player Edit Suite", async (t) => {
  await t.test("1. PlayerService.bulkUpdate updates only categoryId and role and invalidates Redis", async () => {
    let capturedWhere = null;
    let capturedData = null;
    const deletedKeys = [];

    const mockPrisma = {
      prisma: {
        auction: {
          findUnique: async () => ({ id: "auc-1", organizerId: "user-1" }),
        },
        category: {
          findFirst: async () => ({ id: "cat-2", name: "Bowler", color: "#e74c3c" }),
        },
        player: {
          updateMany: async ({ where, data }) => {
            capturedWhere = where;
            capturedData = data;
            return { count: 2 };
          },
        },
      },
    };

    const mockRedis = {
      del: async (...keys) => {
        deletedKeys.push(...keys);
      },
      lrange: async () => [],
    };

    const service = new PlayerService(mockPrisma, mockRedis);
    const res = await service.bulkUpdate("user-1", "USER", {
      auctionId: "auc-1",
      playerIds: ["p-1", "p-2"],
      categoryId: "cat-2",
      role: "BOWLER",
    });

    assert.equal(res.updatedCount, 2);
    assert.deepEqual(capturedWhere, { id: { in: ["p-1", "p-2"] }, auctionId: "auc-1" });
    assert.deepEqual(capturedData, { categoryId: "cat-2", role: "BOWLER" });
    assert.ok(deletedKeys.includes("auction:auc-1:snapshot"));
    assert.ok(deletedKeys.includes("auction:auc-1:settings"));
  });

  await t.test("2. PlayerService.bulkUpdate rejects empty field selection", async () => {
    const mockPrisma = {
      prisma: {
        auction: { findUnique: async () => ({ id: "auc-1", organizerId: "user-1" }) },
      },
    };
    const service = new PlayerService(mockPrisma, {});

    await assert.rejects(
      () => service.bulkUpdate("user-1", "USER", { auctionId: "auc-1", playerIds: ["p-1"] }),
      (err) => err instanceof BadRequestException,
    );
  });

  await t.test("3. LiveAuctionService.endAuction returns structured warnings before force-ending", async () => {
    const mockPrisma = {
      prisma: {
        auction: {
          findUnique: async () => ({
            id: "auc-warn-1",
            organizerId: "user-1",
            status: "LIVE",
            minPlayersPerTeam: 11,
          }),
          count: async () => 0,
        },
        feedback: { findUnique: async () => null },
        player: {
          count: async ({ where }) => (where.status === "UPCOMING" ? 5 : 2),
        },
        team: {
          findMany: async () => [
            { id: "t-1", name: "CSK", playersCount: 3 },
            { id: "t-2", name: "RCB", playersCount: 11 },
          ],
        },
      },
    };

    const mockRedisService = {
      getAuctionStatus: async () => "BIDDING",
      getUnsoldCount: async () => 2,
      getCurrentPlayer: async () => ({ id: "p-99", name: "Virat Kohli" }),
    };

    const service = new LiveAuctionService(mockPrisma, mockRedisService);
    const res = await service.endAuction("auc-warn-1", "user-1", "USER", false);

    assert.equal(res.status, "WARNING");
    assert.ok(Array.isArray(res.warnings));
    const codes = res.warnings.map((w) => w.code);
    assert.ok(codes.includes("UPCOMING_PLAYERS"));
    assert.ok(codes.includes("UNSOLD_PLAYERS"));
    assert.ok(codes.includes("ACTIVE_BIDDING"));
    assert.ok(codes.includes("TEAMS_BELOW_MIN"));
  });

  await t.test("4. LiveAuctionService.endAuction sets isFirstAuction=true on first completed auction without feedback", async () => {
    const mockPrisma = {
      prisma: {
        auction: {
          findUnique: async () => ({
            id: "auc-first-1",
            organizerId: "user-1",
            status: "LIVE",
            minPlayersPerTeam: 0,
          }),
          count: async () => 0, // 0 previously completed auctions
        },
        feedback: { findUnique: async () => null },
        player: { count: async () => 0 },
        team: { findMany: async () => [] },
        $transaction: async (cb) =>
          cb({
            auction: { update: async () => ({}) },
            player: { updateMany: async () => ({ count: 0 }) },
            auditLog: { create: async () => ({}) },
          }),
      },
      player: { findMany: async () => [] },
      team: { findMany: async () => [] },
      bidHistory: { findMany: async () => [] },
      auctionInsight: { upsert: async () => ({}) },
    };

    const mockRedisService = {
      getAuctionStatus: async () => "WAITING",
      getUnsoldCount: async () => 0,
      getCurrentPlayer: async () => null,
      finalizeAuction: async () => {},
    };

    const service = new LiveAuctionService(mockPrisma, mockRedisService);
    const res = await service.endAuction("auc-first-1", "user-1", "USER", false);

    assert.equal(res.status, "COMPLETED");
    assert.equal(res.isFirstAuction, true);
  });
});
