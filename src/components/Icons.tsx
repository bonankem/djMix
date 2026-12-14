import type { SVGProps } from 'react';

type P = SVGProps<SVGSVGElement> & { size?: number };
function Svg({ size = 20, children, ...rest }: P) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...rest}>
      {children}
    </svg>
  );
}
export const PlayIcon = (p: P) => <Svg {...p} fill="currentColor" stroke="none"><path d="M8 5.2v13.6a1 1 0 0 0 1.5.86l11-6.8a1 1 0 0 0 0-1.72l-11-6.8A1 1 0 0 0 8 5.2Z" /></Svg>;
export const PauseIcon = (p: P) => <Svg {...p} fill="currentColor" stroke="none"><rect x="6" y="4.5" width="4.4" height="15" rx="1.3" /><rect x="13.6" y="4.5" width="4.4" height="15" rx="1.3" /></Svg>;
export const NextIcon = (p: P) => <Svg {...p} fill="currentColor" stroke="none"><path d="M5 5.6v12.8a.8.8 0 0 0 1.2.7l9-6.4a.8.8 0 0 0 0-1.3l-9-6.4A.8.8 0 0 0 5 5.6Z" /><rect x="16.6" y="5" width="2.6" height="14" rx="1.1" /></Svg>;
export const PrevIcon = (p: P) => <Svg {...p} fill="currentColor" stroke="none"><path d="M19 5.6v12.8a.8.8 0 0 1-1.2.7l-9-6.4a.8.8 0 0 1 0-1.3l9-6.4A.8.8 0 0 1 19 5.6Z" /><rect x="4.8" y="5" width="2.6" height="14" rx="1.1" /></Svg>;
export const ShuffleIcon = (p: P) => <Svg {...p}><path d="M16 3h5v5M4 20 21 3M21 16v5h-5M15 15l6 6M4 4l5 5" /></Svg>;
export const SparkIcon = (p: P) => <Svg {...p}><path d="M12 3v4M12 17v4M3 12h4M17 12h4M5.6 5.6l2.8 2.8M15.6 15.6l2.8 2.8M18.4 5.6l-2.8 2.8M8.4 15.6l-2.8 2.8" /></Svg>;
export const LockIcon = ({ open, ...p }: P & { open?: boolean }) => <Svg {...p}><rect x="5" y="11" width="14" height="9.5" rx="2.2" /><path d={open ? 'M8 11V7.5a4 4 0 0 1 7.6-1.7' : 'M8 11V7.5a4 4 0 0 1 8 0V11'} /></Svg>;
export const TrashIcon = (p: P) => <Svg {...p}><path d="M4 7h16M9.5 7V4.8c0-.4.3-.8.8-.8h3.4c.5 0 .8.4.8.8V7M6.5 7l.8 12.2c0 .5.5.8 1 .8h7.4c.5 0 1-.3 1-.8L17.5 7M10 11v5M14 11v5" /></Svg>;
export const PlusIcon = (p: P) => <Svg {...p}><path d="M12 5v14M5 12h14" /></Svg>;
export const GearIcon = (p: P) => <Svg {...p}><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.9.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.9 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.9l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.9.3h0a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5h0a1.7 1.7 0 0 0 1.9-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.9v0a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1Z" /></Svg>;
export const HistoryIcon = (p: P) => <Svg {...p}><path d="M3 12a9 9 0 1 0 3-6.7L3 8" /><path d="M3 3v5h5M12 7.5V12l3 2" /></Svg>;
export const UploadIcon = (p: P) => <Svg {...p}><path d="M12 16V4M7 9l5-5 5 5M4 17v1.5A1.5 1.5 0 0 0 5.5 20h13a1.5 1.5 0 0 0 1.5-1.5V17" /></Svg>;
export const VolumeIcon = ({ level = 1, ...p }: P & { level?: number }) => (
  <Svg {...p}><path d="M4 9.5v5h3.6L12.5 19V5L7.6 9.5H4Z" fill="currentColor" />{level > 0 && <path d="M16 9a4.2 4.2 0 0 1 0 6" />}{level > 0.5 && <path d="M18.6 6.4a8 8 0 0 1 0 11.2" />}{level === 0 && <path d="m16 9 5 6m0-6-5 6" />}</Svg>
);
export const CloseIcon = (p: P) => <Svg {...p}><path d="M6 6l12 12M18 6 6 18" /></Svg>;
export const GripIcon = (p: P) => <Svg {...p} fill="currentColor" stroke="none"><circle cx="9" cy="6.5" r="1.4" /><circle cx="15" cy="6.5" r="1.4" /><circle cx="9" cy="12" r="1.4" /><circle cx="15" cy="12" r="1.4" /><circle cx="9" cy="17.5" r="1.4" /><circle cx="15" cy="17.5" r="1.4" /></Svg>;
export const UpIcon = (p: P) => <Svg {...p}><path d="m6 14 6-6 6 6" /></Svg>;
export const DownIcon = (p: P) => <Svg {...p}><path d="m6 10 6 6 6-6" /></Svg>;
export const SkipToIcon = (p: P) => <Svg {...p}><path d="M5 5l9 7-9 7V5Z" /><path d="M18 5v14" /></Svg>;
export const AlertIcon = (p: P) => <Svg {...p}><path d="M12 8v5M12 16.5v.01" /><circle cx="12" cy="12" r="9" /></Svg>;
export const FolderIcon = (p: P) => <Svg {...p}><path d="M3.5 7.5V18a1.5 1.5 0 0 0 1.5 1.5h14A1.5 1.5 0 0 0 20.5 18V9.5A1.5 1.5 0 0 0 19 8h-6.5L10.5 5.5H5A1.5 1.5 0 0 0 3.5 7Z" /></Svg>;
export const HeadphonesIcon = (p: P) => <Svg {...p}><path d="M4 14v-2a8 8 0 0 1 16 0v2" /><rect x="3.5" y="14" width="4.5" height="6.5" rx="1.6" /><rect x="16" y="14" width="4.5" height="6.5" rx="1.6" /></Svg>;
export const MusicIcon = (p: P) => <Svg {...p}><path d="M9 18V5l11-2v13" /><circle cx="6.5" cy="18" r="2.5" /><circle cx="17.5" cy="16" r="2.5" /></Svg>;
export const DownloadIcon = (p: P) => <Svg {...p}><path d="M12 4v12M7 11l5 5 5-5M4 19.5h16" /></Svg>;
