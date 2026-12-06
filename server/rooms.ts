import { randomBytes, randomUUID } from 'node:crypto';
import type { Server, Socket } from 'socket.io';
import type {
  ChatMessage,
  GameRecord,
  GameResult,
  LobbyRoom,
  OnlineActionResult,
  OnlinePlayer,
  OnlineRoom,
  Position,
  PublicOnlineRoom
} from '../src/types/chess';
import {
  applyMoveToSnapshot,
  createGameSnapshot,
  endByAgreement,
  endByResignation
} from '../src/engine/game';
import { createInitialBoard } from '../src/engine/rules';
import { hashPassword, SlidingWindowLimiter, verifyPassword } from './security';
import { ServerStore, validateIncomingRecord } from './store';

const ROOM_ID_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const MAX_ACTIVE_ROOMS_PER_HOST = 5;

function validToken(value: unknown): string {
  return typeof value === 'string' && value.length >= 8 && value.length <= 128 ? value : '';
}

function cleanName(value: unknown, fallback: string): string {
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, 24) : fallback;
}

function reply<T>(callback: ((result: T) => void) | undefined, result: T): void {
  if (typeof callback === 'function') callback(result);
}

export class RoomManager {
  readonly rooms = new Map<string, OnlineRoom>();
  private timers = new Map<string, NodeJS.Timeout>();
  private pendingUndo = new Map<string, string>();
  private pendingDraw = new Map<string, string>();
  private disconnectDeadlines = new Map<string, NodeJS.Timeout>();
  private limiter = new SlidingWindowLimiter();
  private cleanupTimer: NodeJS.Timeout;
  private io: Server;
  private store: ServerStore;

  constructor(io: Server, store: ServerStore) {
    this.io = io;
    this.store = store;
    this.store.bindRoomsProvider(() => this.rooms.values());

    for (const room of store.data.rooms ?? []) {
      if (room.status === 'ended' || Date.now() - room.createdAt > 6 * 60 * 60 * 1000) continue;
      room.players = room.players.map((player) => ({ ...player, socketId: '', connected: false }));
      room.spectatorCount = 0;
      this.rooms.set(room.id, room);
    }

    this.cleanupTimer = setInterval(() => this.pruneExpiredRooms(), 60_000);
    this.cleanupTimer.unref();
  }

  private createRoomId(): string {
    let id = '';
    do {
      const bytes = randomBytes(6);
      id = Array.from(bytes, (byte) => ROOM_ID_ALPHABET[byte % ROOM_ID_ALPHABET.length]).join('');
    } while (this.rooms.has(id));
    return id;
  }

  private publicRoom(room: OnlineRoom): PublicOnlineRoom {
    return {
      id: room.id,
      players: room.players.map(({ token: _token, ...player }) => player),
      spectatorCount: room.spectatorCount,
      status: room.status,
      game: room.game,
      gameId: room.gameId,
      gameStartedAt: room.gameStartedAt,
      timeLimit: room.timeLimit,
      increment: room.increment,
      visibility: room.visibility,
      createdAt: room.createdAt,
      hostColor: room.players.find((player) => player.token === room.hostToken)?.color ?? 'red',
      rematchVotes: room.rematchVotes,
      hasPassword: Boolean(room.passwordHash)
    };
  }

  private lobbyRoom(room: OnlineRoom): LobbyRoom {
    const host = room.players.find((player) => player.token === room.hostToken);
    return {
      id: room.id,
      hostName: host?.name ?? 'Player',
      hostColor: host?.color ?? 'red',
      timeLimit: room.timeLimit,
      increment: room.increment,
      status: room.status === 'playing' ? 'playing' : 'waiting',
      spectatorCount: room.spectatorCount,
      createdAt: room.createdAt
    };
  }

  private emitRoom(room: OnlineRoom): void {
    this.io.to(room.id).emit('room_updated', this.publicRoom(room));
  }

  private findPlayer(room: OnlineRoom, token: string): OnlinePlayer | undefined {
    return room.players.find((player) => player.token === token);
  }

  private ownedPlayer(room: OnlineRoom, socket: Socket, token: string): OnlinePlayer | undefined {
    const player = this.findPlayer(room, token);
    return player?.socketId === socket.id ? player : undefined;
  }

