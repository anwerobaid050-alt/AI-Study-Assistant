const jwt = require("jsonwebtoken");

const COOKIE_NAME = "study_assistant_token";
const TOKEN_MAX_AGE = 7 * 24 * 60 * 60 * 1000;

function getJwtSecret() {
  const secret = process.env.JWT_SECRET;
  return typeof secret === "string" && Buffer.byteLength(secret, "utf8") >= 32
    ? secret
    : null;
}


function cookieOptions() {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: process.env.NODE_ENV === "production" ? "none" : "lax",
    path: "/",
    maxAge: TOKEN_MAX_AGE,
  };
}


function readAuthCookie(req) {
  const cookies = req.headers.cookie?.split(";") ?? [];
  const cookie = cookies.find((item) => item.trim().startsWith(`${COOKIE_NAME}=`));
  return cookie ? cookie.trim().slice(COOKIE_NAME.length + 1) : null;
}

function requireAuth(req, res, next) {
  const secret = getJwtSecret();
  if (!secret) {
    return res.status(503).json({ error: "Authentication is not configured on the server." });
  }

  const token = readAuthCookie(req);
  if (!token) {
    return res.status(401).json({ error: "Authentication is required." });
  }

  try {
    const payload = jwt.verify(token, secret);
    if (typeof payload !== "object" || typeof payload.sub !== "string") {
      return res.status(401).json({ error: "Authentication is required." });
    }

    req.auth = { userId: payload.sub };
    return next();
  } catch {
    return res.status(401).json({ error: "Authentication is required." });
  }
}

function issueAuthCookie(res, userId) {
  const secret = getJwtSecret();
  if (!secret) {
    throw new Error("JWT_SECRET must be configured with at least 32 characters.");
  }

  const token = jwt.sign({ sub: userId }, secret, { expiresIn: "7d" });
  res.cookie(COOKIE_NAME, token, cookieOptions());
}

function clearAuthCookie(res) {
  const { maxAge, ...options } = cookieOptions();
  res.clearCookie(COOKIE_NAME, options);
}

module.exports = {
  clearAuthCookie,
  getJwtSecret,
  issueAuthCookie,
  requireAuth,
};
