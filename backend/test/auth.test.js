const assert = require("node:assert/strict");
const { once } = require("node:events");
const test = require("node:test");

process.env.JWT_SECRET = "test-only-secret-that-is-long-enough-for-jwt-signing";
process.env.MONGODB_URI = "mongodb://test.invalid/auth-test";
process.env.FRONTEND_ORIGIN = "http://localhost:5173";

const app = require("../server");

const users = [];
const conversations = [{
  conversationId: "legacy-unowned",
  messages: [{ role: "user", content: "private legacy message" }],
  updatedAt: new Date(),
}];
let nextUserId = 0;

class FakeUser {
  constructor({ email, passwordHash }) {
    nextUserId += 1;
    this._id = nextUserId.toString(16).padStart(24, "0");
    this.email = email;
    this.passwordHash = passwordHash;
  }

  async save() {
    if (users.some((user) => user.email === this.email)) {
      const error = new Error("duplicate email");
      error.code = 11000;
      throw error;
    }
    users.push(this);
  }

  static findOne({ email }) {
    return {
      select: async () => users.find((user) => user.email === email) ?? null,
    };
  }

  static findById(id) {
    return {
      select: async () => users.find((user) => user._id === id) ?? null,
    };
  }
}

function query(value) {
  return {
    sort() { return this; },
    limit() { return this; },
    select() { return this; },
    lean() { return Promise.resolve(value); },
  };
}

class FakeConversation {
  static find({ owner }) {
    return query(conversations.filter((conversation) => conversation.owner === owner));
  }

  static findOne(filter) {
    return query(conversations.find((conversation) => (
      conversation.conversationId === filter.conversationId
      && conversation.owner === filter.owner
    )) ?? null);
  }

  static async findOneAndDelete(filter) {
    const index = conversations.findIndex((conversation) => (
      conversation.conversationId === filter.conversationId
      && conversation.owner === filter.owner
    ));

    if (index === -1) return null;
    return conversations.splice(index, 1)[0];
  }

