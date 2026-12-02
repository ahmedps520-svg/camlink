import type { ReactNode, SVGProps } from 'react';

type IconProps = SVGProps<SVGSVGElement> & { size?: number };

function Svg({ size = 20, children, ...rest }: IconProps & { children: ReactNode }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      {...rest}
    >
      {children}
    </svg>
  );
}

/** Line icons drawn for this app: one weight, no fills, no decoration. */
export const Icon = {
  Monitor: (p: IconProps) => (
    <Svg {...p}>
      <rect x="2.5" y="4.5" width="19" height="13" rx="1.5" />
      <path d="M8.5 20.5h7M12 17.5v3" />
    </Svg>
  ),
  Camera: (p: IconProps) => (
    <Svg {...p}>
      <rect x="2.5" y="6.5" width="14" height="11" rx="1.5" />
      <path d="M16.5 10.5l5-2.5v8l-5-2.5z" />
    </Svg>
  ),
  Grid: (p: IconProps) => (
    <Svg {...p}>
      <rect x="3.5" y="3.5" width="17" height="17" rx="1" />
      <path d="M9.2 3.5v17M14.8 3.5v17M3.5 9.2h17M3.5 14.8h17" />
    </Svg>
  ),
  Crosshair: (p: IconProps) => (
    <Svg {...p}>
      <circle cx="12" cy="12" r="6.5" />
      <path d="M12 2.5v5M12 16.5v5M2.5 12h5M16.5 12h5" />
    </Svg>
  ),
  Frame: (p: IconProps) => (
    <Svg {...p}>
      <rect x="3" y="5" width="18" height="14" rx="1" />
      <rect x="6.5" y="8" width="11" height="8" strokeDasharray="2 2" />
    </Svg>
  ),
  Peaking: (p: IconProps) => (
    <Svg {...p}>
      <path d="M3 18l5.5-10 4 7 2.5-4 6 7z" />
      <path d="M8.5 8V5M6.5 6h4" />
    </Svg>
  ),
  Zebra: (p: IconProps) => (
    <Svg {...p}>
      <rect x="3.5" y="3.5" width="17" height="17" rx="1" />
      <path d="M3.5 12l8.5-8.5M3.5 18l14.5-14.5M6 20.5L20.5 6M12 20.5l8.5-8.5" />
    </Svg>
  ),
  Histogram: (p: IconProps) => (
    <Svg {...p}>
      <path d="M3 20.5h18" />
      <path d="M5.5 20.5v-4M9 20.5v-9M12.5 20.5v-14M16 20.5v-7M19.5 20.5v-3" />
    </Svg>
  ),
  Fit: (p: IconProps) => (
    <Svg {...p}>
      <rect x="2.5" y="4.5" width="19" height="15" rx="1.5" />
      <rect x="6" y="8" width="12" height="8" />
    </Svg>
  ),
  Fill: (p: IconProps) => (
    <Svg {...p}>
      <rect x="2.5" y="4.5" width="19" height="15" rx="1.5" />
      <path d="M7 9.5l-2.5 2.5L7 14.5M17 9.5l2.5 2.5-2.5 2.5M4.5 12h15" />
    </Svg>
  ),
  Rotate: (p: IconProps) => (
    <Svg {...p}>
      <path d="M20 12a8 8 0 1 1-2.6-5.9" />
      <path d="M20.5 3.5v4h-4" />
    </Svg>
  ),
  Flip: (p: IconProps) => (
    <Svg {...p}>
      <path d="M12 3v18" strokeDasharray="2 2.5" />
      <path d="M9 7L3.5 17H9zM15 7l5.5 10H15z" />
    </Svg>
  ),
  Record: (p: IconProps) => (
    <Svg {...p}>
      <circle cx="12" cy="12" r="8.5" />
      <circle cx="12" cy="12" r="4" fill="currentColor" stroke="none" />
    </Svg>
  ),
  Stop: (p: IconProps) => (
    <Svg {...p}>
      <circle cx="12" cy="12" r="8.5" />
      <rect x="8.5" y="8.5" width="7" height="7" rx="1" fill="currentColor" stroke="none" />
    </Svg>
  ),
  Fullscreen: (p: IconProps) => (
    <Svg {...p}>
      <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" />
    </Svg>
  ),
  ExitFullscreen: (p: IconProps) => (
    <Svg {...p}>
      <path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5" />
    </Svg>
  ),
  SwitchCamera: (p: IconProps) => (
    <Svg {...p}>
      <path d="M4 8.5h3l1.5-2.5h7L17 8.5h3a1 1 0 0 1 1 1V18a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9.5a1 1 0 0 1 1-1z" />
      <path d="M9 13.5a3 3 0 0 1 5.2-2M15 13.5a3 3 0 0 1-5.2 2" />
      <path d="M14.4 9.6v2h-2M9.6 17.4v-2h2" />
    </Svg>
  ),
  Torch: (p: IconProps) => (
    <Svg {...p}>
      <path d="M8 3.5h8v3.5l-2 3v10.5h-4V10l-2-3z" />
      <path d="M12 12.5v2" />
    </Svg>
  ),
  Sliders: (p: IconProps) => (
    <Svg {...p}>
      <path d="M4 7h9M17 7h3M4 12h3M11 12h9M4 17h11M19 17h1" />
      <circle cx="15" cy="7" r="2" />
      <circle cx="9" cy="12" r="2" />
      <circle cx="17" cy="17" r="2" />
    </Svg>
  ),
  Info: (p: IconProps) => (
    <Svg {...p}>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 11v6M12 7.5v.5" />
    </Svg>
  ),
  Close: (p: IconProps) => (
    <Svg {...p}>
      <path d="M6 6l12 12M18 6L6 18" />
    </Svg>
  ),
  Power: (p: IconProps) => (
    <Svg {...p}>
      <path d="M12 3v8" />
      <path d="M6.5 6.8a8 8 0 1 0 11 0" />
    </Svg>
  ),
  ChevronRight: (p: IconProps) => (
    <Svg {...p}>
      <path d="M9 5l7 7-7 7" />
    </Svg>
  ),
  ChevronLeft: (p: IconProps) => (
    <Svg {...p}>
      <path d="M15 5l-7 7 7 7" />
    </Svg>
  ),
  Check: (p: IconProps) => (
    <Svg {...p}>
      <path d="M5 12.5l4.5 4.5L19 7.5" />
    </Svg>
  ),
  Warning: (p: IconProps) => (
    <Svg {...p}>
      <path d="M12 4l9 15.5H3z" />
      <path d="M12 10v4.5M12 17v.5" />
    </Svg>
  ),
  Lock: (p: IconProps) => (
    <Svg {...p}>
      <rect x="5" y="10.5" width="14" height="10" rx="1.5" />
      <path d="M8 10.5V8a4 4 0 0 1 8 0v2.5" />
    </Svg>
  ),
  Qr: (p: IconProps) => (
    <Svg {...p}>
      <rect x="3.5" y="3.5" width="6.5" height="6.5" />
      <rect x="14" y="3.5" width="6.5" height="6.5" />
      <rect x="3.5" y="14" width="6.5" height="6.5" />
      <path d="M14 14h3v3h-3zM20.5 14v6.5H17M14 20.5h.5" />
    </Svg>
  ),
  Copy: (p: IconProps) => (
    <Svg {...p}>
      <rect x="8.5" y="8.5" width="12" height="12" rx="1.5" />
      <path d="M15.5 8.5v-3a1.5 1.5 0 0 0-1.5-1.5H5a1.5 1.5 0 0 0-1.5 1.5V14A1.5 1.5 0 0 0 5 15.5h3.5" />
    </Svg>
  ),
  Refresh: (p: IconProps) => (
    <Svg {...p}>
      <path d="M4 12a8 8 0 0 1 13.7-5.6M20 12a8 8 0 0 1-13.7 5.6" />
      <path d="M18 2.5v4h-4M6 21.5v-4h4" />
    </Svg>
  ),
  Standby: (p: IconProps) => (
    <Svg {...p}>
      <path d="M3 3l18 18" />
      <path d="M10.6 6.2A9.6 9.6 0 0 1 12 6c5 0 8.5 4.2 9.5 6-.4.8-1.3 2-2.6 3.2M6.3 7.9C4.4 9.2 3.1 11 2.5 12c1 1.8 4.5 6 9.5 6 1.4 0 2.7-.3 3.8-.8" />
      <path d="M9.9 10a3 3 0 0 0 4.1 4.1" />
    </Svg>
  ),
  Zoom: (p: IconProps) => (
    <Svg {...p}>
      <circle cx="10.5" cy="10.5" r="6.5" />
      <path d="M15.5 15.5L21 21M10.5 7.8v5.4M7.8 10.5h5.4" />
    </Svg>
  ),
  Download: (p: IconProps) => (
    <Svg {...p}>
      <path d="M12 3.5v12M7 11l5 5 5-5M4 20.5h16" />
    </Svg>
  ),
  Cable: (p: IconProps) => (
    <Svg {...p}>
      <path d="M7 3.5v4M11 3.5v4M5 7.5h8v3a4 4 0 0 1-8 0z" />
      <path d="M9 14.5v2a4 4 0 0 0 4 4h1a4 4 0 0 0 4-4v-6" />
      <path d="M15.5 10.5h5v-3h-5z" />
    </Svg>
  ),
  Wifi: (p: IconProps) => (
    <Svg {...p}>
      <path d="M2.5 9a14 14 0 0 1 19 0M5.5 12.5a9.5 9.5 0 0 1 13 0M8.5 16a5 5 0 0 1 7 0" />
      <path d="M12 19.5v.5" />
    </Svg>
  ),
  Share: (p: IconProps) => (
    <Svg {...p}>
      <path d="M12 15V3.5M8 7l4-4 4 4" />
      <path d="M7 10.5H5.5A1.5 1.5 0 0 0 4 12v7a1.5 1.5 0 0 0 1.5 1.5h13A1.5 1.5 0 0 0 20 19v-7a1.5 1.5 0 0 0-1.5-1.5H17" />
    </Svg>
  ),
  Plus: (p: IconProps) => (
    <Svg {...p}>
      <rect x="3.5" y="3.5" width="17" height="17" rx="3" />
      <path d="M12 8v8M8 12h8" />
    </Svg>
  ),
  Screen: (p: IconProps) => (
    <Svg {...p}>
      <rect x="6.5" y="2.5" width="11" height="19" rx="2" />
      <path d="M10.5 18.5h3" />
    </Svg>
  ),
  Paste: (p: IconProps) => (
    <Svg {...p}>
      <rect x="5" y="4.5" width="14" height="16" rx="1.5" />
      <path d="M9 4.5v-1h6v1M8.5 10h7M8.5 13.5h7M8.5 17h4" />
    </Svg>
  ),
};

export type IconName = keyof typeof Icon;
