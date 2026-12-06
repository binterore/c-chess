import express from 'express';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Server } from 'socket.io';
import { RoomManager } from './rooms';
import { ServerStore } from './store';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const server = createServer(app);
const io = new Server(server, {
  cors: { origin: process.env.CORS_ORIGIN ?? '*' },
  maxHttpBufferSize: 2e6,
  pingTimeout: 20_000,
  pingInterval: 25_000
});

const dataDir = path.resolve(process.env.DATA_DIR ?? path.join(__dirname, '../data'));
const store = new ServerStore(dataDir);
const roomManager = new RoomManager(io, store);

app.use(express.json({ limit: '256kb' }));

io.on('connection', (socket) => {
  roomManager.registerSocket(socket);
});

const distPath = path.resolve(__dirname, '../dist');
app.use(express.static(distPath));
app.get('*path', (_request, response) => {
  response.sendFile(path.join(distPath, 'index.html'));
});

const port = Number(process.env.PORT) || 3001;
server.listen(port, () => {
  console.log(`Jiang Jie server listening on ${port}`);
});

function shutdown(): void {
  try {
    store.flushSync();
  } catch (error) {
    console.error('Unable to persist data during shutdown:', error);
  }
  roomManager.dispose();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
}

process.once('SIGTERM', shutdown);
process.once('SIGINT', shutdown);
