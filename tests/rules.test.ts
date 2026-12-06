import { describe, expect, it } from 'vitest';
import {
  applyBoardMove,
  createInitialBoard,
  findGeneral,
  getAllLegalMoves,
  getLegalMoves,
  hasAnyLegalMove,
  isInCheck,
  isLegalMove,
  parseBoard,
  positionKey,
  toChineseNotation
} from '../src/engine/rules';
import {
  applyMoveToSnapshot,
  createGameSnapshot
} from '../src/engine/game';
import { getAiMove, searchBestMove } from '../src/engine/ai';
import { findOpeningMove } from '../src/engine/openings';
import { computeZobristHash, pieceZobristKey, SIDE_TO_MOVE_KEY } from '../src/engine/zobrist';
import { NOTATION_EXPECTATIONS } from '../src/i18n/chess';

describe('Chinese chess rules', () => {
  it('creates the full starting position and legal opening moves', () => {
    const board = createInitialBoard();
    expect(board.flat().filter(Boolean)).toHaveLength(32);
    expect(getAllLegalMoves(board, 'red')).toHaveLength(44);
    expect(findGeneral(board, 'red')).toEqual([4, 9]);
    expect(findGeneral(board, 'black')).toEqual([4, 0]);
    const backRank = ['chariot', 'horse', 'elephant', 'advisor', 'general', 'advisor', 'elephant', 'horse', 'chariot'];
    backRank.forEach((type, x) => {
      expect(board[0][x]).toMatchObject({ type, color: 'black' });
      expect(board[9][x]).toMatchObject({ type, color: 'red' });
    });
    expect(board[2][1]).toMatchObject({ type: 'cannon', color: 'black' });
    expect(board[2][7]).toMatchObject({ type: 'cannon', color: 'black' });
    expect(board[7][1]).toMatchObject({ type: 'cannon', color: 'red' });
    expect(board[7][7]).toMatchObject({ type: 'cannon', color: 'red' });
    [0, 2, 4, 6, 8].forEach((x) => {
      expect(board[3][x]).toMatchObject({ type: 'soldier', color: 'black' });
      expect(board[6][x]).toMatchObject({ type: 'soldier', color: 'red' });
    });
  });

  it('handles the horse leg block', () => {
    const board = parseBoard([
      '....k....',
      '.........',
      '.........',
      '.........',
      '.........',
      '.........',
      '.........',
      '.........',
      '....A....',
      '....K....'
    ]);
    board[4][4] = { id: 'red_horse', color: 'red', type: 'horse' };
    board[4][5] = { id: 'red_soldier', color: 'red', type: 'soldier' };
    expect(isLegalMove(board, [4, 4], [6, 5], 'red')).toBe(false);
    board[4][5] = null;
    expect(isLegalMove(board, [4, 4], [6, 5], 'red')).toBe(true);
  });

  it('handles the elephant eye and river boundary', () => {
    const board = parseBoard([
      '.........',
      '.........',
      '.........',
      '.........',
      '.........',
      '....k....',
      '.........',
      '..B......',
      '....K....',
      '.........'
    ]);
    expect(isLegalMove(board, [2, 7], [4, 5], 'red')).toBe(true);
    board[6][3] = { id: 'blocker', color: 'red', type: 'soldier' };
    expect(isLegalMove(board, [2, 7], [4, 5], 'red')).toBe(false);
    board[6][3] = null;
    expect(isLegalMove(board, [2, 7], [1, 4], 'red')).toBe(false);
  });

  it('requires exactly one screen for a cannon capture', () => {
    const board = parseBoard([
      '....k....',
      '.........',
      '.........',
      '....p....',
      '.........',
      '....P....',
      '.........',
      '....C....',
      '....A....',
      '....K....'
    ]);
    expect(isLegalMove(board, [4, 7], [4, 3], 'red')).toBe(true);
    expect(getLegalMoves(board, [4, 7], 'red')).toContainEqual([4, 3]);
    board[6][4] = { id: 'screen', color: 'red', type: 'soldier' };
    expect(isLegalMove(board, [4, 7], [4, 3], 'red')).toBe(false);
    expect(isLegalMove(board, [4, 7], [4, 2], 'red')).toBe(false);
  });

  it('allows soldiers to move sideways only after crossing the river', () => {
    const board = parseBoard([
      '....k....',
      '.........',
      '.........',
      '.........',
      '.........',
      '.........',
      'P........',
      '.........',
      '....A....',
      '....K....'
    ]);
    expect(isLegalMove(board, [0, 6], [1, 6], 'red')).toBe(false);
    board[4][0] = board[6][0];
    board[6][0] = null;
    expect(isLegalMove(board, [0, 4], [1, 4], 'red')).toBe(true);
    expect(isLegalMove(board, [0, 4], [0, 5], 'red')).toBe(false);
  });

  it('prevents generals from facing each other and filters self-check', () => {
    const board = parseBoard([
      '....k....',
      '.........',
      '.........',
      '.........',
      '....R....',
      '.........',
      '.........',
      '.........',
      '.........',
      '....K....'
    ]);
    expect(isLegalMove(board, [4, 4], [3, 4], 'red')).toBe(false);
    expect(isLegalMove(board, [4, 4], [4, 3], 'red')).toBe(true);
  });

  it('recognizes stalemate as no legal move without check', () => {
    const board = parseBoard([
      '....k....',
      '...R.R...',
      '..N......',
      '.........',
      '.........',
      '.........',
      '.........',
      '.........',
      '....A....',
      '....K....'
    ]);
    expect(isInCheck(board, 'black')).toBe(false);
    expect(hasAnyLegalMove(board, 'black')).toBe(false);
  });

  it('writes traditional Chinese move notation', () => {
    const board = createInitialBoard();
    NOTATION_EXPECTATIONS.forEach(({ from, to, value }) => {
      expect(toChineseNotation(board, from, to)).toBe(value);
    });
  });

  it('detects a threefold repetition', () => {
    let snapshot = createGameSnapshot();
    const cycle: Array<[[number, number], [number, number]]> = [
      [[1, 9], [2, 7]],
      [[1, 0], [2, 2]],
      [[2, 7], [1, 9]],
      [[2, 2], [1, 0]]
    ];
    for (let repetition = 0; repetition < 2; repetition += 1) {
      for (const [from, to] of cycle) snapshot = applyMoveToSnapshot(snapshot, from, to).snapshot;
    }
    expect(snapshot.status).toBe('ended');
    expect(snapshot.result).toEqual({ winner: 'draw', reason: 'repetition-draw' });
    expect(positionKey(snapshot.board, snapshot.turn)).toContain('K');
  });

  it('returns a legal AI move for the opening position', () => {
    const board = createInitialBoard();
    const move = getAiMove(board, 'red', 'easy', 150);
    expect(move).not.toBeNull();
    expect(getLegalMoves(board, move!.from, 'red').some(([x, y]) => x === move!.to[0] && y === move!.to[1])).toBe(true);
  });

  it('returns legal opening-book moves', () => {
    let board = createInitialBoard();
    let turn: 'red' | 'black' = 'red';
    for (let ply = 0; ply < 4; ply += 1) {
      const move = findOpeningMove(board, turn);
      expect(move).not.toBeNull();
      expect(isLegalMove(board, move!.from, move!.to, turn)).toBe(true);
      board = applyBoardMove(board, move!.from, move!.to);
      turn = turn === 'red' ? 'black' : 'red';
    }
  });

  it('finds forced mate-in-1 reliably on medium difficulty without noise overriding search', () => {
    // Black general at (4,0), red chariot at (1,1) cuts off rank 1, red chariot at (0,2) delivers mate-in-1 via (0,2)->(0,0)
    const board = parseBoard([
      '....k....',
      '.R.......',
      'R........',
      '.........',
      '.........',
      '.........',
      '.........',
      '.........',
      '.........',
      '...K.....'
    ]);
    // Run 5 times to ensure medium noise never discards a forced mate
    for (let run = 0; run < 5; run += 1) {
      const result = searchBestMove(board, 'red', 'medium', 400);
      expect(result).not.toBeNull();
      const after = applyBoardMove(board, result!.from, result!.to);
      expect(isInCheck(after, 'black')).toBe(true);
      expect(hasAnyLegalMove(after, 'black')).toBe(false);
    }
  });

  it('detects perpetual check as a loss for the checking side', () => {
    const board = parseBoard([
      '....k....',
      '.........',
      '.........',
      '.........',
      '.........',
      '.........',
      '.........',
      '.........',
      '....R....',
      '...K.....'
    ]);
    let snapshot = createGameSnapshot(board);
    // Red chariot checks on file 4, black general steps to (5,0), red checks on file 5, black returns to (4,0)
    snapshot = applyMoveToSnapshot(snapshot, [4, 8], [4, 2]).snapshot;
    snapshot = applyMoveToSnapshot(snapshot, [4, 0], [5, 0]).snapshot;
    for (let rep = 0; rep < 3 && snapshot.status === 'playing'; rep += 1) {
      snapshot = applyMoveToSnapshot(snapshot, [4, 2], [5, 2]).snapshot;
      if (snapshot.status !== 'playing') break;
      snapshot = applyMoveToSnapshot(snapshot, [5, 0], [4, 0]).snapshot;
      if (snapshot.status !== 'playing') break;
      snapshot = applyMoveToSnapshot(snapshot, [5, 2], [4, 2]).snapshot;
      if (snapshot.status !== 'playing') break;
      snapshot = applyMoveToSnapshot(snapshot, [4, 0], [5, 0]).snapshot;
    }
    expect(snapshot.status).toBe('ended');
    expect(snapshot.result?.reason).toBe('perpetual-check');
    expect(snapshot.result?.winner).toBe('black');
  });

  it('detects perpetual chase of an undefended piece as a loss for the chasing side', () => {
    const board = parseBoard([
      '....k....',
      '.........',
      '.........',
      '......n..',
      '.........',
      '.........',
      '.........',
      '.........',
      '......R..',
      '...K.....'
    ]);
    // Red chariot at (6,8) chases undefended black horse between (6,3) and (8,2)
    let snapshot = createGameSnapshot(board);
    snapshot = applyMoveToSnapshot(snapshot, [6, 8], [6, 5]).snapshot; // attacks (6,3)
    snapshot = applyMoveToSnapshot(snapshot, [6, 3], [8, 2]).snapshot; // horse flees to (8,2)
    for (let rep = 0; rep < 3 && snapshot.status === 'playing'; rep += 1) {
      snapshot = applyMoveToSnapshot(snapshot, [6, 5], [8, 5]).snapshot; // chases (8,2)
      if (snapshot.status !== 'playing') break;
      snapshot = applyMoveToSnapshot(snapshot, [8, 2], [6, 3]).snapshot; // horse flees to (6,3)
      if (snapshot.status !== 'playing') break;
      snapshot = applyMoveToSnapshot(snapshot, [8, 5], [6, 5]).snapshot; // chases (6,3)
      if (snapshot.status !== 'playing') break;
      snapshot = applyMoveToSnapshot(snapshot, [6, 3], [8, 2]).snapshot; // horse flees to (8,2)
    }
    expect(snapshot.status).toBe('ended');
    expect(snapshot.result?.reason).toBe('perpetual-chase');
    expect(snapshot.result?.winner).toBe('black');
  });

  it('disambiguates multi-file duplicate soldiers in Chinese notation', () => {
    const board = parseBoard([
      '....k....',
      '.........',
      '..P...P..',
      '..P...P..',
      '.........',
      '.........',
      '.........',
      '.........',
      '.........',
      '....K....'
    ]);
    // Red soldiers at x=2 (file 七) rows 2,3 and x=6 (file 三) rows 2,3
    expect(toChineseNotation(board, [2, 2], [3, 2])).toBe('前兵七平六');
    expect(toChineseNotation(board, [6, 3], [6, 2])).toBe('后兵三进一');
  });

  it('keeps incremental Zobrist hash identical to full hash', () => {
    const board = createInitialBoard();
    const initialHash = computeZobristHash(board, 'red');
    const piece = board[7][1]!;
    const after = applyBoardMove(board, [1, 7], [4, 7]);
    const incremental = initialHash ^ SIDE_TO_MOVE_KEY ^ pieceZobristKey(piece, 1, 7) ^ pieceZobristKey(piece, 4, 7);
    expect(incremental).toBe(computeZobristHash(after, 'black'));
  });

});
