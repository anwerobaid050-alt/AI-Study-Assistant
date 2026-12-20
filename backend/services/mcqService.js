const { AIServiceError, createChatCompletion } = require("./aiService");

const demoQuestions = [
  {
    question: "Demo question: Which cell structure carries out photosynthesis in plants?",
    options: ["Mitochondrion", "Chloroplast", "Nucleus", "Ribosome"],
    correctAnswer: "Chloroplast",
    explanation: "Chloroplasts contain chlorophyll and are where photosynthesis takes place.",
  },
  {
    question: "Demo question: What is the chemical formula for water?",
    options: ["CO2", "O2", "H2O", "NaCl"],
    correctAnswer: "H2O",
    explanation: "A water molecule has two hydrogen atoms and one oxygen atom.",
  },
  {
    question: "Demo question: Which star is closest to Earth?",
    options: ["Sirius", "The Sun", "Polaris", "Proxima Centauri"],
    correctAnswer: "The Sun",
    explanation: "The Sun is the star at the center of our solar system and the closest star to Earth.",
  },
  {
    question: "Demo question: What force attracts objects with mass toward one another?",
    options: ["Friction", "Magnetism", "Gravity", "Buoyancy"],
    correctAnswer: "Gravity",
    explanation: "Gravity is the attractive force between objects that have mass.",
  },
  {
    question: "Demo question: What molecule carries genetic instructions in most living things?",
    options: ["DNA", "Glucose", "Water", "Oxygen"],
    correctAnswer: "DNA",
    explanation: "DNA stores the genetic instructions used for growth, development, and reproduction.",
  },
];

const MAX_STUDY_TEXT_CHARS = 12000;

function demoResult(numberOfQuestions, notice) {
  return {
    mode: "demo",
    questions: demoQuestions.slice(0, numberOfQuestions),
    notice,
  };
}

function isValidGeneratedQuestion(question) {
  return question
    && typeof question.question === "string"
    && question.question.trim() !== ""
    && question.question.length <= 500
    && Array.isArray(question.options)
    && question.options.length === 4
    && question.options.every((option) => (
      typeof option === "string" && option.trim() !== "" && option.length <= 300
    ))
    && new Set(question.options.map((option) => option.trim().toLowerCase())).size === 4
    && typeof question.correctAnswer === "string"
    && question.options.some((option) => option.trim() === question.correctAnswer.trim())
    && typeof question.explanation === "string"
    && question.explanation.trim() !== ""
    && question.explanation.length <= 1500;
}

function parseGeneratedQuestions(content, numberOfQuestions) {
  const fencedContent = content.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  const jsonText = fencedContent ? fencedContent[1] : content;
  let parsed;

  try {
    parsed = JSON.parse(jsonText);
  } catch {
    throw new AIServiceError("AI provider returned invalid MCQ data.", 502, "invalid_mcq_response");
  }

  const questions = Array.isArray(parsed) ? parsed : parsed?.questions;
  if (!Array.isArray(questions) || questions.length !== numberOfQuestions) {
    throw new AIServiceError("AI provider returned an unexpected number of MCQs.", 502, "invalid_mcq_response");
  }

  return questions.map((item) => {
    if (!isValidGeneratedQuestion(item)) {
      throw new AIServiceError("AI provider returned an invalid MCQ.", 502, "invalid_mcq_response");
    }

    return {
      question: item.question.trim(),
      options: item.options.map((option) => option.trim()),
      correctAnswer: item.correctAnswer.trim(),
      explanation: item.explanation.trim(),
    };
  });
}

async function generateMcqs(studyText, numberOfQuestions) {
  if (
    typeof studyText !== "string"
    || studyText.trim() === ""
    || studyText.length > MAX_STUDY_TEXT_CHARS
  ) {
    throw new AIServiceError(
      `Study notes must contain 1 to ${MAX_STUDY_TEXT_CHARS} characters.`,
      400,
      "invalid_input"
    );
  }
  if (!Number.isInteger(numberOfQuestions) || numberOfQuestions < 1 || numberOfQuestions > 5) {
    throw new AIServiceError("The number of questions must be an integer from 1 to 5.", 400, "invalid_input");
  }

  try {
    const response = await createChatCompletion([
      {
        role: "system",
        content: "Create multiple-choice questions using only the supplied study notes. Return valid JSON with a questions array. Each item must have question, options (exactly four distinct strings), correctAnswer (exactly one option), and explanation. Do not include markdown.",
      },
      {
        role: "user",
        content: `Create exactly ${numberOfQuestions} questions from these notes:\n\n${studyText.trim()}`,
      },
    ], { temperature: 0.2, maxTokens: 1600 });

    return {
      mode: "ai",
      questions: parseGeneratedQuestions(response, numberOfQuestions),
    };
  } catch (error) {
    console.warn("AI MCQ generation unavailable; using demo questions:", error.code || error.name);
    const notice = error.code === "provider_not_configured"
      ? "AI provider is not configured. These demo questions are not based on your notes."
      : "AI generation is unavailable. These demo questions are not based on your notes.";
    return demoResult(numberOfQuestions, notice);
  }
}

module.exports = { generateMcqs, parseGeneratedQuestions };
