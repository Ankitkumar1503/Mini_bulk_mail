import mongoose from 'mongoose';

const dailyQuotaSchema = new mongoose.Schema(
  {
    mailboxId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Mailbox',
      required: true,
    },
    dateKey: {
      type: String,
      required: true,
      trim: true,
    },
    simulated: {
      type: Boolean,
      required: true,
      default: false,
    },
    count: {
      type: Number,
      required: true,
      default: 0,
      min: 0,
    },
  },
  {
    timestamps: true,
  }
);

dailyQuotaSchema.index({ mailboxId: 1, dateKey: 1, simulated: 1 }, { unique: true });

const DailyQuota = mongoose.model('DailyQuota', dailyQuotaSchema);

export default DailyQuota;
