const assert = require("node:assert/strict");
const { once } = require("node:events");
const test = require("node:test");

process.env.JWT_SECRET = "test-only-secret-that-is-long-enough-for-jwt-signing";

const app = require("../server");

test("returns JSON errors for oversized and malformed JSON requests", async () => {
  const server = app.listen(0);
  await once(server, "listening");
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    const oversizedResponse = await fetch(`${baseUrl}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: "x".repeat(600 * 1024) }),
    });
    assert.equal(oversizedResponse.status, 413);
    assert.match(oversizedResponse.headers.get("content-type"), /application\/json/);
    assert.deepEqual(await oversizedResponse.json(), { error: "Request body is too large." });

    const malformedResponse = await fetch(`${baseUrl}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: '{"message":',
    });
    assert.equal(malformedResponse.status, 400);
    assert.match(malformedResponse.headers.get("content-type"), /application\/json/);
    assert.deepEqual(await malformedResponse.json(), { error: "Request body must be valid JSON." });
  } finally {
    server.close();
    await once(server, "close");
  }
});
