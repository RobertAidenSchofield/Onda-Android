import React from 'react';
import { useServerInfo } from '@/lib/jellyfin/server-info';
import { CachedImage } from './cached-image';

/** The configuration's logo, or Onda's wave emblem when it has none or fails. */
export function BrandLogo({ className }: { className?: string }) {
  const { name, logo } = useServerInfo();
  const [failed, setFailed] = React.useState(false);
  React.useEffect(() => setFailed(false), [logo]);

  if (logo && !failed) {
    return (
      <CachedImage
        data-ui="brand-logo"
        src={logo}
        alt={name ?? 'Onda'}
        onError={() => setFailed(true)}
        className={className}
      />
    );
  }

  return (
    <svg
      data-ui="brand-logo"
      viewBox="0 0 36 36"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      role="img"
      aria-label={name ?? 'Onda'}
      className={className}
    >
      <defs>
        <linearGradient
          id="onda-wave-grad"
          x1="4"
          y1="6"
          x2="32"
          y2="30"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="#FFFFFF" />
          <stop offset="50%" stopColor="#C6BFFF" />
          <stop offset="100%" stopColor="#E8C67C" />
        </linearGradient>
      </defs>
      <rect
        x="2"
        y="2"
        width="32"
        height="32"
        rx="10"
        fill="#6C5CE7"
        fillOpacity="0.92"
      />
      <path
        d="M8 21C10.8 14.8 14 13.2 18 18C22 22.8 25.2 21.2 28 15"
        stroke="url(#onda-wave-grad)"
        strokeWidth="3.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M10.5 25C13 21 15.5 20 18 22.8C20.5 25.6 23 24.6 25.5 20.5"
        stroke="rgba(255,255,255,0.55)"
        strokeWidth="2"
        strokeLinecap="round"
      />
    </svg>
  );
}
