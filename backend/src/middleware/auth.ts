import { NextFunction, Request, Response } from "express";
import jwt from "jsonwebtoken";
import { jwtSecret } from "../config/env.js";
import { User } from "../models/User.js";
import { asyncHandler } from "./errors.js";

export type AuthUser = { sub: string; role: string };

declare global {
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

export function authenticate(req: Request, res: Response, next: NextFunction) {
  const token = req.header("authorization")?.match(/^Bearer (\S+)$/i)?.[1];
  if (!token) return res.status(401).json({ error: "Missing bearer token" });
  try {
    req.user = jwt.verify(token, jwtSecret(), { algorithms: ["HS256"], issuer: "bsrems-api", audience: "bsrems-web" }) as AuthUser;
    next();
  } catch {
    res.status(401).json({ error: "Invalid token" });
  }
}

export function requireRole(...roles: string[]) {
  return asyncHandler(async (req, res, next) => {
    if (!req.user) return res.status(401).json({ error: "Missing user" });
    const current = await User.findOne({ address: req.user.sub }).select("role").lean();
    if (!current?.role || !roles.includes(current.role)) return res.status(403).json({ error: "Insufficient role" });
    next();
  });
}
