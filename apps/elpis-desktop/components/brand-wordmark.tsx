"use client";

import { memo, useId } from "react";

// Keep the animation names and paths stable when the gradient palette changes.
// An inline SVG's style applies to the whole page, including React Flow's .light board.
const motion = `
  .size-wordmark .ribbon { transform-box:fill-box; transform-origin:center; animation:elpis-word-arrive .65s cubic-bezier(.16,1,.3,1) both }
  .size-wordmark .ribbon-1 { animation-delay:.09s }
  .size-wordmark .ribbon-2 { animation-delay:.18s }
  .size-wordmark .letter { animation:elpis-word-letter .5s ease-out both }
  .size-wordmark .letter-0 { animation-delay:.24s }
  .size-wordmark .letter-1 { animation-delay:.31s }
  .size-wordmark .letter-2 { animation-delay:.38s }
  .size-wordmark .letter-3 { animation-delay:.45s }
  .size-wordmark .light { opacity:0; animation:elpis-word-sweep 6s 1.05s ease-in-out 1 }
  @keyframes elpis-word-arrive { from { opacity:0; transform:translate(-12px,6px) rotate(-4deg) } to { opacity:1; transform:none } }
  @keyframes elpis-word-letter { from { opacity:0; transform:translate(9px,0) } to { opacity:1; transform:none } }
  @keyframes elpis-word-sweep { 0% { opacity:0; transform:translateX(0) } 4%,18% { opacity:1 } 28%,100% { opacity:0; transform:translateX(310px) } }
`;

const ribbons = "translate(1.134 18.267) scale(.316667)";
const letters = "translate(-114 0)";

export const BrandWordmark = memo(function BrandWordmark({ dark, className, width, height }: { dark: boolean; className?: string; width?: number; height?: number }) {
  const id = `brand-${useId().replaceAll(":", "")}-word`;
  const start = dark ? "var(--wordmark-sheen)" : "var(--primary)";
  const end = dark ? "var(--wordmark-gold)" : "var(--wordmark-shadow)";
  return (
    <svg className={`size-wordmark ${className ?? ""}`} width={width} height={height} viewBox="0 5 224 110" aria-hidden="true" focusable="false">
      <title id={`${id}-${dark ? "dark" : "light"}-title`}>Elpis</title>
      <defs>
        <linearGradient id={`${id}-text`} gradientUnits={dark ? "objectBoundingBox" : "userSpaceOnUse"}
          x1="0" y1={dark ? "1" : "1503.320377"} x2="0" y2={dark ? "0" : "-413.957785"}>
          <stop stopColor={start} />
          <stop offset="1" stopColor={end} />
        </linearGradient>
        <linearGradient id={`${id}-gold`} gradientUnits="userSpaceOnUse"
          x1={dark ? "54" : "0"} y1={dark ? "20" : "18.104191"} x2={dark ? "212" : "0"} y2={dark ? "236" : "295.998636"}>
          <stop stopColor={start} />
          {dark && <stop offset=".34" stopColor="var(--wordmark-core)" />}
          {dark && <stop offset=".65" stopColor="var(--wordmark-glint)" />}
          <stop offset="1" stopColor={end} />
        </linearGradient>
        <linearGradient id={`${id}-shine`}>
          <stop stopColor="white" stopOpacity="0" />
          <stop offset=".5" stopColor="white" stopOpacity=".4" />
          <stop offset="1" stopColor="white" stopOpacity="0" />
        </linearGradient>
        <clipPath id={`${id}-clip`}>
          {[0, 1, 2, 3, 4, 5, 6].map(index => (
            <use key={index} href={`#${id}-path-${index}`} transform={index < 3 ? ribbons : letters} />
          ))}
        </clipPath>
      </defs>
      <style>{motion}</style>
      <g id={`${id}-shape`}>
        <g transform={ribbons} fill={`url(#${id}-gold)`}>
          <g className="ribbon ribbon-0">
            <path id={`${id}-path-0`} d="M108 20H228C225 45 206 62 178 62H103C67 62 38 78 29 104C26 78 32 62 47 46C63 29 85 20 108 20Z" />
          </g>
          <g className="ribbon ribbon-1">
            <path id={`${id}-path-1`} d="M72 82C52 91 36 104 35 114C34 126 51 140 75 150C90 157 105 160 124 160H155C181 160 200 142 204 115H133C94 115 70 105 72 82Z" />
          </g>
          <g className="ribbon ribbon-2">
            <path id={`${id}-path-2`} d="M42 137C53 148 65 156 79 162C69 172 70 184 81 192C91 200 110 202 133 202H180C205 202 225 216 228 236H108C86 236 67 229 52 216C36 202 28 184 28 168C28 157 33 146 42 137Z" />
          </g>
        </g>
        <g transform={letters} fill={`url(#${id}-text)`}>
          <g className="letter letter-0"><path id={`${id}-path-3`} d="M364 1490H112V0H364Z" transform="translate(187.1715 93) scale(0.0458984 -0.0458984)" /></g>
          <g className="letter letter-1"><path id={`${id}-path-4`} d="M112 -418H364V159H367C433 39 544 -21 682 -21C958 -21 1139 200 1139 529C1139 854 955 1077 683 1077C546 1077 429 1021 363 909H360V1056H112ZM623 190C458 190 350 323 350 529C350 734 458 868 623 868C779 868 884 747 884 529C884 310 779 190 623 190Z" transform="translate(207.9191 93) scale(0.0458984 -0.0458984)" /></g>
          <g className="letter letter-2"><path id={`${id}-path-5`} d="M112 0H364V1056H112ZM238 1213C324 1213 389 1275 389 1357C389 1438 324 1500 238 1500C152 1500 87 1438 87 1357C87 1275 152 1213 238 1213Z" transform="translate(261.9891 93) scale(0.0458984 -0.0458984)" /></g>
          <g className="letter letter-3"><path id={`${id}-path-6`} d="M526 -25C787 -25 974 105 974 311C974 466 877 558 668 602L478 641C390 660 338 699 338 762C338 834 406 890 517 890C632 890 709 821 711 727H948C942 944 767 1079 511 1079C253 1079 86 948 86 754C86 594 192 491 394 449L574 412C663 393 718 356 718 292C718 217 644 164 522 164C396 164 322 223 311 326H62C78 99 269 -25 526 -25Z" transform="translate(282.7367 93) scale(0.0458984 -0.0458984)" /></g>
        </g>
      </g>
      <g clipPath={`url(#${id}-clip)`}>
        <rect className="light" x="-60" y="0" width="60" height="128" fill={`url(#${id}-shine)`} />
      </g>
    </svg>
  );
});
