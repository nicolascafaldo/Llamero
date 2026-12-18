import React from 'react';

function stripWidthUtilities(cls: string): string {
  return cls
    .split(/\s+/)
    .filter((tok) => tok && !/^(?:[a-z]+:)?w-/.test(tok))
    .join(' ');
}

function FreeIntelligenceFlagSvg({ className }: { className: string }) {
  const fiClass = `${stripWidthUtilities(className)} w-auto llamero-mark-fi`;
  return (
    <svg
      viewBox="0 0 62 44"
      className={fiClass}
      fill="none"
      aria-hidden="true"
    >
      {/* 1. Kinetic Blue Speed Slash */}
      <path
        d="M2.5 39 L11.2 5.5 H15.6 L6.9 39 Z"
        fill="#3B82F6"
        fillOpacity="0.9"
      />

      {/* 2. Unified White Llama + Angled Flagpole (Single Minimal Layer) */}
      <path
        d="M9.6 39 L13.8 22.8 L15.8 11.8 L17.6 5.2 L20.1 10.6 L22.8 5.0 L24.3 11.2 L30.2 12.9 L28.6 17.2 L23.2 17.4 L22.6 23.8 L32.6 22.1 L32.1 25.3 L22.2 28.0 L22.9 39 H19.3 L17.9 32.0 L13.4 39 Z M27.5 39 L36.2 5.5 H38.6 L29.9 39 Z"
        fill="#F8FAFC"
      />
      <circle cx="24.9" cy="13.3" r="1.2" fill="#101215" />

      {/* 3. Detached Waving Red/Blue Flag with Crisp White ~ Symbol */}
      <path
        d="M39.9 6.0 C46.0 3.9, 51.6 8.8, 60.8 6.4 L57.2 22.0 C48.0 24.4, 42.4 19.6, 35.6 22.4 Z"
        fill="#E63946"
      />
      <path
        d="M36.4 19.3 C42.9 16.7, 48.5 21.4, 57.9 18.9 L57.2 22.0 C48.0 24.4, 42.4 19.6, 35.6 22.4 Z"
        fill="#3B82F6"
      />
      <path
        d="M41.4 14.9 C43.0 11.1, 45.7 10.9, 48.3 13.6 C50.9 16.3, 53.6 16.1, 55.4 12.3"
        stroke="#F8FAFC"
        strokeWidth="2.9"
        strokeLinecap="round"
        fill="none"
      />
    </svg>
  );
}

