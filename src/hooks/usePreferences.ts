import { useCallback, useEffect, useState } from 'react';
import type { BoardSkin, EffectIntensity, QualityLevel, RenderMode } from '../types/chess';
import { soundManager } from '../audio/soundManager';

function initialReducedMotion(): boolean {
  return typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function storedIntensity(): EffectIntensity {
  const value = localStorage.getItem('jiangjie-intensity');
  if (value === 'full' || value === 'reduced' || value === 'off') return value;
  return initialReducedMotion() ? 'reduced' : 'full';
}

function storedSkin(): BoardSkin {
  const item = localStorage.getItem('jiangjie-skin-v4');
  return item === 'classic' || item === 'jade' || item === 'bronze' ? item : 'figurine';
}

function storedQuality(): QualityLevel {
  const value = localStorage.getItem('jiangjie-quality');
  return value === 'high' || value === 'low' ? value : 'balanced';
}

function storedRenderMode(): RenderMode {
  const value = localStorage.getItem('jiangjie-render-mode');
  return value === '3d' || value === '2d' ? value : 'auto';
}

function loadPuzzleProgress(): string[] {
  try {
    const value = JSON.parse(localStorage.getItem('jiangjie-puzzle-progress') ?? '[]');
    return Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

export function usePreferences() {
  const [soundOn, setSoundOn] = useState(() => localStorage.getItem('jiangjie-sound') !== 'off');
  const [intensity, setIntensity] = useState<EffectIntensity>(storedIntensity);
  const [skin, setSkin] = useState<BoardSkin>(storedSkin);
  const [quality, setQuality] = useState<QualityLevel>(storedQuality);
  const [renderMode, setRenderMode] = useState<RenderMode>(storedRenderMode);
  const [prefersReduced, setPrefersReduced] = useState(initialReducedMotion);
  const [puzzleProgressIds, setPuzzleProgressIds] = useState<string[]>(loadPuzzleProgress);

  useEffect(() => {
    soundManager.setEnabled(soundOn);
    localStorage.setItem('jiangjie-sound', soundOn ? 'on' : 'off');
    const unlock = () => void soundManager.unlock();
    window.addEventListener('pointerdown', unlock, { once: true });
    return () => window.removeEventListener('pointerdown', unlock);
  }, [soundOn]);

  useEffect(() => {
    localStorage.setItem('jiangjie-intensity', intensity);
    localStorage.setItem('jiangjie-skin-v4', skin);
    localStorage.setItem('jiangjie-quality', quality);
    localStorage.setItem('jiangjie-render-mode', renderMode);
  }, [intensity, quality, renderMode, skin]);

  useEffect(() => {
    const media = window.matchMedia('(prefers-reduced-motion: reduce)');
    const listener = () => {
      setPrefersReduced(media.matches);
      if (media.matches && !localStorage.getItem('jiangjie-intensity')) setIntensity('reduced');
    };
    media.addEventListener('change', listener);
    return () => media.removeEventListener('change', listener);
  }, []);

  const markPuzzleSolved = useCallback((puzzleId: string) => {
    setPuzzleProgressIds((current) => {
      if (current.includes(puzzleId)) return current;
      const next = [...current, puzzleId];
      localStorage.setItem('jiangjie-puzzle-progress', JSON.stringify(next));
      return next;
    });
  }, []);

  const clearPuzzleProgress = useCallback(() => {
    setPuzzleProgressIds([]);
    localStorage.removeItem('jiangjie-puzzle-progress');
  }, []);

  return {
    soundOn,
    setSoundOn,
    intensity,
    setIntensity,
    skin,
    setSkin,
    quality,
    setQuality,
    renderMode,
    setRenderMode,
    prefersReduced,
    puzzleProgressIds,
    markPuzzleSolved,
    clearPuzzleProgress
  };
}
