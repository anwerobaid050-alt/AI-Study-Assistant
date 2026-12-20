const dotenv = require("dotenv");
dotenv.config({ path: require("node:path").resolve(__dirname, ".env") });

const bcrypt = require("bcryptjs");
const cors = require("cors");
const express = require("express");
const multer = require("multer");
const {
  AIServiceError,
  MAX_CONTEXT_MESSAGES,
  generateReply,
} = require("./services/aiService");
const { generateMcqs } = require("./services/mcqService");
const { createConversationTitle } = require("./services/conversationTitle");
const {
  MAX_UPLOAD_BYTES,
  StudyNotesError,
  extractStudyNotes,
} = require("./services/studyNotesService");
const { connectToDatabase } = require("./config/db");
const Conversation = require("./models/Conversation");
const User = require("./models/User");
const { createRateLimiter } = require("./middleware/rateLimit");
const {
  clearAuthCookie,
  getJwtSecret,
  issueAuthCookie,
  requireAuth,
} = require("./middleware/auth");

const app = express();
function resolveFrontendOrigin() {
  const configuredOrigin = process.env.FRONTEND_ORIGIN;
  if (!configuredOrigin) {
    if (process.env.NODE_ENV === "production") {
      throw new Error("Set FRONTEND_ORIGIN to the HTTPS origin of the deployed frontend.");
    }
    return "http://localhost:5173";
  }

  let parsedOrigin;
  try {
    parsedOrigin = new URL(configuredOrigin);
  } catch {
    throw new Error("FRONTEND_ORIGIN must be a valid origin without a path.");
  }

  if (
    !["http:", "https:"].includes(parsedOrigin.protocol)
    || parsedOrigin.origin !== configuredOrigin
  ) {
    throw new Error("FRONTEND_ORIGIN must be a valid origin without a path.");
  }
  if (process.env.NODE_ENV === "production" && parsedOrigin.protocol !== "https:") {
    throw new Error("FRONTEND_ORIGIN must use HTTPS in production.");
  }

  return configuredOrigin;
}

const frontendOrigin = resolveFrontendOrigin();
const MAX_CONVERSATION_MESSAGES = 100;
const MAX_CONVERSATION_MESSAGE_CHARS = 12000;
const MAX_CONVERSATION_CHARS = 80000;
const authRateLimit = createRateLimiter({ windowMs: 15 * 60 * 1000, maxRequests: 10 });
const registrationRateLimit = createRateLimiter({ windowMs: 60 * 60 * 1000, maxRequests: 5 });
const chatRateLimit = createRateLimiter({
  windowMs: 60 * 1000,
  maxRequests: 20,
  keyGenerator: (req) => `user:${req.auth.userId}`,
});
const mcqRateLimit = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  maxRequests: 10,
  keyGenerator: (req) => `user:${req.auth.userId}`,
});
const uploadRateLimit = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  maxRequests: 10,
  keyGenerator: (req) => `user:${req.auth.userId}`,
});
app.locals.User = User;
app.locals.Conversation = Conversation;
app.locals.connectToDatabase = connectToDatabase;

app.use(cors({
  origin: frontendOrigin,
  credentials: true,
}));

app.use(express.json({ limit: "512kb" }));

function requireTrustedOrigin(req, res, next) {
  const origin = req.get("origin");
  if (origin && origin !== frontendOrigin) {
    return res.status(403).json({ error: "Request origin is not allowed." });
  }
  return next();
}

async function ensureDatabaseAvailable(res, resource = "Conversation") {
  if (!process.env.MONGODB_URI) {
    res.status(503).json({ error: `${resource} storage is unavailable. Configure MongoDB and restart the backend.` });
    return false;
  }

  try {
    await app.locals.connectToDatabase();
    return true;
  } catch (error) {
    console.error(`MongoDB connection failed for a ${resource.toLowerCase()} request:`, error.name);
    res.status(503).json({ error: `${resource} storage is unavailable. Please try again later.` });
    return false;
  }
}

app.get("/", (req, res) => {
  res.send("AI Study Assistant Backend is running!");
});

app.get("/api/health", (req, res) => {
  res.json({
    status: "success",
    message: "Backend connected successfully!"
  });
});

