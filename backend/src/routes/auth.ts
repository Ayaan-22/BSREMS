import { Router } from "express";
import { body, param } from "express-validator";
import { ethers } from "ethers";
import jwt from "jsonwebtoken";
import crypto from "crypto";
import rateLimit from "express-rate-limit";
import { jwtSecret } from "../config/env.js";
import { User } from "../models/User.js";
import { asyncHandler, validate } from "../middleware/errors.js";
import { authenticate } from "../middleware/auth.js";

export const authRouter = Router();
authRouter.use(rateLimit({ windowMs: 60_000, limit: 20, standardHeaders: true, legacyHeaders: false }));
authRouter.use((_req, res, next) => { res.setHeader("Cache-Control", "no-store"); next(); });

function challenge(address: string, nonce: string) {
  return `Sign in to BSREMS Pro\nOrigin: ${process.env.FRONTEND_URL || "http://localhost:5173"}\nWallet: ${address}\nNonce: ${nonce}`;
}

authRouter.get("/nonce/:address", param("address").isEthereumAddress(), validate, asyncHandler(async (req, res) => {
  const address = (req.params.address as string).toLowerCase();
  const nonce = crypto.randomBytes(16).toString("hex");
  const nonceExpiresAt = new Date(Date.now() + 5 * 60 * 1000);
  await User.updateOne({ address }, { address, nonce, nonceExpiresAt }, { upsert: true });
  res.json({ nonce, message: challenge(address, nonce), expiresAt: nonceExpiresAt.toISOString() });
}));

authRouter.post(
  "/verify",
  body("address").isEthereumAddress(),
  body("signature").matches(/^0x(?:[a-fA-F0-9]{128}|[a-fA-F0-9]{130})$/),
  body("nonce").matches(/^[a-f0-9]{32}$/),
  validate,
  asyncHandler(async (req, res) => {
    const address = req.body.address.toLowerCase();
    const user = await User.findOne({ address });
    if (!user || user.nonce !== req.body.nonce || !user.nonceExpiresAt || user.nonceExpiresAt < new Date()) {
      return res.status(401).json({ error: "Invalid or expired nonce" });
    }
    let recovered: string;
    try {
      recovered = ethers.verifyMessage(challenge(address, req.body.nonce), req.body.signature).toLowerCase();
    } catch {
      return res.status(401).json({ error: "Invalid signature" });
    }
    if (recovered !== address) return res.status(401).json({ error: "Signature verification failed" });
    const consumed = await User.findOneAndUpdate(
      { address, nonce: req.body.nonce, nonceExpiresAt: { $gt: new Date() } },
      { $unset: { nonce: 1, nonceExpiresAt: 1 }, $set: { lastLoginAt: new Date() } },
      { returnDocument: "after" }
    );
    if (!consumed) return res.status(401).json({ error: "Invalid or expired nonce" });
    const token = jwt.sign({ sub: address, role: consumed.role }, jwtSecret(), {
      algorithm: "HS256", expiresIn: "1h", issuer: "bsrems-api", audience: "bsrems-web"
    });
    res.json({ token, address, role: consumed.role });
  })
);

authRouter.get("/me", authenticate, (req, res) => {
  res.json(req.user);
});
