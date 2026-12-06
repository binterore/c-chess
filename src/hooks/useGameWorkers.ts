import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  AiLevel,
  EngineInfo,
  GameAnalysisReport,
  GameRecord,
  GameSnapshot,
  MoveAnalysis,
  PieceColor,
  Position
} from '../types/chess';
import { applyMoveToSnapshot, replayMoves } from '../engine/game';
import { toChineseNotation } from '../engine/rules';
import AiWorker from '../workers/aiWorker?worker&inline';
import GameAnalysisWorker from '../workers/gameAnalysisWorker?worker&inline';
import { copy } from '../i18n';

interface AiWorkerResponse {
  id: number;
  from?: Position;
  to?: Position;
  depth?: number;
  nodes?: number;
  elapsed?: number;
  evaluation?: number;
  error?: string;
}

export function useGameWorkers(showToast: (message: string) => void) {
  const [engineInfo, setEngineInfo] = useState<EngineInfo | null>(null);
  const [aiThinking, setAiThinking] = useState(false);
  const [analysis, setAnalysis] = useState<MoveAnalysis | null>(null);
  const [analysisOpen, setAnalysisOpen] = useState(false);
  const [analyzing, setAnalyzing] = useState(false);
  const [gameAnalysis, setGameAnalysis] = useState<GameAnalysisReport | null>(null);
  const [gameAnalysisOpen, setGameAnalysisOpen] = useState(false);
  const [gameAnalysisProgress, setGameAnalysisProgress] = useState(0);
  const [gameAnalyzing, setGameAnalyzing] = useState(false);

  const aiThinkingRef = useRef(aiThinking);
  aiThinkingRef.current = aiThinking;
  const aiWorkerRef = useRef<Worker | null>(null);
  const hintWorkerRef = useRef<Worker | null>(null);
  const analysisWorkerRef = useRef<Worker | null>(null);
  const gameAnalysisWorkerRef = useRef<Worker | null>(null);

  const terminateAllWorkers = useCallback(() => {
    aiWorkerRef.current?.terminate();
    aiWorkerRef.current = null;
    hintWorkerRef.current?.terminate();
    hintWorkerRef.current = null;
    analysisWorkerRef.current?.terminate();
    analysisWorkerRef.current = null;
    gameAnalysisWorkerRef.current?.terminate();
    gameAnalysisWorkerRef.current = null;
    aiThinkingRef.current = false;
    setAiThinking(false);
    setEngineInfo(null);
    setAnalyzing(false);
    setAnalysis(null);
    setAnalysisOpen(false);
    setGameAnalyzing(false);
    setGameAnalysis(null);
    setGameAnalysisOpen(false);
    setGameAnalysisProgress(0);
  }, []);

  useEffect(() => terminateAllWorkers, [terminateAllWorkers]);

  const startAiTurn = useCallback((
    snapshot: GameSnapshot,
    aiColor: PieceColor,
    level: AiLevel,
    getLatestSnapshot: () => GameSnapshot,
    onMoveReady: (from: Position, to: Position) => void
  ): (() => void) | undefined => {
    if (aiWorkerRef.current) return undefined;
    const worker = new AiWorker();
    aiWorkerRef.current = worker;
    setAiThinking(true);
    aiThinkingRef.current = true;
    setEngineInfo(null);
    worker.postMessage({ id: Date.now(), board: snapshot.board, turn: aiColor, level });

    worker.onmessage = (event: MessageEvent<AiWorkerResponse>) => {
      const response = event.data;
      worker.terminate();
      if (aiWorkerRef.current === worker) aiWorkerRef.current = null;
      setAiThinking(false);
      aiThinkingRef.current = false;
      if (response.from && response.to && getLatestSnapshot() === snapshot) {
        setEngineInfo({
          depth: response.depth ?? 0,
          nodes: response.nodes ?? 0,
          elapsed: response.elapsed ?? 0,
          evaluation: response.evaluation ?? 0
        });
        onMoveReady(response.from, response.to);
      } else if (response.error) {
        showToast(copy.game.hintUnavailable);
      }
    };

    worker.onerror = () => {
      worker.terminate();
      if (aiWorkerRef.current === worker) aiWorkerRef.current = null;
      setAiThinking(false);
      aiThinkingRef.current = false;
      showToast(copy.game.hintUnavailable);
    };

    return () => {
      worker.terminate();
      if (aiWorkerRef.current === worker) aiWorkerRef.current = null;
      setAiThinking(false);
      aiThinkingRef.current = false;
    };
  }, [showToast]);

  const requestAiHint = useCallback((
    snapshot: GameSnapshot,
    onShowHint: (from: Position, to: Position) => void
  ) => {
    hintWorkerRef.current?.terminate();
    const worker = new AiWorker();
    hintWorkerRef.current = worker;
    worker.postMessage({ id: Date.now(), board: snapshot.board, turn: snapshot.turn, level: 'medium' });
    worker.onmessage = (event: MessageEvent<AiWorkerResponse>) => {
      worker.terminate();
      hintWorkerRef.current = null;
      if (event.data.from && event.data.to) {
        const notation = toChineseNotation(snapshot.board, event.data.from, event.data.to);
        onShowHint(event.data.from, event.data.to);
        setAnalysis({
          summary: notation,
          bestMove: { from: event.data.from, to: event.data.to, notation },
          score: event.data.evaluation ?? 0,
          depth: event.data.depth ?? 0,
          nodes: event.data.nodes ?? 0,
          elapsed: event.data.elapsed ?? 0,
          explanation: `推荐 ${notation}。这一步兼顾线路控制、子力安全和后续进攻；点击“分析”可重新计算并查看完整评估。`
        });
        showToast(`提示：${notation}`);
      } else {
        showToast(copy.game.hintUnavailable);
      }
    };
  }, [showToast]);

  const analyzePosition = useCallback((snapshot: GameSnapshot) => {
    analysisWorkerRef.current?.terminate();
    const worker = new AiWorker();
    analysisWorkerRef.current = worker;
    setAnalyzing(true);
    worker.postMessage({ id: Date.now(), board: snapshot.board, turn: snapshot.turn, level: 'hard' });
    worker.onmessage = (event: MessageEvent<AiWorkerResponse>) => {
      worker.terminate();
      analysisWorkerRef.current = null;
      setAnalyzing(false);
      const response = event.data;
      if (!response.from || !response.to) {
        showToast('当前局面没有可分析的合法着法');
        return;
      }
      const notation = toChineseNotation(snapshot.board, response.from, response.to);
      const piece = snapshot.board[response.from[1]]?.[response.from[0]];
      const target = snapshot.board[response.to[1]]?.[response.to[0]];
      const score = response.evaluation ?? 0;
      const explanation = target
        ? `推荐 ${piece?.type === 'soldier' ? '兵卒' : '该子'} 吃子：${notation}，直接改善子力对比。`
        : score > 250
          ? `推荐 ${notation}，搜索认为当前一方已占据明显主动。`
          : score < -250
            ? `推荐 ${notation}，当前局面压力较大，应优先稳住将帅与关键棋子。`
            : `推荐 ${notation}，兼顾出子、线路控制和后续攻防。`;
      setAnalysis({
        summary: notation,
        bestMove: { from: response.from, to: response.to, notation },
        score,
        depth: response.depth ?? 0,
        nodes: response.nodes ?? 0,
        elapsed: response.elapsed ?? 0,
        explanation
      });
      setAnalysisOpen(true);
    };
    worker.onerror = () => {
      worker.terminate();
      analysisWorkerRef.current = null;
      setAnalyzing(false);
      showToast('局面分析失败');
    };
  }, [showToast]);

  const analyzeReplayGame = useCallback((replayRecord: GameRecord) => {
    gameAnalysisWorkerRef.current?.terminate();
    const worker = new GameAnalysisWorker();
    gameAnalysisWorkerRef.current = worker;
    setGameAnalysis(null);
    setGameAnalysisProgress(0);
    setGameAnalyzing(true);
    setGameAnalysisOpen(true);
    let current = replayMoves(replayRecord.initialBoard, [], replayRecord.initialTurn);
    const jobs = replayRecord.history.map((move) => {
      const job = { board: current.board, turn: current.turn, from: move.from, to: move.to, notation: move.notation };
      current = applyMoveToSnapshot(current, move.from, move.to).snapshot;
      return job;
    });
    worker.postMessage({ id: Date.now(), jobs });
    worker.onmessage = (event: MessageEvent<{ type: string; value?: number; report?: GameAnalysisReport; error?: string }>) => {
      if (event.data.type === 'progress') setGameAnalysisProgress(event.data.value ?? 0);
      if (event.data.type === 'complete' && event.data.report) {
        setGameAnalysis(event.data.report);
        setGameAnalyzing(false);
        setGameAnalysisProgress(1);
        worker.terminate();
        gameAnalysisWorkerRef.current = null;
      }
      if (event.data.type === 'error') {
        setGameAnalyzing(false);
        showToast('全盘分析失败');
        worker.terminate();
        gameAnalysisWorkerRef.current = null;
      }
    };
    worker.onerror = () => {
      setGameAnalyzing(false);
      gameAnalysisWorkerRef.current = null;
      showToast('全盘分析失败');
      worker.terminate();
    };
  }, [showToast]);

  return {
    engineInfo,
    aiThinking,
    aiThinkingRef,
    analysis,
    setAnalysis,
    analysisOpen,
    setAnalysisOpen,
    analyzing,
    gameAnalysis,
    gameAnalysisOpen,
    setGameAnalysisOpen,
    gameAnalysisProgress,
    gameAnalyzing,
    terminateAllWorkers,
    startAiTurn,
    requestAiHint,
    analyzePosition,
    analyzeReplayGame
  };
}