app.post("/api/auth/register", requireTrustedOrigin, registrationRateLimit, async (req, res) => {
  const { email, password } = req.body ?? {};
  const normalizedEmail = typeof email === "string" ? email.trim().toLowerCase() : "";

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail) || normalizedEmail.length > 254) {
    return res.status(400).json({ error: "A valid email address is required." });
  }

  if (
    typeof password !== "string"
    || password.length < 8
    || Buffer.byteLength(password, "utf8") > 72
  ) {
    return res.status(400).json({ error: "Password must be at least 8 characters and no more than 72 bytes." });
  }

  if (!getJwtSecret()) {
    return res.status(503).json({ error: "Authentication is not configured on the server." });
  }
  if (!await ensureDatabaseAvailable(res, "User")) return;

  try {
    const passwordHash = await bcrypt.hash(password, 12);
    const user = new app.locals.User({ email: normalizedEmail, passwordHash });
    await user.save();
    issueAuthCookie(res, user._id.toString());

    return res.status(201).json({
      user: { id: user._id.toString(), email: user.email },
    });
  } catch (error) {
    if (error.code === 11000) {
      return res.status(409).json({ error: "An account with this email already exists." });
    }
    console.error("Failed to register user:", error.name);
    return res.status(500).json({ error: "Unable to register. Please try again." });
  }
});

app.post("/api/auth/login", requireTrustedOrigin, authRateLimit, async (req, res) => {
  const { email, password } = req.body ?? {};
  const normalizedEmail = typeof email === "string" ? email.trim().toLowerCase() : "";

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail) || normalizedEmail.length > 254) {
    return res.status(400).json({ error: "A valid email address is required." });
  }
  if (typeof password !== "string" || password.length === 0 || Buffer.byteLength(password, "utf8") > 72) {
    return res.status(400).json({ error: "A valid password is required." });
  }
  if (!getJwtSecret()) {
    return res.status(503).json({ error: "Authentication is not configured on the server." });
  }
  if (!await ensureDatabaseAvailable(res, "User")) return;

  try {
    const user = await app.locals.User.findOne({ email: normalizedEmail }).select("+passwordHash");
    if (!user || !await bcrypt.compare(password, user.passwordHash)) {
      return res.status(401).json({ error: "Invalid email or password." });
    }

    issueAuthCookie(res, user._id.toString());
    return res.json({ user: { id: user._id.toString(), email: user.email } });
  } catch (error) {
    console.error("Failed to log in user:", error.name);
    return res.status(500).json({ error: "Unable to log in. Please try again." });
  }
});

app.post("/api/auth/logout", requireTrustedOrigin, (req, res) => {
  clearAuthCookie(res);
  res.json({ message: "Logged out." });
});

app.get("/api/auth/me", requireAuth, async (req, res) => {
  if (!await ensureDatabaseAvailable(res, "User")) return;

  try {
    const user = await app.locals.User.findById(req.auth.userId).select("email");
    if (!user) {
      clearAuthCookie(res);
      return res.status(401).json({ error: "Authentication is required." });
    }
    return res.json({ user: { id: user._id.toString(), email: user.email } });
  } catch (error) {
    console.error("Failed to retrieve authenticated user:", error.name);
    return res.status(503).json({ error: "User storage is unavailable. Please try again later." });
  }
});

app.post("/api/chat", requireAuth, chatRateLimit, async (req, res) => {
  const { message, messages, studyNotes } = req.body ?? {};

  if (typeof message !== "string" || message.trim() === "") {
    return res.status(400).json({ error: "A non-empty message is required." });
  }

  if (!Array.isArray(messages)) {
    return res.status(400).json({ error: "Messages must be an array." });
  }
  if (messages.length > MAX_CONTEXT_MESSAGES) {
    return res.status(413).json({ error: `Use no more than ${MAX_CONTEXT_MESSAGES} previous messages.` });
  }

  try {
    const reply = await generateReply(message, messages, studyNotes);

    res.json({
      userMessage: message,
      previousMessageCount: messages.length,
      reply
    });
  } catch (error) {
    if (error instanceof AIServiceError) {
      return res.status(error.statusCode).json({ error: error.message });
    }

    console.error("Failed to generate chat reply:", error.name);
    res.status(500).json({ error: "Unable to generate a response. Please try again." });
  }
});

