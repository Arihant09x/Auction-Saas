const test = require("node:test");
const assert = require("node:assert/strict");
const { ConflictException } = require("@nestjs/common");
const { UserService } = require("../dist/modules/user/user.service.js");

test("User Profile Completion Test Suite", async (t) => {
  await t.test("1. completeProfile normalizes Indian mobile, saves city, hashes password, and strips password from response", async () => {
    let savedData = null;
    const mockPrisma = {
      prisma: {
        user: {
          findUnique: async () => ({
            id: "u-1",
            firebaseUid: "fb-1",
            email: "org@example.com",
            name: "Organizer",
            authProvider: "google.com",
          }),
          update: async ({ data }) => {
            savedData = data;
            return {
              id: "u-1",
              firebaseUid: "fb-1",
              email: "org@example.com",
              name: "Organizer",
              ...data,
            };
          },
        },
      },
    };

    const service = new UserService(mockPrisma);
    const res = await service.completeProfile(
      { id: "u-1", firebaseUid: "fb-1" },
      {
        mobile: "9876543210",
        city: "Belagavi",
        profileUrl: "https://res.cloudinary.com/demo/image/upload/v1/avatar.png",
        password: "MySecurePassword123",
      },
    );

    assert.equal(savedData.mobile, "+919876543210");
    assert.equal(savedData.city, "Belagavi");
    assert.equal(savedData.authProvider, "google+email");
    assert.ok(savedData.password && savedData.password.startsWith("$2"));
    assert.equal("password" in res, false, "Password must never be returned in response");
    assert.equal(res.mobile, "+919876543210");
    assert.equal(res.city, "Belagavi");
  });

  await t.test("2. completeProfile maps Prisma P2002 on mobile to 409 ConflictException", async () => {
    const mockPrisma = {
      prisma: {
        user: {
          findUnique: async () => ({
            id: "u-2",
            firebaseUid: "fb-2",
            email: "org2@example.com",
            authProvider: "google.com",
          }),
          update: async () => {
            const err = new Error("Unique constraint failed");
            err.code = "P2002";
            err.meta = { target: ["mobile"] };
            throw err;
          },
        },
      },
    };

    const service = new UserService(mockPrisma);
    await assert.rejects(
      () =>
        service.completeProfile(
          { id: "u-2", firebaseUid: "fb-2" },
          { mobile: "9876543210", city: "Mumbai" },
        ),
      (err) => {
        assert.ok(err instanceof ConflictException);
        assert.equal(err.message, "This mobile number is already registered with another account");
        return true;
      },
    );
  });
});
