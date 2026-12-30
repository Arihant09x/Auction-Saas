import {
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from "@nestjs/common";
import { PrismaService } from "../../prisma/prisma.service";
import { LiveAuctionRedisService } from "./live-auction.redis.service";
import * as firebase from "firebase-admin"; // 1. Import Firebase
import { Auction } from "../../common/constants/plan-limits";

@Injectable()
export class LiveAuctionService {
  constructor(
    private prisma: PrismaService,
    private redisService: LiveAuctionRedisService,
  ) { }

  // ============================================
  // 🔐 SECURITY: Verify Token & Get User
  // ============================================
  async verifySocketToken(token: string) {
    try {
      // A. Verify with Firebase
      const decodedToken = await firebase.auth().verifyIdToken(token);
      const uid = decodedToken.uid;

      // B. Fetch User from DB (To get Role & ID)
      const user = await this.prisma.prisma.user.findUnique({
        where: { firebaseUid: uid },
        select: { id: true, name: true, role: true },
      });

      if (!user) return null;

      // C. Return User Info
      // We check if they are the ORGANIZER later in the Gateway
      return user;
    } catch (error: any) {
      console.error("Socket Token Verification Failed:", error.message);
      return null;
    }
  }

  // ============================================
  // 🏁 INIT AUCTION (Organizer Only)
  // ============================================
  async initAuction(auctionId: string) {
    // 1. Fetch from Postgres
    const auction = await this.prisma.prisma.auction.findUnique({
      // Fixed typo: this.prisma.auction
      where: { id: auctionId },
      include: {
        categories: true,
      },
    });
    if (!auction) throw new NotFoundException("Auction not found");

    const teams = await this.prisma.prisma.team.findMany({
      where: { auctionId },
    });

    const players = await this.prisma.prisma.player.findMany({
      where: {
        auctionId,
        status: "UPCOMING",
      },
      orderBy: { name: "asc" },
      include: { category: true },
    });

    // 2. Prepare Settings
    const settings = {
      minBid: Number(auction.minBid),
      bidIncrease: Number(auction.bidIncrease),
      bidRules: auction.bidRules,
      minPlayerPerTeam: auction.minPlayersPerTeam,
      maxPlayersPerTeam: auction.maxPlayersPerTeam,
      budgetPerTeam: Number(auction.budgetPerTeam),
      isBoosterEnabled: auction.isBoosterEnabled,
      boosterAmount: Number(auction.boosterAmount),
      boosterTrigger: Number(auction.boosterTriggerPlayerCount),
      liveTheme: auction.liveTheme || "logo-1",
      soldEffect: auction.soldEffect || "confetti-center",
      overlayTheme: auction.overlayTheme || "default",
      overlayLayout: auction.overlayLayout || "player-card",
    };
    // ===========================
    // BUILD DASHBOARD SNAPSHOT
    // ===========================
    const soldPlayers = await this.prisma.prisma.player.findMany({
      where: { auctionId, status: "SOLD" },
      include: { category: true, team: true },
    });

    const unsoldPlayers = await this.prisma.prisma.player.findMany({
      where: { auctionId, status: "UNSOLD" },
      include: { category: true },
    });

    const mapPlayer = (p: any) => ({
      id: p.id,
      auctionId: p.auctionId,
      categoryId: p.categoryId,
      category: p.category,
      name: p.name,
      age: p.age,
      profilePic: p.profilePic,
      role: p.role,
      battingStyle: p.battingStyle,
      bowlingStyle: p.bowlingStyle,
      basePrice: Number(p.basePrice),
      soldPrice: p.soldPrice || null,
      status: p.status,
      teamName: p.team?.name || null,
    });

    const mapTeam = (t: any) => {
      const original = Number(t.originalPurse || auction.budgetPerTeam || 10000000);
      return {
        id: t.id,
        name: t.name,
        shortName: t.shortName,
        logo: t.logo,
        playersCount: t.playersCount,
        purseSpent: t.purseSpent,
        originalPurse: original,
        purse: original - Number(t.purseSpent || 0),
      };
    };

    const snapshot = {
      auctionId,
      logo: auction.logo,
      players: {
        sold: soldPlayers.map(mapPlayer),
        unsold: unsoldPlayers.map(mapPlayer),
        upcoming: players.map(mapPlayer),
      },
      teams: teams.map(mapTeam),
      categories: auction.categories.map((c: any) => ({
        id: c.id,
        name: c.name,
        color: c.color,
      })),
    };

    // 3. Load into Redis
    await this.redisService.setDashboardSnapshot(auctionId, snapshot);
    await this.redisService.initializeAuctionState(
      auctionId,
      settings,
      teams,
      players,
      auction.categories,
    );
    console.log("📦 Players loaded into Redis:", players.length);

    // Initialize stats cache in Redis
    const soldCount = soldPlayers.length;
    const unsoldCount = unsoldPlayers.length;
    const upcomingCount = players.length;
    const totalCount = soldCount + unsoldCount + upcomingCount;
    await this.redisService.setStats(auctionId, {
      total: totalCount,
      sold: soldCount,
      unsold: unsoldCount,
      upcoming: upcomingCount,
    });

    // 4. Cache auction meta in Redis (name, date, startTime)
    // Stored so handleConnection countdown never needs a DB call.
    await this.redisService.setAuctionMeta(auctionId, {
      name: auction.name,
      auctionDate: auction.auctionDate.toISOString(),
      auctionStartTime: auction.auctionStartTime ?? null,
      logo: auction.logo ?? null,
    });

    // 5. Update DB auction status → LIVE
    await this.prisma.prisma.auction.update({
      where: { id: auctionId },
      data: { status: 'LIVE' },
    });
    (`✅ Auction ${auctionId} marked LIVE in DB`);

    // 6. Return State
    return this.getCurrentState(auctionId);
  }
  async selectPlayer(
    auctionId: string,
    mode: "SEQUENCE" | "RANDOM" | "MANUAL",
    categoryId?: string,
    playerNo?: number,
  ) {
    // 1. Get from Redis
    let player = await this.redisService.getNextPlayer(
      auctionId,
      mode,
      categoryId,
      playerNo,
    );

    // 1b. Self-Healing Reconciliation: If Redis returned null, check if Redis was initialized
    if (!player) {
      const rawCount = await this.redisService.redis.llen(`auction:${auctionId}:unsold`);
      const isInitialized = await this.redisService.redis.get(`auction:${auctionId}:initialized`);
      console.log(`[selectPlayer] Redis unsold count: ${rawCount}, isInitialized: ${isInitialized}, categoryFilter: ${categoryId || "ALL"}`);

      // If Redis was NEVER initialized (or restarted) and queue is empty, reconcile from DB
      if (!isInitialized && rawCount === 0) {
        const currentPlayer = await this.redisService.getCurrentPlayer(auctionId);
        const unsoldPool = await this.redisService.getUnsoldPool(auctionId);
        const excludeIds = new Set([
          ...(currentPlayer?.id ? [currentPlayer.id] : []),
          ...(unsoldPool || []).map((p: any) => p.id),
        ]);

        const dbUpcomingPlayers = await this.prisma.prisma.player.findMany({
          where: {
            auctionId,
            status: "UPCOMING",
          },
          orderBy: { name: "asc" },
          include: { category: true },
        });

        const eligiblePlayers = dbUpcomingPlayers.filter((p: any) => !excludeIds.has(p.id));

        if (eligiblePlayers.length > 0) {
          console.log(`[selectPlayer] Reconciling ${eligiblePlayers.length} UPCOMING players from DB to Redis for auction: ${auctionId}`);
          const redisPlayers = eligiblePlayers.map((p: any) => ({
            id: p.id,
            name: p.name,
            profilePic: p.profilePic,
            role: p.role,
            age: p.age,
            battingStyle: p.battingStyle,
            bowlingStyle: p.bowlingStyle,
            basePrice: Number(p.basePrice || 0),
            status: "UPCOMING",
            categoryId: p.categoryId,
            category: p.category
              ? {
                id: p.category.id || p.categoryId,
                name: p.category.name,
                color: p.category.color,
              }
              : {
                id: "UNCATEGORIZED",
                name: "UNCATEGORIZED",
                color: "#999",
              },
          }));

          await this.redisService.addPlayersToQueue(auctionId, redisPlayers);
          await this.redisService.redis.set(`auction:${auctionId}:initialized`, "1");

          // Retry player selection after reconciliation
          player = await this.redisService.getNextPlayer(
            auctionId,
            mode,
            categoryId,
            playerNo,
          );
        } else {
          // No upcoming players in DB; mark initialized so we don't query repeatedly
          await this.redisService.redis.set(`auction:${auctionId}:initialized`, "1");
        }
      }
    }

    if (!player) return null;

    // 2. Set as Current Player in Redis
    await this.redisService.setCurrentPlayer(auctionId, player);
    // await this.redisService.removePlayerFromUnsold(auctionId, player.id);
    await this.redisService.setAuctionStatus(auctionId, "BIDDING");

    // 3. Set Base Bid
    // const startBid = {
    //   teamId: null,
    //   amount: Number(player.basePrice),
    //   timestamp: Date.now(),
    // };
    // await this.redisService.addBid(auctionId, startBid);

    return {
      ...player,
      category: player.category,
      categoryId: player.categoryId || player.category?.id,
    };
  }

  // ==========================================
  // THE FINAL TRANSACTION (Hard Sold)
  // ==========================================
  async confirmSale(auctionId: string) {
    // 1. Get Final State from Redis
    const player = await this.redisService.getCurrentPlayer(auctionId);
    const lastBid = await this.redisService.getLastBid(auctionId);
    const status = await this.redisService.getAuctionStatus(auctionId);
    const bidHistory = await this.redisService.getBidHistory(auctionId);

    const prevStatus = player?.status === "UNSOLD" ? "UNSOLD" : "UPCOMING";

    if (status !== "SOLD_PENDING" && status !== "BIDDING") {
      return {
        error: "Auction must be in BIDDING or SOLD_PENDING state to confirm sale",
      };
    }

    if (!player) {
      throw new NotFoundException("No current player to confirm sale for");
    }

    if (!lastBid || !lastBid.teamId) {
      throw new Error("Cannot confirm sale without a valid bid");
    }

    const soldPrice = Number(lastBid.amount);
    const winningTeamId = lastBid.teamId;

    // 2. DB Transaction
    const result = await this.prisma.prisma.$transaction(async (tx: any) => {
      const team = await tx.team.findUnique({
        where: { id: winningTeamId },
        include: { auction: true },
      });

      if (!team) throw new Error("Winning team not found");

      // Max players validation
      if (team.playersCount >= team.auction.maxPlayersPerTeam) {
        throw new Error(
          `Team ${team.name} already has max players (${team.auction.maxPlayersPerTeam})`,
        );
      }

      // Deduct team money + increment players
      const updatedTeam = await tx.team.update({
        where: { id: winningTeamId },
        data: {
          purseSpent: { increment: soldPrice },
          playersCount: { increment: 1 },
        },
      });

      // Mark player SOLD
      await tx.player.update({
        where: { id: player.id },
        data: {
          status: "SOLD",
          soldPrice,
          teamId: winningTeamId,
        },
      });

      // Save bid history
      await tx.bidHistory.create({
        data: {
          amount: soldPrice,
          timestamp: new Date(),
          auctionId,
          playerId: player.id,
          teamId: winningTeamId,
        },
      });

      return {
        team: updatedTeam,
        auction: team.auction,
      };
    });
    // ========================
    // 3. REDIS META UPDATE
    // ========================
    const teamMeta = await this.redisService.getTeam(auctionId, winningTeamId);

    if (!teamMeta) {
      throw new Error("Redis team meta not found");
    }

    const minPlayers = Number(teamMeta.minPlayers);
    const minBid = Number(teamMeta.baseBid);

    let playersBought = Number(teamMeta.playersBought || 0) + 1;
    let purse = Number(teamMeta.purse); // Lua already deducted bid

    // ========================
    // 4. BOOSTER LOGIC
    // ========================
    const settings = await this.redisService.getSettings(auctionId);
    let boosterApplied = false;
    let boosterAmount = 0;

    if (
      settings?.isBoosterEnabled &&
      Number(settings.boosterTrigger) > 0 &&
      Number(settings.boosterAmount) > 0
    ) {
      const trigger = Number(settings.boosterTrigger);

      if (playersBought % trigger === 0) {
        boosterApplied = true;
        boosterAmount = Number(settings.boosterAmount);

        console.log(
          `🚀 BOOSTER APPLIED: Team ${teamMeta.name} +${boosterAmount}`,
        );

        // Sync booster to DB
        await this.prisma.prisma.team.update({
          where: { id: winningTeamId },
          data: {
            purseSpent: {
              decrement: boosterAmount,
            },
          },
        });

        teamMeta.boostersUsed = Number(teamMeta.boostersUsed || 0) + 1;
        await this.redisService.setTeam(auctionId, winningTeamId, teamMeta);
      }
    }

    // 3. Cleanup Redis
    player.status = "SOLD";
    player.soldPrice = soldPrice;
    player.teamId = winningTeamId;
    player.teamName = result.team.name;
    await this.redisService.setCurrentPlayer(auctionId, player);
    await this.redisService.removePlayerFromUnsold(auctionId, player.id);

    // Deduct budget (accounting for booster if applied) and increment players bought helper
    await this.redisService.deductBudget(auctionId, winningTeamId, soldPrice - boosterAmount);
    await this.redisService.incrementPlayersBought(auctionId, winningTeamId);
    await this.redisService.setAuctionStatus(auctionId, "WAITING");

    // Fetch the updated team meta from Redis (with updated purse, playersBought, maxAllowedBid, etc.)
    const finalTeamMeta = await this.redisService.getTeam(auctionId, winningTeamId);

    // Update stats cache in Redis
    if (prevStatus === "UNSOLD") {
      await this.redisService.adjustStats(auctionId, { sold: 1, unsold: -1 });
    } else {
      await this.redisService.adjustStats(auctionId, { sold: 1, upcoming: -1 });
    }

    return {
      teamName: result.team.name,
      teamId: winningTeamId,
      playerName: player.name,
      category: player.category?.name,
      amount: soldPrice,
      remainingPurse: finalTeamMeta?.purse || 0,
      boosterApplied,
      playersBought: finalTeamMeta?.playersBought || 0,
      reserved: finalTeamMeta?.reserved || 0,
      maxAllowedBid: finalTeamMeta?.maxAllowedBid || 0,
      purseSpent: Number(result.team.purseSpent) - boosterAmount,
    };
  }

  async reauctionUnsold(auctionId: string) {
    // Commit any Redis-unsold players to DB first so we can query them
    await this.commitUnsoldToDB(auctionId);

    // 1. Fetch UNSOLD players from DB
    const unsoldPlayers = await this.prisma.prisma.player.findMany({
      where: { auctionId, status: "UNSOLD" },
      include: { category: true },
    });

    if (unsoldPlayers.length === 0) {
      return { count: 0, message: "No unsold players found" };
    }

    // 2. Reset Status in DB
    await this.prisma.prisma.player.updateMany({
      where: { auctionId, status: "UNSOLD" },
      data: { status: "UPCOMING" },
    });

    // Update stats cache in Redis
    await this.redisService.adjustStats(auctionId, {
      upcoming: unsoldPlayers.length,
      unsold: -unsoldPlayers.length,
    });

    // 3. Push to Redis Queue
    // We map them to the same JSON structure as Init
    const redisPlayers = unsoldPlayers.map((p: any) => ({
      id: p.id,
      name: p.name,
      profilePic: p.profilePic,
      role: p.role,
      age: p.age,
      battingStyle: p.battingStyle,
      bowlingStyle: p.bowlingStyle,
      basePrice: Number(p.basePrice || 0),
      status: "UPCOMING",
      categoryId: p.categoryId,
      category: p.category
        ? { id: p.category.id || p.categoryId, name: p.category.name, color: p.category.color }
        : { id: "UNCATEGORIZED", name: "UNCATEGORIZED", color: "#999" },
    }));

    // We use a helper in Redis Service to push them
    await this.redisService.addPlayersToQueue(auctionId, redisPlayers);

    return {
      count: unsoldPlayers.length,
      message: `${unsoldPlayers.length} players moved back to Upcoming queue`,
      players: redisPlayers,
    };
  }

  // ============================================
  // 📡 GET CURRENT STATE (For new connections)
  // ============================================
  async getCurrentState(auctionId: string, full = false) {
    // =========================
    // LIVE STATE FROM REDIS
    // =========================
    const status = await this.redisService.getAuctionStatus(auctionId);
    const currentPlayer = await this.redisService.getCurrentPlayer(auctionId);
    const lastBid = await this.redisService.getLastBid(auctionId);

    // ---------------------------------------
    // LOAD TEAMS FROM REDIS (NOT DATABASE)
    // ---------------------------------------
    const teams = await this.redisService.getAllTeams(auctionId);

    // =========================
    // GLOBAL PLAYER STATS (CACHE FIRST)
    // =========================
    let stats = await this.redisService.getStats(auctionId);
    if (!stats) {
      const [totalPlayers, sold, unsold, upcoming] = await Promise.all([
        this.prisma.prisma.player.count({ where: { auctionId } }),
        this.prisma.prisma.player.count({ where: { auctionId, status: "SOLD" } }),
        this.prisma.prisma.player.count({
          where: { auctionId, status: "UNSOLD" },
        }),
        this.prisma.prisma.player.count({
          where: { auctionId, status: "UPCOMING" },
        }),
      ]);
      stats = {
        total: totalPlayers,
        sold,
        unsold,
        upcoming,
      };
      await this.redisService.setStats(auctionId, stats);
    }

    // =========================
    // LAZY LOAD AUCTION META
    // =========================
    let meta = await this.redisService.getAuctionMeta(auctionId);
    if (!meta) {
      const record = await this.prisma.prisma.auction.findUnique({
        where: { id: auctionId },
        select: { name: true, auctionDate: true, auctionStartTime: true, logo: true },
      });
      if (record) {
        meta = {
          name: record.name,
          auctionDate: record.auctionDate?.toISOString() || "",
          auctionStartTime: record.auctionStartTime ?? null,
          logo: record.logo ?? null,
        };
        await this.redisService.setAuctionMeta(auctionId, meta);
      }
    }
    const auctionName = meta?.name || null;
    const logo = meta?.logo || null;

    // Return different structure depending on whether we need full details or delta updates
    if (full) {
      const categories = await this.redisService.getCategories(auctionId);
      const bidHistory = await this.redisService.getBidHistory(auctionId);

      let settings = await this.redisService.getSettings(auctionId);
      if (!settings) {
        const auction = await this.prisma.prisma.auction.findUnique({
          where: { id: auctionId },
        });
        if (auction) {
          settings = {
            minBid: Number(auction.minBid),
            bidIncrease: Number(auction.bidIncrease),
            bidRules: auction.bidRules,
            minPlayerPerTeam: auction.minPlayersPerTeam,
            maxPlayersPerTeam: auction.maxPlayersPerTeam,
            budgetPerTeam: Number(auction.budgetPerTeam),
            isBoosterEnabled: auction.isBoosterEnabled,
            boosterAmount: Number(auction.boosterAmount),
            boosterTrigger: Number(auction.boosterTriggerPlayerCount),
            liveTheme: auction.liveTheme || "logo-1",
            soldEffect: auction.soldEffect || "confetti-center",
            overlayTheme: auction.overlayTheme || "default",
            overlayLayout: auction.overlayLayout || "player-card",
          };
          await this.redisService.setSettings(auctionId, settings);
        }
      }

      return {
        status,
        currentPlayer,
        lastBid,
        auctionName,
        logo,
        categories,
        bidHistory,
        settings,
        teams: teams.map((t) => ({
          id: t.id,
          name: t.name,
          logo: t.logo,
          shortName: t.shortName,
          purse: Number(t.purse),
          playersCount: Number(t.playersCount || 0),
          reserved: Number(t.reserved || 0),
          maxAllowedBid: Number(t.maxAllowedBid || 0),
          boostersUsed: Number(t.boostersUsed || 0),
        })),
        stats: {
          totalPlayers: stats.total,
          sold: stats.sold,
          unsold: stats.unsold,
          upcoming: stats.upcoming,
        },
      };
    } else {
      // Delta/partial updates during active bidding
      return {
        status,
        currentPlayer,
        lastBid,
        auctionName,
        logo,
        // Include names and logos as well to prevent client-side timing bugs
        teams: teams.map((t) => ({
          id: t.id,
          name: t.name,
          logo: t.logo,
          shortName: t.shortName,
          purse: Number(t.purse),
          playersCount: Number(t.playersCount || 0),
          reserved: Number(t.reserved || 0),
          maxAllowedBid: Number(t.maxAllowedBid || 0),
          boostersUsed: Number(t.boostersUsed || 0),
        })),
        stats: {
          totalPlayers: stats.total,
          sold: stats.sold,
          unsold: stats.unsold,
          upcoming: stats.upcoming,
        },
      };
    }
  }

  async applyBooster(auctionId: string, teamId: string) {
    const settings = await this.redisService.getSettings(auctionId);
    if (!settings) throw new Error("Settings not found");
    const boosterAmount = Number(settings.boosterAmount) || 0;

    const updatedTeam = await this.prisma.prisma.team.update({
      where: { id: teamId },
      data: {
        purseSpent: {
          decrement: boosterAmount,
        },
      },
    });

    const teamMeta = await this.redisService.getTeam(auctionId, teamId);
    if (!teamMeta) throw new Error("Team not found in cache");

    const purse = Number(teamMeta.purse) + boosterAmount;
    const boostersUsed = Number(teamMeta.boostersUsed || 0) + 1;

    const minPlayers = Number(teamMeta.minPlayers);
    const minBid = Number(teamMeta.baseBid);
    const playersBought = Number(teamMeta.playersBought || 0);

    const reservableSlots = Math.max(minPlayers - playersBought - 1, 0);
    const reserved = reservableSlots * minBid;
    const maxAllowedBid = purse - reserved;

    const updatedTeamMeta = {
      ...teamMeta,
      purse,
      boostersUsed,
      reserved,
      maxAllowedBid,
    };

    await this.redisService.setTeam(auctionId, teamId, updatedTeamMeta);

    return {
      teamName: updatedTeam.name,
      boosterAmount,
    };
  }

  async assignUnsoldToTeam(auctionId: string, playerId: string, teamId: string) {
    const player = await this.prisma.prisma.player.findUnique({
      where: { id: playerId },
      include: { category: true },
    });

    if (!player) throw new Error("Player not found");

    const basePrice = Number(player.basePrice) || 0;

    // DB Transaction
    const result = await this.prisma.prisma.$transaction(async (tx: any) => {
      const team = await tx.team.findUnique({
        where: { id: teamId },
        include: { auction: true },
      });

      if (!team) throw new Error("Team not found");

      if (team.playersCount >= team.auction.maxPlayersPerTeam) {
        throw new Error(`Team ${team.name} already has max players (${team.auction.maxPlayersPerTeam})`);
      }

      // Deduct money
      const updatedTeam = await tx.team.update({
        where: { id: teamId },
        data: {
          purseSpent: { increment: basePrice },
          playersCount: { increment: 1 },
        },
      });

      // Mark player SOLD
      await tx.player.update({
        where: { id: playerId },
        data: {
          status: "SOLD",
          soldPrice: basePrice,
          teamId,
        },
      });

      // Create bid history
      await tx.bidHistory.create({
        data: {
          amount: basePrice,
          timestamp: new Date(),
          auctionId,
          playerId,
          teamId,
        },
      });

      return {
        team: updatedTeam,
      };
    });

    // Update Redis Team Meta
    const teamMeta = await this.redisService.getTeam(auctionId, teamId);
    if (!teamMeta) throw new Error("Team not found in cache");

    await this.redisService.removePlayerFromUnsold(auctionId, playerId);
    await this.redisService.deductBudget(auctionId, teamId, basePrice);
    await this.redisService.incrementPlayersBought(auctionId, teamId);

    const finalTeamMeta = await this.redisService.getTeam(auctionId, teamId);

    // Update stats cache in Redis
    await this.redisService.adjustStats(auctionId, { sold: 1, unsold: -1 });

    const soldPlayer = {
      id: player.id,
      name: player.name,
      age: player.age,
      profilePic: player.profilePic,
      role: player.role,
      battingStyle: player.battingStyle,
      bowlingStyle: player.bowlingStyle,
      soldPrice: basePrice,
      teamName: result.team.name,
      status: "SOLD",
    };

    // Set as current player in Redis so it's persisted as SOLD
    await this.redisService.setCurrentPlayer(auctionId, soldPlayer);
    await this.redisService.setAuctionStatus(auctionId, "WAITING");

    return {
      teamName: result.team.name,
      playerName: player.name,
      category: player.category?.name,
      amount: basePrice,
      remainingPurse: finalTeamMeta?.purse || 0,
      playersBought: finalTeamMeta?.playersBought || 0,
      soldPlayer,
      team: result.team,
    };
  }

  async buildDashboardSnapshot(auctionId: string) {
    const [players, teams, categories, auction] = await Promise.all([
      this.prisma.prisma.player.findMany({
        where: { auctionId },
        select: {
          id: true,
          auctionId: true,
          categoryId: true,
          category: {
            select: { id: true, name: true, color: true },
          },
          name: true,
          age: true,
          profilePic: true,
          role: true,
          battingStyle: true,
          bowlingStyle: true,
          basePrice: true,
          soldPrice: true,
          status: true,
          team: {
            select: { name: true },
          },
        },
      }),

      this.prisma.prisma.team.findMany({
        where: { auctionId },
        select: {
          id: true,
          name: true,
          logo: true,
          shortName: true,
          playersCount: true,
          purseSpent: true,
          originalPurse: true,
        },
      }),

      this.prisma.prisma.category.findMany({
        where: { auctionId },
      }),

      this.prisma.prisma.auction.findUnique({
        where: { id: auctionId },
        select: { logo: true, budgetPerTeam: true },
      }),
    ]);

    const defaultBudget = Number(auction?.budgetPerTeam || 10000000);
    const mappedTeams = teams.map((t: any) => {
      const original = Number(t.originalPurse || defaultBudget);
      return {
        ...t,
        originalPurse: original,
        purse: original - Number(t.purseSpent || 0),
      };
    });

    const snapshot = {
      auctionId,
      logo: auction?.logo || null,
      players: {
        sold: players.filter((p: any) => p.status === "SOLD"),
        unsold: players.filter((p: any) => p.status === "UNSOLD"),
        upcoming: players.filter((p: any) => p.status === "UPCOMING"),
      },
      teams: mappedTeams,
      categories,
    };

    await this.redisService.setDashboardSnapshot(auctionId, snapshot);

    return snapshot;
  }

  async findUserTeam(auctionId: string, teamId: string) {
    return this.prisma.prisma.team.findFirst({
      where: {
        id: teamId,
        auctionId: auctionId,
      },
    });
  }

  private calculateNextBid(price: number, settings: any) {
    let increment = Number(settings.bidIncrease) || 1000;

    if (Array.isArray(settings.bidRules)) {
      const sorted = [...settings.bidRules].sort(
        (a, b) => b.threshold - a.threshold,
      );

      for (const rule of sorted) {
        if (price >= rule.threshold) {
          increment = rule.increment;
          break;
        }
      }
    }

    return Number(price) + Number(increment);
  }
  async markPlayerUnsoldRedisOnly(auctionId: string) {
    const player = await this.redisService.getCurrentPlayer(auctionId);
    if (!player) throw new Error("No player");

    // Push to unsold pool
    await this.redisService.addToUnsoldPool(auctionId, player);

    // Reset auction state
    await this.redisService.setAuctionStatus(auctionId, "WAITING");

    return player;
  }

  async placeBid(auctionId: string, teamId: string, inputAmount?: number) {
    // inputAmount is optional
    const settings = await this.redisService.getSettings(auctionId);
    const lastBid = await this.redisService.getLastBid(auctionId);
    const team = await this.redisService.getTeamMeta(auctionId, teamId);

    // 1. Fetch Current Player to check Base Price
    const currentPlayer = await this.redisService.getCurrentPlayer(auctionId);
    if (!currentPlayer) throw new Error("No player on auction block");

    if (!team) throw new Error("Team not found in auction cache");

    let amountToBid = 0;

    // 2. LOGIC: Determine the Bid Amount
    if (lastBid) {
      // A. If bidding is ongoing, calculate next increment
      amountToBid = this.calculateNextBid(Number(lastBid.amount), settings);
    } else {
      // B. If this is the FIRST BID, start at Player's Base Price
      // (Or use settings.minBid if basePrice is missing, but prefer Base Price)
      const basePrice =
        Number(currentPlayer.basePrice) || Number(settings.minBid);
      amountToBid = basePrice;
    }

    // 3. Allow manual override (if Organizer typed a specific amount)
    // If frontend sent an amount, use it (provided it's valid)
    if (inputAmount && inputAmount > amountToBid) {
      amountToBid = inputAmount;
    }

    // 4. Send to Redis
    const result: any = await this.redisService.atomicPlaceBid(
      auctionId,
      teamId,
      amountToBid, // <--- Using the corrected variable
    );

    if (result && result.err) {
      if (result.err === "SELF_BIDDING") {
        throw new Error("You already hold the highest bid!");
      }
      if (result.err === "BELOW_BASE_PRICE") {
        console.error("🚨 DEBUGGING BID FAILURE 🚨");
        console.error(`👉 Calculated Bid: ${amountToBid}`);
        console.error(`👉 Redis Has Base: ${result.debugBase}`);
        throw new Error(
          `BELOW_BASE_PRICE: Bid ${amountToBid} < Base ${result.debugBase}`,
        );
      }
      throw new Error(result.err);
    }

    return {
      success: true,
      currentBid: { teamId, amount: amountToBid }, // Return what we actually bid

      nextBid: this.calculateNextBid(amountToBid, settings),
    };
  }

  // ==========================================
  // 🔚 END AUCTION LOGIC (PRODUCTION SAFE)
  // ==========================================
  async endAuction(
    auctionId: string,
    userId: string, // pass from Gateway (organizer socket)
    userRole: string, // pass from Gateway to allow ADMIN bypass
    force: boolean = false,
  ) {
    // ==============================
    // 1. AUTHORIZATION CHECK
    // ==============================
    const auction = await this.prisma.prisma.auction.findUnique({
      where: { id: auctionId },
      select: {
        id: true,
        organizerId: true,
        status: true,
        minPlayersPerTeam: true,
      },
    });

    if (!auction) {
      throw new NotFoundException("Auction not found");
    }

    // ADMIN can end any auction; organizer can only end their own
    if (auction.organizerId !== userId && userRole !== 'ADMIN') {
      throw new UnauthorizedException("Only organizer or ADMIN can end auction");
    }

    const [completedAuctionsCount, existingFeedback] = await Promise.all([
      this.prisma.prisma.auction.count({
        where: { organizerId: auction.organizerId, status: "COMPLETED" },
      }),
      this.prisma.prisma.feedback.findUnique({
        where: { userId: auction.organizerId },
        select: { id: true },
      }),
    ]);
    const isFirstAuction = completedAuctionsCount === 0 && !existingFeedback;

    if (auction.status === "COMPLETED") {
      return {
        status: "ALREADY_COMPLETED",
        message: "Auction is already completed",
      };
    }

    // ==============================
    // 2. SAFETY: BLOCK END DURING SOLD_PENDING
    // ==============================
    const redisStatus = await this.redisService.getAuctionStatus(auctionId);

    if (redisStatus === "SOLD_PENDING" && !force) {
      return {
        status: "BLOCKED",
        message:
          "A player is marked SOLD but not confirmed. Please confirm or undo before ending auction.",
      };
    }

    // ==============================
    // 3. COUNT REMAINING PLAYERS & WARNING CHECKS
    // ==============================
    // DB = Source of Truth
    const [upcomingCount, unsoldCount, teams] = await Promise.all([
      this.prisma.prisma.player.count({
        where: { auctionId, status: "UPCOMING" },
      }),
      this.prisma.prisma.player.count({
        where: { auctionId, status: "UNSOLD" },
      }),
      this.prisma.prisma.team.findMany({
        where: { auctionId },
        select: { id: true, name: true, playersCount: true },
      }),
    ]);

    // Redis unsold count (live truth)
    const redisUnsold =
      (await this.redisService.getUnsoldCount(auctionId)) || 0;
    const currentPlayer = await this.redisService.getCurrentPlayer(auctionId);
    const minPlayers = Number(auction.minPlayersPerTeam || 0);
    const teamsBelowMin = minPlayers > 0
      ? teams.filter((t: any) => Number(t.playersCount || 0) < minPlayers)
      : [];

    const warnings: Array<{ code: string; label: string; count?: number }> = [];
    if (upcomingCount > 0) {
      warnings.push({
        code: "UPCOMING_PLAYERS",
        label: `${upcomingCount} player(s) have not been auctioned yet (UPCOMING).`,
        count: upcomingCount,
      });
    }
    const effectiveUnsold = Math.max(unsoldCount, redisUnsold);
    if (effectiveUnsold > 0) {
      warnings.push({
        code: "UNSOLD_PLAYERS",
        label: `${effectiveUnsold} player(s) are currently UNSOLD and have not been re-auctioned.`,
        count: effectiveUnsold,
      });
    }
    if (redisStatus === "BIDDING" && currentPlayer) {
      warnings.push({
        code: "ACTIVE_BIDDING",
        label: `Bidding is currently in progress for ${currentPlayer.name}.`,
      });
    }
    if (teamsBelowMin.length > 0) {
      warnings.push({
        code: "TEAMS_BELOW_MIN",
        label: `${teamsBelowMin.length} team(s) have fewer than ${minPlayers} minimum players (${teamsBelowMin.map((t: any) => t.name).join(", ")}).`,
        count: teamsBelowMin.length,
      });
    }

    // ==============================
    // 4. WARNING MODE (NON-FORCE)
    // ==============================
    if (!force && warnings.length > 0) {
      return {
        status: "WARNING",
        message: "Your auction has pending items before completion.",
        warnings,
        stats: {
          upcomingDB: upcomingCount,
          unsoldDB: unsoldCount,
          unsoldRedis: redisUnsold,
          teamsBelowMin: teamsBelowMin.map((t: any) => t.name),
        },
      };
    }

    // ==============================
    // 5. FINALIZE AUCTION (TRANSACTION)
    // ==============================
    await this.prisma.prisma.$transaction(async (tx: any) => {
      // A. Mark auction completed
      await tx.auction.update({
        where: { id: auctionId },
        data: {
          status: "COMPLETED",
          ArchivedAt: new Date(),
        },
      });

      // B. Mark leftover UPCOMING players as UNSOLD
      await tx.player.updateMany({
        where: {
          auctionId,
          status: "UPCOMING",
        },
        data: {
          status: "UNSOLD",
        },
      });

      // C. Audit Log (Optional but SaaS-grade)
      try {
        await tx.auditLog.create({
          data: {
            userId: userId,
            action: "END_AUCTION",
            endpoint: "ws/end_auction",
            details: {
              auctionId,
              force,
              remaining: {
                upcomingDB: upcomingCount,
                unsoldRedis: redisUnsold,
              },
            },
          },
        });
        await this.commitUnsoldToDB(auctionId);
      } catch (e: any) {
        // Don't fail auction for logging errors
        console.warn("⚠️ Audit log failed:", e.message);
      }
    });

    // ==============================
    // 6. REDIS CLEANUP (ANTI-GHOST BIDDING)
    // ==============================
    const baseKey = `auction:${auctionId}`;

    await this.redisService.finalizeAuction(auctionId);

    // ==============================
    // 7. RETURN FINAL SUMMARY
    // ==============================
    const soldCount = await this.prisma.prisma.player.count({
      where: {
        auctionId,
        status: "SOLD",
      },
    });
    const result = await this.generateAuctionInsights(auctionId);

    return {
      status: "COMPLETED",
      message: "Auction successfully ended and archived",
      isFirstAuction,
      summary: {
        soldPlayers: soldCount,
        unsoldPlayers: upcomingCount + unsoldCount,
        forced: force,
        result: result,
      },
    };
  }

  async getNextBidAmount(auctionId: string) {
    const lastBid = await this.redisService.getLastBid(auctionId);

    const auction = await this.prisma.prisma.auction.findUnique({
      where: { id: auctionId },
      select: { minBid: true, bidIncrease: true, bidRules: true },
    });

    if (!auction) return 0;

    if (!lastBid) return Number(auction.minBid);

    const inc = this.redisService.getNextIncrement(
      Number(lastBid.amount),
      auction.bidIncrease,
      auction.bidRules,
    );

    return Number(lastBid.amount) + inc;
  }

  async commitUnsoldToDB(auctionId: string) {
    const players = await this.redisService.getUnsoldPool(auctionId);

    const ids = players.map((p) => p.id);

    if (ids.length === 0) return;

    await this.prisma.prisma.player.updateMany({
      where: { id: { in: ids } },
      data: { status: "UNSOLD" },
    });

    await this.redisService.clearUnsoldPool(auctionId);
  }

  async patchSnapshot(
    auctionId: string,
    patch: {
      type:
      | "PLAYER_SOLD"
      | "PLAYER_UNSOLD"
      | "PLAYER_REAUCTION"
      | "TEAM_UPDATE"
      | "PLAYER_UNDO";
      payload: any;
    },
  ) {
    const snap = await this.redisService.getDashboardSnapshot(auctionId);
    if (!snap) return;

    const removeFromAllLists = (id: string) => {
      snap.players.sold = snap.players.sold.filter((p: any) => p.id !== id);

      snap.players.unsold = snap.players.unsold.filter((p: any) => p.id !== id);

      snap.players.upcoming = snap.players.upcoming.filter(
        (p: any) => p.id !== id,
      );
    };

    switch (patch.type) {
      // ===============================
      // PLAYER SOLD
      // ===============================
      case "PLAYER_SOLD": {
        const p = patch.payload;

        removeFromAllLists(p.id);

        snap.players.sold.push({
          id: p.id,
          auctionId: auctionId,
          categoryId: p.categoryId || p.category?.id,
          category: p.category,
          name: p.name,
          age: p.age,
          profilePic: p.profilePic,
          role: p.role,
          battingStyle: p.battingStyle,
          bowlingStyle: p.bowlingStyle,
          soldPrice: p.soldPrice,
          status: "SOLD",
          teamName: p.teamName,
        });

        break;
      }

      // ===============================
      // PLAYER UNSOLD
      // ===============================
      case "PLAYER_UNSOLD": {
        const p = patch.payload;

        removeFromAllLists(p.id);

        snap.players.unsold.push({
          ...p,
          status: "UNSOLD",
        });

        break;
      }

      // ===============================
      // REAUCTION
      // ===============================
      case "PLAYER_REAUCTION": {
        const ids = patch.payload.ids;

        const moving = snap.players.unsold.filter((p: any) =>
          ids.includes(p.id),
        );

        snap.players.unsold = snap.players.unsold.filter(
          (p: any) => !ids.includes(p.id),
        );

        snap.players.upcoming.push(...moving);

        break;
      }

      // ===============================
      // PLAYER UNDO
      // ===============================
      case "PLAYER_UNDO": {
        const p = patch.payload;
        removeFromAllLists(p.id);

        snap.players.upcoming.push({
          id: p.id,
          auctionId: auctionId,
          categoryId: p.categoryId || p.category?.id,
          category: p.category,
          name: p.name,
          age: p.age,
          profilePic: p.profilePic,
          role: p.role,
          battingStyle: p.battingStyle,
          bowlingStyle: p.bowlingStyle,
          basePrice: Number(p.basePrice || 0),
          soldPrice: null,
          status: "UPCOMING",
          teamName: null,
        });

        break;
      }

      // ===============================
      // TEAM UPDATE
      // ===============================
      case "TEAM_UPDATE": {
        snap.teams = snap.teams.map((t: any) =>
          t.id === patch.payload.id
            ? {
              ...t,
              playersCount: patch.payload.playersCount ?? t.playersCount,
              purse: patch.payload.purse ?? t.purse,
              purseSpent: patch.payload.purseSpent ?? t.purseSpent,
            }
            : t,
        );
        break;
      }
    }

    await this.redisService.setDashboardSnapshot(auctionId, snap);
  }

  // async updateSnapshotAfterSale(auctionId: string) {
  //   const snap = await this.redisService.getDashboardSnapshot(auctionId);
  //   if (!snap) return;

  //   const player = await this.prisma.prisma.player.findFirst({
  //     where: { auctionId, status: "SOLD" },

  //     include: { category: true, team: true },
  //   });

  //   snap.players.sold.push(player);

  //   await this.redisService.setDashboardSnapshot(auctionId, snap);
  // }

  async generateAuctionInsights(auctionId: string) {
    // ===============================
    // FETCH DATA IN PARALLEL
    // ===============================
    const [players, teams, bids] = await Promise.all([
      this.prisma.player.findMany({
        where: { auctionId },
        include: { team: true, category: true },
      }),

      this.prisma.team.findMany({
        where: { auctionId },
      }),

      this.prisma.bidHistory.findMany({
        where: { auctionId },
      }),
    ]);

    const soldPlayers = players.filter((p: any) => p.status === "SOLD");

    // ===============================
    // GLOBAL METRICS
    // ===============================
    const totalRevenue = soldPlayers.reduce(
      (sum: any, p: any) => sum + Number(p.soldPrice || 0),
      0,
    );

    const mostExpensive =
      soldPlayers.sort(
        (a: any, b: any) => Number(b.soldPrice) - Number(a.soldPrice),
      )[0] || null;

    const averagePrice =
      soldPlayers.length > 0 ? totalRevenue / soldPlayers.length : 0;

    // MOST AGGRESSIVE TEAM (most bids)
    const bidCountMap: Record<string, number> = {};
    bids.forEach((b: any) => {
      bidCountMap[b.teamId] = (bidCountMap[b.teamId] || 0) + 1;
    });

    const mostAggressiveTeamId = Object.keys(bidCountMap).sort(
      (a: any, b: any) => (bidCountMap[b] ?? 0) - (bidCountMap[a] ?? 0),
    )[0];

    // ===============================
    // TEAM INSIGHTS
    // ===============================
    const teamInsights = teams.map((team: any) => {
      const bought = soldPlayers.filter((p: any) => p.teamId === team.id);

      return {
        teamId: team.id,
        name: team.name,
        spent: Number(team.purseSpent),
        playersBought: team.playersCount,
        highestBuy:
          bought.sort((a: any, b: any) => Number(b.soldPrice) - Number(a.soldPrice))[0] ||
          null,
      };
    });

    // ===============================
    // CATEGORY INSIGHTS
    // ===============================
    const categoryMap: Record<string, any[]> = {};

    soldPlayers.forEach((p: any) => {
      const cat = p.category?.name || "UNCATEGORIZED";

      if (!categoryMap[cat]) categoryMap[cat] = [];

      categoryMap[cat].push(p);
    });

    const categoryInsights = Object.entries(categoryMap).map(
      ([category, list]) => ({
        category,
        highest: list.sort(
          (a: any, b: any) => Number(b.soldPrice) - Number(a.soldPrice),
        )[0],
      }),
    );

    // ===============================
    // FINAL OBJECT
    // ===============================
    const insight = {
      summary: {
        totalRevenue,
        playersSold: soldPlayers.length,
        unsold: players.filter((p: any) => p.status === "UNSOLD").length,
        averagePrice,
        mostExpensive,
        mostAggressiveTeam: teams.find((t: any) => t.id === mostAggressiveTeamId),
      },

      teams: teamInsights,
      categories: categoryInsights,
    };

    // ===============================
    // SAVE (UPSERT)
    // ===============================
    await this.prisma.auctionInsight.upsert({
      where: { auctionId },
      update: { data: insight },
      create: {
        auctionId,
        data: insight,
      },
    });

    return insight;
  }

  // ==========================================
  // READ-ONLY LIVE VIEW (Viewer & Overlay SSR / Polling)
  // Served primarily from Redis cache; zero DB writes
  // ==========================================
  async getReadOnlyLiveView(auctionId: string) {
    const auction = await this.prisma.prisma.auction.findUnique({
      where: { id: auctionId },
      select: {
        id: true,
        name: true,
        status: true,
        logo: true,
        auctionDate: true,
        auctionStartTime: true,
        location: true,
        sportsType: true,
        soldEffect: true,
        overlayTheme: true,
        overlayLayout: true,
        budgetPerTeam: true,
      },
    });

    if (!auction) {
      throw new NotFoundException("Auction not found");
    }

    // 1. Get Snapshot (cached in Redis, fallback to DB builder)
    let snapshot = await this.redisService.getDashboardSnapshot(auctionId);
    if (!snapshot) {
      snapshot = await this.buildDashboardSnapshot(auctionId);
    }

    // 2. Get Live State (from Redis)
    const state = await this.getCurrentState(auctionId, true);

    // 3. Merge live purse & original budget from state.teams into snapshot.teams
    const defaultBudget = Number(auction.budgetPerTeam || 10000000);
    if (snapshot?.teams) {
      const stateTeamsMap = new Map((state?.teams || []).map((t: any) => [t.id, t]));
      snapshot.teams = snapshot.teams.map((t: any) => {
        const live = stateTeamsMap.get(t.id);
        const original = Number(t.originalPurse || defaultBudget);
        const currentPurse = live?.purse !== undefined 
          ? Number(live.purse) 
          : (t.purse !== undefined ? Number(t.purse) : (original - Number(t.purseSpent || 0)));
        return {
          ...t,
          originalPurse: original,
          purse: currentPurse,
        };
      });
    }

    // 4. Get live viewer count & visibility flag
    const [viewerCount, showViewerCount] = await Promise.all([
      this.redisService.getConnectionCount(auctionId),
      this.redisService.getShowViewerCount(auctionId),
    ]);

    return {
      auctionId,
      status: state.status || auction.status,
      auctionName: (state as any).auctionName || auction.name,
      logo: (state as any).logo || auction.logo,
      auctionDate: auction.auctionDate ? auction.auctionDate.toISOString() : "",
      auctionStartTime: auction.auctionStartTime || "",
      location: auction.location || "",
      sportsType: auction.sportsType || "",
      viewerCount,
      showViewerCount,
      snapshot,
      state,
      settings: {
        soldEffect: auction.soldEffect || "confetti-center",
        overlayTheme: auction.overlayTheme || "default",
        overlayLayout: auction.overlayLayout || "player-card",
        showViewerCount,
      },
      serverTime: Date.now(),
    };
  }
}

