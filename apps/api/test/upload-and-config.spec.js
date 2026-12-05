const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { UploadService } = require("../dist/modules/upload/upload.service.js");
const { AuthController } = require("../dist/modules/auth/auth.controller.js");

test("Upload & Firebase Client Config Test Suite", async (t) => {
  await t.test("1. UploadService rejects missing file or non-image mimetype", async () => {
    const mockConfig = { get: () => "" };
    const service = new UploadService(mockConfig);

    await assert.rejects(
      () => service.uploadImage(undefined),
      { name: "BadRequestException", message: "No file provided" },
    );

    await assert.rejects(
      () =>
        service.uploadImage({
          mimetype: "application/pdf",
          buffer: Buffer.from("pdf"),
          originalname: "test.pdf",
        }),
      { name: "BadRequestException", message: "Only image files are allowed" },
    );
  });

  await t.test("2. UploadService signs Cloudinary payload on backend and returns secure_url", async () => {
    const mockConfig = {
      get: (key) => {
        if (key === "cloudinary.cloudName") return '"test_cloud"';
        if (key === "cloudinary.apiKey") return "test_api_key";
        if (key === "cloudinary.apiSecret") return "test_api_secret";
        return "";
      },
    };
    const service = new UploadService(mockConfig);

    const originalFetch = globalThis.fetch;
    let capturedUrl = "";
    let capturedBody = null;
    globalThis.fetch = async (url, opts) => {
      capturedUrl = url;
      capturedBody = opts.body;
      return {
        ok: true,
        json: async () => ({ secure_url: "https://res.cloudinary.com/test_cloud/image/upload/v1/test.png" }),
      };
    };

    try {
      const result = await service.uploadImage(
        {
          mimetype: "image/png",
          buffer: Buffer.from("fake-png-bytes"),
          originalname: "avatar.png",
        },
        "Auction 11",
      );

      assert.equal(capturedUrl, "https://api.cloudinary.com/v1_1/test_cloud/image/upload");
      assert.equal(result.url, "https://res.cloudinary.com/test_cloud/image/upload/v1/test.png");

      const ts = capturedBody.get("timestamp");
      const sig = capturedBody.get("signature");
      const expectedSig = crypto
        .createHash("sha1")
        .update(`folder=Auction 11&timestamp=${ts}test_api_secret`)
        .digest("hex");
      assert.equal(sig, expectedSig);
      assert.equal(capturedBody.get("api_key"), "test_api_key");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  await t.test("3. AuthController.getFirebaseClientConfig returns public Firebase client config without admin secrets", () => {
    const mockAuthService = {};
    const mockConfig = {
      get: (key) => {
        const map = {
          "firebaseClient.apiKey": '"AIzaTestKey"',
          "firebaseClient.authDomain": "auth.auction11.live",
          "firebaseClient.projectId": "auction11-5d26b",
          "firebaseClient.storageBucket": "auction11-5d26b.firebasestorage.app",
          "firebaseClient.messagingSenderId": "1046271155545",
          "firebaseClient.appId": "1:1046271155545:web:abc123",
        };
        return map[key] || "";
      },
    };

    const controller = new AuthController(mockAuthService, mockConfig);
    const config = controller.getFirebaseClientConfig();

    assert.equal(config.apiKey, "AIzaTestKey");
    assert.equal(config.authDomain, "auth.auction11.live");
    assert.equal(config.projectId, "auction11-5d26b");
    assert.equal(config.storageBucket, "auction11-5d26b.firebasestorage.app");
    assert.equal(config.messagingSenderId, "1046271155545");
    assert.equal(config.appId, "1:1046271155545:web:abc123");
    assert.equal("privateKey" in config, false);
    assert.equal("clientEmail" in config, false);
  });
});
