import mongoose from 'mongoose';
import { z } from 'zod';
import { buildPairKey, Conversation } from '../models/Conversation.js';
import { Message } from '../models/Message.js';
import { User } from '../models/User.js';
import { AppError } from '../utils/AppError.js';
import { objectIdSchema } from '../utils/validation.js';
import { toPublicUser } from './user.service.js';

const conversationCursorSchema = z.object({
  l: z.iso.datetime({ offset: true }).nullable(),
  u: z.iso.datetime({ offset: true }),
  i: objectIdSchema,
});

function toIsoDate(value) {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function encodeConversationCursor(conv) {
  const payload = {
    l: conv.lastMessageAt ? toIsoDate(conv.lastMessageAt) : null,
    u: toIsoDate(conv.updatedAt),
    i: String(conv._id ?? conv.id),
  };
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
}

function decodeConversationCursor(cursor) {
  try {
    const raw = Buffer.from(cursor, 'base64url').toString('utf8');
    const parsed = conversationCursorSchema.safeParse(JSON.parse(raw));
    if (!parsed.success) {
      throw new Error('Invalid cursor shape');
    }
    return {
      lastMessageAt: parsed.data.l ? new Date(parsed.data.l) : null,
      updatedAt: new Date(parsed.data.u),
      id: parsed.data.i,
    };
  } catch {
    throw new AppError(400, 'VALIDATION_ERROR', 'Invalid pagination cursor', [
      { field: 'before', message: 'Invalid cursor' },
    ]);
  }
}

/**
 * Verify that userId belongs to the conversation and return the other participant's ID.
 * @param {any} conversation
 * @param {string} userId
 * @returns {string}
 */
export function assertParticipant(conversation, userId) {
  const currentId = String(userId);
  const participantIds = conversation.participants.map((p) => String(p._id ?? p));
  if (!participantIds.includes(currentId)) {
    throw new AppError(
      403,
      'FORBIDDEN',
      'You are not a participant of this conversation',
    );
  }
  const otherId = participantIds.find((id) => id !== currentId);
  if (!otherId) {
    throw new AppError(400, 'BAD_REQUEST', 'Invalid conversation participants');
  }
  return otherId;
}

function toSummaryMessage(msg) {
  if (!msg) return null;
  return {
    id: String(msg._id ?? msg.id),
    senderId: String(msg.senderId),
    content: msg.content,
    status: msg.status,
    createdAt:
      msg.createdAt instanceof Date ? msg.createdAt.toISOString() : msg.createdAt,
  };
}

/**
 * Create 1-to-1 conversation service.
 * @param {{ ConversationModel?: typeof Conversation, UserModel?: typeof User, MessageModel?: typeof Message, isOnline?: (id: string) => boolean }} [deps]
 */
export function createConversationService(deps = {}) {
  const ConversationModel = deps.ConversationModel ?? Conversation;
  const UserModel = deps.UserModel ?? User;
  const MessageModel = deps.MessageModel ?? Message;
  const isOnline = deps.isOnline ?? (() => false);

  async function hydrateConversations(conversations, currentUserId) {
    if (conversations.length === 0) return [];

    const currentId = String(currentUserId);
    const partnerIds = [];
    const lastMessageIds = [];
    const convObjectIds = [];

    for (const conv of conversations) {
      convObjectIds.push(
        mongoose.isValidObjectId(conv._id)
          ? new mongoose.Types.ObjectId(conv._id)
          : conv._id,
      );
      const partnerId = assertParticipant(conv, currentId);
      partnerIds.push(partnerId);
      if (conv.lastMessage) {
        lastMessageIds.push(conv.lastMessage);
      }
    }

    const [users, lastMessages, unreadCounts] = await Promise.all([
      UserModel.find({ _id: { $in: partnerIds } }),
      lastMessageIds.length > 0
        ? MessageModel.find({ _id: { $in: lastMessageIds } })
        : Promise.resolve([]),
      MessageModel.aggregate([
        {
          $match: {
            conversationId: { $in: convObjectIds },
            senderId: {
              $ne: mongoose.isValidObjectId(currentId)
                ? new mongoose.Types.ObjectId(currentId)
                : currentId,
            },
            status: { $ne: 'read' },
          },
        },
        {
          $group: {
            _id: '$conversationId',
            count: { $sum: 1 },
          },
        },
      ]),
    ]);

    const userMap = new Map(users.map((u) => [String(u._id ?? u.id), u]));
    const msgMap = new Map(lastMessages.map((m) => [String(m._id ?? m.id), m]));
    const unreadMap = new Map(unreadCounts.map((r) => [String(r._id), r.count]));

    return conversations.map((conv) => {
      const convId = String(conv._id ?? conv.id);
      const partnerId = assertParticipant(conv, currentId);
      const partner = userMap.get(partnerId);
      const lastMsg = conv.lastMessage
        ? msgMap.get(String(conv.lastMessage))
        : null;

      return {
        id: convId,
        participant: partner
          ? toPublicUser(partner, isOnline(partnerId))
          : {
              id: partnerId,
              name: 'Deleted User',
              username: 'deleted',
              isOnline: false,
              lastSeen: null,
            },
        lastMessage: toSummaryMessage(lastMsg),
        unreadCount: unreadMap.get(convId) ?? 0,
        updatedAt: (conv.lastMessageAt ?? conv.updatedAt) instanceof Date
          ? (conv.lastMessageAt ?? conv.updatedAt).toISOString()
          : (conv.lastMessageAt ?? conv.updatedAt),
      };
    });
  }

  return {
    async getConversationAndPartner(conversationId, userId) {
      const conversation = await ConversationModel.findById(conversationId);
      if (!conversation) {
        throw new AppError(404, 'NOT_FOUND', 'Conversation not found');
      }
      const recipientId = assertParticipant(conversation, userId);
      return { conversation, recipientId };
    },

    async getPartnerIds(userId) {
      const conversations = await ConversationModel.find({ participants: userId });
      const partners = new Set();
      for (const conv of conversations) {
        partners.add(assertParticipant(conv, userId));
      }
      return Array.from(partners);
    },

    async findOrCreate({ currentUserId, participantId }) {
      if (String(currentUserId) === String(participantId)) {
        throw new AppError(
          400,
          'BAD_REQUEST',
          'Cannot create a conversation with yourself',
        );
      }

      const targetUser = await UserModel.findById(participantId);
      if (!targetUser) {
        throw new AppError(404, 'NOT_FOUND', 'User not found');
      }

      const pairKey = buildPairKey(currentUserId, participantId);
      let conversation = await ConversationModel.findOne({ pairKey });
      let created = false;

      if (!conversation) {
        try {
          conversation = await ConversationModel.create({
            participants: [currentUserId, participantId],
            pairKey,
          });
          created = true;
        } catch (err) {
          if (err && err.code === 11000) {
            conversation = await ConversationModel.findOne({ pairKey });
          } else {
            throw err;
          }
        }
      }

      const [hydrated] = await hydrateConversations([conversation], currentUserId);
      return { conversation: hydrated, created };
    },

    async listConversations({ currentUserId, before, limit = 20 }) {
      const query = { participants: currentUserId };
      if (before) {
        const cursor = decodeConversationCursor(before);
        const cursorId = mongoose.isValidObjectId(cursor.id)
          ? new mongoose.Types.ObjectId(cursor.id)
          : cursor.id;

        if (cursor.lastMessageAt !== null) {
          query.$or = [
            { lastMessageAt: { $lt: cursor.lastMessageAt } },
            {
              lastMessageAt: cursor.lastMessageAt,
              updatedAt: { $lt: cursor.updatedAt },
            },
            {
              lastMessageAt: cursor.lastMessageAt,
              updatedAt: cursor.updatedAt,
              _id: { $lt: cursorId },
            },
            { lastMessageAt: null },
          ];
        } else {
          query.$or = [
            { lastMessageAt: null, updatedAt: { $lt: cursor.updatedAt } },
            {
              lastMessageAt: null,
              updatedAt: cursor.updatedAt,
              _id: { $lt: cursorId },
            },
          ];
        }
      }

      const rows = await ConversationModel.find(query)
        .sort({ lastMessageAt: -1, updatedAt: -1, _id: -1 })
        .limit(limit + 1);

      const hasMore = rows.length > limit;
      const sliced = hasMore ? rows.slice(0, limit) : rows;
      const conversations = await hydrateConversations(sliced, currentUserId);
      const nextCursor =
        hasMore && sliced.length > 0
          ? encodeConversationCursor(sliced[sliced.length - 1])
          : null;

      return { conversations, nextCursor, hasMore };
    },

    async getById({ currentUserId, conversationId }) {
      const { conversation } = await this.getConversationAndPartner(
        conversationId,
        currentUserId,
      );
      const [hydrated] = await hydrateConversations([conversation], currentUserId);
      return hydrated;
    },
  };
}
