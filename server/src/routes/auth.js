import crypto from "node:crypto";
import express from "express";
import jwt from "jsonwebtoken";
import config from "../config.js";

function timingSafeStringEqual(a, b) {
  const hashA = crypto.createHash("sha256").update(a, "utf8").digest();
  const hashB = crypto.createHash("sha256").update(b, "utf8").digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

export const publicAuthRouter = express.Router();

publicAuthRouter.post("/login", (req, res) => {
  if (!config.adminEmail || !config.adminPassword || !config.jwtSecret) {
    return res.status(500).json({ error: "Authentication is not configured" });
  }

  const body = req.body;
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return res
      .status(400)
      .json({ error: "Request body must be a JSON object" });
  }

  const { email, password } = body;
  if (
    typeof email !== "string" ||
    typeof password !== "string" ||
    !email.trim() ||
    !password
  ) {
    return res.status(400).json({ error: "Email and password are required" });
  }

  const normalizedInputEmail = email.trim().toLowerCase();
  const normalizedAdminEmail = config.adminEmail.trim().toLowerCase();

  const emailMatches = timingSafeStringEqual(
    normalizedInputEmail,
    normalizedAdminEmail,
  );
  const passwordMatches = timingSafeStringEqual(password, config.adminPassword);

  if (!emailMatches || !passwordMatches) {
    return res.status(401).json({ error: "Invalid credentials" });
  }

  const token = jwt.sign(
    { sub: normalizedAdminEmail, role: "operator" },
    config.jwtSecret,
    { algorithm: "HS256", expiresIn: "12h" },
  );

  return res.json({ token });
});

export const protectedAuthRouter = express.Router();

protectedAuthRouter.get("/me", (req, res) => {
  return res.json({
    email: req.user.email,
    role: req.user.role,
  });
});
