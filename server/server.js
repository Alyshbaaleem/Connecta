import 'dotenv/config';
import { createServerApp } from './app.js';
import { connectDB, disconnectDB } from './config/db.js';
import { loadEnv } from './config/env.js';

async function startServer() {
  const env = loadEnv();
  await connectDB(env.mongodbUri);

  const { httpServer, io } = createServerApp(env);

  httpServer.listen(env.port, () => {
    console.log(`Connecta server listening on port ${env.port}`);
  });

  const shutdown = async (signal) => {
    console.log(`Received ${signal}, shutting down...`);
    io.close();
    httpServer.close(async () => {
      await disconnectDB();
      process.exit(0);
    });
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
