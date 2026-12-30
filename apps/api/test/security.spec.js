const test = require("node:test");
const assert = require("node:assert/strict");
const { SecurityService } = require("../dist/modules/security/security.service.js");
const { SecurityMiddleware } = require("../dist/modules/security/security.middleware.js");
const { DeceptionController } = require("../dist/modules/security/deception.controller.js");

function createMockRedis() {
  const store = new Map();
  const lists = new Map();
  const sets = new Map();

  return {
    get: async (k) => store.get(k) ?? null,
    set: async (k, v) => {
      store.set(k, v);
      return "OK";
    },
    del: async (k) => store.delete(k),
    sadd: async (k, v) => {
      if (!sets.has(k)) sets.set(k, new Set());
      sets.get(k).add(v);
    },
    srem: async (k, v) => {
      if (sets.has(k)) sets.get(k).delete(v);
    },
    smembers: async (k) => Array.from(sets.get(k) || []),
    lrange: async (k, start, end) => (lists.get(k) || []).slice(start, end + 1),
    pipeline: () => {
      const ops = [];
      const pipe = {
        hincrby: (k, f, n) => {
          ops.push(() => {
            const obj = store.get(k) || {};
            obj[f] = String(Number(obj[f] || 0) + n);
            store.set(k, obj);
          });
          return pipe;
        },
        pfadd: (k, v) => {
          ops.push(() => {
            if (!sets.has(k)) sets.set(k, new Set());
            sets.get(k).add(v);
          });
          return pipe;
        },
        lpush: (k, v) => {
          ops.push(() => {
            if (!lists.has(k)) lists.set(k, []);
            lists.get(k).unshift(v);
          });
          return pipe;
        },
        ltrim: () => pipe,
        expire: () => pipe,
        hgetall: (k) => {
          ops.push(() => [null, store.get(k) || {}]);
          return pipe;
        },
        pfcount: (k) => {
          ops.push(() => [null, sets.get(k)?.size || 0]);
          return pipe;
        },
        exec: async () => ops.map((fn) => fn()),
      };
      return pipe;
    },
  };
}

test("Security, Traffic Analytics & Deception Test Suite", async (t) => {
  await t.test("1. SecurityMiddleware blocks SQL injection payloads with HTTP 403 and records event", async () => {
    const mockRedis = createMockRedis();
    const service = new SecurityService(mockRedis);
    const middleware = new SecurityMiddleware(service);

    let statusCode = 0;
    let body = null;
    let nextCalled = false;

    const req = {
      method: "GET",
      originalUrl: "/auction?search=' OR '1'='1",
      url: "/auction?search=' OR '1'='1",
      query: { search: "' OR '1'='1" },
      headers: { "user-agent": "sqlmap/1.7" },
      ip: "203.0.113.10",
    };
    const res = {
      status: (code) => {
        statusCode = code;
        return { json: (data) => { body = data; } };
      },
    };

    await middleware.use(req, res, () => { nextCalled = true; });
    assert.equal(nextCalled, false);
    assert.equal(statusCode, 403);
    assert.equal(body.message, "Malicious request pattern blocked");

    const overview = await service.getSecurityOverview("7d");
    assert.equal(overview.summary.blockedAttacks, 1);
    assert.equal(overview.events[0].type, "SQL_INJECTION");
  });

  await t.test("2. DeceptionController traps honeypot probes and auto-blocks attacker IP", async () => {
    const mockRedis = createMockRedis();
    const service = new SecurityService(mockRedis);
    const controller = new DeceptionController(service);

    let statusCode = 0;
    const req = {
      method: "GET",
      originalUrl: "/.env",
      url: "/.env",
      headers: { "user-agent": "nuclei-scanner" },
      ip: "198.51.100.42",
    };
    const res = {
      status: (code) => {
        statusCode = code;
        return { json: () => {} };
      },
    };

    await controller.handleTrap(req, res);
    assert.equal(statusCode, 403);
    assert.equal(await service.isIpBlocked("198.51.100.42"), true);

    const overview = await service.getSecurityOverview("7d");
    assert.equal(overview.summary.deceptionTrapHits, 1);
    assert.ok(overview.blockedIps.includes("198.51.100.42"));
  });

  await t.test("3. SecurityService records traffic, cache percentage, and bandwidth telemetry", async () => {
    const mockRedis = createMockRedis();
    const service = new SecurityService(mockRedis);

    await service.recordTraffic({ ip: "10.0.0.1", userAgent: "Chrome", bytesServed: 2048, isCached: true });
    await service.recordTraffic({ ip: "10.0.0.2", userAgent: "Firefox", bytesServed: 2048, isCached: false });

    const overview = await service.getSecurityOverview("24h");
    assert.equal(overview.summary.totalRequests, 2);
    assert.equal(overview.summary.uniqueVisitors, 2);
    assert.equal(overview.summary.percentCached, 50);
    assert.equal(overview.summary.totalDataServedBytes, 4096);
    assert.equal(overview.summary.dataCachedBytes, 2048);
  });
});
