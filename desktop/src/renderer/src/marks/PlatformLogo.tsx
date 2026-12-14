import { PLATFORM_LOGOS, type Platform } from "../shared";

/**
 * A device's platform logo (Phosphor Icons, MIT; foundations §Icons and marks): one colour, the current text
 * colour, as large as an agent mark. macOS, iOS and iPadOS share the Apple logo.
 */
export function PlatformLogo({ platform, label, className = "" }: { platform: Platform; label: string; className?: string }) {
  const logo = PLATFORM_LOGOS.of[platform] ?? "linux";
  return (
    <svg viewBox={PLATFORM_LOGOS.viewBox} role="img" aria-label={label} data-platform-logo={logo} className={`size-mark shrink-0 fill-current ${className}`}>
      <path d={PLATFORM_LOGOS.logos[logo]} />
    </svg>
  );
}