  private detachSpectator(socket: Socket, exceptRoomId?: string): void {
    const prevRoomId = typeof socket.data.spectatorRoom === 'string' ? socket.data.spectatorRoom : undefined;
    if (!prevRoomId || prevRoomId === exceptRoomId) return;
    socket.data.spectatorRoom = undefined;
    const prevRoom = this.rooms.get(prevRoomId);
    if (prevRoom) {
      prevRoom.spectatorCount = Math.max(0, prevRoom.spectatorCount - 1);
      socket.leave(prevRoomId);
      this.emitRoom(prevRoom);
    }
  }

  private attachSpectator(socket: Socket, room: OnlineRoom): void {
    this.detachSpectator(socket, room.id);
    socket.join(room.id);
    if (socket.data.spectatorRoom !== room.id) {
      room.spectatorCount += 1;
      socket.data.spectatorRoom = room.id;
    }
  }

  private syncSocketToRoom(socket: Socket, room: OnlineRoom, token?: string): void {
    socket.join(room.id);
    const player = token ? this.findPlayer(room, token) : undefined;
    if (player) {
      player.socketId = socket.id;
      player.connected = true;
      const disconnectKey = `${room.id}:${player.token}`;
      const deadline = this.disconnectDeadlines.get(disconnectKey);
      if (deadline) clearTimeout(deadline);
      this.disconnectDeadlines.delete(disconnectKey);
      if (room.status === 'playing') this.startClock(room);
      this.store.scheduleSave();
    }
  }

  private saveOnlineRecord(room: OnlineRoom, result: GameResult): void {
    const recordBase: GameRecord = {
      id: `online-${room.gameId}`,
      mode: 'online',
      createdAt: room.gameStartedAt ?? room.createdAt,
      updatedAt: Date.now(),
      redName: room.players.find((player) => player.color === 'red')?.name ?? 'Red',
      blackName: room.players.find((player) => player.color === 'black')?.name ?? 'Black',
      initialBoard: createInitialBoard(),
      initialTurn: 'red',
      history: room.game.history,
      result,
      timeControl: { initial: room.timeLimit, increment: room.increment }
    };
    room.players.forEach((player) => {
      this.store.storeRecord(player.token, { ...recordBase, playerColor: player.color });
    });
  }

  private finishRoom(room: OnlineRoom, result: GameResult): void {
    if (room.status === 'ended') return;
    room.status = 'ended';
    room.game.status = 'ended';
    room.game.result = result;
    const timer = this.timers.get(room.id);
    if (timer) clearInterval(timer);
    this.timers.delete(room.id);
    this.pendingUndo.delete(room.id);
    this.pendingDraw.delete(room.id);
    this.saveOnlineRecord(room, result);
    this.emitRoom(room);
    this.io.to(room.id).emit('game_over', result);
  }

  private startClock(room: OnlineRoom): void {
    if (room.timeLimit <= 0 || this.timers.has(room.id)) return;
    let ticks = 0;
    const timer = setInterval(() => {
      if (room.status !== 'playing') return;
      const active = room.players.find((player) => player.color === room.game.turn);
      if (!active) return;
      active.timeLeft = Math.max(0, active.timeLeft - 1);
      ticks += 1;
      if (ticks % 15 === 0) this.store.scheduleSave();
      this.io.to(room.id).emit('clock_tick', { players: this.publicRoom(room).players, turn: room.game.turn });
      if (active.timeLeft === 0) {
        const winner = active.color === 'red' ? 'black' : 'red';
        this.finishRoom(room, { winner, winnerColor: winner, reason: 'timeout' });
      }
    }, 1000);
    this.timers.set(room.id, timer);
  }

  private roomForSocket(socket: Socket): OnlineRoom | undefined {
    for (const room of this.rooms.values()) {
      if (room.players.some((player) => player.socketId === socket.id)) return room;
    }
    return undefined;
  }

