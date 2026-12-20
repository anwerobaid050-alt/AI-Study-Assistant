const MAX_BUCKETS = 10000;

function createRateLimiter({
  windowMs,
  maxRequests,
  keyGenerator = (req) => req.ip,
}) {
  if (!Number.isInteger(windowMs) || windowMs < 1) {
    throw new TypeError("windowMs must be a positive integer.");
  }
  if (!Number.isInteger(maxRequests) || maxRequests < 1) {
    throw new TypeError("maxRequests must be a positive integer.");
  }

  const buckets = new Map();
  let requestsSinceCleanup = 0;

  return function rateLimit(req, res, next) {
    const now = Date.now();
    const key = String(keyGenerator(req) || "unknown");
    let bucket = buckets.get(key);

    if (!bucket || bucket.resetAt <= now) {
      bucket = { count: 0, resetAt: now + windowMs };
      buckets.set(key, bucket);
    }

    bucket.count += 1;
    requestsSinceCleanup += 1;

    if (requestsSinceCleanup >= 256 || buckets.size > MAX_BUCKETS) {
      for (const [bucketKey, storedBucket] of buckets) {
        if (storedBucket.resetAt <= now) buckets.delete(bucketKey);
      }
      while (buckets.size > MAX_BUCKETS) {
        buckets.delete(buckets.keys().next().value);
      }
      requestsSinceCleanup = 0;
    }

    if (bucket.count > maxRequests) {
      const retryAfter = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
      res.set("Retry-After", String(retryAfter));
      return res.status(429).json({ error: "Too many requests. Please try again later." });
    }

    return next();
  };
}

module.exports = { createRateLimiter };
