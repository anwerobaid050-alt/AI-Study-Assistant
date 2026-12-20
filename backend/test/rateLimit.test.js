const assert = require("node:assert/strict");
const test = require("node:test");
const { createRateLimiter } = require("../middleware/rateLimit");

function invoke(middleware, ip) {
  const result = { headers: {} };
  const response = {
    set(name, value) {
      result.headers[name] = value;
      return this;
    },
    status(statusCode) {
      result.statusCode = statusCode;
      return this;
    },
    json(body) {
      result.body = body;
      return this;
    },
  };

  middleware({ ip }, response, () => {
    result.nextCalled = true;
  });

  return result;
}

test("rate limits each key with a generic JSON response and retry guidance", () => {
  const limit = createRateLimiter({ windowMs: 60000, maxRequests: 1 });

  assert.equal(invoke(limit, "192.0.2.1").nextCalled, true);
  const limited = invoke(limit, "192.0.2.1");
  assert.equal(limited.statusCode, 429);
  assert.deepEqual(limited.body, { error: "Too many requests. Please try again later." });
  assert.ok(Number(limited.headers["Retry-After"]) >= 1);
  assert.ok(Number(limited.headers["Retry-After"]) <= 60);
  assert.equal(invoke(limit, "192.0.2.2").nextCalled, true);
});
