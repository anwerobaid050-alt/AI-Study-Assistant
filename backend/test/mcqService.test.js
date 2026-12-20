const assert = require("node:assert/strict");
const test = require("node:test");
const { generateMcqs } = require("../services/mcqService");

test("generates validated note-based MCQs or returns clearly identified demo fallback", async () => {
  const originalFetch = global.fetch;
  const envKeys = ["AI_BASE_URL", "AI_MODEL", "AI_API_KEY", "AI_TIMEOUT_MS"];
  const previousEnv = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));

  try {
    for (const key of envKeys) delete process.env[key];
    const fallback = await generateMcqs("Notes about plant cells.", 2);
    assert.equal(fallback.mode, "demo");
    assert.equal(fallback.questions.length, 2);
    assert.match(fallback.notice, /not based on your notes/i);

    process.env.AI_BASE_URL = "https://provider.example/v1";
    process.env.AI_MODEL = "free-model";
    global.fetch = async () => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        choices: [{
          message: {
            content: JSON.stringify({
              questions: [{
                question: "Which organelle performs photosynthesis?",
                options: ["Nucleus", "Chloroplast", "Ribosome", "Mitochondrion"],
                correctAnswer: "Chloroplast",
                explanation: "Chloroplasts capture light energy for photosynthesis.",
              }],
            }),
          },
        }],
      }),
    });

    const generated = await generateMcqs("Chloroplasts perform photosynthesis.", 1);
    assert.equal(generated.mode, "ai");
    assert.equal(generated.questions.length, 1);
    assert.equal(generated.questions[0].correctAnswer, "Chloroplast");

    global.fetch = async () => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        choices: [{ message: { content: '{"questions":[{"question":"Broken"}]}' } }],
      }),
    });
    const invalidResponseFallback = await generateMcqs("Notes about cells.", 1);
    assert.equal(invalidResponseFallback.mode, "demo");
    assert.match(invalidResponseFallback.notice, /not based on your notes/i);

    await assert.rejects(
      generateMcqs("x".repeat(12001), 1),
      (error) => error.statusCode === 400,
    );
  } finally {
    global.fetch = originalFetch;
    for (const key of envKeys) {
      if (previousEnv[key] === undefined) delete process.env[key];
      else process.env[key] = previousEnv[key];
    }
  }
});
