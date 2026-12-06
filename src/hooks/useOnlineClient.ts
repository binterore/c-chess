import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  ChatMessage,
  GameMode,
  GameRecord,
  GameSnapshot,
  LobbyRoom,
  Move,
  OnlineActionResult,
  PieceColor,
  PlayerProfile,
  Position,
  PublicOnlineRoom
} from '../types/chess';
import type { OnlineSetup } from '../components/SetupPanel';
import {
  clearOnlineSession,
  getPlayerToken,
  getSocket,
  loadOnlineSession,
  saveOnlineSession
} from '../services/socket';
import { loadGameRecords } from '../services/storage';
import { soundManager } from '../audio/soundManager';
import { copy } from '../i18n';

interface UseOnlineClientParams {
  playerName: string;
  screen: 'home' | 'game';
  modeRef: React.MutableRefObject<GameMode>;
  snapshotRef: React.MutableRefObject<GameSnapshot>;
  playerColorRef: React.MutableRefObject<PieceColor>;
  isAnimatingRef: React.MutableRefObject<boolean>;
  replaceSnapshot: (snapshot: GameSnapshot) => void;
  clearSelection: () => void;
  startVisual: (move: Move) => { id: number };
  showToast: (message: string) => void;
  onEnterRoom: (response: OnlineActionResult, fallbackToken: string, fallbackName: string) => void;
  onRoomStateSync: (room: PublicOnlineRoom, me: PublicOnlineRoom['players'][number] | undefined) => void;
  onIncomingPrompt: (type: 'incoming-undo' | 'incoming-draw') => void;
  onHistorySynced: (records: GameRecord[], profile?: PlayerProfile) => void;
}

