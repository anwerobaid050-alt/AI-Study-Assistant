const assert = require("node:assert/strict");
const test = require("node:test");
const { AIServiceError, generateReply } = require("../services/aiService");

test("uses a remote OpenAI-compatible provider and reports missing, timeout, and invalid input", async () => {
  const originalFetch = global.fetch;
  const envKeys = ["AI_BASE_URL", "AI_MODEL", "AI_API_KEY", "AI_TIMEOUT_MS"];
  const previousEnv = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));

  try {
    for (const key of envKeys) delete process.env[key];
    await assert.rejects(
      generateReply("Explain photosynthesis.", []),
      (error) => error instanceof AIServiceError
        && error.statusCode === 503
        && error.code === "provider_not_configured",
    );
    await assert.rejects(
      generateReply("x".repeat(4001), []),
      (error) => error instanceof AIServiceError && error.statusCode === 400,
    );

    process.env.AI_BASE_URL = "https://provider.example/v1";
    process.env.AI_MODEL = "free-model";
    process.env.AI_API_KEY = "test-only-key";
    process.env.AI_TIMEOUT_MS = "1000";
    let request;
    global.fetch = async (url, options) => {
      request = { url, options };
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          choices: [{ message: { content: "  Study this concept carefully.  " } }],
        }),
      };
    };

    const reply = await generateReply("Explain photosynthesis.", [
      { role: "user", content: "What is a plant cell?" },
    ]);
    assert.equal(reply, "Study this concept carefully.");
    assert.equal(request.url, "https://provider.example/v1/chat/completions");
    assert.equal(request.options.headers.Authorization, "Bearer test-only-key");
    assert.equal(JSON.parse(request.options.body).model, "free-model");
    assert.equal(JSON.parse(request.options.body).tool_choice, "auto");

    process.env.AI_TIMEOUT_MS = "10";
    global.fetch = async (_url, { signal }) => new Promise((_resolve, reject) => {
      signal.addEventListener("abort", () => {
        const error = new Error("aborted");
        error.name = "AbortError";
        reject(error);
      }, { once: true });
    });
    await assert.rejects(
      generateReply("Explain photosynthesis.", []),
      (error) => error instanceof AIServiceError
        && error.statusCode === 504
        && error.code === "provider_timeout",
    );

    process.env.AI_BASE_URL = "http://localhost:11434/v1";
    await assert.rejects(
      generateReply("Explain photosynthesis.", []),
      (error) => error instanceof AIServiceError
        && error.statusCode === 503
        && error.code === "invalid_configuration",
    );
  } finally {
    global.fetch = originalFetch;
    for (const key of envKeys) {
      if (previousEnv[key] === undefined) delete process.env[key];
      else process.env[key] = previousEnv[key];
    }
  }
});

test("adds supplied study notes to the chat request and validates their size", async () => {
  const originalFetch = global.fetch;
  const envKeys = ["AI_BASE_URL", "AI_MODEL"];
  const previousEnv = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
  let request;

  try {
    process.env.AI_BASE_URL = "https://provider.example/v1";
    process.env.AI_MODEL = "free-model";
    global.fetch = async (_url, options) => {
      request = JSON.parse(options.body);
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          choices: [{ message: { content: "Here is an explanation." } }],
        }),
      };
    };

    await generateReply("Explain this.", [], "Plants use light for photosynthesis.");
    assert.match(request.messages.at(-1).content, /Study notes for reference:/);
    assert.match(request.messages.at(-1).content, /Plants use light for photosynthesis\./);

    await assert.rejects(
      generateReply("Explain this.", [], "x".repeat(12001)),
      (error) => error instanceof AIServiceError && error.statusCode === 400,
    );
  } finally {
    global.fetch = originalFetch;
    for (const key of envKeys) {
      if (previousEnv[key] === undefined) delete process.env[key];
      else process.env[key] = previousEnv[key];
    }
  }
});

