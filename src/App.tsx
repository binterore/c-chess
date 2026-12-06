import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  AiLevel,
  BoardState,
  EffectIntensity,
  GameMode,
  GameRecord,
  GameSnapshot,
  Move,
  OnlineActionResult,
  PieceColor,
  Position,
  PublicOnlineRoom,
  TimeControl,
  VisualMove
} from './types/chess';
import {
  applyMoveToSnapshot,
  createGameSnapshot,
  endByResignation,
  endByTimeout,
  replayMoves
} from './engine/game';
import {
  cloneBoard,
  createInitialBoard,
  findGeneral,
  getLegalMoves,
  isInCheck,
  positionKey
} from './engine/rules';
import { endgames, getEndgameBoard, getPuzzleLine, type Endgame } from './engine/endgames';
import { HomeScreen } from './components/HomeScreen';
import { SetupPanel, type SetupKind } from './components/SetupPanel';
import { ChessBoard, type ChessBoardHandle } from './components/ChessBoard';
import { GameInterface } from './components/GameInterface';
import { HandoffDialog, PromptDialog, ResultOverlay, SettingsDialog, Toast } from './components/Overlays';
import { ArchivePanel } from './components/ArchivePanel';
import { BoardEditor } from './components/BoardEditor';
import { RulesGuide } from './components/RulesGuide';
import { AnalysisPanel } from './components/AnalysisPanel';
import { ReplayBar } from './components/ReplayBar';
import { PuzzleReviewPanel } from './components/PuzzleReviewPanel';
import { GameAnalysisPanel } from './components/GameAnalysisPanel';
import { CollectionPanel } from './components/CollectionPanel';
import { soundManager } from './audio/soundManager';
import { clearOnlineSession, getPlayerName, getSocket, saveOnlineSession } from './services/socket';
import { usePreferences } from './hooks/usePreferences';
import { useArchive } from './hooks/useArchive';
import { useGameWorkers } from './hooks/useGameWorkers';
import { useOnlineClient } from './hooks/useOnlineClient';
import { copy } from './i18n';
import { PIECE_GLYPHS } from './i18n/chess';

const ShareRoomDialog = lazy(() =>
  import('./components/ShareRoomDialog').then((module) => ({ default: module.ShareRoomDialog }))
);

type Screen = 'home' | 'game';
type PromptType = 'leave' | 'resign' | 'undo' | 'restart' | 'incoming-draw' | 'incoming-undo';

interface PromptState {
  type: PromptType;
}

interface GameMeta {
  id: string;
  mode: GameMode;
  initialBoard: BoardState;
  initialTurn: PieceColor;
  createdAt: number;
  redName: string;
  blackName: string;
  playerColor?: PieceColor;
  timeControl?: TimeControl;
  puzzleId?: string;
  dailyDate?: string;
  roomId?: string;
}

const PIECE_RULE_TEXT: Record<string, string> = {
  general: '九宫内一步；双方将帅不可无子照面',
  advisor: '九宫内斜走一步',
  elephant: '走田字，不可塞象眼或过河',
  horse: '走日字，马腿有子时不能走',
  chariot: '横直任意步，不能越子',
  cannon: '移动如车，吃子时恰好隔一子',
  soldier: '向前一步，过河后可横行，不可后退'
};

const SPEED: Record<string, number> = {
  general: 300,
  advisor: 280,
  elephant: 300,
  horse: 340,
  chariot: 260,
  cannon: 320,
  soldier: 260
};

function makeGameId(): string {
  return typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `game-${Date.now()}`;
}

function recordFromSnapshot(snapshot: GameSnapshot, meta: GameMeta): GameRecord {
  return {
    id: meta.id,
    mode: meta.mode,
    createdAt: meta.createdAt,
    updatedAt: Date.now(),
    redName: meta.redName,
    blackName: meta.blackName,
    playerColor: meta.playerColor,
    initialBoard: cloneBoard(meta.initialBoard),
    initialTurn: meta.initialTurn,
    history: snapshot.history,
    result: snapshot.result,
    timeControl: meta.timeControl,
    puzzleId: meta.puzzleId,
    dailyDate: meta.dailyDate
  };
}

function makeVisual(move: Move, intensity: EffectIntensity, counter: number): VisualMove {
  const base = SPEED[move.piece.type] ?? 300;
  const captureBonus = move.captured ? 40 : 0;
  const reduceFactor = intensity === 'off' ? 0.35 : intensity === 'reduced' ? 0.75 : 1;
  return {
    id: counter,
    move,
    duration: Math.round((base + captureBonus) * reduceFactor)
  };
}