const uploadStudyFile = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_UPLOAD_BYTES, files: 1, fields: 0, parts: 1 },
}).single("file");

app.post("/api/study-notes/upload", requireAuth, requireTrustedOrigin, uploadRateLimit, (req, res) => {
  uploadStudyFile(req, res, async (uploadError) => {
    if (uploadError) {
      if (uploadError instanceof multer.MulterError && uploadError.code === "LIMIT_FILE_SIZE") {
        return res.status(413).json({ error: "Files must be no larger than 2 MB." });
      }
      if (uploadError instanceof multer.MulterError) {
        return res.status(400).json({ error: "Upload one supported notes file at a time." });
      }
      console.error("Could not receive study notes upload:", uploadError.name);
      return res.status(400).json({ error: "The uploaded file could not be read." });
    }

    try {
      const text = await extractStudyNotes(req.file);
      return res.json({ fileName: req.file.originalname, text });
    } catch (error) {
      if (error instanceof StudyNotesError) {
        return res.status(error.statusCode).json({ error: error.message });
      }
      console.error("Could not extract uploaded study notes:", error.name);
      return res.status(500).json({ error: "Unable to process this file. Please try another." });
    }
  });
});

app.post("/api/mcqs", requireAuth, mcqRateLimit, async (req, res) => {
  const { studyText, numberOfQuestions } = req.body ?? {};

  if (typeof studyText !== "string" || studyText.trim() === "") {
    return res.status(400).json({ error: "Non-empty study text is required." });
  }

  if (!Number.isInteger(numberOfQuestions) || numberOfQuestions < 1 || numberOfQuestions > 5) {
    return res.status(400).json({ error: "The number of questions must be an integer from 1 to 5." });
  }

  try {
    const result = await generateMcqs(studyText, numberOfQuestions);
    res.json(result);
  } catch (error) {
    if (error instanceof AIServiceError) {
      return res.status(error.statusCode).json({ error: error.message });
    }

    console.error("Failed to generate MCQs:", error.name);
    res.status(500).json({ error: "Unable to generate questions. Please try again." });
  }
});

app.get("/api/conversations", requireAuth, async (req, res) => {
  if (!await ensureDatabaseAvailable(res)) return;

  try {
    const savedConversations = await app.locals.Conversation.find({ owner: req.auth.userId })
      .sort({ updatedAt: -1 })
      .limit(50)
      .select("conversationId title messages updatedAt")
      .lean();

    res.json({
      conversations: savedConversations.map((conversation) => {
        const firstUserMessage = conversation.messages.find(({ role }) => role === "user");
        const preview = conversation.title
          || createConversationTitle(firstUserMessage?.content);

        return {
          conversationId: conversation.conversationId,
          preview: preview.slice(0, 80),
          updatedAt: conversation.updatedAt,
        };
      }),
    });
  } catch (error) {
    console.error("Failed to retrieve conversations:", error.name);
    res.status(503).json({ error: "Conversation storage is unavailable. Please try again later." });
  }
});

app.get("/api/conversations/:conversationId", requireAuth, async (req, res) => {
  const { conversationId } = req.params;

  if (!conversationId.trim() || conversationId.length > 100) {
    return res.status(400).json({ error: "A valid conversation ID is required." });
  }

  if (!await ensureDatabaseAvailable(res)) return;

  try {
    const conversation = await app.locals.Conversation.findOne({
      conversationId,
      owner: req.auth.userId,
    }).lean();

    if (!conversation) {
      return res.status(404).json({ error: "Conversation not found." });
    }

    res.json({
      conversation: {
        conversationId: conversation.conversationId,
        messages: conversation.messages,
        createdAt: conversation.createdAt,
        updatedAt: conversation.updatedAt,
      },
    });
  } catch (error) {
    console.error("Failed to retrieve conversation:", error.name);
    res.status(503).json({ error: "Conversation storage is unavailable. Please try again later." });
  }
});

