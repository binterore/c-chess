import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { HomeScreen } from '../src/components/HomeScreen';
import { RulesGuide } from '../src/components/RulesGuide';
import { BoardEditor } from '../src/components/BoardEditor';
import { CollectionPanel } from '../src/components/CollectionPanel';
import { ArchivePanel } from '../src/components/ArchivePanel';
import { ChessBoard } from '../src/components/ChessBoard';
import { ResultOverlay } from '../src/components/Overlays';
import { createInitialBoard } from '../src/engine/rules';
import type { PlayerProfile } from '../src/types/chess';

const profile: PlayerProfile = {
  id: 'component-test-player-secret',
  friendCode: 'FRND8899',
  name: '测试棋手',
  createdAt: Date.now(),
  gamesPlayed: 3,
  wins: 2,
  losses: 1,
  draws: 0,
  puzzlesSolved: 4,
  totalMoves: 80,
  dailyDates: ['2026-10-29']
};

describe('functional screens', () => {
  it('renders the home screen with real archive and daily entries', () => {
    const html = renderToStaticMarkup(
      <HomeScreen board={createInitialBoard()} skin="figurine" quality="balanced" renderMode="2d" soundOn onMode={() => undefined} onToggleSound={() => undefined} onSettings={() => undefined} onDaily={() => undefined} onArchive={() => undefined} onRules={() => undefined} onCollection={() => undefined} />
    );
    expect(html).toContain('棋谱库');
    expect(html).toContain('今日一局');
    expect(html).toContain('二维兼容模式');
  });

  it('renders interactive rules, editor, and season collection', () => {
    expect(renderToStaticMarkup(<RulesGuide onClose={() => undefined} />)).toContain('一子一式');
    expect(renderToStaticMarkup(<BoardEditor onStart={() => undefined} onClose={() => undefined} />)).toContain('从任意局面开始');
    expect(renderToStaticMarkup(<CollectionPanel profile={profile} records={[]} skin="classic" onSkin={() => undefined} onClose={() => undefined} />)).toContain('本季棋具工坊');
  });

  it('renders separated private sync code and public friend code in archive panel', () => {
    const html = renderToStaticMarkup(
      <ArchivePanel
        records={[]}
        profile={profile}
        friends={[{ ...profile, id: 'PEER7766', friendCode: 'PEER7766', name: '棋友甲' }]}
        onReplay={() => undefined}
        onImport={() => undefined}
        onExport={() => undefined}
        onDelete={() => undefined}
        onClear={() => undefined}
        onAddFriend={() => undefined}
        onRemoveFriend={() => undefined}
        onClose={() => undefined}
      />
    );
    expect(html).toContain('跨设备同步码（私密）');
    expect(html).toContain('FRND8899');
    expect(html).toContain('输入对方好友码添加好友');
    expect(html).toContain('棋友甲');
  });

  it('renders 2D chess board with selected piece, legal destination dots, and check highlight', () => {
    const board = createInitialBoard();
    const html = renderToStaticMarkup(
      <ChessBoard
        board={board}
        selectedId={board[7][1]?.id ?? null}
        legalMoves={[[4, 7], [1, 2]]}
        checkedId={board[0][4]?.id ?? null}
        lastMove={{ from: [1, 7], to: [4, 7] }}
        visualMove={null}
        skin="classic"
        intensity="full"
        renderMode="2d"
        flipped={false}
        onSquareClick={() => undefined}
        onAnimationComplete={() => undefined}
      />
    );
    expect(html).toContain('class="legal-dot"');
    expect(html).toContain('selected');
    expect(html).toContain('checked');
    expect(html).toContain('role="grid"');
  });

  it('renders perpetual-chase result copy cleanly', () => {
    const html = renderToStaticMarkup(
      <ResultOverlay
        open
        result={{ winner: 'black', winnerColor: 'black', reason: 'perpetual-chase' }}
        mode="local"
        playerColor="red"
        isSpectator={false}
        moveCount={16}
        puzzle={null}
        puzzleFailed={false}
        hasNextPuzzle={false}
        onClose={() => undefined}
        onReplay={() => undefined}
        onHome={() => undefined}
        onNextPuzzle={() => undefined}
        onRetryPuzzle={() => undefined}
      />
    );
    expect(html).toContain('长捉判负');
  });
});
