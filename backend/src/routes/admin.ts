import { Router } from "express";
import { body, param } from "express-validator";
import { Property } from "../models/Property.js";
import { User } from "../models/User.js";
import { authenticate, requireRole } from "../middleware/auth.js";
import { asyncHandler, validate } from "../middleware/errors.js";
import { addressHasAdminAccess } from "../services/contracts.js";

export const adminRouter = Router();
adminRouter.use(authenticate);

adminRouter.get("/queue", requireRole("verifier", "admin"), asyncHandler(async (_req, res) => {
  res.json(await Property.find({ verified: false }).sort({ createdAt: 1 }).lean());
}));

adminRouter.post("/properties/:id/verify", requireRole("verifier", "admin"), param("id").isMongoId(), validate, asyncHandler(async (req, res) => {
  return res.status(409).json({ error: "Verify through PropertyRegistry. The API indexes the confirmed transaction." });
}));

adminRouter.patch(
  "/users/:address/role",
  requireRole("admin"),
  param("address").isEthereumAddress(),
  body("role").isIn(["user", "verifier", "arbiter", "admin"]),
  validate,
  asyncHandler(async (req, res) => {
    const address = (req.params.address as string).toLowerCase();
    const user = await User.findOneAndUpdate({ address }, { address, role: req.body.role }, { upsert: true, returnDocument: "after" }).lean();
    res.json({ address: user?.address, role: user?.role });
  })
);

adminRouter.get("/chain-role/:address", param("address").isEthereumAddress(), validate, asyncHandler(async (req, res) => {
  const address = (req.params.address as string).toLowerCase();
  res.json({ address, hasAdminAccess: await addressHasAdminAccess(address) });
}));
