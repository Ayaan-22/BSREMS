import mongoose from "mongoose";

export const IndexCursor = mongoose.model("IndexCursor", new mongoose.Schema({
  _id: String,
  deploymentId: { type: String, required: true },
  blockHash: String,
  nextBlock: { type: Number, required: true }
}));
