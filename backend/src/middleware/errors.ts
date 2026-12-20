import { NextFunction, Request, RequestHandler, Response } from "express";
import multer from "multer";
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
  if (!result.isEmpty()) return res.status(400).json({ error: "Validation failed", details: result.array().map((item) => ({ message: item.msg, field: item.type === "field" ? item.path : undefined })) });
  next();
}

export function errorHandler(error: Error, req: Request, res: Response, next: NextFunction) {
  const requestId = res.getHeader("X-Request-ID") || "unknown";
  if (res.headersSent) return next(error);
  if (error instanceof multer.MulterError) {
    return res.status(error.code === "LIMIT_FILE_SIZE" ? 413 : 400).json({ error: "Upload exceeds request limits", requestId });
  }
  const status = (error as Error & { status?: number }).status;
  if (status === 400 || status === 413 || status === 503) {
    return res.status(status).json({ error: status === 413 ? "Request too large" : status === 503 ? "Storage unavailable" : "Invalid request", requestId });
  }
  console.error(`[${requestId}] ${req.method}: ${error.name}`);
  res.status(500).json({ error: "Internal server error", requestId });
}
