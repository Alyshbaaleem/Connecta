import mongoose from 'mongoose';

/**
 * Deterministic canonical key for a 1-to-1 participant pair.
 */
export function buildPairKey(userIdA, userIdB) {
  const [first, second] = [String(userIdA), String(userIdB)].sort();
  return `${first}:${second}`;
}

const conversationSchema = new mongoose.Schema(
  {
    participants: {
      type: [
        {
          type: mongoose.Schema.Types.ObjectId,
          ref: 'User',
          required: true,
        },
      ],
      validate: {
        validator(arr) {
          return (
            Array.isArray(arr) &&
            arr.length === 2 &&
            String(arr[0]) !== String(arr[1])
          );
        },
        message: 'A 1-to-1 conversation must have exactly two distinct participants',
      },
    },
    pairKey: {
      type: String,
      required: true,
      unique: true,
    },
    lastMessage: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Message',
      default: null,
    },
    lastMessageAt: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: true,
  },
);

conversationSchema.index({
  participants: 1,
  lastMessageAt: -1,
  updatedAt: -1,
  _id: -1,
});

export const Conversation = mongoose.model('Conversation', conversationSchema);
