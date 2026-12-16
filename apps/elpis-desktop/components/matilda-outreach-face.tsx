import { MATILDA_SHOTS, MATILDA_SHOTS_LIGHT } from "@/bridge/matilda-face.cts";

type OutreachFaceProps = { size?: number; className?: string };

/** Both outfits share the same soft smile and eye positions in the original 256px portrait. */
export function OutreachFace({ size = 32, className = "" }: OutreachFaceProps = {}) {
  return (
    <span
      role="img"
      aria-label="Matilda wearing sunglasses"
      className={`matilda-outreach-face pointer-events-none relative inline-block shrink-0 select-none ${className}`}
      style={{ width: size, height: size }}
    >
      <svg aria-hidden="true" className="absolute inset-0 size-full" viewBox="0 0 256 256">
        <image href={MATILDA_SHOTS_LIGHT.softSmile} width="256" height="256" className="dark:hidden" />
        <image href={MATILDA_SHOTS.softSmile} width="256" height="256" className="hidden dark:block" />
        <g transform="rotate(17 166 108)" fill="black">
          <path d="M75 106Q79 99 90 98L120 95V102L90 103Q80 103 75 110Z" />
          <path d="M115 94Q135 90 158 95Q168 98 177 95Q196 91 211 95L210 102
            C205 105 208 124 191 125Q179 126 175 111Q170 99 165 111C161 123 154 127 141 126C120 125 123 105 116 102Z" />
          <g fill="white">
            <path opacity=".24" d="M123 98Q142 94 160 100L156 111Q139 103 126 108ZM178 100Q193 96 205 99L202 108Q191 104 181 110Z" />
            <path opacity=".8" d="M137 98H143L132 112L129 107ZM190 99H195L185 111L183 107Z" />
            <path d="M119 97h5v2h-5zM204 97h4v2h-4z" />
          </g>
        </g>
      </svg>
    </span>
  );
}
