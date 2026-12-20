import mongoose from "mongoose";

const schema = new mongoose.Schema({
  _id: String,
  data: mongoose.Schema.Types.Mixed
});

export const PinnedMetadata = mongoose.model("PinnedMetadata", schema);