function GrandPrixCamaroSvg({ className }: { className: string }) {
  const gpClass = `${stripWidthUtilities(className)} w-auto llamero-mark-gp`;
  return (
    <svg
      viewBox="0 0 92 46"
      className={gpClass}
      fill="none"
      aria-hidden="true"
    >
      {/* Kinetic Tri-Color Speed Streaks (Lime / Pink / Orange) */}
      <path d="M2 22 L12 22 L10.2 24.4 L0.8 24.4 Z" fill="#6CC400" />
      <path d="M4 26.8 L12.8 26.8 L11.3 29 L2.6 29 Z" fill="#EC4899" />
      <path d="M1.2 31.6 L10 31.6 L8.6 33.8 L0.2 33.8 Z" fill="#F97316" />

      {/* Track Shadow */}
      <line
        x1="15"
        y1="42.2"
        x2="86"
        y2="42.2"
        stroke="#14171C"
        strokeOpacity="0.2"
        strokeWidth="1.6"
        strokeLinecap="round"
      />

      {/* Orange Racing Scarf Fluttering Behind Llama */}
      <path
        d="M39.2 17.5 L30.2 15.2 L32.8 18.4 L28 19.6 L38.4 21 Z"
        fill="#F97316"
      />

      {/* Llama Driver (Swept-Back Ears, Snout & Pink Racing Shades) */}
      <path
        d="M36.8 24.2 L39.6 11.4 L37.6 4.2 L42.1 9 L43.8 3.2 L46.6 9.6 L53.4 11.2 L52.6 15.6 L46.5 15.9 L45.3 24.2 Z"
        fill="#FFFFFF"
        stroke="#14171C"
        strokeWidth="1.25"
        strokeLinejoin="round"
      />
      {/* Llama Hoof Reaching for the Steering Wheel */}
      <path
        d="M45.5 20.6 L51.4 19.8"
        stroke="#14171C"
        strokeWidth="3.2"
        strokeLinecap="round"
      />
      <path
        d="M45.5 20.6 L51.4 19.8"
        stroke="#FFFFFF"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
      {/* Pink Racing Shades */}
      <path d="M44.6 11.1 L51.1 11.6 L50.4 14 L44.2 13.5 Z" fill="#EC4899" />
      <path d="M45.8 12 L48 12.2" stroke="#FFFFFF" strokeWidth="0.9" strokeLinecap="round" />

      {/* Steering Wheel & Slanted Camaro Windshield */}
      <path
        d="M51 18.2 L53.4 22.8"
        stroke="#14171C"
        strokeWidth="1.8"
        strokeLinecap="round"
      />
      <path d="M54.5 23.2 L58.8 14.5 L60.8 15.1 L57.2 23.2 Z" fill="#14171C" />
      <path
        d="M55.8 22.2 L59 15.8"
        stroke="#9CA3AF"
        strokeWidth="0.9"
        strokeLinecap="round"
      />

      {/* Sculpted Muscle-Car Camaro Hood Bulge */}
      <path d="M61 21.3 L66.2 19.4 L75.5 20.5 L75.2 21.9 Z" fill="#2A303C" />

      {/* Rear Ducktail Spoiler Accent (Track Orange) */}
      <path d="M15.2 18.9 L21.8 21.4 L20.4 23 L14.5 20.7 Z" fill="#F97316" />

      {/* Main Camaro Fastback Body */}
      <path
        d="M15.6 20.4 L21.4 21.9 L35.2 21.9 L37.2 23.4 L56.4 23.4 L60.2 21.2 L77.8 21.8 L86.6 24.4 L89.2 29.4 L88.3 33.8 L82.8 34.8 L80.8 34.8 A7.8 7.8 0 0 0 65.2 34.8 L37.8 34.8 A7.8 7.8 0 0 0 22.2 34.8 L15.6 34.2 L13.6 29.8 L14.8 23.2 Z"
        fill="#181B22"
      />

      {/* Racing Livery Stripes (Lime Green + Hot Pink) */}
      <path d="M14.7 26.6 L86.8 26.6 L88 29.1 L14.2 29.1 Z" fill="#6CC400" />
      <path d="M14.4 29.6 L88.1 29.6 L88.4 31.2 L14.5 31.2 Z" fill="#EC4899" />

      {/* Camaro Headlight Slit (Lime) + Front Chin Splitter (Orange) */}
      <path d="M84.4 24.9 L88.2 26.5 L87.7 28.2 L83.9 26.9 Z" fill="#84CC16" />
      <path d="M82.4 33.2 L89.4 33.2 L88.8 34.9 L82 34.9 Z" fill="#F97316" />

      {/* Rear Wheel (Tire, Alloy Rim, Lime Hub) */}
      <circle cx="30" cy="35" r="6.7" fill="#111318" />
      <circle cx="30" cy="35" r="4.1" fill="#E6E8EC" />
      <circle cx="30" cy="35" r="1.9" fill="#6CC400" />

      {/* Front Wheel (Tire, Alloy Rim, Pink Hub) */}
      <circle cx="73" cy="35" r="6.7" fill="#111318" />
      <circle cx="73" cy="35" r="4.1" fill="#E6E8EC" />
      <circle cx="73" cy="35" r="1.9" fill="#EC4899" />
    </svg>
  );
}

