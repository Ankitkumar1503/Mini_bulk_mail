import mongoose from 'mongoose';

const sendJobSchema = new mongoose.Schema(
  {
    campaignId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Campaign',
      required: true,
    },
    prospectId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Prospect',
      required: true,
    },
    mailboxId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Mailbox',
      required: true,
    },
    stepIndex: {
      type: Number,
      required: true,
      min: 0,
    },
    status: {
      type: String,
      enum: ['queued', 'processing', 'sent', 'failed', 'cancelled'],
      default: 'queued',
      required: true,
    },
    dueAt: {
      type: Date,
      required: true,
    },
    attempts: {
      type: Number,
      default: 0,
      min: 0,
    },
    lockedAt: {
      type: Date,
      default: null,
    },
    lockedBy: {
      type: String,
      default: null,
    },
    sendStartedAt: {
      type: Date,
      default: null,
    },
    providerMessageId: {
      type: String,
      default: null,
    },
    providerThreadId: {
      type: String,
      default: null,
    },
    simulated: {
      type: Boolean,
      default: false,
    },
    lastError: {
      type: String,
      default: null,
    },
    sentAt: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: true,
  }
);

sendJobSchema.index({ prospectId: 1, stepIndex: 1 }, { unique: true });
sendJobSchema.index({ status: 1, dueAt: 1 });

const SendJob = mongoose.model('SendJob', sendJobSchema);

export default SendJob;
