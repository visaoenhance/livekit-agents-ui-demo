'use client';

import { type ComponentProps, type CSSProperties, useMemo } from 'react';
import { type LocalAudioTrack, type RemoteAudioTrack } from 'livekit-client';
import {
  type AgentState,
  type TrackReferenceOrPlaceholder,
  useMultibandTrackVolume,
} from '@livekit/components-react';
import { cn } from '@/lib/utils';
import { useAgentAudioVisualizerRadialAnimator } from '@/hooks/agents-ui/use-agent-audio-visualizer-radial';

/**
 * Props for the AgentAudioVisualizerRadial component.
 */
export interface AgentAudioVisualizerRadialProps {
  size?: 'icon' | 'sm' | 'md' | 'lg' | 'xl';
  state?: AgentState;
  color?: `#${string}`;
  radius?: number;
  barCount?: number;
  audioTrack?: LocalAudioTrack | RemoteAudioTrack | TrackReferenceOrPlaceholder;
  className?: string;
}

// Convert a hex color + alpha (0-1) to rgba string (Tailwind v3 compatible)
function hexAlpha(hex: string, alpha: number): string {
  try {
    const h = hex.replace('#', '');
    const r = parseInt(h.slice(0, 2), 16);
    const g = parseInt(h.slice(2, 4), 16);
    const b = parseInt(h.slice(4, 6), 16);
    return `rgba(${r},${g},${b},${alpha})`;
  } catch {
    return `rgba(128,128,128,${alpha})`;
  }
}

const SIZE_PX: Record<string, number> = {
  icon: 24, sm: 56, md: 112, lg: 224, xl: 448,
};
const RADIUS_DEFAULT: Record<string, number> = {
  icon: 6, sm: 16, md: 32, lg: 64, xl: 128,
};

export function AgentAudioVisualizerRadial({
  size = 'md',
  state = 'connecting',
  color = '#ffffff',
  radius,
  barCount,
  audioTrack,
  className,
  style,
  ...props
}: AgentAudioVisualizerRadialProps & ComponentProps<'div'>) {
  const _barCount = useMemo(() => {
    if (barCount) return barCount;
    return (size === 'icon' || size === 'sm') ? 12 : 24;
  }, [barCount, size]);

  const volumeBands = useMultibandTrackVolume(audioTrack, {
    bands: _barCount,
    loPass: 100,
    hiPass: 200,
  });

  const sequencerInterval = useMemo(() => {
    switch (state) {
      case 'connecting':
      case 'listening':   return 500;
      case 'initializing': return 250;
      case 'thinking':    return Infinity;
      default:            return 1000;
    }
  }, [state]);

  const distanceFromCenter = useMemo(
    () => radius ?? RADIUS_DEFAULT[size] ?? 32,
    [size, radius],
  );

  const highlightedIndices = useAgentAudioVisualizerRadialAnimator(
    state, _barCount, sequencerInterval,
  );

  const bands = useMemo(
    () => (audioTrack ? volumeBands : new Array(_barCount).fill(0)),
    [audioTrack, volumeBands, _barCount],
  );

  const dotSize = useMemo(
    () => (distanceFromCenter * Math.PI) / _barCount,
    [distanceFromCenter, _barCount],
  );

  const sizePx = SIZE_PX[size] ?? 112;
  const isThinking = state === 'thinking';

  return (
    <div
      data-lk-state={state}
      className={cn('relative flex items-center justify-center', className)}
      style={{
        width: sizePx,
        height: sizePx,
        ...(isThinking ? { animation: 'spin 5s linear infinite' } : {}),
        ...style,
      } as CSSProperties}
      {...props}
    >
      {bands.map((band, idx) => {
        const angle = (idx / _barCount) * Math.PI * 2;
        const isHighlighted = highlightedIndices.includes(idx) || isThinking;
        const barHeight = state === 'speaking'
          ? Math.max(dotSize, dotSize * 10 * band)
          : dotSize;

        return (
          <div
            key={`${_barCount}-${idx}`}
            className="absolute"
            style={{
              top: '50%',
              left: '50%',
              width: dotSize,
              height: dotSize,
              transform: `rotate(${angle}rad) translateY(-${distanceFromCenter}px)`,
              transformOrigin: 'center top',
              display: 'flex',
              alignItems: 'flex-start',
              justifyContent: 'center',
            }}
          >
            <div
              data-lk-index={idx}
              data-lk-highlighted={isHighlighted}
              style={{
                width: dotSize,
                height: barHeight,
                minHeight: dotSize,
                borderRadius: '9999px',
                backgroundColor: isHighlighted ? color : hexAlpha(color, 0.15),
                transition: 'background-color 150ms linear, height 100ms ease',
              }}
            />
          </div>
        );
      })}
    </div>
  );
}