function ClusterAmberMiniPcSvg({ className }: { className: string }) {
  const caClass = `${stripWidthUtilities(className)} w-auto llamero-mark-ca`;
  return (
    <svg
      viewBox="0 0 50 44"
      className={caClass}
      fill="none"
      aria-hidden="true"
    >
      {/* 1. Flat Angular Mini PC Top Deck (Cluster Amber) */}
      <path
        d="M7.2 6.5 H42.5 L47.5 25.5 H2.2 Z"
        fill="#E5A93C"
      />

      {/* 2. Llamero Logo Stamped on Top of the Mini PC */}
      <g transform="translate(11.2, 4.4) scale(0.67, 0.60)">
        <path
          d="M5 32 L11 10 H15.5 L9.5 32 Z"
          fill="#0E0E10"
          fillOpacity="0.42"
        />
        <path
          d="M13 32 L17.5 15 L20.5 7 L22.5 13 L26 7 L27 13.5 L35.5 15.8 L33 21.2 H25 L22.2 32 Z"
          fill="#0E0E10"
        />
        <circle cx="27.8" cy="16.5" r="1.25" fill="#E5A93C" />
      </g>

      {/* 3. Flat Machined Mini PC Front Bezel + Crisp Negative-Space I/O */}
      <path
        d="M2.2 27.7 H47.5 V37.6 H2.2 Z"
        fill="#F4F4F5"
      />
      <rect x="6" y="30.6" width="10.5" height="1.7" fill="#0E0E10" />
      <rect x="6" y="33.5" width="10.5" height="1.7" fill="#0E0E10" />
      <rect x="21.5" y="31.5" width="5.2" height="2.4" rx="1.2" fill="#0E0E10" />
      <rect x="29" y="31.5" width="5.2" height="2.4" rx="1.2" fill="#0E0E10" />
      <circle cx="41.2" cy="32.7" r="2.5" fill="#0E0E10" />
      <circle cx="41.2" cy="32.7" r="1.45" fill="#4ADE80" />
    </svg>
  );
}

function AcidwaveLiquidLlamaSvg({ className }: { className: string }) {
  const awClass = `${stripWidthUtilities(className)} w-auto llamero-mark-aw`;
  return (
    <svg
      viewBox="0 0 46 44"
      className={awClass}
      fill="none"
      aria-hidden="true"
    >
      {/* 1. Electric Cyan Liquid Wave & Trailing Droplet */}
      <path
        d="M6.2 35.5 C4.4 31.2, 8.8 26.8, 7.6 22.0 C6.4 17.4, 10.6 13.6, 13.0 9.6 C14.5 7.2, 16.9 8.6, 15.6 11.4 C13.8 15.2, 10.8 18.4, 11.9 22.6 C13.0 26.8, 9.6 31.2, 10.4 35.5 C10.7 37.2, 7.0 37.4, 6.2 35.5 Z"
        fill="#00E5FF"
        fillOpacity="0.92"
      />
      <circle cx="7.4" cy="39.6" r="1.75" fill="#00E5FF" />

      {/* 2. Hot Magenta Melting Liquid Llama Silhouette */}
      <path
        d="M12.8 34.2 C12.8 29.0, 14.4 23.2, 16.6 16.2 C17.4 12.2, 17.5 6.8, 19.0 5.4 C20.4 4.2, 21.6 6.8, 22.2 10.4 C23.5 8.0, 24.4 4.8, 26.0 5.0 C27.6 5.2, 27.6 9.2, 27.6 12.2 C31.2 12.4, 36.2 13.2, 39.2 15.2 C41.2 16.5, 40.6 19.4, 38.4 20.6 C36.2 21.8, 32.0 21.6, 28.4 21.8 C27.2 25.0, 27.6 29.6, 27.4 33.4 C27.2 35.6, 24.4 35.8, 24.2 33.6 C24.0 31.4, 22.2 31.4, 22.0 34.2 L21.8 37.2 C21.6 39.6, 18.6 39.6, 18.6 37.0 C18.6 34.2, 17.2 33.2, 16.2 34.8 C15.2 36.4, 12.8 36.2, 12.8 34.2 Z"
        fill="#FF2E97"
      />

      {/* 3. Acid Gold Swirling Liquid Ribbon & Hanging Snout Drip */}
      <path
        d="M36.6 18.4 C33.4 19.6, 28.8 18.8, 25.8 20.6 C23.2 22.2, 24.0 26.4, 21.8 30.2 C20.4 32.4, 17.6 31.8, 18.2 29.2 C19.0 25.8, 17.4 22.8, 19.6 19.6 C21.2 17.4, 24.2 18.8, 27.2 18.2 C30.6 17.5, 34.4 17.0, 36.6 18.4 Z"
        fill="#FFD166"
      />
      <path
        d="M38.6 22.8 C38.6 22.8, 40.4 25.2, 40.4 26.4 A1.8 1.8 0 1 1 36.8 26.4 C36.8 25.2, 38.6 22.8, 38.6 22.8 Z"
        fill="#FFD166"
      />

      {/* 4. Cyan Ear Gloss, Floating Drip & Psychedelic Eye */}
      <path
        d="M25.4 7.0 C26.2 8.2, 26.4 10.2, 25.8 11.8 C25.4 12.6, 24.4 12.2, 24.5 11.2 C24.6 9.8, 24.6 8.2, 25.4 7.0 Z"
        fill="#00E5FF"
        fillOpacity="0.88"
      />
      <circle cx="26.2" cy="39.2" r="1.45" fill="#00E5FF" />
      <circle cx="28.6" cy="15.6" r="1.85" fill="#120E1F" />
      <circle cx="29.0" cy="15.3" r="0.7" fill="#00E5FF" />
    </svg>
  );
}