test("executes a model-selected study tool and returns its result for a final response", async () => {
  const originalFetch = global.fetch;
  const originalInfo = console.info;
  const envKeys = ["AI_BASE_URL", "AI_MODEL", "AI_API_KEY", "AI_TIMEOUT_MS", "NODE_ENV"];
  const previousEnv = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
  const requests = [];
  const diagnosticLogs = [];

  try {
    process.env.AI_BASE_URL = "https://provider.example/v1";
    process.env.AI_MODEL = "free-model";
    process.env.NODE_ENV = "development";
    delete process.env.AI_API_KEY;
    delete process.env.AI_TIMEOUT_MS;
    console.info = (...values) => diagnosticLogs.push(values.join(" "));
    global.fetch = async (_url, options) => {
      const request = JSON.parse(options.body);
      requests.push(request);
      const responses = [
        {
          choices: [{
            message: {
              role: "assistant",
              content: null,
              tool_calls: [{
                id: "call_1",
                type: "function",
                function: {
                  name: "summarize_notes",
                  arguments: JSON.stringify({ notes: "Mitosis creates two genetically identical daughter cells." }),
                },
              }],
            },
          }],
        },
        { choices: [{ message: { content: "Mitosis produces two identical cells." } }] },
        { choices: [{ message: { content: "Mitosis makes two genetically identical daughter cells." } }] },
      ];
      return { ok: true, status: 200, text: async () => JSON.stringify(responses[requests.length - 1]) };
    };

    const reply = await generateReply(
      "Summarize the notes above.",
      [{ role: "user", content: "Mitosis creates two genetically identical daughter cells." }],
    );

    assert.equal(reply, "Mitosis makes two genetically identical daughter cells.");
    assert.equal(requests.length, 3);
    assert.equal(requests[0].tool_choice, "auto");
    assert.equal(requests[0].tools.length, 3);
    assert.equal(requests[1].messages[0].content.includes("Summarize the supplied study notes"), true);
    assert.equal(requests[2].tools, undefined);
    assert.equal(requests[2].messages[0].role, "system");
    assert.match(requests[2].messages[0].content, /helpful AI study assistant/);
    assert.deepEqual(requests[2].messages.slice(1, 3), [
      { role: "user", content: "Mitosis creates two genetically identical daughter cells." },
      { role: "user", content: "Summarize the notes above." },
    ]);
    assert.deepEqual(requests[2].messages.at(-2), {
      role: "assistant",
      content: "",
      tool_calls: [{
        id: "call_1",
        type: "function",
        function: {
          name: "summarize_notes",
          arguments: JSON.stringify({ notes: "Mitosis creates two genetically identical daughter cells." }),
        },
      }],
    });
    assert.deepEqual(requests[2].messages.at(-1), {
      role: "tool",
      tool_call_id: "call_1",
      content: JSON.stringify({ summary: "Mitosis produces two identical cells." }),
    });
    assert.equal(typeof requests[2].messages[0].content, "string");
    assert.equal(
      JSON.parse(requests[2].messages.at(-1).content).summary,
      "Mitosis produces two identical cells.",
    );
    assert.deepEqual(diagnosticLogs, [
      "[ai-tool-debug] tool selected tool=summarize_notes",
      "[ai-tool-debug] tool execution started tool=summarize_notes",
      "[ai-tool-debug] tool execution completed tool=summarize_notes",
      "[ai-tool-debug] final AI response received",
    ]);
    assert.equal(diagnosticLogs.join(" ").includes("Mitosis"), false);
  } finally {
    global.fetch = originalFetch;
    console.info = originalInfo;
    for (const key of envKeys) {
      if (previousEnv[key] === undefined) delete process.env[key];
      else process.env[key] = previousEnv[key];
    }
  }
});

test("rejects unsupported model tool calls without executing them", async () => {
  const originalFetch = global.fetch;
  const envKeys = ["AI_BASE_URL", "AI_MODEL", "AI_API_KEY", "AI_TIMEOUT_MS"];
  const previousEnv = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
  let requestCount = 0;

  try {
    process.env.AI_BASE_URL = "https://provider.example/v1";
    process.env.AI_MODEL = "free-model";
    global.fetch = async () => {
      requestCount += 1;
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          choices: [{
            message: {
              content: null,
              tool_calls: [{
                id: "call_1",
                type: "function",
                function: { name: "read_private_data", arguments: "{}" },
              }],
            },
          }],
        }),
      };
    };

    await assert.rejects(
      generateReply("Do something.", []),
      (error) => error instanceof AIServiceError
        && error.statusCode === 502
        && error.code === "invalid_tool_call",
    );
    assert.equal(requestCount, 1);
  } finally {
    global.fetch = originalFetch;
    for (const key of envKeys) {
      if (previousEnv[key] === undefined) delete process.env[key];
      else process.env[key] = previousEnv[key];
    }
  }
});

