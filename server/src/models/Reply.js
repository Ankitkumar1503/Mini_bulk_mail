import mongoose from 'mongoose';

const replySchema = new mongoose.Schema(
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
    providerMessageId: {
      type: String,
      required: true,
      trim: true,
    },
    providerThreadId: {
      type: String,
      default: null,
    },
    fromEmail: {
      type: String,
      required: true,
      lowercase: true,
      trim: true,
    },
    subject: {
      type: String,
      default: '',
    },
    body: {
      type: String,
      default: '',
    },
    rawBody: {
      type: String,
      default: '',
    },
    receivedAt: {
      type: Date,
      required: true,
    },
    classification: {
      type: String,
      enum: ['INTERESTED', 'NOT_INTERESTED', 'OOO_AUTOMATED', 'OTHER'],
      default: 'OTHER',
      required: true,
    },
    classificationError: {
      type: String,
      default: null,
    },
  },
  {
    timestamps: true,
  }
);

replySchema.index({ providerMessageId: 1 }, { unique: true });
replySchema.index({ campaignId: 1, receivedAt: -1 });
replySchema.index({ receivedAt: -1 });

const Reply = mongoose.model('Reply', replySchema);

export default Reply;
