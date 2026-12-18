import { NextFunction, Request, RequestHandler, Response } from "express";
import { validationResult } from "express-validator";

export function asyncHandler(
  handler: (req: Request, res: Response, next: NextFunction) => Promise<unknown>
): RequestHandler {
  return (req, res, next) => {
    void handler(req, res, next).catch(next);
  };
}

export function validate(req: Request, res: Response, next: NextFunction) {
  const result = validationResult(req);
  if (!result.isEmpty()) return res.status(400).json({ error: "Validation failed", details: result.array() });
  next();
}

export function errorHandler(error: Error, req: Request, res: Response, next: NextFunction) {
  const requestId = res.getHeader("X-Request-ID") || "unknown";
  console.error(`[${requestId}] ${req.method} ${req.originalUrl}:`, error);
  if (res.headersSent) return next(error);
  res.status(500).json({ error: "Internal server error", requestId });
}