  static findOneAndUpdate(filter, update) {
    let conversation = conversations.find((entry) => (
      entry.conversationId === filter.conversationId
      && entry.owner === filter.owner
    ));

    if (conversation) {
      conversation.messages = update.$set.messages;
    } else {
      conversation = {
        ...update.$set,
        ...update.$setOnInsert,
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      conversations.push(conversation);
    }

    return query(conversation);
  }
}

app.locals.User = FakeUser;
app.locals.Conversation = FakeConversation;
app.locals.connectToDatabase = async () => {};

async function request(baseUrl, path, { method = "GET", cookie, body } = {}) {
  const headers = { Origin: process.env.FRONTEND_ORIGIN };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (cookie) headers.Cookie = cookie;

  return fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

function cookieFrom(response) {
  const setCookie = response.headers.get("set-cookie");
  assert.ok(setCookie, "expected the server to set an auth cookie");
  return setCookie.split(";")[0];
}

test("registration, login, logout, and conversation ownership", async () => {
  users.length = 0;
  conversations.splice(0, conversations.length, {
    conversationId: "legacy-unowned",
    messages: [{ role: "user", content: "private legacy message" }],
    updatedAt: new Date(),
  });

  const server = app.listen(0);
  await once(server, "listening");
  const address = server.address();
  const baseUrl = `http://127.0.0.1:${address.port}`;

  try {
    const invalidRegistration = await request(baseUrl, "/api/auth/register", {
      method: "POST",
      body: { email: "not-an-email", password: "short" },
    });
    assert.equal(invalidRegistration.status, 400);

    const registration = await request(baseUrl, "/api/auth/register", {
      method: "POST",
      body: { email: "Alice@example.com", password: "correct horse battery" },
    });
    assert.equal(registration.status, 201);
    const registrationData = await registration.json();
    assert.deepEqual(registrationData.user, {
      id: "000000000000000000000001",
      email: "alice@example.com",
    });
    assert.equal(JSON.stringify(registrationData).includes("password"), false);
    assert.notEqual(users[0].passwordHash, "correct horse battery");
    assert.match(registration.headers.get("set-cookie"), /httponly/i);
    assert.match(registration.headers.get("set-cookie"), /samesite=lax/i);
    assert.equal(registration.headers.get("access-control-allow-credentials"), "true");
    assert.equal(registration.headers.get("access-control-allow-origin"), process.env.FRONTEND_ORIGIN);
    const aliceCookie = cookieFrom(registration);

    const duplicate = await request(baseUrl, "/api/auth/register", {
      method: "POST",
      body: { email: "alice@example.com", password: "correct horse battery" },
    });
    assert.equal(duplicate.status, 409);

    const unauthenticatedHistory = await request(baseUrl, "/api/conversations");
    assert.equal(unauthenticatedHistory.status, 401);

    const unauthenticatedChat = await request(baseUrl, "/api/chat", {
      method: "POST",
      body: { message: "Explain photosynthesis.", messages: [] },
    });
    assert.equal(unauthenticatedChat.status, 401);

    const unauthenticatedMcqs = await request(baseUrl, "/api/mcqs", {
      method: "POST",
      body: { studyText: "Photosynthesis notes.", numberOfQuestions: 3 },
    });
    assert.equal(unauthenticatedMcqs.status, 401);

    const unauthenticatedUploadForm = new FormData();
    unauthenticatedUploadForm.append(
      "file",
      new Blob(["Photosynthesis notes."], { type: "text/plain" }),
      "notes.txt",
    );
    const unauthenticatedUpload = await fetch(`${baseUrl}/api/study-notes/upload`, {
      method: "POST",
      headers: { Origin: process.env.FRONTEND_ORIGIN },
      body: unauthenticatedUploadForm,
    });
    assert.equal(unauthenticatedUpload.status, 401);

    const excessiveChatHistory = await request(baseUrl, "/api/chat", {
      method: "POST",
      cookie: aliceCookie,
      body: {
        message: "Continue the conversation.",
        messages: Array.from({ length: 21 }, () => ({ role: "user", content: "Previous message." })),
      },
    });
    assert.equal(excessiveChatHistory.status, 413);

    const excessiveConversationCount = await request(baseUrl, "/api/conversations", {
      method: "POST",
      cookie: aliceCookie,
      body: {
        conversationId: "too-many-messages",
        messages: Array.from({ length: 101 }, () => ({ role: "user", content: "A message." })),
      },
    });
    assert.equal(excessiveConversationCount.status, 413);

    const excessiveConversationSize = await request(baseUrl, "/api/conversations", {
      method: "POST",
      cookie: aliceCookie,
      body: {
        conversationId: "too-much-text",
        messages: Array.from({ length: 7 }, () => ({ role: "user", content: "x".repeat(12000) })),
      },
    });
    assert.equal(excessiveConversationSize.status, 413);

    const excessiveMessage = await request(baseUrl, "/api/conversations", {
      method: "POST",
      cookie: aliceCookie,
      body: {
        conversationId: "oversized-message",
        messages: [{ role: "user", content: "x".repeat(12001) }],
      },
    });
    assert.equal(excessiveMessage.status, 413);

    const aliceHistory = await request(baseUrl, "/api/conversations", { cookie: aliceCookie });
    assert.equal(aliceHistory.status, 200);
    assert.deepEqual((await aliceHistory.json()).conversations, []);

    const saveAliceConversation = await request(baseUrl, "/api/conversations", {
      method: "POST",
      cookie: aliceCookie,
      body: {
        conversationId: "alice-chat",
        messages: [{ role: "user", content: "Generate 5 MCQs about photosynthesis" }],
      },
    });
    assert.equal(saveAliceConversation.status, 200);
    const firstAliceHistory = await request(baseUrl, "/api/conversations", { cookie: aliceCookie });
    assert.equal((await firstAliceHistory.json()).conversations[0].preview, "Photosynthesis MCQs");

    await request(baseUrl, "/api/conversations", {
      method: "POST",
      cookie: aliceCookie,
      body: {
        conversationId: "alice-chat",
        messages: [
          { role: "user", content: "Generate 5 MCQs about photosynthesis" },
          { role: "assistant", content: "Here are five questions." },
          { role: "user", content: "Explain chlorophyll." },
        ],
      },
    });
    const aliceHistoryAfterFollowUp = await request(baseUrl, "/api/conversations", {
      cookie: aliceCookie,
    });
    assert.equal(
      (await aliceHistoryAfterFollowUp.json()).conversations[0].preview,
      "Photosynthesis MCQs",
    );

    const previousNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    const login = await request(baseUrl, "/api/auth/login", {
      method: "POST",
      body: { email: "ALICE@example.com", password: "correct horse battery" },
    });
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousNodeEnv;
    assert.equal(login.status, 200);
    const loginCookie = cookieFrom(login);
    assert.match(login.headers.get("set-cookie"), /secure/i);

    const originalAiConfig = {
      AI_BASE_URL: process.env.AI_BASE_URL,
      AI_MODEL: process.env.AI_MODEL,
      AI_API_KEY: process.env.AI_API_KEY,
    };
    delete process.env.AI_BASE_URL;
    delete process.env.AI_MODEL;
    delete process.env.AI_API_KEY;
    const authenticatedChat = await request(baseUrl, "/api/chat", {
      method: "POST",
      cookie: loginCookie,
      body: { message: "Explain photosynthesis.", messages: [] },
    });
    assert.equal(authenticatedChat.status, 503);
    const authenticatedMcqs = await request(baseUrl, "/api/mcqs", {
      method: "POST",
      cookie: loginCookie,
      body: { studyText: "Photosynthesis notes.", numberOfQuestions: 3 },
    });
    assert.equal(authenticatedMcqs.status, 200);
    assert.equal((await authenticatedMcqs.json()).mode, "demo");
    for (const [key, value] of Object.entries(originalAiConfig)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }

    const wrongPassword = await request(baseUrl, "/api/auth/login", {
      method: "POST",
      body: { email: "alice@example.com", password: "incorrect password" },
    });
    assert.equal(wrongPassword.status, 401);

    const registrationBob = await request(baseUrl, "/api/auth/register", {
      method: "POST",
      body: { email: "bob@example.com", password: "another correct horse" },
    });
    assert.equal(registrationBob.status, 201);
    const bobCookie = cookieFrom(registrationBob);

    const bobHistory = await request(baseUrl, "/api/conversations", { cookie: bobCookie });
    assert.equal(bobHistory.status, 200);
    assert.deepEqual((await bobHistory.json()).conversations, []);

    const saveBobConversation = await request(baseUrl, "/api/conversations", {
      method: "POST",
      cookie: bobCookie,
      body: {
        conversationId: "bob-chat",
        messages: [{ role: "user", content: "Bob's private chat" }],
      },
    });
    assert.equal(saveBobConversation.status, 200);

    const bobRetrievesAliceConversation = await request(
      baseUrl,
      "/api/conversations/alice-chat",
      { cookie: bobCookie },
    );
    assert.equal(bobRetrievesAliceConversation.status, 404);

    const bobDeletesAliceConversation = await request(
      baseUrl,
      "/api/conversations/alice-chat",
      { method: "DELETE", cookie: bobCookie },
    );
    assert.equal(bobDeletesAliceConversation.status, 404);

    const aliceRetrievesOwnConversation = await request(
      baseUrl,
      "/api/conversations/alice-chat",
      { cookie: loginCookie },
    );
    assert.equal(aliceRetrievesOwnConversation.status, 200);

    const aliceHistoryAfterBobSaves = await request(baseUrl, "/api/conversations", {
      cookie: loginCookie,
    });
    const aliceConversations = (await aliceHistoryAfterBobSaves.json()).conversations;
    assert.deepEqual(aliceConversations.map(({ conversationId }) => conversationId), ["alice-chat"]);

    const aliceDeletesOwnConversation = await request(
      baseUrl,
      "/api/conversations/alice-chat",
      { method: "DELETE", cookie: loginCookie },
    );
    assert.equal(aliceDeletesOwnConversation.status, 200);
    assert.deepEqual(await aliceDeletesOwnConversation.json(), { message: "Conversation deleted." });
    const aliceHistoryAfterDelete = await request(baseUrl, "/api/conversations", {
      cookie: loginCookie,
    });
    assert.deepEqual((await aliceHistoryAfterDelete.json()).conversations, []);

    const bobHistoryAfterDeleteAttempt = await request(baseUrl, "/api/conversations", {
      cookie: bobCookie,
    });
    assert.deepEqual(
      (await bobHistoryAfterDeleteAttempt.json()).conversations.map(({ conversationId }) => conversationId),
      ["bob-chat"],
    );

    const unauthenticatedDelete = await request(baseUrl, "/api/conversations/alice-chat", {
      method: "DELETE",
    });
    assert.equal(unauthenticatedDelete.status, 401);

    const logout = await request(baseUrl, "/api/auth/logout", {
      method: "POST",
      cookie: loginCookie,
    });
    assert.equal(logout.status, 200);
    assert.match(logout.headers.get("set-cookie"), /expires=thu, 01 jan 1970/i);

    const afterLogout = await request(baseUrl, "/api/conversations");
    assert.equal(afterLogout.status, 401);

  } finally {
    server.close();
    await once(server, "close");
  }
});
