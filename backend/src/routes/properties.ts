import { NextFunction, Request, Response, Router } from "express";
import rateLimit from "express-rate-limit";
import { uploadWallets } from "../config/env.js";
import { PinnedMetadata } from "../models/PinnedMetadata.js";
import { z } from "zod";
import multer from "multer";
import { param, query } from "express-validator";
import { Property } from "../models/Property.js";
import { EventLog } from "../models/EventLog.js";
import { authenticate } from "../middleware/auth.js";
import { asyncHandler, validate } from "../middleware/errors.js";
import { pinFile, pinJson } from "../services/ipfs.js";

export const propertiesRouter = Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024, files: 1, fields: 0, parts: 2 } });

const metadataSchema = z.object({
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().min(1).max(2000),
  type: z.string().trim().min(1).max(64),
  listing: z.enum(["sale", "rent"]),
  price_eth: z.string().regex(/^\d{1,18}(?:\.\d{1,18})?$/).refine((value) => /[1-9]/.test(value)),
  location: z.object({ city: z.string().trim().min(1).max(100) }).optional(),
  images: z.array(z.string().regex(/^ipfs:\/\/[a-zA-Z0-9-]{20,120}$/)).max(4).optional()
}).strict();

function requireUploadAccess(req: Request, res: Response, next: NextFunction) {
  if (process.env.NODE_ENV !== "production") return next();
  if (!process.env.PINATA_JWT) return res.status(503).json({ error: "Listing storage is currently unavailable" });
  if (!req.user || !uploadWallets().includes(req.user.sub)) {
    return res.status(403).json({ error: "This wallet does not have permission to upload demo listings" });
  }
  next();
}

const pinLimit = rateLimit({ windowMs: 60_000, limit: 12, standardHeaders: true, legacyHeaders: false });

propertiesRouter.get(
  "/",
  query("page").optional().isInt({ min: 1, max: 1000 }).toInt(),
  query("limit").optional().isInt({ min: 1, max: 50 }).toInt(),
  query("status").optional().isIn(["Active", "UnderContract", "Sold", "Delisted"]),
  query("city").optional().isString().isLength({ max: 100 }),
  query("type").optional().isString().isLength({ max: 64 }),
  query("search").optional().isString().isLength({ max: 150 }),
  validate,
  asyncHandler(async (req, res) => {
    const page = Number(req.query.page || 1);
    const limit = Number(req.query.limit || 12);
    const filter: Record<string, unknown> = {};
    if (req.query.status) filter.status = req.query.status;
    if (req.query.verifiedOnly === "true") filter.verified = true;
    if (req.query.city) filter["metadata.location.city"] = new RegExp(String(req.query.city).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
    if (req.query.type) filter["metadata.type"] = req.query.type;
    if (req.query.search) filter.$text = { $search: String(req.query.search) };
    const [items, total] = await Promise.all([
      Property.find(filter).sort({ updatedAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
      Property.countDocuments(filter)
    ]);
    res.json({ items, pagination: { page, limit, total, pages: Math.ceil(total / limit) } });
  })
);

propertiesRouter.get("/:id", param("id").isMongoId(), validate, asyncHandler(async (req, res) => {
  const property = await Property.findById(req.params.id).lean();
  if (!property) return res.status(404).json({ error: "Property not found" });
  res.json(property);
}));

propertiesRouter.post(
  "/metadata",
  authenticate,
  requireUploadAccess,
  pinLimit,
  asyncHandler(async (req, res) => {
    const parsed = metadataSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "Invalid listing metadata" });
    const metadata = { ...parsed.data, created_at: new Date().toISOString(), schema_version: "1.0" };
    const { cid } = await pinJson(metadata);
    await PinnedMetadata.updateOne({ _id: cid }, { $setOnInsert: { data: metadata } }, { upsert: true });
    res.status(201).json({ cid, uri: `ipfs://${cid}`, metadata });
  })
);

propertiesRouter.post("/ipfs/upload", authenticate, requireUploadAccess, pinLimit, upload.single("file"), asyncHandler(async (req, res) => {
  if (!req.file) return res.status(400).json({ error: "file is required" });
  const { buffer } = req.file;
  const jpeg = buffer.subarray(0, 3).equals(Buffer.from("ffd8ff", "hex"));
  const png = buffer.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"));
  if (!jpeg && !png) return res.status(415).json({ error: "Upload a JPEG or PNG image" });
  const { cid } = await pinFile(buffer, jpeg ? "photo.jpg" : "photo.png");
  res.status(201).json({ cid, uri: `ipfs://${cid}` });
}));

propertiesRouter.get("/:id/history", param("id").isMongoId(), validate, asyncHandler(async (req, res) => {
  const property = await Property.findById(req.params.id).lean();
  if (!property) return res.status(404).json({ error: "Property not found" });
  const events = await EventLog.find({ propertyId: property.propertyId }).sort({ blockNumber: -1, logIndex: -1 }).limit(200).lean();
  res.json({ propertyId: property.propertyId, events });
}));
