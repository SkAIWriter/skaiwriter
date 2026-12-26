import { useEffect, useRef } from 'react';
import { applyAudioOutput } from '../lib/audioOutput';

/** The one player for made audio: at the author's speed, on the device they chose in the project settings. */
export function AudioPlayer({ src, speed, autoPlay = false, className = 'w-full' }: { src: string; speed: number; autoPlay?: boolean; className?: string }) {
  const audio = useRef<HTMLAudioElement>(null);
  useEffect(() => {
    if (audio.current) audio.current.playbackRate = speed;
  }, [speed]);
  useEffect(() => {
    const el = audio.current;
    if (!el) return undefined;
    let gone = false;
    // The device first, so the first words don't come out of the wrong one.
    void applyAudioOutput(el).then(() => {
      // A browser that refuses to start by itself leaves the player's own Play button.
      if (autoPlay && !gone) el.play().catch(() => undefined);
    });
    return () => {
      gone = true;
    };
  }, [src, autoPlay]);
  return (
    <audio
      key={src}
      ref={audio}
      controls
      src={src}
      className={className}
      onLoadedMetadata={(e) => {
        // Loading a file sets the speed back to normal.
        e.currentTarget.playbackRate = speed;
      }}
      // Again on each play: headphones may have been connected since the page opened.
      onPlay={(e) => void applyAudioOutput(e.currentTarget)}
    />
  );
}