  private beginPlaying(room: OnlineRoom): void {
    if (room.players.length !== 2) return;
    room.status = 'playing';
    room.game = createGameSnapshot();
    room.gameId = randomUUID();
    room.gameStartedAt = Date.now();
    room.rematchVotes = [];
    room.players.forEach((player) => {
      player.timeLeft = room.timeLimit;
    });
    this.startClock(room);
    this.emitRoom(room);
    this.store.scheduleSave();
  }

  private createRoomForSocket(
    socket: Socket,
    input: Record<string, unknown>,
    callback?: (result: OnlineActionResult) => void
  ): void {
    if (!this.limiter.allow(`${socket.id}:create`, 10, 60_000)) {
      reply(callback, { success: false, error: 'RATE_LIMITED' });
      return;
    }
    const token = validToken(input.token);
    if (!token) {
      reply(callback, { success: false, error: 'INVALID_TOKEN' });
      return;
    }
    const activeHosted = [...this.rooms.values()].filter(
      (candidate) => candidate.hostToken === token && candidate.status !== 'ended'
    ).length;
    if (activeHosted >= MAX_ACTIVE_ROOMS_PER_HOST) {
      reply(callback, { success: false, error: 'TOO_MANY_ROOMS' });
      return;
    }
    const name = cleanName(input.name, 'Player 1');
    const color = input.color === 'black' ? 'black' : 'red';
    const timeLimit = Math.max(0, Math.min(3600, Number(input.timeLimit) || 0));
    const increment = Math.max(0, Math.min(60, Number(input.increment) || 0));
    const visibility = input.visibility === 'private' ? 'private' : 'public';
    const password = typeof input.password === 'string' ? input.password.trim().slice(0, 20) : '';
    const passwordHash = visibility === 'private' && password.length >= 4 ? hashPassword(password) : undefined;
    const profile = this.store.ensureProfile(token, name);
    const roomId = this.createRoomId();
    const player: OnlinePlayer = {
      token,
      socketId: socket.id,
      name,
      color,
      connected: true,
      timeLeft: timeLimit
    };
    const room: OnlineRoom = {
      id: roomId,
      hostToken: token,
      players: [player],
      spectatorCount: 0,
      status: 'waiting',
      game: createGameSnapshot(),
      gameId: randomUUID(),
      gameStartedAt: undefined,
      timeLimit,
      increment,
      visibility,
      passwordHash,
      createdAt: Date.now(),
      rematchVotes: []
    };
    this.rooms.set(roomId, room);
    this.syncSocketToRoom(socket, room, token);
    this.store.scheduleSave();
    reply(callback, { success: true, roomId, token, role: 'player', room: this.publicRoom(room), profile });
  }

  private joinRoomForSocket(
    socket: Socket,
    room: OnlineRoom,
    input: Record<string, unknown>,
    callback?: (result: OnlineActionResult) => void
  ): void {
    if (!this.limiter.allow(`${socket.id}:join`, 20, 60_000)) {
      reply(callback, { success: false, error: 'RATE_LIMITED' });
      return;
    }
    const token = typeof input.token === 'string' ? input.token : '';
    const name = cleanName(input.name, 'Player 2');
    const existing = token ? this.findPlayer(room, token) : undefined;
    if (existing) {
      this.syncSocketToRoom(socket, room, token);
      existing.name = name || existing.name;
      const profile = this.store.ensureProfile(token, existing.name);
      reply(callback, { success: true, roomId: room.id, token, role: 'player', room: this.publicRoom(room), profile });
      this.emitRoom(room);
      return;
    }
    if (room.passwordHash) {
      const password = typeof input.password === 'string' ? input.password : '';
      if (!verifyPassword(password, room.passwordHash)) {
        reply(callback, { success: false, error: 'PASSWORD_REQUIRED' });
        return;
      }
    }
    if (room.players.length >= 2) {
      this.attachSpectator(socket, room);
      reply(callback, { success: true, roomId: room.id, role: 'spectator', room: this.publicRoom(room) });
      this.emitRoom(room);
      return;
    }
    if (!validToken(token)) {
      reply(callback, { success: false, error: 'INVALID_TOKEN' });
      return;
    }
    const hostColor = room.players[0]?.color ?? 'red';
    const player: OnlinePlayer = {
      token,
      socketId: socket.id,
      name,
      color: hostColor === 'red' ? 'black' : 'red',
      connected: true,
      timeLeft: room.timeLimit
    };
    room.players.push(player);
    const profile = this.store.ensureProfile(token, name);
    this.syncSocketToRoom(socket, room, token);
    this.beginPlaying(room);
    reply(callback, { success: true, roomId: room.id, token, role: 'player', room: this.publicRoom(room), profile });
  }

