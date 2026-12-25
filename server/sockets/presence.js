/**
 * Tracks active Socket.IO connections per user so multiple browser tabs
 * share a single online/offline state (0 -> 1 online, 1 -> 0 offline).
 */
export class PresenceTracker {
  constructor() {
    /** @type {Map<string, Set<string>>} */
    this.userSockets = new Map();
  }

  /**
   * Register a socket connection for userId.
   * @param {string} userId
   * @param {string} socketId
   * @returns {boolean} true if user transitioned from offline to online
   */
  addSocket(userId, socketId) {
    const key = String(userId);
    let sockets = this.userSockets.get(key);
    const wasOffline = !sockets || sockets.size === 0;
    if (!sockets) {
      sockets = new Set();
      this.userSockets.set(key, sockets);
    }
    sockets.add(socketId);
    return wasOffline;
  }

  /**
   * Unregister a socket connection for userId.
   * @param {string} userId
   * @param {string} socketId
   * @returns {boolean} true if user transitioned from online to offline
   */
  removeSocket(userId, socketId) {
    const key = String(userId);
    const sockets = this.userSockets.get(key);
    if (!sockets) return false;

    sockets.delete(socketId);
    if (sockets.size === 0) {
      this.userSockets.delete(key);
      return true;
    }
    return false;
  }

  /**
   * @param {string} userId
   * @returns {boolean}
   */
  isOnline(userId) {
    const sockets = this.userSockets.get(String(userId));
    return Boolean(sockets && sockets.size > 0);
  }
}
