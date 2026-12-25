import mongoose from 'mongoose';
import { MAX_MESSAGE_LENGTH } from '../utils/validation.js';

const messageSchema = new mongoose.Schema(
  {
    conversationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Conversation',
      required: true,
      index: true,
    },
    senderId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    clientId: {
      type: String,
      required: true,
      trim: true,
      minlength: 1,
      maxlength: 64,
    },
    content: {
      type: String,
      required: true,
      trim: true,
      minlength: 1,
      maxlength: MAX_MESSAGE_LENGTH,
    },
    status: {
      type: String,
      enum: ['sent', 'delivered', 'read'],
      default: 'sent',
    },
    deliveredAt: {
      type: Date,
      default: null,
    },
    readAt: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: true,
  },
);

// Prevent duplicate sends across Socket retries and REST fallbacks.
messageSchema.index({ senderId: 1, clientId: 1 }, { unique: true });
messageSchema.index({ conversationId: 1, _id: -1 });
messageSchema.index({ conversationId: 1, senderId: 1, status: 1 });

function toIsoOrNull(value) {
  if (!value) return null;
  return value instanceof Date ? value.toISOString() : value;
}

/**
 * Project a Message document to the API_CONTRACT.md shape.
 */
export function toMessageDTO(doc) {
  return {
    id: String(doc._id ?? doc.id),
    conversationId: String(doc.conversationId),
    senderId: String(doc.senderId),
    clientId: doc.clientId,
    content: doc.content,
    status: doc.status,
    deliveredAt: toIsoOrNull(doc.deliveredAt),
    readAt: toIsoOrNull(doc.readAt),
    createdAt: toIsoOrNull(doc.createdAt),
  };
}

export const Message = mongoose.model('Message', messageSchema);