export function App() {
  const [screen, setScreen] = useState<Screen>('home');
  const [sceneKey, setSceneKey] = useState(0);
  const [mode, setMode] = useState<GameMode>('ai');
  const [setupKind, setSetupKind] = useState<SetupKind | null>(null);
  const [snapshot, setSnapshot] = useState<GameSnapshot>(() => createGameSnapshot());
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [legalMoves, setLegalMoves] = useState<Position[]>([]);
  const [visualMove, setVisualMove] = useState<VisualMove | null>(null);
  const [isAnimating, setIsAnimating] = useState(false);
  const [playerColor, setPlayerColor] = useState<PieceColor>('red');
  const [playerName, setPlayerName] = useState(() => getPlayerName() || copy.setup.namePlaceholder);
  const [localPlayerColor, setLocalPlayerColor] = useState<PieceColor | null>(null);
  const [difficulty, setDifficulty] = useState<AiLevel>('medium');
  const [puzzle, setPuzzle] = useState<Endgame | null>(null);
  const [puzzleFailed, setPuzzleFailed] = useState(false);
  const [puzzleReviewOpen, setPuzzleReviewOpen] = useState(false);
  const [puzzleDailyDate, setPuzzleDailyDate] = useState<string | undefined>();
  const [flipped, setFlipped] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [panelOpen, setPanelOpen] = useState(() => window.innerWidth > 920);
  const [resultOpen, setResultOpen] = useState(false);
  const [victoryToken, setVictoryToken] = useState(0);
  const [victoryColor, setVictoryColor] = useState<'red' | 'black' | 'draw'>('red');
  const [prompt, setPrompt] = useState<PromptState | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [initialRoomCode, setInitialRoomCode] = useState('');
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [editorOpen, setEditorOpen] = useState(false);
  const [rulesOpen, setRulesOpen] = useState(false);
  const [collectionOpen, setCollectionOpen] = useState(false);
  const [replayRecord, setReplayRecord] = useState<GameRecord | null>(null);
  const [replayIndex, setReplayIndex] = useState(0);
  const [shareRoomOpen, setShareRoomOpen] = useState(false);
  const [localClocks, setLocalClocks] = useState<Record<PieceColor, number> | null>(null);
  const [localTimeControl, setLocalTimeControl] = useState<TimeControl>({ initial: 0, increment: 0 });
  const [handoffColor, setHandoffColor] = useState<PieceColor | null>(null);

  const snapshotRef = useRef(snapshot);
  snapshotRef.current = snapshot;
  const selectedRef = useRef(selectedId);
  selectedRef.current = selectedId;
  const legalMovesRef = useRef(legalMoves);
  legalMovesRef.current = legalMoves;
  const modeRef = useRef(mode);
  modeRef.current = mode;
  const playerColorRef = useRef(playerColor);
  playerColorRef.current = playerColor;
  const isAnimatingRef = useRef(isAnimating);
  isAnimatingRef.current = isAnimating;
  const visualRef = useRef<VisualMove | null>(visualMove);
  visualRef.current = visualMove;
  const visualSequence = useRef(0);
  const resultHandledRef = useRef('');
  const puzzleFailHandledRef = useRef('');
  const toastTimerRef = useRef<number | null>(null);
  const boardRef = useRef<ChessBoardHandle | null>(null);
  const gameMetaRef = useRef<GameMeta | null>(null);
  const handoffRef = useRef<PieceColor | null>(handoffColor);
  handoffRef.current = handoffColor;
  const localClocksRef = useRef<Record<PieceColor, number> | null>(localClocks);
  localClocksRef.current = localClocks;
  const homeBoard = useMemo(() => createInitialBoard(), []);

  const showToast = useCallback((message: string) => {
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    setToast(message);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 2600);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    };
  }, []);

  const preferences = usePreferences();
  const archive = useArchive(showToast);
  const workers = useGameWorkers(showToast);

  const replaceSnapshot = useCallback((next: GameSnapshot) => {
    snapshotRef.current = next;
    setSnapshot(next);
    workers.setAnalysis(null);
  }, [workers.setAnalysis]);

  const clearSelection = useCallback(() => {
    setSelectedId(null);
    setLegalMoves([]);
  }, []);

  const startVisual = useCallback((move: Move) => {
    visualSequence.current += 1;
    const visual = makeVisual(move, preferences.intensity, visualSequence.current);
    visualRef.current = visual;
    setVisualMove(visual);
    setIsAnimating(true);
    return visual;
  }, [preferences.intensity]);

  // Ref for online reset callback to break circular hook dependency cleanly
  const onlineResetRef = useRef<() => void>(() => undefined);

  const resetVisualState = useCallback(() => {
    workers.terminateAllWorkers();
    onlineResetRef.current();
    visualRef.current = null;
    isAnimatingRef.current = false;
    setVisualMove(null);
    setIsAnimating(false);
    setResultOpen(false);
    setPuzzleFailed(false);
    setPuzzleReviewOpen(false);
    setHandoffColor(null);
    setReplayRecord(null);
    setReplayIndex(0);
    setShareRoomOpen(false);
    clearSelection();
    boardRef.current?.setCinematicEnding(false);
    boardRef.current?.clearHint();
    setSceneKey((key) => key + 1);
  }, [clearSelection, workers.terminateAllWorkers]);

  const enterOnlineRoom = useCallback((response: OnlineActionResult, fallbackToken: string, fallbackName: string) => {
    if (!response.success || !response.room) return;
    const socket = getSocket();
    const room = response.room;
    const seat = response.role === 'player' ? room.players.find((player) => player.socketId === socket.id) : undefined;
    const color = seat?.color ?? room.hostColor;
    const redName = room.players.find((player) => player.color === 'red')?.name ?? '红方';
    const blackName = room.players.find((player) => player.color === 'black')?.name ?? '黑方';
    const token = response.token ?? fallbackToken;
    resetVisualState();
    setMode('online');
    setPlayerColor(color);
    setPlayerName(fallbackName);
    archive.updateProfileDisplayName(fallbackName);
    setLocalPlayerColor(null);
    replaceSnapshot(room.game);
    setFlipped(seat?.color === 'black');
    setPuzzle(null);
    setPuzzleFailed(false);
    setSetupKind(null);
    setScreen('game');
    setPanelOpen(window.innerWidth > 920);
    setResultOpen(false);
    resultHandledRef.current = '';
    setLocalClocks(null);
    gameMetaRef.current = {
      id: `online-${room.gameId}`,
      mode: 'online',
      initialBoard: createInitialBoard(),
      initialTurn: 'red',
      createdAt: room.gameStartedAt ?? room.createdAt,
      redName,
      blackName,
      playerColor: seat?.color,
      timeControl: { initial: room.timeLimit, increment: room.increment },
      roomId: room.id
    };
    saveOnlineSession({ roomId: room.id, token, role: response.role ?? 'spectator', playerName: fallbackName });
    const url = new URL(window.location.href);
    url.searchParams.set('room', room.id);
    window.history.replaceState({}, '', url);
  }, [archive.updateProfileDisplayName, replaceSnapshot, resetVisualState]);

  const handleRoomStateSync = useCallback((room: PublicOnlineRoom, me: PublicOnlineRoom['players'][number] | undefined) => {
    if (me) {
      playerColorRef.current = me.color;
      setPlayerColor(me.color);
    }
    if (!isAnimatingRef.current || room.game.history.length > snapshotRef.current.history.length) {
      setFlipped(me?.color === 'black');
    }
    if (gameMetaRef.current?.roomId === room.id) {
      gameMetaRef.current = {
        ...gameMetaRef.current,
        id: `online-${room.gameId}`,
        createdAt: room.gameStartedAt ?? room.createdAt,
        redName: room.players.find((player) => player.color === 'red')?.name ?? '红方',
        blackName: room.players.find((player) => player.color === 'black')?.name ?? '黑方',
        playerColor: me?.color,
        timeControl: { initial: room.timeLimit, increment: room.increment }
      };
    }
  }, []);

  const handleIncomingPrompt = useCallback((type: 'incoming-undo' | 'incoming-draw') => {
    setPrompt({ type });
  }, []);

  const online = useOnlineClient({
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
    onEnterRoom: enterOnlineRoom,
    onRoomStateSync: handleRoomStateSync,
    onIncomingPrompt: handleIncomingPrompt,
    onHistorySynced: archive.applyServerHistorySync
  });

  onlineResetRef.current = () => {
    online.pendingOnlineMove.current = null;
  };

  const applyLocalMove = useCallback((from: Position, to: Position) => {
    const current = snapshotRef.current;
    try {
      const result = applyMoveToSnapshot(current, from, to);
      if (modeRef.current === 'local' && localClocksRef.current && localTimeControl.increment > 0) {
        const mover = current.turn;
        setLocalClocks((clocks) => (clocks ? { ...clocks, [mover]: clocks[mover] + localTimeControl.increment } : clocks));
      }
      replaceSnapshot(result.snapshot);
      clearSelection();
      startVisual(result.move);
      soundManager.move(result.move);
      return result;
    } catch {
      showToast(copy.game.hintUnavailable);
      return null;
    }
  }, [clearSelection, localTimeControl.increment, replaceSnapshot, showToast, startVisual]);

  const startAiGame = useCallback((color: PieceColor, level: AiLevel, name?: string) => {
    const next = createGameSnapshot();
    resetVisualState();
    const displayName = name || playerName;
    if (name) {
      setPlayerName(name);
      archive.updateProfileDisplayName(name);
    }
    gameMetaRef.current = {
      id: makeGameId(),
      mode: 'ai',
      initialBoard: cloneBoard(next.board),
      initialTurn: next.turn,
      createdAt: Date.now(),
      redName: color === 'red' ? displayName : `AI ${copy.setup[level]}`,
      blackName: color === 'black' ? displayName : `AI ${copy.setup[level]}`,
      playerColor: color
    };
    setLocalClocks(null);
    online.setIsSpectator(false);
    setMode('ai');
    setDifficulty(level);
    setPlayerColor(color);
    setLocalPlayerColor(null);
    setPuzzle(null);
    setPuzzleFailed(false);
    online.setOnlineRoom(null);
    online.setMyToken(null);
    online.setMessages([]);
    replaceSnapshot(next);
    setFlipped(color === 'black');
    clearSelection();
    resultHandledRef.current = '';
    puzzleFailHandledRef.current = '';
    setSetupKind(null);
    setScreen('game');
    setPanelOpen(window.innerWidth > 920);
  }, [archive.updateProfileDisplayName, clearSelection, online.setIsSpectator, online.setMessages, online.setMyToken, online.setOnlineRoom, playerName, replaceSnapshot, resetVisualState]);

  const startLocalGame = useCallback((timeLimit: number, increment: number) => {
    resetVisualState();
    const next = createGameSnapshot();
    const control: TimeControl = { initial: timeLimit, increment };
    setLocalTimeControl(control);
    setLocalClocks(timeLimit > 0 ? { red: timeLimit, black: timeLimit } : null);
    gameMetaRef.current = {
      id: makeGameId(),
      mode: 'local',
      initialBoard: cloneBoard(next.board),
      initialTurn: next.turn,
      createdAt: Date.now(),
      redName: '红方',
      blackName: '黑方',
      timeControl: control
    };
    online.setIsSpectator(false);
    setMode('local');
    setPlayerColor('red');
    setLocalPlayerColor(null);
    setPuzzle(null);
    setPuzzleFailed(false);
    online.setOnlineRoom(null);
    online.setMyToken(null);
    online.setMessages([]);
    replaceSnapshot(next);
    setFlipped(false);
    resultHandledRef.current = '';
    puzzleFailHandledRef.current = '';
    setSetupKind(null);
    setScreen('game');
    setPanelOpen(window.innerWidth > 920);
  }, [online.setIsSpectator, online.setMessages, online.setMyToken, online.setOnlineRoom, replaceSnapshot, resetVisualState]);

  const startPuzzle = useCallback((game: Endgame, dailyDate?: string) => {
    resetVisualState();
    setPuzzleDailyDate(dailyDate);
    const board = getEndgameBoard(game);
    const next = createGameSnapshot(board);
    gameMetaRef.current = {
      id: makeGameId(),
      mode: 'puzzle',
      initialBoard: cloneBoard(board),
      initialTurn: next.turn,
      createdAt: Date.now(),
      redName: game.playerColor === 'red' ? playerName : '残局',
      blackName: game.playerColor === 'black' ? playerName : '残局',
      playerColor: game.playerColor,
      puzzleId: game.id,
      dailyDate
    };
    setLocalClocks(null);
    online.setIsSpectator(false);
    setMode('puzzle');
    setPuzzle(game);
    setPlayerColor(game.playerColor);
    setLocalPlayerColor(null);
    setPuzzleFailed(false);
    online.setOnlineRoom(null);
    online.setMyToken(null);
    online.setMessages([]);
    replaceSnapshot(next);
    setFlipped(game.playerColor === 'black');
    resultHandledRef.current = '';
    puzzleFailHandledRef.current = '';
    setSetupKind(null);
    setScreen('game');
    setPanelOpen(window.innerWidth > 920);
  }, [online.setIsSpectator, online.setMessages, online.setMyToken, online.setOnlineRoom, playerName, replaceSnapshot, resetVisualState]);

  const startCustomGame = useCallback((board: BoardState, turn: PieceColor) => {
    resetVisualState();
    const next = createGameSnapshot(cloneBoard(board));
    next.turn = turn;
    next.positionCounts = { [positionKey(board, turn)]: 1 };
    gameMetaRef.current = {
      id: makeGameId(),
      mode: 'ai',
      initialBoard: cloneBoard(board),
      initialTurn: turn,
      createdAt: Date.now(),
      redName: turn === 'red' ? playerName : 'AI',
      blackName: turn === 'black' ? playerName : 'AI',
      playerColor: turn
    };
    setMode('ai');
    setDifficulty('medium');
    setPlayerColor(turn);
    setLocalPlayerColor(null);
    setPuzzle(null);
    online.setOnlineRoom(null);
    online.setMyToken(null);
    setEditorOpen(false);
    setSetupKind(null);
    setFlipped(turn === 'black');
    replaceSnapshot(next);
    setScreen('game');
  }, [online.setMyToken, online.setOnlineRoom, playerName, replaceSnapshot, resetVisualState]);

  const openReplay = useCallback((record: GameRecord, index = record.history.length) => {
    if (modeRef.current === 'online' && snapshotRef.current.status === 'playing') {
      showToast('请先完成或离开当前联机对局，再打开其他棋谱');
      return;
    }
    if (modeRef.current === 'online' && online.onlineRoom && online.myToken) {
      getSocket().emit('leave_room', { roomId: online.onlineRoom.id, token: online.myToken });
    }
    resetVisualState();
    setReplayRecord(record);
    setReplayIndex(index);
    const reconstructed = replayMoves(record.initialBoard, record.history.slice(0, index), record.initialTurn);
    const snapshotAtIndex =
      index === record.history.length && record.result
        ? { ...reconstructed, status: 'ended' as const, result: record.result }
        : reconstructed;
    setMode('replay');
    setPuzzle(null);
    online.setOnlineRoom(null);
    online.setMyToken(null);
    setPlayerColor(record.playerColor ?? record.initialTurn);
    setFlipped(record.playerColor === 'black' || (!record.playerColor && record.initialTurn === 'black'));
    replaceSnapshot(snapshotAtIndex);
    gameMetaRef.current = null;
    setArchiveOpen(false);
    setScreen('game');
    setPanelOpen(window.innerWidth > 920);
  }, [online.myToken, online.onlineRoom, online.setMyToken, online.setOnlineRoom, replaceSnapshot, resetVisualState, showToast]);

  const seekReplay = useCallback((index: number) => {
    if (!replayRecord) return;
    const safeIndex = Math.max(0, Math.min(replayRecord.history.length, index));
    const reconstructed = replayMoves(replayRecord.initialBoard, replayRecord.history.slice(0, safeIndex), replayRecord.initialTurn);
    const snapshotAtIndex =
      safeIndex === replayRecord.history.length && replayRecord.result
        ? { ...reconstructed, status: 'ended' as const, result: replayRecord.result }
        : reconstructed;
    setReplayIndex(safeIndex);
    replaceSnapshot(snapshotAtIndex);
    clearSelection();
  }, [clearSelection, replaceSnapshot, replayRecord]);

  const importRecord = useCallback((record: GameRecord) => {
    archive.commitRecord(record);
    showToast(`已导入 ${record.history.length} 着棋谱`);
    openReplay(record);
  }, [archive.commitRecord, openReplay, showToast]);

  const saveCurrentGame = useCallback(() => {
    const meta = gameMetaRef.current;
    if (!meta || snapshotRef.current.history.length === 0) {
      showToast('当前还没有可保存的着法');
      return;
    }
    archive.commitRecord(recordFromSnapshot(snapshotRef.current, meta));
    showToast('当前对局已保存到棋谱库');
  }, [archive.commitRecord, showToast]);

  const startDaily = useCallback(() => {
    startPuzzle(archive.dailyPuzzle, archive.todayKey);
  }, [archive.dailyPuzzle, archive.todayKey, startPuzzle]);

  const returnHome = useCallback(() => {
    resetVisualState();
    clearOnlineSession();
    const socket = getSocket();
    if (online.onlineRoom) socket.emit('leave_room', { roomId: online.onlineRoom.id, token: online.myToken ?? undefined });
    if (typeof window !== 'undefined' && new URLSearchParams(window.location.search).has('room')) {
      window.history.replaceState({}, '', window.location.pathname);
    }
    setScreen('home');
    setSetupKind(null);
    setSettingsOpen(false);
    setResultOpen(false);
    setPrompt(null);
    online.setOnlineRoom(null);
    online.setMessages([]);
    setPuzzle(null);
    setPuzzleFailed(false);
    setLocalClocks(null);
    setHandoffColor(null);
    setReplayRecord(null);
    gameMetaRef.current = null;
    replaceSnapshot(createGameSnapshot());
    setFlipped(false);
  }, [online.myToken, online.onlineRoom, online.setMessages, online.setOnlineRoom, replaceSnapshot, resetVisualState]);

  const failPuzzle = useCallback(() => {
    const current = snapshotRef.current;
    const key = `${puzzle?.id ?? 'puzzle'}-${current.history.length}`;
    if (puzzleFailHandledRef.current === key) return;
    puzzleFailHandledRef.current = key;
    setPuzzleFailed(true);
    setVictoryColor('black');
    setVictoryToken((token) => token + 1);
    window.setTimeout(() => setResultOpen(true), 450);
    soundManager.defeat();
  }, [puzzle]);

  const handleSquareClick = useCallback((position: Position) => {
    const current = snapshotRef.current;
    if (current.status !== 'playing' || isAnimatingRef.current || workers.aiThinkingRef.current) return;
    if (modeRef.current === 'replay' || modeRef.current === 'analysis') return;
    if (modeRef.current === 'local' && handoffRef.current) return;
    if (modeRef.current === 'online') {
      const room = online.roomRef.current;
      if (!room || room.status !== 'playing' || room.players.length < 2) return;
      const me = room.players.find((player) => player.socketId === getSocket().id);
      if (!me || me.color !== current.turn) return;
    }
    if ((modeRef.current === 'ai' || modeRef.current === 'puzzle') && current.turn !== playerColorRef.current) return;

    const [x, y] = position;
    const piece = current.board[y][x];
    let selectedPosition: Position | null = null;
    if (selectedRef.current) {
      for (let row = 0; row < current.board.length; row += 1) {
        const column = current.board[row].findIndex((candidate) => candidate?.id === selectedRef.current);
        if (column >= 0) {
          selectedPosition = [column, row];
          break;
        }
      }
    }

    if (selectedPosition && legalMovesRef.current.some(([mx, my]) => mx === x && my === y)) {
      if (modeRef.current === 'puzzle' && puzzle) {
        const expected = getPuzzleLine(puzzle)[current.history.length];
        if (!expected || expected.from[0] !== selectedPosition[0] || expected.from[1] !== selectedPosition[1] || expected.to[0] !== x || expected.to[1] !== y) {
          failPuzzle();
          return;
        }
      }
      if (modeRef.current === 'online') {
        const room = online.roomRef.current;
        const token = online.tokenRef.current;
        if (!room || !token) return;
        try {
          const optimistic = applyMoveToSnapshot(current, selectedPosition, position);
          const visual = startVisual(optimistic.move);
          replaceSnapshot(optimistic.snapshot);
          clearSelection();
          soundManager.move(optimistic.move);
          online.pendingOnlineMove.current = { from: selectedPosition, to: position, before: current, visualId: visual.id };
          getSocket().emit('move', { roomId: room.id, token, from: selectedPosition, to: position }, (response: { success: boolean; error?: string }) => {
            if (!response?.success) {
              const pending = online.pendingOnlineMove.current;
              if (pending?.visualId === visual.id) {
                replaceSnapshot(pending.before);
                setVisualMove(null);
                visualRef.current = null;
                setIsAnimating(false);
                online.pendingOnlineMove.current = null;
                clearSelection();
                showToast(copy.online.joinFailed);
              }
            }
          });
        } catch {
          showToast(copy.game.hintUnavailable);
        }
        return;
      }
      applyLocalMove(selectedPosition, position);
      return;
    }

    if (piece && piece.color === current.turn) {
      const moves = getLegalMoves(current.board, position, current.turn);
      setSelectedId(piece.id);
      setLegalMoves(moves);
      soundManager.select();
    } else {
      clearSelection();
    }
    boardRef.current?.clearHint();
  }, [applyLocalMove, clearSelection, failPuzzle, online.pendingOnlineMove, online.roomRef, online.tokenRef, puzzle, replaceSnapshot, showToast, startVisual, workers.aiThinkingRef]);

  const onAnimationComplete = useCallback((id: number) => {
    if (visualRef.current?.id !== id) return;
    visualRef.current = null;
    setVisualMove(null);
    setIsAnimating(false);
    if (modeRef.current === 'local' && snapshotRef.current.status === 'playing') {
      const nextTurn = snapshotRef.current.turn;
      setFlipped(nextTurn === 'black');
      setHandoffColor(nextTurn);
    }
  }, []);

  useEffect(() => {
    if (setupKind === 'online') online.refreshLobby();
  }, [online.refreshLobby, setupKind]);

  useEffect(() => {
    const code = new URLSearchParams(window.location.search).get('room');
    if (code) {
      setInitialRoomCode(code.toUpperCase());
      setSetupKind('online');
    }
  }, []);

  useEffect(() => {
    if (!localStorage.getItem('jiangjie-rules-seen') && !new URLSearchParams(window.location.search).has('room')) {
      const timer = window.setTimeout(() => {
        if (!document.querySelector('.modal-layer')) setRulesOpen(true);
      }, 700);
      localStorage.setItem('jiangjie-rules-seen', '1');
      return () => window.clearTimeout(timer);
    }
  }, []);

  useEffect(() => {
    if (screen !== 'game' || mode !== 'local' || snapshot.status !== 'playing' || isAnimating || handoffColor || !localClocks) return;
    const timer = window.setInterval(() => {
      const clocks = localClocksRef.current;
      const current = snapshotRef.current;
      if (!clocks || current.status !== 'playing') return;
      const active = current.turn;
      const nextValue = Math.max(0, clocks[active] - 1);
      const next = { ...clocks, [active]: nextValue };
      localClocksRef.current = next;
      setLocalClocks(next);
      if (nextValue === 0) replaceSnapshot(endByTimeout(current, active));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [handoffColor, isAnimating, localClocks, mode, replaceSnapshot, screen, snapshot.status, snapshot.turn]);

  useEffect(() => {
    if (screen !== 'game' || mode !== 'ai' || snapshot.status !== 'playing' || isAnimating) return;
    const aiColor: PieceColor = playerColor === 'red' ? 'black' : 'red';
    if (snapshot.turn !== aiColor) return;
    return workers.startAiTurn(snapshot, aiColor, difficulty, () => snapshotRef.current, applyLocalMove);
  }, [applyLocalMove, difficulty, isAnimating, mode, playerColor, screen, snapshot, workers.startAiTurn]);

  useEffect(() => {
    if (screen !== 'game' || mode !== 'puzzle' || !puzzle || snapshot.status !== 'playing' || isAnimating) return;
    const used = snapshot.history.filter((move) => move.piece.color === puzzle.playerColor).length;
    if (used >= puzzle.targetMoves && snapshot.turn === puzzle.playerColor) failPuzzle();
  }, [failPuzzle, isAnimating, mode, puzzle, screen, snapshot]);

  useEffect(() => {
    if (screen !== 'game' || mode !== 'puzzle' || !puzzle || snapshot.status !== 'playing' || isAnimating || puzzleFailed) return;
    if (snapshot.turn === puzzle.playerColor) return;
    const expected = getPuzzleLine(puzzle)[snapshot.history.length];
    if (!expected) {
      failPuzzle();
      return;
    }
    const timer = window.setTimeout(() => applyLocalMove(expected.from, expected.to), 420);
    return () => window.clearTimeout(timer);
  }, [applyLocalMove, failPuzzle, isAnimating, mode, puzzle, puzzleFailed, screen, snapshot]);

  useEffect(() => {
    if (mode === 'replay' || mode === 'analysis') return;
    if (screen !== 'game' || snapshot.status !== 'ended' || !snapshot.result || isAnimating) return;
    const key = `${gameMetaRef.current?.id ?? 'game'}-${snapshot.history.length}-${snapshot.result.reason}-${snapshot.result.winner}`;
    if (resultHandledRef.current === key) return;
    resultHandledRef.current = key;
    const winner = snapshot.result.winner;
    const meta = gameMetaRef.current;
    if (meta) archive.commitRecord(recordFromSnapshot(snapshot, meta));
    if (meta?.dailyDate && winner === meta.playerColor) archive.markDailyCompleted(meta.dailyDate);
    setVictoryColor(winner);
    setVictoryToken((token) => token + 1);
    if (mode === 'puzzle' && puzzle && winner === puzzle.playerColor) preferences.markPuzzleSolved(puzzle.id);
    if (winner === 'draw' || online.isSpectator) soundManager.draw();
    else if (mode === 'local' || winner === playerColor) soundManager.victory();
    else soundManager.defeat();

    boardRef.current?.setCinematicEnding(true);
    const lastMove = snapshot.history[snapshot.history.length - 1];
    if (lastMove) {
      boardRef.current?.replayCheckmateMove(lastMove);
      window.setTimeout(() => setResultOpen(true), 4200);
    } else {
      window.setTimeout(() => setResultOpen(true), 1200);
    }
  }, [archive.commitRecord, archive.markDailyCompleted, isAnimating, mode, online.isSpectator, playerColor, preferences.markPuzzleSolved, puzzle, screen, snapshot]);

  const handleReplayCheckmate = useCallback(() => {
    setResultOpen(false);
    const lastMove = snapshot.history[snapshot.history.length - 1];
    if (lastMove) boardRef.current?.replayCheckmateMove(lastMove);
    else boardRef.current?.setCinematicEnding(true);
  }, [snapshot.history]);

  const confirmPrompt = () => {
    if (!prompt) return;
    if (prompt.type === 'leave') {
      if (mode === 'online' && online.onlineRoom && online.myToken && online.onlineRoom.status === 'playing') {
        getSocket().emit('resign', { roomId: online.onlineRoom.id, token: online.myToken });
      }
      returnHome();
      return;
    }
    if (prompt.type === 'resign') {
      if (mode === 'online' && online.onlineRoom && online.myToken) {
        getSocket().emit('resign', { roomId: online.onlineRoom.id, token: online.myToken });
      } else {
        const loser = mode === 'ai' || mode === 'puzzle' ? playerColor : snapshot.turn;
        replaceSnapshot(endByResignation(snapshot, loser));
        clearSelection();
      }
      setPrompt(null);
      return;
    }
    if (prompt.type === 'undo') {
      if (mode === 'online' && online.onlineRoom && online.myToken) {
        getSocket().emit('request_undo', { roomId: online.onlineRoom.id, token: online.myToken });
        showToast(copy.prompts.waiting);
      } else {
        if (mode === 'puzzle') {
          setPrompt(null);
          if (puzzle) startPuzzle(puzzle, puzzleDailyDate);
          return;
        }
        const removeCount = mode === 'ai' ? Math.min(2, snapshot.history.length) : 1;
        const initial = gameMetaRef.current?.initialBoard ?? createInitialBoard();
        const initialTurn = gameMetaRef.current?.initialTurn ?? 'red';
        const next = replayMoves(initial, snapshot.history.slice(0, Math.max(0, snapshot.history.length - removeCount)), initialTurn);
        replaceSnapshot(next);
        clearSelection();
        resultHandledRef.current = '';
        setResultOpen(false);
      }
      setPrompt(null);
      return;
    }
    if (prompt.type === 'restart') {
      if (mode === 'puzzle' && puzzle) startPuzzle(puzzle, puzzleDailyDate);
      else if (mode === 'ai') startAiGame(playerColor, difficulty, playerName);
      else if (mode === 'local') startLocalGame(localTimeControl.initial, localTimeControl.increment);
      else if (mode === 'online' && online.onlineRoom && online.myToken) {
        getSocket().emit('request_rematch', { roomId: online.onlineRoom.id, token: online.myToken });
        setResultOpen(false);
        showToast(copy.prompts.waiting);
      }
      setPrompt(null);
      return;
    }
    if (prompt.type === 'incoming-draw' && online.onlineRoom && online.myToken) {
      getSocket().emit('respond_draw', { roomId: online.onlineRoom.id, token: online.myToken, accept: true });
    }
    if (prompt.type === 'incoming-undo' && online.onlineRoom && online.myToken) {
      getSocket().emit('respond_undo', { roomId: online.onlineRoom.id, token: online.myToken, accept: true });
    }
    setPrompt(null);
  };

  const cancelPrompt = () => {
    if (prompt?.type === 'incoming-draw' && online.onlineRoom && online.myToken) {
      getSocket().emit('respond_draw', { roomId: online.onlineRoom.id, token: online.myToken, accept: false });
    }
    if (prompt?.type === 'incoming-undo' && online.onlineRoom && online.myToken) {
      getSocket().emit('respond_undo', { roomId: online.onlineRoom.id, token: online.myToken, accept: false });
    }
    setPrompt(null);
  };

  const handleBack = () => {
    if (online.isSpectator || (mode === 'online' && online.onlineRoom?.status === 'waiting') || snapshot.status === 'ended') {
      returnHome();
      return;
    }
    setPrompt({ type: 'leave' });
  };

  const requestHint = () => {
    if (mode === 'online') {
      showToast(copy.game.hintUnavailable);
      return;
    }
    if (puzzle) {
      if (snapshot.turn !== playerColor) {
        showToast('等待对手强制应手');
        return;
      }
      const expected = getPuzzleLine(puzzle)[snapshot.history.length];
      if (expected) {
        boardRef.current?.showHint(expected.from, expected.to);
        showToast(`提示：${snapshot.history.length % 2 === 0 ? '先将军' : '完成绝杀'}`);
        window.setTimeout(() => boardRef.current?.clearHint(), 2800);
      } else {
        showToast('已到解法终点');
      }
      return;
    }
    workers.requestAiHint(snapshot, (from, to) => {
      boardRef.current?.showHint(from, to);
      window.setTimeout(() => boardRef.current?.clearHint(), 2800);
    });
  };

  const handleDraw = () => {
    if (!online.isSpectator && mode === 'online' && online.onlineRoom && online.myToken) {
      getSocket().emit('request_draw', { roomId: online.onlineRoom.id, token: online.myToken });
      showToast(copy.game.drawSent);
    }
  };

  const copyRoom = async (roomId: string) => {
    const url = new URL(window.location.href);
    url.searchParams.set('room', roomId);
    const text = url.toString();
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const input = document.createElement('textarea');
      input.value = text;
      document.body.appendChild(input);
      input.select();
      document.execCommand('copy');
      input.remove();
    }
    showToast(copy.setup.shareCopied);
  };

  const replayGame = () => {
    setResultOpen(false);
    if (mode === 'puzzle' && puzzle) startPuzzle(puzzle, puzzleDailyDate);
    else if (mode === 'ai') startAiGame(playerColor, difficulty, playerName);
    else if (mode === 'local') startLocalGame(localTimeControl.initial, localTimeControl.increment);
    else if (mode === 'online' && online.onlineRoom && online.myToken) {
      getSocket().emit('request_rematch', { roomId: online.onlineRoom.id, token: online.myToken });
      showToast(copy.prompts.waiting);
    }
  };

  const nextPuzzle = () => {
    if (!puzzle) return;
    const index = endgames.findIndex((game) => game.id === puzzle.id);
    const next = endgames[index + 1];
    if (next) startPuzzle(next);
  };

  const selectedExplanation = useMemo(() => {
    if (!selectedId) return null;
    for (const row of snapshot.board) {
      const piece = row.find((candidate) => candidate?.id === selectedId);
      if (piece) return { piece, text: PIECE_RULE_TEXT[piece.type], count: legalMoves.length };
    }
    return null;
  }, [legalMoves.length, selectedId, snapshot.board]);

  const checkedId = useMemo(() => {
    if (snapshot.status !== 'playing' || !isInCheck(snapshot.board, snapshot.turn)) return null;
    const general = findGeneral(snapshot.board, snapshot.turn);
    return general ? snapshot.board[general[1]][general[0]]?.id ?? null : null;
  }, [snapshot]);

  const promptText = prompt
    ? prompt.type === 'leave'
      ? { title: copy.prompts.leaveTitle, description: copy.prompts.leaveDesc, confirm: copy.prompts.leave, cancel: copy.prompts.stay, destructive: true }
      : prompt.type === 'resign'
        ? { title: copy.prompts.resignTitle, description: copy.prompts.resignDesc, confirm: copy.prompts.request, cancel: copy.prompts.stay, destructive: true }
        : prompt.type === 'undo'
          ? { title: copy.prompts.undoTitle, description: copy.prompts.undoDesc, confirm: copy.prompts.request, cancel: copy.prompts.stay, destructive: false }
          : prompt.type === 'restart'
            ? { title: copy.prompts.restartTitle, description: copy.prompts.restartDesc, confirm: copy.prompts.restart, cancel: copy.prompts.stay, destructive: false }
            : prompt.type === 'incoming-draw'
              ? { title: copy.prompts.incomingDrawTitle, description: copy.prompts.incomingDrawDesc, confirm: copy.prompts.accept, cancel: copy.prompts.decline, destructive: false }
              : { title: copy.prompts.incomingUndoTitle, description: copy.prompts.incomingUndoDesc, confirm: copy.prompts.accept, cancel: copy.prompts.decline, destructive: false }
    : null;

  return (
    <div className={`app-shell screen-${screen}`}>
      {screen === 'home' ? (
        <HomeScreen
          board={homeBoard}
          skin={preferences.skin}
          quality={preferences.quality}
          renderMode={preferences.renderMode}
          soundOn={preferences.soundOn}
          onMode={(nextMode) => {
            if (nextMode === 'ai' || nextMode === 'local' || nextMode === 'online' || nextMode === 'puzzle') setSetupKind(nextMode);
          }}
          onToggleSound={() => preferences.setSoundOn((value) => !value)}
          onSettings={() => setSettingsOpen(true)}
          onDaily={() => setSetupKind('daily')}
          onArchive={() => setArchiveOpen(true)}
          onRules={() => setRulesOpen(true)}
          onCollection={() => setCollectionOpen(true)}
        />
      ) : (
        <>
          <div className="game-canvas-wrap">
            <ChessBoard
              key={sceneKey}
              ref={boardRef}
              board={snapshot.board}
              selectedId={selectedId}
              legalMoves={legalMoves}
              checkedId={checkedId}
              lastMove={snapshot.lastMove ? { from: snapshot.lastMove.from, to: snapshot.lastMove.to } : null}
              visualMove={visualMove}
              skin={preferences.skin}
              intensity={preferences.intensity}
              quality={preferences.quality}
              renderMode={preferences.renderMode}
              flipped={flipped}
              victoryToken={victoryToken}
              victoryColor={victoryColor}
              onSquareClick={handleSquareClick}
              onAnimationComplete={onAnimationComplete}
            />
            <div className="game-vignette" />
            <div className="game-grain" />
          </div>
          <GameInterface
            snapshot={snapshot}
            mode={mode}
            playerColor={playerColor}
            playerName={playerName}
            isSpectator={online.isSpectator}
            localPlayerColor={localPlayerColor}
            difficulty={difficulty}
            engineInfo={workers.engineInfo}
            aiThinking={workers.aiThinking}
            isAnimating={isAnimating}
            soundOn={preferences.soundOn}
            intensity={preferences.intensity}
            onlineRoom={online.onlineRoom}
            connected={online.connected}
            messages={online.messages}
            puzzle={puzzle}
            replayRecord={replayRecord}
            replayIndex={replayIndex}
            localClocks={localClocks}
            flipped={flipped}
            panelOpen={panelOpen}
            onPanelOpenChange={setPanelOpen}
            onBack={handleBack}
            onUndo={() => setPrompt({ type: 'undo' })}
            onResign={() => { if (!online.isSpectator) setPrompt({ type: 'resign' }); }}
            onDraw={handleDraw}
            onHint={requestHint}
            onSettings={() => setSettingsOpen(true)}
            onToggleSound={() => preferences.setSoundOn((value) => !value)}
            onResetCamera={() => boardRef.current?.resetCamera(false)}
            onFlip={() => setFlipped((value) => !value)}
            onRestart={() => setPrompt({ type: 'restart' })}
            onCopyRoom={copyRoom}
            onSendChat={online.sendChat}
            onRematch={replayGame}
            onReplayCheckmate={handleReplayCheckmate}
            onOpenResult={() => setResultOpen(true)}
            onSaveGame={saveCurrentGame}
            onOpenArchive={() => setArchiveOpen(true)}
            onOpenRules={() => setRulesOpen(true)}
            onAnalyze={() => workers.analyzePosition(snapshotRef.current)}
            onSeekReplay={replayRecord ? seekReplay : undefined}
            onShareRoom={() => setShareRoomOpen(true)}
            onMutePlayer={online.muteOnlinePlayer}
            onReportMessage={online.reportChatMessage}
          />
          {selectedExplanation && mode !== 'replay' && (
            <div className="board-coach">
              <span className={selectedExplanation.piece.color === 'red' ? 'red-piece' : 'black-piece'}>
                {PIECE_GLYPHS[selectedExplanation.piece.color][selectedExplanation.piece.type]}
              </span>
              <div>
                <strong>{selectedExplanation.text}</strong>
                <small>当前有 {selectedExplanation.count} 个合法落点</small>
              </div>
            </div>
          )}
          {mode === 'replay' && replayRecord && (
            <ReplayBar
              record={replayRecord}
              index={replayIndex}
              onSeek={seekReplay}
              onAnalyze={() => workers.analyzePosition(snapshotRef.current)}
              onAnalyzeGame={() => workers.analyzeReplayGame(replayRecord)}
              onContinue={() => startCustomGame(snapshot.board, snapshot.turn)}
              onExport={() => archive.exportRecord(replayRecord)}
              onShare={() => void archive.shareRecord(replayRecord)}
              onExit={() => { returnHome(); setArchiveOpen(true); }}
            />
          )}
        </>
      )}

      {setupKind && (
        <SetupPanel
          kind={setupKind}
          initialRoomCode={initialRoomCode}
          puzzleProgress={preferences.puzzleProgressIds}
          dailyPuzzle={archive.dailyPuzzle}
          dailyDate={archive.todayKey}
          dailySolved={archive.dailySolved}
          dailyStreak={archive.dailyStreak}
          lobbyRooms={online.lobbyRooms}
          lobbyLoading={online.lobbyLoading}
          onClose={() => setSetupKind(null)}
          onStartAi={startAiGame}
          onCreateOnline={online.createOnlineRoom}
          onJoinOnline={online.joinOnlineRoom}
          onQuickMatch={online.quickMatch}
          onRefreshRooms={online.refreshLobby}
          onStartLocal={startLocalGame}
          onStartPuzzle={startPuzzle}
          onStartDaily={startDaily}
          onOpenEditor={() => setEditorOpen(true)}
          onOpenArchive={() => setArchiveOpen(true)}
          onOpenRules={() => setRulesOpen(true)}
        />
      )}

      {archiveOpen && (
        <ArchivePanel
          records={archive.records}
          profile={archive.profile}
          onReplay={openReplay}
          onImport={importRecord}
          onExport={archive.exportRecord}
          onDelete={archive.removeRecord}
          onClear={archive.clearArchive}
          friends={online.friends}
          onAddFriend={online.addFriend}
          onRemoveFriend={online.removeFriend}
          onClose={() => setArchiveOpen(false)}
        />
      )}

      {editorOpen && <BoardEditor onStart={startCustomGame} onClose={() => setEditorOpen(false)} />}
      {rulesOpen && <RulesGuide onClose={() => setRulesOpen(false)} />}
      {collectionOpen && (
        <CollectionPanel
          profile={archive.profile}
          records={archive.records}
          skin={preferences.skin}
          onSkin={preferences.setSkin}
          onClose={() => setCollectionOpen(false)}
        />
      )}

      <AnalysisPanel
        open={workers.analysisOpen}
        analysis={workers.analysis}
        analyzing={workers.analyzing}
        onAnalyze={() => workers.analyzePosition(snapshotRef.current)}
        onClose={() => workers.setAnalysisOpen(false)}
      />

      {handoffColor && <HandoffDialog color={handoffColor} onContinue={() => setHandoffColor(null)} />}

      {shareRoomOpen && online.onlineRoom && (
        <Suspense fallback={<div className="modal-layer"><div className="analysis-placeholder">正在生成邀请二维码…</div></div>}>
          <ShareRoomDialog roomId={online.onlineRoom.id} hasPassword={online.onlineRoom.hasPassword} onClose={() => setShareRoomOpen(false)} />
        </Suspense>
      )}

      <GameAnalysisPanel
        open={workers.gameAnalysisOpen}
        report={workers.gameAnalysis}
        progress={workers.gameAnalysisProgress}
        analyzing={workers.gameAnalyzing}
        onAnalyze={() => { if (replayRecord) workers.analyzeReplayGame(replayRecord); }}
        onClose={() => workers.setGameAnalysisOpen(false)}
      />

      <SettingsDialog
        open={settingsOpen}
        intensity={preferences.intensity}
        skin={preferences.skin}
        soundOn={preferences.soundOn}
        prefersReduced={preferences.prefersReduced}
        quality={preferences.quality}
        renderMode={preferences.renderMode}
        onQuality={preferences.setQuality}
        onRenderMode={preferences.setRenderMode}
        onIntensity={preferences.setIntensity}
        onSkin={preferences.setSkin}
        onSound={preferences.setSoundOn}
        onResetView={() => boardRef.current?.resetCamera(false)}
        onOverhead={() => { boardRef.current?.resetCamera(true); setSettingsOpen(false); }}
        onClearProgress={() => { preferences.clearPuzzleProgress(); showToast(copy.settings.cleared); }}
        onClose={() => setSettingsOpen(false)}
      />

      {promptText && (
        <PromptDialog
          open
          title={promptText.title}
          description={promptText.description}
          confirmLabel={promptText.confirm}
          cancelLabel={promptText.cancel}
          destructive={promptText.destructive}
          incoming={prompt?.type.startsWith('incoming')}
          onConfirm={confirmPrompt}
          onCancel={cancelPrompt}
        />
      )}

      <ResultOverlay
        open={resultOpen}
        result={snapshot.result ?? null}
        mode={mode}
        playerColor={playerColor}
        isSpectator={online.isSpectator}
        moveCount={snapshot.history.length}
        puzzle={puzzle}
        puzzleFailed={puzzleFailed}
        hasNextPuzzle={Boolean(puzzle && endgames.findIndex((game) => game.id === puzzle.id) < endgames.length - 1)}
        hasCheckmateReplay={snapshot.history.length > 0}
        onReplayCheckmate={handleReplayCheckmate}
        onClose={() => setResultOpen(false)}
        onReplay={replayGame}
        onHome={returnHome}
        onNextPuzzle={nextPuzzle}
        onRetryPuzzle={() => { setResultOpen(false); if (puzzle) startPuzzle(puzzle, puzzleDailyDate); }}
        onReviewPuzzle={puzzleFailed ? () => { setResultOpen(false); setPuzzleReviewOpen(true); } : undefined}
      />

      {puzzleReviewOpen && puzzle && (
        <PuzzleReviewPanel
          puzzle={puzzle}
          onClose={() => setPuzzleReviewOpen(false)}
          onRetry={() => { setPuzzleReviewOpen(false); startPuzzle(puzzle, puzzleDailyDate); }}
        />
      )}

      <Toast message={toast} />
    </div>
  );
}
