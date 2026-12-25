import { Conversation } from '../models/Conversation.js';
import { Message, toMessageDTO } from '../models/Message.js';
import { AppError } from '../utils/AppError.js';
import { assertParticipant } from './conversation.service.js';

/**
 * Create message persistence, delivery/read status, and sync service.
 * @param {{ ConversationModel?: typeof Conversation, MessageModel?: typeof Message }} [deps]
 */
export function createMessageService(deps = {}) {
  const ConversationModel = deps.ConversationModel ?? Conversation;
  const MessageModel = deps.MessageModel ?? Message;

  async function requireParticipant(conversationId, userId) {
    const conversation = await ConversationModel.findById(conversationId);
    if (!conversation) {
      throw new AppError(404, 'NOT_FOUND', 'Conversation not found');
    }
    const recipientId = assertParticipant(conversation, userId);
    return { conversation, recipientId };
  }

  return {
    /**
     * Save a message to MongoDB before emitting over Socket.IO.
     * Deduplicates idempotently on (senderId, clientId).
     */
    async sendMessage({ senderId, conversationId, clientId, content }) {
      const { recipientId } = await requireParticipant(conversationId, senderId);

      let message;
      let created = true;

      try {
        message = await MessageModel.create({
          conversationId,
          senderId,
          clientId,
          content,
          status: 'sent',
        });
      } catch (err) {
        if (err && err.code === 11000) {
          const existing = await MessageModel.findOne({ senderId, clientId });
          if (!existing) {
            throw err;
          }
          if (String(existing.conversationId) !== String(conversationId)) {
            throw new AppError(
              409,
              'CONFLICT',
              'clientId was already used in another conversation',
            );
          }
          return {
            message: toMessageDTO(existing),
            recipientId,
            created: false,
          };
        }
        throw err;
      }

      await ConversationModel.findByIdAndUpdate(conversationId, {
        $set: {
          lastMessage: message._id,
          lastMessageAt: message.createdAt ?? new Date(),
        },
      });

      return {
        message: toMessageDTO(message),
        recipientId,
        created,
      };
    },

    async listMessages({ userId, conversationId, before, after, limit = 50 }) {
      await requireParticipant(conversationId, userId);

      const query = { conversationId };
      let sortOrder = -1;

      if (before) {
        query._id = { $lt: before };
        sortOrder = -1;
      } else if (after) {
        query._id = { $gt: after };
        sortOrder = 1;
      }

      const rows = await MessageModel.find(query)
        .sort({ _id: sortOrder })
        .limit(limit + 1);

      const hasMore = rows.length > limit;
      const sliced = hasMore ? rows.slice(0, limit) : rows;
      const messages = sliced.map(toMessageDTO);
      const nextCursor =
        hasMore && messages.length > 0 ? messages[messages.length - 1].id : null;

      return { messages, nextCursor, hasMore };
    },

    /**
     * Mark messages as delivered ONLY when confirmed by the receiving participant.
     */
    async markDelivered({ userId, conversationId, messageIds }) {
      const { recipientId } = await requireParticipant(conversationId, userId);
      const uniqueIds = Array.from(new Set(messageIds.map(String)));

      const matching = await MessageModel.find({
        _id: { $in: uniqueIds },
        conversationId,
        senderId: { $ne: userId },
        status: 'sent',
      });

      if (matching.length === 0) {
        return {
          updatedIds: [],
          updatedCount: 0,
          deliveredAt: null,
          recipientId,
        };
      }

      const targetIds = matching.map((m) => m._id);
      const now = new Date();

      await MessageModel.updateMany(
        { _id: { $in: targetIds }, status: 'sent' },
        { $set: { status: 'delivered', deliveredAt: now } },
      );

      return {
        updatedIds: targetIds.map(String),
        updatedCount: targetIds.length,
        deliveredAt: now.toISOString(),
        recipientId,
      };
    },

    /**
     * Mark messages up to upToMessageId as read ONLY when the chat is opened.
     */
    async markRead({ userId, conversationId, upToMessageId }) {
      const { recipientId } = await requireParticipant(conversationId, userId);

      const targetMessage = await MessageModel.findOne({
        _id: upToMessageId,
        conversationId,
      });
      if (!targetMessage) {
        throw new AppError(
          404,
          'NOT_FOUND',
          'Target message not found in conversation',
        );
      }

      const unread = await MessageModel.find({
        conversationId,
        senderId: { $ne: userId },
        _id: { $lte: targetMessage._id },
        status: { $in: ['sent', 'delivered'] },
      });

      if (unread.length === 0) {
        return {
          updatedIds: [],
          updatedCount: 0,
          readAt: null,
          upToMessageId: String(targetMessage._id),
          recipientId,
        };
      }

      const now = new Date();
      const sentIds = unread.filter((m) => m.status === 'sent').map((m) => m._id);
      const deliveredIds = unread
        .filter((m) => m.status === 'delivered')
        .map((m) => m._id);

      const updates = [];
      if (sentIds.length > 0) {
        updates.push(
          MessageModel.updateMany(
            { _id: { $in: sentIds }, status: 'sent' },
            { $set: { status: 'read', deliveredAt: now, readAt: now } },
          ),
        );
      }
      if (deliveredIds.length > 0) {
        updates.push(
          MessageModel.updateMany(
            { _id: { $in: deliveredIds }, status: 'delivered' },
            { $set: { status: 'read', readAt: now } },
          ),
        );
      }
      await Promise.all(updates);

      return {
        updatedIds: unread.map((m) => String(m._id)),
        updatedCount: unread.length,
        readAt: now.toISOString(),
        upToMessageId: String(targetMessage._id),
        recipientId,
      };
    },

    /**
     * Fetch missed messages across all of a user's conversations after reconnect.
     * Does not auto-mark messages as delivered.
     */
    async syncMissedMessages({ userId, after, afterTimestamp, limit = 100 }) {
      const conversations = await ConversationModel.find({ participants: userId });
      if (conversations.length === 0) {
        return {
          messages: [],
          hasMore: false,
          syncedAt: new Date().toISOString(),
        };
      }

      const convIds = conversations.map((c) => c._id);
      const query = { conversationId: { $in: convIds } };

      if (after) {
        query._id = { $gt: after };
      } else if (afterTimestamp) {
        query.createdAt = { $gt: new Date(afterTimestamp) };
      } else {
        query.senderId = { $ne: userId };
        query.status = 'sent';
      }

      const rows = await MessageModel.find(query)
        .sort({ _id: 1 })
        .limit(limit + 1);

      const hasMore = rows.length > limit;
      const sliced = hasMore ? rows.slice(0, limit) : rows;

      return {
        messages: sliced.map(toMessageDTO),
        hasMore,
        syncedAt: new Date().toISOString(),
      };
    },
  };
}