  registerSocket(socket: Socket): void {
    socket.on('create_room', (input: Record<string, unknown> = {}, callback?: (result: OnlineActionResult) => void) => {
      this.createRoomForSocket(socket, input ?? {}, callback);
    });

    socket.on('join_room', (input: Record<string, unknown> = {}, callback?: (result: OnlineActionResult) => void) => {
      const code = typeof input?.roomId === 'string' ? input.roomId.trim().toUpperCase() : '';
      const room = this.rooms.get(code);
      if (!room) {
        reply(callback, { success: false, error: 'ROOM_NOT_FOUND' });
        return;
      }
      this.joinRoomForSocket(socket, room, input ?? {}, callback);
    });

    socket.on('quick_match', (input: Record<string, unknown> = {}, callback?: (result: OnlineActionResult) => void) => {
      const token = validToken(input?.token);
      if (!token) {
        reply(callback, { success: false, error: 'INVALID_TOKEN' });
        return;
      }
      const room = [...this.rooms.values()]
        .filter((candidate) => candidate.status === 'waiting' && candidate.visibility === 'public' && candidate.players.length === 1 && candidate.players[0].token !== token)
        .sort((a, b) => a.createdAt - b.createdAt)[0];
      if (room) this.joinRoomForSocket(socket, room, { ...input, token }, callback);
      else this.createRoomForSocket(socket, { ...input, visibility: 'public' }, callback);
    });

    socket.on('list_rooms', (callback?: (result: OnlineActionResult) => void) => {
      const activeRooms = [...this.rooms.values()]
        .filter((room) => room.status === 'waiting' && room.visibility === 'public')
        .map((room) => this.lobbyRoom(room))
        .sort((a, b) => b.createdAt - a.createdAt)
        .slice(0, 30);
      reply(callback, { success: true, rooms: activeRooms });
    });

    socket.on('sync_room', (input: Record<string, unknown> = {}, callback?: (result: OnlineActionResult) => void) => {
      const room = this.rooms.get(String(input?.roomId ?? '').trim().toUpperCase());
      if (!room) {
        reply(callback, { success: false, error: 'ROOM_NOT_FOUND' });
        return;
      }
      const token = typeof input?.token === 'string' ? input.token : '';
      const player = token ? this.findPlayer(room, token) : undefined;
      if (player) {
        this.syncSocketToRoom(socket, room, token);
        const profile = this.store.ensureProfile(token, player.name);
        reply(callback, { success: true, roomId: room.id, token, role: 'player', room: this.publicRoom(room), profile });
        this.emitRoom(room);
        return;
      }
      if (room.passwordHash) {
        const password = typeof input?.password === 'string' ? input.password : '';
        if (!verifyPassword(password, room.passwordHash)) {
          reply(callback, { success: false, error: 'PASSWORD_REQUIRED' });
          return;
        }
      }
      this.attachSpectator(socket, room);
      reply(callback, { success: true, roomId: room.id, role: 'spectator', room: this.publicRoom(room) });
      this.emitRoom(room);
    });

    socket.on('add_friend', (input: Record<string, unknown> = {}, callback?: (result: OnlineActionResult) => void) => {
      if (!this.limiter.allow(`${socket.id}:friend`, 15, 60_000)) {
        reply(callback, { success: false, error: 'RATE_LIMITED' });
        return;
      }
      const token = validToken(input?.token);
      const code = typeof input?.friendCode === 'string'
        ? input.friendCode
        : typeof input?.friendToken === 'string'
          ? input.friendToken
          : '';
      if (!token || !code.trim()) {
        reply(callback, { success: false, error: 'FRIEND_NOT_FOUND' });
        return;
      }
      this.store.ensureProfile(token, cleanName(input?.name, '棋手'));
      const friends = this.store.addFriend(token, code);
      if (!friends) {
        reply(callback, { success: false, error: 'FRIEND_NOT_FOUND' });
        return;
      }
      reply(callback, {
        success: true,
        profile: this.store.data.profiles[token],
        friends
      });
    });

    socket.on('remove_friend', (input: Record<string, unknown> = {}, callback?: (result: OnlineActionResult) => void) => {
      const token = validToken(input?.token);
      const code = typeof input?.friendCode === 'string'
        ? input.friendCode
        : typeof input?.friendToken === 'string'
          ? input.friendToken
          : '';
      if (!token || !code.trim()) {
        reply(callback, { success: false, error: 'INVALID_FRIEND' });
        return;
      }
      const friends = this.store.removeFriend(token, code);
      reply(callback, {
        success: true,
        profile: this.store.data.profiles[token],
        friends
      });
    });

    socket.on('sync_history', (input: Record<string, unknown> = {}, callback?: (result: OnlineActionResult) => void) => {
      const token = validToken(input?.token);
      if (!token) {
        reply(callback, { success: false, error: 'INVALID_TOKEN' });
        return;
      }
      const profile = this.store.ensureProfile(token, cleanName(input?.name, '棋手'));
      reply(callback, {
        success: true,
        records: this.store.data.records[token] ?? [],
        profile,
        friends: this.store.getPublicFriends(token)
      });
    });

    socket.on('delete_history', (input: Record<string, unknown> = {}, callback?: (result: OnlineActionResult) => void) => {
      const token = validToken(input?.token);
      const recordId = typeof input?.recordId === 'string' ? input.recordId : '';
      if (!token || !recordId) {
        reply(callback, { success: false, error: 'INVALID_RECORD' });
        return;
      }
      const { records, profile } = this.store.deleteRecord(token, recordId);
      reply(callback, { success: true, records, profile });
    });

    socket.on('clear_history', (input: Record<string, unknown> = {}, callback?: (result: OnlineActionResult) => void) => {
      const token = validToken(input?.token);
      if (!token) {
        reply(callback, { success: false, error: 'INVALID_TOKEN' });
        return;
      }
      const { records, profile } = this.store.clearRecords(token);
      reply(callback, { success: true, records, profile });
    });

    socket.on('save_history', (input: Record<string, unknown> = {}, callback?: (result: OnlineActionResult) => void) => {
      if (!this.limiter.allow(`${socket.id}:save_history`, 30, 60_000)) {
        reply(callback, { success: false, error: 'RATE_LIMITED' });
        return;
      }
      const token = validToken(input?.token);
      const record = validateIncomingRecord(input?.record);
      if (!token || !record) {
        reply(callback, { success: false, error: 'INVALID_RECORD' });
        return;
      }
      this.store.storeRecord(token, record);
      reply(callback, { success: true, records: this.store.data.records[token] ?? [], profile: this.store.data.profiles[token] });
    });

    socket.on('move', (input: Record<string, unknown> = {}, callback?: (result: { success: boolean; error?: string }) => void) => {
      const room = this.rooms.get(String(input?.roomId ?? '').trim().toUpperCase());
      if (!room || room.status !== 'playing') {
        reply(callback, { success: false, error: 'ROOM_NOT_PLAYING' });
        return;
      }
      const player = this.ownedPlayer(room, socket, String(input?.token ?? ''));
      const from = input?.from as Position;
      const to = input?.to as Position;
      if (!player || player.color !== room.game.turn) {
        reply(callback, { success: false, error: 'NOT_YOUR_TURN' });
        return;
      }
      try {
        const result = applyMoveToSnapshot(room.game, from, to);
        player.timeLeft += room.increment;
        room.game = result.snapshot;
        this.store.scheduleSave();
        reply(callback, { success: true });
        this.io.to(room.id).emit('game_moved', { room: this.publicRoom(room), move: result.move });
        if (room.game.status === 'ended' && room.game.result) this.finishRoom(room, room.game.result);
      } catch (error) {
        reply(callback, { success: false, error: error instanceof Error ? error.message : 'ILLEGAL_MOVE' });
      }
    });

    socket.on('request_undo', (input: Record<string, unknown> = {}) => {
      const room = this.rooms.get(String(input?.roomId ?? '').trim().toUpperCase());
      if (!room || room.status !== 'playing') return;
      const player = this.ownedPlayer(room, socket, String(input?.token ?? ''));
      if (!player) return;
      this.pendingUndo.set(room.id, player.token);
      socket.to(room.id).emit('undo_requested', { fromToken: player.color, color: player.color });
    });

    socket.on('respond_undo', (input: Record<string, unknown> = {}) => {
      const room = this.rooms.get(String(input?.roomId ?? '').trim().toUpperCase());
      if (!room || room.status !== 'playing') return;
      const player = this.ownedPlayer(room, socket, String(input?.token ?? ''));
      const requesterToken = this.pendingUndo.get(room.id);
      if (!player || !requesterToken || requesterToken === player.token) return;
      this.pendingUndo.delete(room.id);
      if (!input?.accept) {
        this.io.to(room.id).emit('undo_declined');
        return;
      }
      if (room.game.history.length === 0) return;
      const history = room.game.history.slice(0, -1);
      let rebuilt = createGameSnapshot();
      for (const move of history) rebuilt = applyMoveToSnapshot(rebuilt, move.from, move.to).snapshot;
      room.game = rebuilt;
      this.store.scheduleSave();
      this.emitRoom(room);
      this.io.to(room.id).emit('undo_applied');
    });

    socket.on('request_draw', (input: Record<string, unknown> = {}) => {
      const room = this.rooms.get(String(input?.roomId ?? '').trim().toUpperCase());
      if (!room || room.status !== 'playing') return;
      const player = this.ownedPlayer(room, socket, String(input?.token ?? ''));
      if (!player) return;
      this.pendingDraw.set(room.id, player.token);
      socket.to(room.id).emit('draw_requested', { fromToken: player.color, color: player.color });
    });

    socket.on('respond_draw', (input: Record<string, unknown> = {}) => {
      const room = this.rooms.get(String(input?.roomId ?? '').trim().toUpperCase());
      if (!room || room.status !== 'playing') return;
      const player = this.ownedPlayer(room, socket, String(input?.token ?? ''));
      const requesterToken = this.pendingDraw.get(room.id);
      if (!player || !requesterToken || requesterToken === player.token) return;
      this.pendingDraw.delete(room.id);
      if (input?.accept) {
        room.game = endByAgreement(room.game);
        this.finishRoom(room, room.game.result!);
      } else {
        this.io.to(room.id).emit('draw_declined');
      }
    });

    socket.on('resign', (input: Record<string, unknown> = {}) => {
      const room = this.rooms.get(String(input?.roomId ?? '').trim().toUpperCase());
      if (!room || room.status !== 'playing') return;
      const player = this.ownedPlayer(room, socket, String(input?.token ?? ''));
      if (!player) return;
      room.game = endByResignation(room.game, player.color);
      this.finishRoom(room, room.game.result!);
    });

    socket.on('request_rematch', (input: Record<string, unknown> = {}) => {
      const room = this.rooms.get(String(input?.roomId ?? '').trim().toUpperCase());
      if (!room) return;
      const player = this.ownedPlayer(room, socket, String(input?.token ?? ''));
      if (!player) return;
      if (!room.rematchVotes.includes(player.color)) room.rematchVotes.push(player.color);
      if (room.rematchVotes.length === 2) this.beginPlaying(room);
      else this.emitRoom(room);
    });

    socket.on('mute_player', (input: Record<string, unknown> = {}) => {
      const room = this.rooms.get(String(input?.roomId ?? '').trim().toUpperCase());
      if (!room) return;
      const host = this.ownedPlayer(room, socket, String(input?.token ?? ''));
      if (!host || host.token !== room.hostToken) return;
      const target = room.players.find((player) => player.color === input?.color && player !== host);
      if (!target) return;
      target.muted = Boolean(input?.muted);
      this.emitRoom(room);
    });

    socket.on('report_chat', (input: Record<string, unknown> = {}, callback?: (result: OnlineActionResult) => void) => {
      const room = this.rooms.get(String(input?.roomId ?? '').trim().toUpperCase());
      const message = input?.message as ChatMessage | undefined;
      if (!room || !message || !socket.rooms.has(room.id)) {
        reply(callback, { success: false, error: 'INVALID_REPORT' });
        return;
      }
      const reporter = this.findPlayer(room, String(input?.token ?? ''));
      this.store.addReport({
        id: randomUUID(),
        roomId: room.id,
        reporterName: reporter?.name ?? 'Spectator',
        message: { ...message, text: String(message.text ?? '').slice(0, 120) },
        createdAt: Date.now()
      });
      reply(callback, { success: true });
    });

    socket.on('send_chat', (input: Record<string, unknown> = {}) => {
      const room = this.rooms.get(String(input?.roomId ?? '').trim().toUpperCase());
      if (!room || !socket.rooms.has(room.id)) return;
      const now = Date.now();
      if (!this.limiter.allow(`${socket.id}:chat`, 6, 10_000, now)) {
        socket.emit('chat_blocked', { reason: 'RATE_LIMIT' });
        return;
      }
      const player = this.findPlayer(room, String(input?.token ?? ''));
      if (player?.muted) {
        socket.emit('chat_blocked', { reason: 'MUTED' });
        return;
      }
      const text = typeof input?.text === 'string' ? input.text.trim().slice(0, 120) : '';
      if (!text) return;
      const message: ChatMessage = {
        id: randomUUID(),
        senderId: player?.color ?? socket.id,
        senderName: player?.name ?? 'Spectator',
        text,
        timestamp: now
      };
      this.io.to(room.id).emit('chat_message', message);
    });

    socket.on('leave_room', (input: Record<string, unknown> = {}) => {
      const room = this.rooms.get(String(input?.roomId ?? '').trim().toUpperCase());
      if (!room) return;
      const player = this.ownedPlayer(room, socket, String(input?.token ?? ''));
      if (player) {
        if (room.status === 'playing') {
          room.game = endByResignation(room.game, player.color);
          this.finishRoom(room, room.game.result!);
        }
        player.connected = false;
        this.store.scheduleSave();
        socket.leave(room.id);
        this.emitRoom(room);
      } else if (socket.data.spectatorRoom === room.id) {
        this.detachSpectator(socket);
      }
    });

    socket.on('disconnect', () => {
      const room = this.roomForSocket(socket);
      if (room) {
        const player = room.players.find((candidate) => candidate.socketId === socket.id);
        if (player) {
          player.connected = false;
          this.store.scheduleSave();
          this.emitRoom(room);
          if (room.status === 'playing') {
            const key = `${room.id}:${player.token}`;
            const existing = this.disconnectDeadlines.get(key);
            if (existing) clearTimeout(existing);
            const deadline = setTimeout(() => {
              this.disconnectDeadlines.delete(key);
              if (room.status === 'playing' && !player.connected) {
                room.game = endByResignation(room.game, player.color);
                const winner = player.color === 'red' ? 'black' : 'red';
                this.finishRoom(room, { winner, winnerColor: winner, reason: 'disconnect' });
              }
            }, 30_000);
            this.disconnectDeadlines.set(key, deadline);
          }
        }
      }
      this.detachSpectator(socket);
      this.limiter.clearByPrefix(`${socket.id}:`);
    });
  }

  private pruneExpiredRooms(): void {
    const now = Date.now();
    let changed = false;
    for (const [roomId, room] of this.rooms) {
      const age = now - room.createdAt;
      const everyoneAway = room.players.every((player) => !player.connected);
      if (age > 6 * 60 * 60 * 1000 || (everyoneAway && age > 20 * 60 * 1000)) {
        const timer = this.timers.get(roomId);
        if (timer) clearInterval(timer);
        this.timers.delete(roomId);
        this.pendingUndo.delete(roomId);
        this.pendingDraw.delete(roomId);
        this.rooms.delete(roomId);
        changed = true;
      }
    }
    if (changed) this.store.scheduleSave();
  }

  dispose(): void {
    clearInterval(this.cleanupTimer);
    for (const timer of this.timers.values()) clearInterval(timer);
    for (const timer of this.disconnectDeadlines.values()) clearTimeout(timer);
    this.timers.clear();
    this.disconnectDeadlines.clear();
  }
}
