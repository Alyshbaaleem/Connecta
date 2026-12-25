import mongoose from 'mongoose';

/**
 * Connect to MongoDB using Mongoose.
 * @param {string} uri
 */
export async function connectDB(uri) {
  await mongoose.connect(uri);
  return mongoose.connection;
}

/**
 * Close the active Mongoose connection.
 */
export async function disconnectDB() {
  await mongoose.disconnect();
}