export function useOnlineClient({
  playerName,
  screen,
  modeRef,
  snapshotRef,
  playerColorRef,
  isAnimatingRef,
  replaceSnapshot,
  clearSelection,
  startVisual,
  showToast,
  onEnterRoom,
  onRoomStateSync,
  onIncomingPrompt,
  onHistorySynced
}: UseOnlineClientParams) {
  const [onlineRoom, setOnlineRoom] = useState<PublicOnlineRoom | null>(null);
  const [myToken, setMyToken] = useState<string | null>(null);
  const [connected, setConnected] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [lobbyRooms, setLobbyRooms] = useState<LobbyRoom[]>([]);
  const [lobbyLoading, setLobbyLoading] = useState(false);
  const [friends, setFriends] = useState<PlayerProfile[]>([]);
  const [isSpectator, setIsSpectator] = useState(false);

  const roomRef = useRef<PublicOnlineRoom | null>(onlineRoom);
  roomRef.current = onlineRoom;
  const tokenRef = useRef<string | null>(myToken);
  tokenRef.current = myToken;
  const pendingOnlineMove = useRef<{ from: Position; to: Position; before: GameSnapshot; visualId: number } | null>(null);

  const applyEnteredRoom = useCallback((response: OnlineActionResult, fallbackToken: string, fallbackName: string) => {
    if (!response.success || !response.room) return;
    const token = response.token ?? fallbackToken;
    setIsSpectator(response.role === 'spectator');
    setMyToken(token);
    tokenRef.current = token;
    setOnlineRoom(response.room);
    roomRef.current = response.room;
    setMessages([]);
    onEnterRoom(response, token, fallbackName);
  }, [onEnterRoom]);

  const refreshLobby = useCallback(() => {
    const socket = getSocket();
    setLobbyLoading(true);
    socket.timeout(5000).emit('list_rooms', (error: Error | null, response: OnlineActionResult) => {
      setLobbyLoading(false);
      if (!error && response?.success) setLobbyRooms(response.rooms ?? []);
    });
  }, []);

  const createOnlineRoom = useCallback((options: OnlineSetup) => {
    const socket = getSocket();
    const token = getPlayerToken();
    socket.timeout(6000).emit('create_room', {
      name: options.name,
      color: options.color === 'random' ? (Math.random() > 0.5 ? 'red' : 'black') : options.color,
      timeLimit: options.timeLimit,
      increment: options.increment,
      visibility: options.visibility ?? 'public',
      password: options.password,
      token
    }, (error: Error | null, response: OnlineActionResult) => {
      if (error || !response?.success || !response.room) {
        showToast(copy.online.createFailed);
        return;
      }
      applyEnteredRoom(response, token, options.name);
    });
  }, [applyEnteredRoom, showToast]);

  const joinOnlineRoom = useCallback((roomId: string, name: string, password?: string) => {
    const socket = getSocket();
    const token = getPlayerToken();
    socket.timeout(6000).emit('join_room', { roomId: roomId.toUpperCase(), name, token, password }, (error: Error | null, response: OnlineActionResult) => {
      if (error || !response?.success || !response.room) {
        showToast(response?.error === 'ROOM_NOT_FOUND' ? copy.online.roomNotFound : copy.online.joinFailed);
        return;
      }
      applyEnteredRoom(response, token, name);
    });
  }, [applyEnteredRoom, showToast]);

  const quickMatch = useCallback((options: OnlineSetup) => {
    const socket = getSocket();
    const token = getPlayerToken();
    socket.timeout(8000).emit('quick_match', {
      name: options.name,
      color: options.color === 'random' ? (Math.random() > 0.5 ? 'red' : 'black') : options.color,
      timeLimit: options.timeLimit,
      increment: options.increment,
      token
    }, (error: Error | null, response: OnlineActionResult) => {
      if (error || !response?.success || !response.room) {
        showToast('匹配失败，请稍后重试');
        return;
      }
      applyEnteredRoom(response, token, options.name);
      showToast(response.room.status === 'playing' ? '匹配成功，棋局开始' : '已创建公开房，等待对手');
    });
  }, [applyEnteredRoom, showToast]);

  const addFriend = useCallback((friendCode: string) => {
    getSocket().timeout(5000).emit('add_friend', { token: getPlayerToken(), friendCode }, (error: Error | null, response: OnlineActionResult) => {
      if (!error && response?.success) {
        setFriends(response.friends ?? []);
        showToast('好友已添加，双方会自动同步');
      } else {
        showToast('未找到该棋手，请检查好友码');
      }
    });
  }, [showToast]);

  const removeFriend = useCallback((friendCode: string) => {
    getSocket().emit('remove_friend', { token: getPlayerToken(), friendCode }, (response: OnlineActionResult) => {
      if (response?.success) setFriends(response.friends ?? []);
    });
  }, []);

  const muteOnlinePlayer = useCallback((color: PieceColor, muted: boolean) => {
    if (modeRef.current === 'online' && roomRef.current && tokenRef.current) {
      getSocket().emit('mute_player', { roomId: roomRef.current.id, token: tokenRef.current, color, muted });
      showToast(muted ? '已禁言对方聊天' : '已解除对方禁言');
    }
  }, [modeRef, showToast]);

  const reportChatMessage = useCallback((message: ChatMessage) => {
    if (modeRef.current !== 'online' || !roomRef.current) return;
    getSocket().timeout(5000).emit('report_chat', { roomId: roomRef.current.id, token: tokenRef.current ?? undefined, message }, (error: Error | null, response: OnlineActionResult) => {
      showToast(!error && response?.success ? '举报已提交' : '举报提交失败');
    });
  }, [modeRef, showToast]);

  const sendChat = useCallback((text: string) => {
    if (modeRef.current === 'online' && roomRef.current && tokenRef.current) {
      getSocket().emit('send_chat', { roomId: roomRef.current.id, text, token: tokenRef.current });
    }
  }, [modeRef]);

  useEffect(() => {
    const applyRoom = (room: PublicOnlineRoom) => {
      roomRef.current = room;
      setOnlineRoom(room);
      const socket = getSocket();
      const me = room.players.find((player) => player.socketId === socket.id);
      if (modeRef.current === 'online' || screen === 'game') setIsSpectator(!me);
      if (!isAnimatingRef.current || room.game.history.length > snapshotRef.current.history.length) {
        replaceSnapshot(room.game);
      }
      onRoomStateSync(room, me);
      if (modeRef.current === 'online') {
        saveOnlineSession({
          roomId: room.id,
          token: tokenRef.current ?? getPlayerToken(),
          role: me ? 'player' : 'spectator',
          playerName: me?.name ?? playerName
        });
      }
    };

    const socket = getSocket();
    const syncHistory = () => {
      socket.emit('sync_history', { token: getPlayerToken(), name: playerName }, (response: OnlineActionResult) => {
        if (!response?.success) return;
        const serverRecords = response.records ?? [];
        const serverIds = new Set(serverRecords.map((record) => record.id));
        for (const record of loadGameRecords()) {
          if (!serverIds.has(record.id) && record.mode !== 'online') {
            socket.emit('save_history', { token: getPlayerToken(), record });
          }
        }
        setFriends(response.friends ?? []);
        onHistorySynced(serverRecords, response.profile);
      });
    };

    setConnected(socket.connected);
    const onConnect = () => {
      setConnected(true);
      const saved = loadOnlineSession();
      const requestedRoom = new URLSearchParams(window.location.search).get('room')?.toUpperCase();
      const session = roomRef.current && tokenRef.current
        ? { roomId: roomRef.current.id, token: tokenRef.current, role: modeRef.current === 'online' ? 'player' as const : 'spectator' as const, playerName, savedAt: Date.now() }
        : saved && (!requestedRoom || requestedRoom === saved.roomId) ? saved : null;
      if (session) {
        socket.emit('sync_room', { roomId: session.roomId, token: session.token }, (response: OnlineActionResult) => {
          if (response?.success && response.room) {
            if (roomRef.current?.id === response.room.id) applyRoom(response.room);
            else applyEnteredRoom(response, session.token, session.playerName);
          } else {
            clearOnlineSession();
          }
        });
      }
      syncHistory();
    };
    const onDisconnect = () => setConnected(false);
    const onConnectError = () => setConnected(false);
    const onRoomUpdated = (room: PublicOnlineRoom) => applyRoom(room);
    const onGameMoved = ({ room, move }: { room: PublicOnlineRoom; move: Move }) => {
      roomRef.current = room;
      setOnlineRoom(room);
      const pending = pendingOnlineMove.current;
      const isOwnOptimistic =
        pending &&
        pending.from[0] === move.from[0] &&
        pending.from[1] === move.from[1] &&
        pending.to[0] === move.to[0] &&
        pending.to[1] === move.to[1] &&
        move.piece.color === playerColorRef.current;
      replaceSnapshot(room.game);
      pendingOnlineMove.current = null;
      if (!isOwnOptimistic) {
        clearSelection();
        startVisual(move);
        soundManager.move(move);
      }
    };
    const onClockTick = ({ players }: { players: PublicOnlineRoom['players'] }) => {
      setOnlineRoom((current) => (current ? { ...current, players } : current));
    };
    const onUndoRequested = () => onIncomingPrompt('incoming-undo');
    const onDrawRequested = () => onIncomingPrompt('incoming-draw');
    const onUndoDeclined = () => showToast(copy.game.undoDeclined);
    const onDrawDeclined = () => showToast(copy.game.drawDeclined);
    const onUndoApplied = () => {
      clearSelection();
      showToast(copy.game.undo);
    };
    const onChatMessage = (message: ChatMessage) => setMessages((current) => [...current, message].slice(-30));
    const onChatBlocked = ({ reason }: { reason: string }) =>
      showToast(reason === 'MUTED' ? '你已被房主禁言' : '发送太快，请稍后再试');
    const onGameOver = () => window.setTimeout(syncHistory, 350);

    socket.on('connect', onConnect);
    socket.on('disconnect', onDisconnect);
    socket.on('connect_error', onConnectError);
    socket.on('room_updated', onRoomUpdated);
    socket.on('game_moved', onGameMoved);
    socket.on('clock_tick', onClockTick);
    socket.on('undo_requested', onUndoRequested);
    socket.on('draw_requested', onDrawRequested);
    socket.on('undo_declined', onUndoDeclined);
    socket.on('draw_declined', onDrawDeclined);
    socket.on('undo_applied', onUndoApplied);
    socket.on('chat_message', onChatMessage);
    socket.on('chat_blocked', onChatBlocked);
    socket.on('game_over', onGameOver);
    if (socket.connected) onConnect();

    return () => {
      socket.off('connect', onConnect);
      socket.off('disconnect', onDisconnect);
      socket.off('connect_error', onConnectError);
      socket.off('room_updated', onRoomUpdated);
      socket.off('game_moved', onGameMoved);
      socket.off('clock_tick', onClockTick);
      socket.off('undo_requested', onUndoRequested);
      socket.off('draw_requested', onDrawRequested);
      socket.off('undo_declined', onUndoDeclined);
      socket.off('draw_declined', onDrawDeclined);
      socket.off('undo_applied', onUndoApplied);
      socket.off('chat_message', onChatMessage);
      socket.off('chat_blocked', onChatBlocked);
      socket.off('game_over', onGameOver);
    };
  }, [
    applyEnteredRoom,
    clearSelection,
    isAnimatingRef,
    modeRef,
    onHistorySynced,
    onIncomingPrompt,
    onRoomStateSync,
    playerColorRef,
    playerName,
    replaceSnapshot,
    screen,
    showToast,
    snapshotRef,
    startVisual
  ]);

  return {
    onlineRoom,
    setOnlineRoom,
    roomRef,
    myToken,
    setMyToken,
    tokenRef,
    connected,
    messages,
    setMessages,
    lobbyRooms,
    lobbyLoading,
    friends,
    isSpectator,
    setIsSpectator,
    pendingOnlineMove,
    refreshLobby,
    createOnlineRoom,
    joinOnlineRoom,
    quickMatch,
    addFriend,
    removeFriend,
    muteOnlinePlayer,
    reportChatMessage,
    sendChat
  };
}
