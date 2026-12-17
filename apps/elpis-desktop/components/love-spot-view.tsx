import dynamic from "next/dynamic";

export const LoveSpot = dynamic(() => import("@/components/love-spot"), {
  ssr: false,
  loading: () => <p role="status">Opening Love Spot…</p>,
});
