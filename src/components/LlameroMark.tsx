import React from 'react';

export function LlameroIcon({
  className = 'h-9 w-9',
  monochrome = false,
}: {
  className?: string;
  monochrome?: boolean;
}) {
  return (
    <svg
      viewBox="0 0 42 40"
      className={className}
      fill="none"
      aria-hidden="true"
    >
      <path
        d="M5 32 L11 10 H15.5 L9.5 32 Z"
        fill={monochrome ? 'currentColor' : 'var(--accent-secondary, currentColor)'}
        fillOpacity={monochrome ? '0.35' : '0.88'}
      />
      <path
        d="M13 32 L17.5 15 L20.5 7 L22.5 13 L26 7 L27 13.5 L35.5 15.8 L33 21.2 H25 L22.2 32 Z"
        fill="currentColor"
      />
      <circle cx="27.8" cy="16.5" r="1.2" fill="var(--bg-canvas)" />
    </svg>
  );
}

export function KineticSlashes({
  size = 'sm',
  className = '',
}: {
  size?: 'xs' | 'sm' | 'md';
  className?: string;
}) {
  const dims =
    size === 'md'
      ? { b1: 'h-5 w-1.5', b2: 'h-5 w-1', b3: 'h-5 w-1' }
      : size === 'sm'
        ? { b1: 'h-3.5 w-1', b2: 'h-3.5 w-[2.5px]', b3: 'h-3.5 w-[2.5px]' }
        : { b1: 'h-2.5 w-[3px]', b2: 'h-2.5 w-[2px]', b3: 'h-2.5 w-[2px]' };

  return (
    <span
      className={`inline-flex items-center gap-[3px] -skew-x-12 shrink-0 ${className}`}
      aria-hidden="true"
    >
      <span className={dims.b1} style={{ backgroundColor: 'var(--slash-1, var(--accent-primary))' }} />
      <span className={dims.b2} style={{ backgroundColor: 'var(--slash-2, var(--accent-primary))' }} />
      <span className={dims.b3} style={{ backgroundColor: 'var(--slash-3, var(--accent-primary))' }} />
    </span>
  );
}

export function LlameroBrandMark({
  size = 'lg',
}: {
  size?: 'sm' | 'lg';
}) {
  if (size === 'sm') {
    return (
      <span className="inline-flex items-center gap-2 select-none">
        <LlameroIcon className="h-5 w-5 text-accent shrink-0" />
        <span className="font-display italic text-sm font-bold tracking-[-0.03em] uppercase leading-none text-ink">
          LLAMERO
        </span>
      </span>
    );
  }

  return (
    <div className="flex items-center gap-3 select-none">
      <div className="h-11 w-11 flex items-center justify-center text-accent shrink-0">
        <LlameroIcon className="h-11 w-11" />
      </div>
      <div className="font-display italic text-[32px] sm:text-[36px] font-bold tracking-[-0.04em] uppercase leading-none text-ink flex items-center gap-2.5">
        <span>LLAMERO</span>
        <KineticSlashes size="md" />
      </div>
    </div>
  );
}
