import mongoose from 'mongoose';
import config from '../config.js';

const mailboxSchema = new mongoose.Schema(
  {
    email: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
    },
    grantId: {
      type: String,
      required: true,
      trim: true,
    },
    provider: {
      type: String,
      default: 'unknown',
      trim: true,
    },
    status: {
      type: String,
      enum: ['connected', 'disconnected'],
      default: 'connected',
      required: true,
    },
    dailyLimit: {
      type: Number,
      default: () => config.dailySendLimit,
      min: 1,
    },
    connectedAt: {
      type: Date,
      default: Date.now,
    },
  },
  {
    timestamps: true,
  }
);

const Mailbox = mongoose.model('Mailbox', mailboxSchema);

export default Mailbox;