app.delete("/api/conversations/:conversationId", requireAuth, requireTrustedOrigin, async (req, res) => {
  const { conversationId } = req.params;

  if (!conversationId.trim() || conversationId.length > 100) {
    return res.status(400).json({ error: "A valid conversation ID is required." });
  }
  if (!await ensureDatabaseAvailable(res)) return;

  try {
    const deletedConversation = await app.locals.Conversation.findOneAndDelete({
      conversationId,
      owner: req.auth.userId,
    });

    if (!deletedConversation) {
      return res.status(404).json({ error: "Conversation not found." });
    }

    return res.json({ message: "Conversation deleted." });
  } catch (error) {
    console.error("Failed to delete conversation:", error.name);
    return res.status(503).json({ error: "Conversation storage is unavailable. Please try again later." });
  }
});

app.post("/api/conversations", requireAuth, requireTrustedOrigin, async (req, res) => {
  const { conversationId, messages } = req.body ?? {};

  if (typeof conversationId !== "string" || !conversationId.trim() || conversationId.length > 100) {
    return res.status(400).json({ error: "A valid conversation ID is required." });
  }

  if (!Array.isArray(messages) || messages.length === 0) {
    return res.status(400).json({ error: "At least one conversation message is required." });
  }

  const hasInvalidMessage = messages.some((message) => (
    !message
    || !["user", "assistant"].includes(message.role)
    || typeof message.content !== "string"
    || message.content.trim() === ""
  ));

  if (hasInvalidMessage) {
    return res.status(400).json({ error: "Each message must have a valid role and non-empty content." });
  }

  const conversationChars = messages.reduce((total, message) => total + message.content.length, 0);
  if (
    messages.length > MAX_CONVERSATION_MESSAGES
    || conversationChars > MAX_CONVERSATION_CHARS
    || messages.some((message) => message.content.length > MAX_CONVERSATION_MESSAGE_CHARS)
  ) {
    return res.status(413).json({ error: "Conversation history exceeds the allowed size." });
  }

  if (!await ensureDatabaseAvailable(res)) return;

  try {
    const conversation = await app.locals.Conversation.findOneAndUpdate(
      { conversationId: conversationId.trim(), owner: req.auth.userId },
      {
        $set: { messages, owner: req.auth.userId, conversationId: conversationId.trim() },
        $setOnInsert: {
          title: createConversationTitle(messages.find(({ role }) => role === "user")?.content),
        },
      },
      { new: true, upsert: true, runValidators: true, setDefaultsOnInsert: true }
    ).select("conversationId createdAt updatedAt").lean();

    res.json({
      conversation: {
        conversationId: conversation.conversationId,
        createdAt: conversation.createdAt,
        updatedAt: conversation.updatedAt,
      },
    });
  } catch (error) {
    console.error("Failed to save conversation:", error.name);
    res.status(503).json({ error: "Conversation storage is unavailable. Please try again later." });
  }
});

app.use((req, res) => {
  res.status(404).json({ error: "Endpoint not found." });
});

app.use((error, req, res, next) => {
  if (res.headersSent) return next(error);
  if (error?.type === "entity.too.large") {
    return res.status(413).json({ error: "Request body is too large." });
  }
  if (error?.type === "entity.parse.failed") {
    return res.status(400).json({ error: "Request body must be valid JSON." });
  }

  console.error("Unhandled request error:", error?.name || "Error");
  return res.status(500).json({ error: "Unable to process request. Please try again." });
});

if (require.main === module) {
  if (!getJwtSecret()) {
    throw new Error("Set JWT_SECRET in backend/.env to a random value of at least 32 characters.");
  }

  const PORT = process.env.PORT || 5000;
  app.listen(PORT, () => {
    console.log(`Server running on port ${PORT}`);
  });

  if (process.env.MONGODB_URI) {
    connectToDatabase()
      .then(() => console.log("MongoDB connected. Conversation persistence is available."))
      .catch((error) => console.error("MongoDB connection failed. Conversation persistence is unavailable:", error.name));
  } else {
    console.warn("MONGODB_URI is not configured. Conversation persistence is disabled.");
  }
}

module.exports = app;
