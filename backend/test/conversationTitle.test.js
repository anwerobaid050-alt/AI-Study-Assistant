const assert = require("node:assert/strict");
const test = require("node:test");
const { createConversationTitle } = require("../services/conversationTitle");

test("creates concise titles for common study requests", () => {
  assert.equal(
    createConversationTitle("Generate 5 MCQs about photosynthesis"),
    "Photosynthesis MCQs",
  );
  assert.equal(
    createConversationTitle("Explain neural networks in simple words"),
    "Understanding neural networks",
  );
  assert.equal(createConversationTitle(""), "New Conversation");
  assert.ok(createConversationTitle(`Explain ${"unusuallylongtopic ".repeat(20)}`).length <= 80);
});

test("extracts a natural topic instead of title-casing the whole prompt", () => {
  assert.equal(
    createConversationTitle("Could you please explain how photosynthesis works in simple words?"),
    "How photosynthesis works",
  );
  assert.equal(
    createConversationTitle("Can you compare mitosis and meiosis in simple terms?"),
    "Mitosis vs. meiosis",
  );
  assert.equal(
    createConversationTitle(
      "I am confused about how the Krebs cycle produces ATP during cellular respiration. Please help me understand it.",
    ),
    "The Krebs cycle produces ATP during cellular respiration",
  );
});
