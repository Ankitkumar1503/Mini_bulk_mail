import express from "express";
import mongoose from "mongoose";
import Reply from "../models/Reply.js";
import { stripQuotedText } from "../services/classifier.js";

const repliesRouter = express.Router();

repliesRouter.get("/", async (req, res) => {
  const filter = {};
  const { campaignId } = req.query;

  if (campaignId !== undefined && campaignId !== "") {
    if (
      typeof campaignId !== "string" ||
      !mongoose.isValidObjectId(campaignId)
    ) {
      return res.status(400).json({ error: "Invalid campaignId" });
    }
    filter.campaignId = campaignId;
  }

  try {
    const docs = await Reply.find(filter)
      .sort({ receivedAt: -1 })
      .limit(100)
      .populate("campaignId", "name")
      .populate("prospectId", "firstName lastName")
      .lean();

    const replies = docs.map((r) => {
      const cleanedBody = stripQuotedText(r.body || "");
      return {
        _id: r._id,
        campaignId: r.campaignId?._id ?? r.campaignId,
        campaignName: r.campaignId?.name || "",
        prospectId: r.prospectId?._id ?? r.prospectId,
        prospectName: [r.prospectId?.firstName, r.prospectId?.lastName]
          .filter(Boolean)
          .join(" "),
        fromEmail: r.fromEmail,
        subject: r.subject,
        bodySnippet: cleanedBody.slice(0, 300),
        body: cleanedBody,
        classification: r.classification,
        receivedAt: r.receivedAt,
      };
    });

    return res.json({ replies });
  } catch (err) {
    console.error("Failed to list replies:", err.message);
    return res.status(500).json({ error: "Failed to list replies" });
  }
});

export default repliesRouter;
