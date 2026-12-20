const { isIP } = require("node:net");

const MAX_MESSAGE_CHARS = 4000;
const MAX_CONTEXT_MESSAGES = 20;
const MAX_PROMPT_CHARS = 24000;
const MAX_RESPONSE_CHARS = 512000;
const MAX_TOOL_CALLS = 2;
const MAX_TOOL_ARGUMENTS_CHARS = 24000;
const MAX_STUDY_NOTES_CHARS = 12000;
const MAX_TOPIC_CHARS = 300;
const DEFAULT_TIMEOUT_MS = 30000;
const MAX_TIMEOUT_MS = 120000;
const EXPLICIT_MCQ_REQUEST = /\b(?:generate|create|make|write|prepare)\b[\s\S]{0,80}\b(?:mcqs?|multiple[\s-]?choice questions?)\b/i;

const studyTools = [
  {
    type: "function",
    function: {
      name: "generate_mcqs",
      description: "Generate multiple-choice questions grounded only in supplied study notes.",
      parameters: {
        type: "object",
        properties: {
          notes: { type: "string", description: "The study notes to use." },
          numberOfQuestions: {
            type: "integer",
            description: "Number of questions to generate (defaults to 3).",
            minimum: 1,
            maximum: 5,
          },
        },
        required: ["notes"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "summarize_notes",
      description: "Summarize supplied study notes into their main ideas.",
      parameters: {
        type: "object",
        properties: {
          notes: { type: "string", description: "The study notes to summarize." },
        },
        required: ["notes"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "explain_topic",
      description: "Explain a study topic clearly, with a simple example where useful.",
      parameters: {
        type: "object",
        properties: {
          topic: { type: "string", description: "The topic to explain." },
        },
        required: ["topic"],
        additionalProperties: false,
      },
    },
  },
];

class AIServiceError extends Error {
  constructor(message, statusCode, code) {
    super(message);
    this.name = "AIServiceError";
    this.statusCode = statusCode;
    this.code = code;
  }
}

function logToolDiagnostic(event, toolName) {
  if (process.env.NODE_ENV !== "development") return;
  const toolLabel = toolName ? ` tool=${toolName}` : "";
  console.info(`[ai-tool-debug] ${event}${toolLabel}`);
}

function isRemoteHttpsProviderUrl(url) {
  const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  return url.protocol === "https:"
    && !url.username
    && !url.password
    && !url.search
    && !url.hash
    && isIP(hostname) === 0
    && hostname !== "localhost"
    && !hostname.endsWith(".localhost")
    && !hostname.endsWith(".local");
}

function getProviderConfig() {
  const baseUrl = process.env.AI_BASE_URL?.trim();
  const model = process.env.AI_MODEL?.trim();
  if (!baseUrl || !model) {
    throw new AIServiceError(
      "AI provider is not configured. Set AI_BASE_URL and AI_MODEL in backend/.env.",
      503,
      "provider_not_configured"
    );
  }

  let url;
  try {
    url = new URL(baseUrl);
  } catch {
    throw new AIServiceError("AI_BASE_URL must be a valid HTTPS URL.", 503, "invalid_configuration");
  }

  if (!isRemoteHttpsProviderUrl(url)) {
    throw new AIServiceError(
      "AI_BASE_URL must point to a remote HTTPS provider, not a local service.",
      503,
      "invalid_configuration"
    );
  }

  const timeoutMs = process.env.AI_TIMEOUT_MS === undefined
    ? DEFAULT_TIMEOUT_MS
    : Number(process.env.AI_TIMEOUT_MS);
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > MAX_TIMEOUT_MS) {
    throw new AIServiceError(
      `AI_TIMEOUT_MS must be an integer from 1 to ${MAX_TIMEOUT_MS}.`,
      503,
      "invalid_configuration"
    );
  }

  return {
    endpoint: `${baseUrl.replace(/\/+$/, "")}/chat/completions`,
    model,
    apiKey: process.env.AI_API_KEY?.trim(),
    timeoutMs,
  };
}

async function requestChatCompletion(
  messages,
  { temperature = 0.7, maxTokens = 800, tools, toolChoice } = {}
) {
  const config = getProviderConfig();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), config.timeoutMs);
  const headers = { "Content-Type": "application/json" };
  const requestBody = {
    model: config.model,
    messages,
    temperature,
    max_tokens: maxTokens,
  };

  if (tools) {
    requestBody.tools = tools;
    requestBody.tool_choice = toolChoice || "auto";
  }

  if (config.apiKey) {
    headers.Authorization = `Bearer ${config.apiKey}`;
  }

  try {
    const response = await fetch(config.endpoint, {
      method: "POST",
      headers,
      signal: controller.signal,
      body: JSON.stringify(requestBody),
    });

    if (!response.ok) {
      throw new AIServiceError(
        `AI provider returned HTTP ${response.status}.`,
        502,
        "provider_error"
      );
    }

    const responseText = await response.text();
    if (responseText.length > MAX_RESPONSE_CHARS) {
      throw new AIServiceError("AI provider response exceeded the allowed size.", 502, "invalid_response");
    }

    let data;
    try {
      data = JSON.parse(responseText);
    } catch {
      throw new AIServiceError("AI provider returned an invalid response.", 502, "invalid_response");
    }

    const assistantMessage = data?.choices?.[0]?.message;
    if (!assistantMessage || typeof assistantMessage !== "object" || Array.isArray(assistantMessage)) {
      throw new AIServiceError("AI provider returned an empty or unsupported response.", 502, "invalid_response");
    }

    return assistantMessage;
  } catch (error) {
    if (error instanceof AIServiceError) throw error;
    if (error.name === "AbortError") {
      throw new AIServiceError("AI provider request timed out.", 504, "provider_timeout");
    }
    throw new AIServiceError(
      "Unable to reach the AI provider. Check AI_BASE_URL and network access.",
      502,
      "provider_unavailable"
    );
  } finally {
    clearTimeout(timeout);
  }
}

async function createChatCompletion(messages, options) {
  const assistantMessage = await requestChatCompletion(messages, options);
  if (typeof assistantMessage.content !== "string" || assistantMessage.content.trim() === "") {
    throw new AIServiceError("AI provider returned an empty or unsupported response.", 502, "invalid_response");
  }
  return assistantMessage.content.trim();
}

function parseToolArguments(rawArguments) {
  if (typeof rawArguments === "string") {
    if (rawArguments.length > MAX_TOOL_ARGUMENTS_CHARS) {
      throw new AIServiceError("AI provider returned oversized tool arguments.", 502, "invalid_tool_call");
    }

    try {
      return JSON.parse(rawArguments);
    } catch {
      throw new AIServiceError("AI provider returned invalid tool arguments.", 502, "invalid_tool_call");
    }
  }

  if (!rawArguments || typeof rawArguments !== "object" || Array.isArray(rawArguments)) {
    throw new AIServiceError("AI provider returned invalid tool arguments.", 502, "invalid_tool_call");
  }

  if (JSON.stringify(rawArguments).length > MAX_TOOL_ARGUMENTS_CHARS) {
    throw new AIServiceError("AI provider returned oversized tool arguments.", 502, "invalid_tool_call");
  }

  return rawArguments;
}

function validateToolArguments(name, args) {
  if (!args || typeof args !== "object" || Array.isArray(args)) {
    throw new AIServiceError("AI provider returned invalid tool arguments.", 502, "invalid_tool_call");
  }

  let allowedFields = ["notes"];
  if (name === "explain_topic") {
    allowedFields = ["topic"];
  } else if (name === "generate_mcqs") {
    allowedFields = ["notes", "numberOfQuestions"];
  }
  if (Object.keys(args).some((key) => !allowedFields.includes(key))) {
    throw new AIServiceError("AI provider returned unsupported tool arguments.", 502, "invalid_tool_call");
  }

  if (name === "explain_topic") {
    if (
      typeof args.topic !== "string"
      || args.topic.trim() === ""
      || args.topic.length > MAX_TOPIC_CHARS
    ) {
      throw new AIServiceError("AI provider returned an invalid topic for its study tool.", 502, "invalid_tool_call");
    }
    return { topic: args.topic.trim() };
  }

  if (
    typeof args.notes !== "string"
    || args.notes.trim() === ""
    || args.notes.length > MAX_STUDY_NOTES_CHARS
  ) {
    throw new AIServiceError("AI provider returned invalid or oversized study notes.", 502, "invalid_tool_call");
  }

  if (name === "generate_mcqs") {
    const numberOfQuestions = args.numberOfQuestions === undefined ? 3 : args.numberOfQuestions;
    if (!Number.isInteger(numberOfQuestions) || numberOfQuestions < 1 || numberOfQuestions > 5) {
      throw new AIServiceError("AI provider returned an invalid question count.", 502, "invalid_tool_call");
    }
    return { notes: args.notes.trim(), numberOfQuestions };
  }

  return { notes: args.notes.trim() };
}

function getToolChoice(message) {
  if (EXPLICIT_MCQ_REQUEST.test(message)) {
    return { type: "function", function: { name: "generate_mcqs" } };
  }
  return "auto";
}

function getToolCalls(assistantMessage) {
  if (assistantMessage.tool_calls === undefined) return [];
  if (!Array.isArray(assistantMessage.tool_calls) || assistantMessage.tool_calls.length === 0) {
    throw new AIServiceError("AI provider returned invalid tool calls.", 502, "invalid_tool_call");
  }
  if (assistantMessage.tool_calls.length > MAX_TOOL_CALLS) {
    throw new AIServiceError("AI provider requested too many tools for one message.", 502, "tool_limit_exceeded");
  }

  const callIds = new Set();
  const toolCalls = [];
  for (const call of assistantMessage.tool_calls) {
    const name = call?.function?.name;
    const id = call?.id;
    if (
      call?.type !== "function"
      || typeof id !== "string"
      || id.trim() === ""
      || id.length > 128
      || callIds.has(id)
      || !["generate_mcqs", "summarize_notes", "explain_topic"].includes(name)
    ) {
      throw new AIServiceError("AI provider returned an unsupported tool call.", 502, "invalid_tool_call");
    }

    callIds.add(id);
    toolCalls.push({
      id,
      name,
      arguments: validateToolArguments(name, parseToolArguments(call.function.arguments)),
    });
  }
  return toolCalls;
}

async function executeStudyTool(name, args) {
  if (name === "generate_mcqs") {
    const { generateMcqs } = require("./mcqService");
    const result = await generateMcqs(args.notes, args.numberOfQuestions);
    if (result.mode !== "ai") {
      throw new AIServiceError(
        "AI question generation is unavailable. Please try again later.",
        502,
        "tool_execution_failed"
      );
    }
    return { questions: result.questions };
  }

  if (name === "summarize_notes") {
    const summary = await createChatCompletion([
      {
        role: "system",
        content: "Summarize the supplied study notes accurately and concisely. Use only information in the notes.",
      },
      { role: "user", content: args.notes },
    ], { temperature: 0.3, maxTokens: 700 });
    return { summary };
  }

  const explanation = await createChatCompletion([
    {
      role: "system",
      content: "Explain the requested study topic clearly and accurately at an accessible level. Include a brief example when useful.",
    },
    { role: "user", content: args.topic },
  ], { temperature: 0.5, maxTokens: 700 });
  return { explanation };
}

async function generateReply(message, messages, studyNotes = "") {
  if (typeof message !== "string" || message.trim() === "" || message.length > MAX_MESSAGE_CHARS) {
    throw new AIServiceError(
      `Message must contain 1 to ${MAX_MESSAGE_CHARS} characters.`,
      400,
      "invalid_input"
    );
  }
  if (!Array.isArray(messages)) {
    throw new AIServiceError("Messages must be an array.", 400, "invalid_input");
  }
  if (
    typeof studyNotes !== "string"
    || studyNotes.length > MAX_STUDY_NOTES_CHARS
  ) {
    throw new AIServiceError(
      `Study notes must be no longer than ${MAX_STUDY_NOTES_CHARS} characters.`,
      400,
      "invalid_input"
    );
  }

  const recentMessages = messages.slice(-MAX_CONTEXT_MESSAGES);
  const trimmedNotes = studyNotes.trim();
  let promptChars = message.trim().length + trimmedNotes.length;
  const context = [];
  for (const entry of recentMessages) {
    if (
      !entry
      || !["user", "assistant"].includes(entry.role)
      || typeof entry.content !== "string"
      || entry.content.trim() === ""
      || entry.content.length > MAX_MESSAGE_CHARS
    ) {
      throw new AIServiceError("Conversation history contains an invalid message.", 400, "invalid_input");
    }
    promptChars += entry.content.length;
    context.push({ role: entry.role, content: entry.content.trim() });
  }

  if (promptChars > MAX_PROMPT_CHARS) {
    throw new AIServiceError(
      `The current prompt exceeds the ${MAX_PROMPT_CHARS}-character limit.`,
      400,
      "input_too_large"
    );
  }

  const completionMessages = [
    {
      role: "system",
      content: "You are a helpful AI study assistant. Explain concepts clearly and support learning. Use the available study tools when they are useful for the user's request. Base note summaries and questions only on supplied notes, and explain tool results accurately.",
    },
    ...context,
    {
      role: "user",
      content: trimmedNotes
        ? `${message.trim()}\n\nStudy notes for reference:\n${trimmedNotes}`
        : message.trim(),
    },
  ];
  const toolChoice = getToolChoice(message);
  const assistantMessage = await requestChatCompletion(completionMessages, {
    tools: studyTools,
    toolChoice,
  });

  if (
    assistantMessage.content !== undefined
    && assistantMessage.content !== null
    && typeof assistantMessage.content !== "string"
  ) {
    throw new AIServiceError("AI provider returned an unsupported message content type.", 502, "invalid_response");
  }

  const toolCalls = getToolCalls(assistantMessage);

  if (toolCalls.length === 0) {
    if (toolChoice !== "auto") {
      throw new AIServiceError(
        "AI provider did not return the required MCQ tool call.",
        502,
        "required_tool_not_called"
      );
    }
    if (typeof assistantMessage.content !== "string" || assistantMessage.content.trim() === "") {
      throw new AIServiceError("AI provider returned an empty or unsupported response.", 502, "invalid_response");
    }
    return assistantMessage.content.trim();
  }

  if (toolChoice !== "auto" && !toolCalls.some(({ name }) => name === "generate_mcqs")) {
    throw new AIServiceError(
      "AI provider did not return the required MCQ tool call.",
      502,
      "required_tool_not_called"
    );
  }

  completionMessages.push({
    role: "assistant",
    content: typeof assistantMessage.content === "string" ? assistantMessage.content : "",
    tool_calls: toolCalls.map(({ id, name, arguments: args }) => ({
      id,
      type: "function",
      function: { name, arguments: JSON.stringify(args) },
    })),
  });

  for (const toolCall of toolCalls) {
    logToolDiagnostic("tool selected", toolCall.name);
    logToolDiagnostic("tool execution started", toolCall.name);
    let result;
    try {
      result = await executeStudyTool(toolCall.name, toolCall.arguments);
    } catch (error) {
      logToolDiagnostic("tool execution failed", toolCall.name);
      throw error;
    }
    logToolDiagnostic("tool execution completed", toolCall.name);
    completionMessages.push({
      role: "tool",
      tool_call_id: toolCall.id,
      content: JSON.stringify(result),
    });
  }

  const finalResponse = await createChatCompletion(completionMessages, { maxTokens: 1000 });
  logToolDiagnostic("final AI response received");
  return finalResponse;
}

module.exports = {
  AIServiceError,
  MAX_CONTEXT_MESSAGES,
  createChatCompletion,
  requestChatCompletion,
  generateReply,
};