function BedrockLlamaSvg({ className }: { className: string }) {
  const brClass = `${stripWidthUtilities(className)} w-auto llamero-mark-br`;
  return (
    <svg
      viewBox="0 0 45 42"
      className={brClass}
      fill="none"
      shapeRendering="crispEdges"
      aria-hidden="true"
    >
      {/* 1. Stepped Blocky Emerald Speed Slash */}
      <rect x="3" y="27" width="4" height="9" fill="#34D399" fillOpacity="0.9" />
      <rect x="6" y="21" width="4" height="9" fill="#34D399" fillOpacity="0.9" />
      <rect x="9" y="15" width="4" height="9" fill="#34D399" fillOpacity="0.9" />
      <rect x="12" y="9" width="4" height="9" fill="#34D399" fillOpacity="0.9" />

      {/* 2. Twin Blocky Ears */}
      <rect x="21" y="6" width="3" height="9" fill="#38BDF8" />
      <rect x="21" y="6" width="3" height="3" fill="#E6EDF7" />
      <rect x="27" y="6" width="3" height="9" fill="#38BDF8" />
      <rect x="27" y="6" width="3" height="3" fill="#E6EDF7" />

      {/* 3. Faceted Blocky Llamero Head & Snout */}
      <rect x="21" y="12" width="12" height="3" fill="#E6EDF7" />
      <rect x="18" y="15" width="15" height="9" fill="#38BDF8" />
      <rect x="33" y="15" width="9" height="6" fill="#38BDF8" />
      <rect x="33" y="15" width="6" height="3" fill="#E6EDF7" />
      <rect x="33" y="21" width="6" height="3" fill="#0EA5E9" />
      <rect x="29" y="17" width="3" height="3" fill="#0B0F17" />

      {/* 4. Stepped Neck & Subtle Bedrock Facet Accents */}
      <rect x="18" y="24" width="12" height="6" fill="#38BDF8" />
      <rect x="27" y="24" width="3" height="3" fill="#0EA5E9" />
      <rect x="15" y="30" width="12" height="6" fill="#38BDF8" />
      <rect x="15" y="33" width="3" height="3" fill="#1E293B" />
      <rect x="21" y="33" width="3" height="3" fill="#0EA5E9" />
      <rect x="24" y="33" width="3" height="3" fill="#1E293B" />
    </svg>
  );
}

