import React, { useState } from 'react';
import { LlameroIcon } from '../../src/components/LlameroMark';

interface SiteMediaProps {
  src: string;
  alt: string;
  caption?: string;
  aspectClass?: string;
  className?: string;
  scrim?: boolean;
}

export function SiteMedia({
  src,
  alt,
  caption,
  aspectClass = 'aspect-video',
  className = '',
  scrim = false,
}: SiteMediaProps) {
  const [failed, setFailed] = useState(false);

  return (
    <figure className={`relative overflow-hidden border border-border-subtle bg-surface ${className}`}>
      <div className={`relative w-full ${aspectClass} overflow-hidden bg-elevated`}>
        {!failed ? (
          <img
            src={src}
            alt={alt}
            referrerPolicy="no-referrer"
            onError={() => setFailed(true)}
            className="h-full w-full object-cover transition-transform duration-500 ease-out"
          />
        ) : (
          <div className="h-full w-full flex flex-col items-center justify-center gap-3 p-6 bg-gradient-to-br from-surface via-elevated to-canvas text-center">
            <LlameroIcon className="h-10 w-10 text-accent" />
            <span className="font-mono text-xs text-ink-muted max-w-xs">{alt}</span>
          </div>
        )}
        {scrim && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/75 via-black/25 to-transparent"
          />
        )}
      </div>
      {caption && (
        <figcaption className="px-4 py-2.5 border-t border-border-subtle bg-surface text-xs text-ink-muted font-mono">
          {caption}
        </figcaption>
      )}
    </figure>
  );
}
