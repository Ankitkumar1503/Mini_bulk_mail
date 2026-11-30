import mongoose from 'mongoose';

const prospectSchema = new mongoose.Schema(
  {
    campaignId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Campaign',
      required: true,
    },
    firstName: {
      type: String,
      required: true,
      trim: true,
    },
    lastName: {
      type: String,
      default: '',
      trim: true,
    },
    email: {
      type: String,
      required: true,
      lowercase: true,
      trim: true,
    },
    company: {
      type: String,
      default: '',
      trim: true,
    },
    title: {
      type: String,
      default: '',
      trim: true,
    },
    status: {
      type: String,
      enum: ['active', 'replied', 'completed', 'failed'],
      default: 'active',
      required: true,
    },
    currentStep: {
      type: Number,
      default: 0,
      min: 0,
    },
    lastSentAt: {
      type: Date,
      default: null,
    },
    threadId: {
      type: String,
      default: null,
    },
    lastMessageId: {
      type: String,
      default: null,
    },
    repliedAt: {
      type: Date,
      default: null,
    },
    bounceReason: {
      type: String,
      default: null,
    },
    failureReason: {
      type: String,
      default: null,
    },
  },
  {
    timestamps: true,
  }
);

prospectSchema.index({ campaignId: 1, email: 1 }, { unique: true });

const Prospect = mongoose.model('Prospect', prospectSchema);

export default Prospect;