function TokyoNightGodzillaLlamaSvg({ className }: { className: string }) {
  const tnClass = `${stripWidthUtilities(className)} w-auto llamero-mark-tn`;
  return (
    <svg
      viewBox="0 0 64 44"
      className={tnClass}
      fill="none"
      aria-hidden="true"
    >
      {/* 1. Seven Evenly Spaced Ear-Geometry Dorsal Spikes in Matching Kaiju Green */}
      <path
        d="M25.0 12.4 L20.4 12.4 L24.5 15.2 Z M24.3 16.5 L18.3 16.5 L23.7 19.9 Z M23.6 20.8 L16.4 20.3 L22.4 24.7 Z M22.1 25.8 L15.7 24.4 L20.5 29.1 Z M19.3 31.1 L14.6 27.8 L16.5 33.1 Z M14.4 34.1 L11.4 30.1 L11.5 34.7 Z M9.2 34.8 L7.4 31.3 L6.8 34.9 Z"
        fill="#9ECE6A"
      />

      {/* 2. Unified Godzilla Llama (Free-Intelligence Llama Base + Sweeping Kaiju Tail, Claws & Roaring Jaw) */}
      <path
        d="M17.6 39 L18.2 36.2 C12.4 38.6, 5.8 38.2, 2.0 34.8 L3.6 32.8 C7.8 34.6, 13.8 33.6, 18.8 29.8 L21.8 22.8 L23.8 11.8 L25.6 5.2 L28.1 10.6 L30.8 5.0 L32.3 11.2 L38.6 12.1 L37.5 14.8 L32.8 15.2 L37.1 17.3 L35.9 19.3 L31.2 18.2 L30.6 23.5 L37.2 22.3 L38.6 24.0 L36.1 24.4 L37.4 26.2 L34.6 25.9 L30.2 27.9 L30.9 39 H27.3 L25.9 32.0 L21.4 39 Z"
        fill="#9ECE6A"
      />
      <circle cx="32.9" cy="13.3" r="1.35" fill="#16161E" />
      <circle cx="33.2" cy="13.2" r="0.6" fill="#7AA2F7" />

      {/* 3. Cleanly Detached 3-Layer Atomic Breath Beam Aligned With Roaring Jaw */}
      <path
        d="M39.8 15.1 L57.4 9.6 L55.4 12.6 L62.8 11.8 L59.0 16.0 L62.2 20.2 L55.2 19.2 L57.0 22.2 L39.8 16.9 Z"
        fill="#BB9AF7"
        fillOpacity="0.9"
      />
      <path
        d="M40.2 15.5 L56.4 12.3 L55.0 14.4 L60.4 16.0 L54.8 17.6 L56.0 19.6 L40.2 16.5 Z"
        fill="#7AA2F7"
      />
      <path
        d="M40.6 15.8 L53.6 14.8 L52.6 16.0 L56.8 16.0 L52.6 16.5 L53.4 17.2 L40.6 16.2 Z"
        fill="#C0CAF5"
      />
    </svg>
  );
}

export function LlameroIcon({
  className = 'h-9 w-9',
  monochrome = false,
}: {
  className?: string;
  monochrome?: boolean;
}) {
  return (
    <>
      <svg
        viewBox="0 0 42 40"
        className={`${className} llamero-mark-default`}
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
      <FreeIntelligenceFlagSvg className={className} />
      <GrandPrixCamaroSvg className={className} />
      <ClusterAmberMiniPcSvg className={className} />
      <AcidwaveLiquidLlamaSvg className={className} />
      <BedrockLlamaSvg className={className} />
      <TokyoNightGodzillaLlamaSvg className={className} />
    </>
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
      <div className="h-11 flex items-center justify-center text-accent shrink-0">
        <LlameroIcon className="h-11 w-11" />
      </div>
      <div className="font-display italic text-[32px] sm:text-[36px] font-bold tracking-[-0.04em] uppercase leading-none text-ink flex items-center gap-2.5">
        <span>LLAMERO</span>
        <KineticSlashes size="md" />
      </div>
    </div>
  );
}
