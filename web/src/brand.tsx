/**
 * Statzy's mark: three report bars, the middle one ending in a spark (the
 * assistant). The source files, and the icons made from them, are in brand/.
 */

const SPARK =
  'M300 524H650C775 524 828 470 858 267C861 247 874 236 892 236C910 236 921 248 924 267C954 467 1010 524 1201 565C1218 569 1227 577 1227 590C1227 603 1218 611 1201 615C1027 649 971 701 934 873C930 893 920 904 903 904C886 904 877 893 873 873C839 716 777 655 650 655H300C264 655 234 626 234 590C234 553 264 524 300 524Z';

function Bars() {
  return (
    <>
      <rect className="statzy-top" x="350" y="344" width="382" height="128" rx="64" />
      <rect className="statzy-bottom" x="134" y="713" width="644" height="135" rx="67.5" />
      <path className="statzy-spark" d={SPARK} />
    </>
  );
}

/** The mark on its own, wider than tall; its top bar lightens in the dark theme. */
export function StatzyMark({ className }: { className?: string }) {
  return (
    <svg className={`statzy-mark${className ? ` ${className}` : ''}`} viewBox="120 222 1121 696" aria-hidden="true" focusable="false">
      <Bars />
    </svg>
  );
}

/** While the app starts: the mark in the middle of the page, its bars lighting up in turn, and the words under it. */
export function BootLoading({ label }: { label: string }) {
  return (
    <div className="boot" role="status">
      <StatzyMark className="boot-mark" />
      <span className="boot-text">{label}</span>
    </div>
  );
}

/** The mark on its tile, as the app's icon: where a square is wanted. */
export function StatzyIcon({ className }: { className?: string }) {
  return (
    <svg className={`statzy-icon${className ? ` ${className}` : ''}`} viewBox="0 0 1360 1360" aria-hidden="true" focusable="false">
      <rect className="statzy-tile" width="1360" height="1360" rx="300" />
      <g transform="translate(680 680) scale(1.02) translate(-680 -570)">
        <Bars />
      </g>
    </svg>
  );
}
