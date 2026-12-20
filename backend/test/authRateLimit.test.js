const assert = require("node:assert/strict");
const { once } = require("node:events");
const test = require("node:test");

process.env.FRONTEND_ORIGIN = "http://localhost:5173";

const app = require("../server");

async function withServer(run) {
  const server = app.listen(0);
  await once(server, "listening");
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    await run(baseUrl);
  } finally {
    server.close();
    await once(server, "close");
  }
}

async function sendInvalidAuthRequest(baseUrl, route) {
  return fetch(`${baseUrl}/api/auth/${route}`, {
    method: "POST",
    headers: {
      Origin: process.env.FRONTEND_ORIGIN,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ email: "not-an-email", password: "short" }),
  });
}

test("registration and login routes enforce their request limits", async () => {
  await withServer(async (baseUrl) => {
    for (let attempt = 0; attempt < 6; attempt += 1) {
      const response = await sendInvalidAuthRequest(baseUrl, "register");
      assert.equal(response.status, attempt < 5 ? 400 : 429);

      if (response.status === 429) {
        assert.ok(Number(response.headers.get("retry-after")) >= 1);
        assert.deepEqual(await response.json(), {
          error: "Too many requests. Please try again later.",
        });
      }
    }

    for (let attempt = 0; attempt < 11; attempt += 1) {
      const response = await sendInvalidAuthRequest(baseUrl, "login");
      assert.equal(response.status, attempt < 10 ? 400 : 429);

      if (response.status === 429) {
        assert.ok(Number(response.headers.get("retry-after")) >= 1);
        assert.deepEqual(await response.json(), {
          error: "Too many requests. Please try again later.",
        });
      }
    }
  });
});