test("enforces the per-turn tool-call limit", async () => {
  const originalFetch = global.fetch;
  const envKeys = ["AI_BASE_URL", "AI_MODEL", "AI_API_KEY", "AI_TIMEOUT_MS"];
  const previousEnv = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
  let requestCount = 0;

  try {
    process.env.AI_BASE_URL = "https://provider.example/v1";
    process.env.AI_MODEL = "free-model";
    global.fetch = async () => {
      requestCount += 1;
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          choices: [{
            message: {
              content: null,
              tool_calls: [1, 2, 3].map((number) => ({
                id: `call_${number}`,
                type: "function",
                function: {
                  name: "explain_topic",
                  arguments: JSON.stringify({ topic: "mitosis" }),
                },
              })),
            },
          }],
        }),
      };
    };

    await assert.rejects(
      generateReply("Explain mitosis.", []),
      (error) => error instanceof AIServiceError
        && error.statusCode === 502
        && error.code === "tool_limit_exceeded",
    );
    assert.equal(requestCount, 1);
  } finally {
    global.fetch = originalFetch;
    for (const key of envKeys) {
      if (previousEnv[key] === undefined) delete process.env[key];
      else process.env[key] = previousEnv[key];
    }
  }
});

test("routes MCQ and topic requests to their matching study tools", async () => {
  const originalFetch = global.fetch;
  const envKeys = ["AI_BASE_URL", "AI_MODEL", "AI_API_KEY", "AI_TIMEOUT_MS"];
  const previousEnv = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
  const generatedQuestion = {
    question: "Which process produces two identical daughter cells?",
    options: ["Mitosis", "Meiosis", "Fertilization", "Mutation"],
    correctAnswer: "Mitosis",
    explanation: "Mitosis creates two genetically identical daughter cells.",
  };

  try {
    process.env.AI_BASE_URL = "https://provider.example/v1";
    process.env.AI_MODEL = "free-model";
    delete process.env.AI_API_KEY;
    delete process.env.AI_TIMEOUT_MS;

    for (const scenario of [
      {
        name: "generate_mcqs",
        message: "Generate 1 MCQ from these notes.",
        arguments: { notes: "Mitosis creates two genetically identical daughter cells.", numberOfQuestions: 1 },
        toolResult: (request) => JSON.parse(request.messages[request.messages.length - 1].content).questions,
      },
      {
        name: "explain_topic",
        message: "Explain mitosis.",
        arguments: { topic: "mitosis" },
        toolResult: (request) => JSON.parse(request.messages[request.messages.length - 1].content).explanation,
      },
    ]) {
      const requests = [];
      global.fetch = async (_url, options) => {
        requests.push(JSON.parse(options.body));
        if (requests.length === 1) {
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify({
              choices: [{
                message: {
                  content: null,
                  tool_calls: [{
                    id: "call_1",
                    type: "function",
                    function: { name: scenario.name, arguments: JSON.stringify(scenario.arguments) },
                  }],
                },
              }],
            }),
          };
        }

        const content = requests.length === 2
          ? scenario.name === "generate_mcqs"
            ? JSON.stringify({ questions: [generatedQuestion] })
            : "Mitosis is the process that creates two genetically identical daughter cells."
          : "Here is your study aid.";
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ choices: [{ message: { content } }] }),
        };
      };

      assert.equal(await generateReply(scenario.message, []), "Here is your study aid.");
      assert.equal(requests.length, 3);
      assert.deepEqual(
        requests[0].tool_choice,
        scenario.name === "generate_mcqs"
          ? { type: "function", function: { name: "generate_mcqs" } }
          : "auto",
      );
      assert.deepEqual(scenario.toolResult(requests[2]), scenario.name === "generate_mcqs"
        ? [generatedQuestion]
        : "Mitosis is the process that creates two genetically identical daughter cells.");
    }
  } finally {
    global.fetch = originalFetch;
    for (const key of envKeys) {
      if (previousEnv[key] === undefined) delete process.env[key];
      else process.env[key] = previousEnv[key];
    }
  }
});

test("requires a tool call for explicit MCQ requests without forcing normal chat", async () => {
  const originalFetch = global.fetch;
  const envKeys = ["AI_BASE_URL", "AI_MODEL", "AI_API_KEY", "AI_TIMEOUT_MS"];
  const previousEnv = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
  const choices = [];

  try {
    process.env.AI_BASE_URL = "https://provider.example/v1";
    process.env.AI_MODEL = "free-model";
    global.fetch = async (_url, options) => {
      choices.push(JSON.parse(options.body).tool_choice);
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          choices: [{ message: { content: "Here are five MCQs." } }],
        }),
      };
    };

    await assert.rejects(
      generateReply("Generate 5 MCQs from these notes.", []),
      (error) => error instanceof AIServiceError
        && error.code === "required_tool_not_called",
    );
    assert.deepEqual(choices[0], { type: "function", function: { name: "generate_mcqs" } });

    assert.equal(await generateReply("Explain photosynthesis.", []), "Here are five MCQs.");
    assert.equal(choices[1], "auto");
  } finally {
    global.fetch = originalFetch;
    for (const key of envKeys) {
      if (previousEnv[key] === undefined) delete process.env[key];
      else process.env[key] = previousEnv[key];
    }
  }
});
