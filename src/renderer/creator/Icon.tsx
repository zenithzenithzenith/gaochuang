import type { SVGProps } from 'react';
import type { EntryId, NoteKind } from './types';

export type IconName =
  | EntryId
  | NoteKind
  | 'sun'
  | 'moon'
  | 'motion'
  | 'plus'
  | 'close'
  | 'check'
  | 'restore'
  | 'test'
  | 'attach'
  | 'play'
  | 'arrow'
  | 'file'
  | 'sparkle';

interface CreatorIconProps extends Omit<SVGProps<SVGSVGElement>, 'name'> {
  name: IconName;
  size?: number;
}

export const CreatorIcon = ({ name, size = 18, ...rest }: CreatorIconProps) => {
  const common = {
    width: size,
    height: size,
    viewBox: '0 0 20 20',
    fill: 'none',
    'aria-hidden': true,
    ...rest
  };

  switch (name) {
    case 'workspace':
      return (
        <svg {...common}>
          <rect x="3" y="3" width="6" height="6" rx="1.6" stroke="currentColor" strokeWidth="1.5" />
          <rect x="11" y="3" width="6" height="6" rx="1.6" stroke="currentColor" strokeWidth="1.5" />
          <rect x="3" y="11" width="6" height="6" rx="1.6" stroke="currentColor" strokeWidth="1.5" />
          <rect x="11" y="11" width="6" height="6" rx="1.6" stroke="currentColor" strokeWidth="1.5" />
        </svg>
      );
    case 'editor':
      return (
        <svg {...common}>
          <rect x="4" y="2.8" width="12" height="14.4" rx="2.2" stroke="currentColor" strokeWidth="1.5" />
          <path d="M7.2 7.2H12.8M7.2 10.2H12.8M7.2 13.2H10.6" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        </svg>
      );
    case 'ai':
    case 'sparkle':
      return (
        <svg {...common}>
          <path d="M8.5 2.5L10.1 6.9L14.5 8.5L10.1 10.1L8.5 14.5L6.9 10.1L2.5 8.5L6.9 6.9L8.5 2.5Z" fill="currentColor" />
          <path d="M15.2 11.4L16 13.6L18.2 14.4L16 15.2L15.2 17.4L14.4 15.2L12.2 14.4L14.4 13.6L15.2 11.4Z" fill="currentColor" fillOpacity="0.85" />
        </svg>
      );
    case 'models':
      return (
        <svg {...common}>
          <circle cx="10" cy="4.4" r="2.1" stroke="currentColor" strokeWidth="1.5" />
          <circle cx="4.7" cy="15" r="2.1" stroke="currentColor" strokeWidth="1.5" />
          <circle cx="15.3" cy="15" r="2.1" stroke="currentColor" strokeWidth="1.5" />
          <path d="M8.6 6.3L6.1 13.1M11.4 6.3L13.9 13.1M6.8 15H13.2" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
        </svg>
      );
    case 'versions':
      return (
        <svg {...common}>
          <path d="M4.2 7.1A6.4 6.4 0 1 1 4 11.9" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          <path d="M4.1 3.8V7.3H7.6" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
          <path d="M10.1 6.7V10L12.5 11.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case 'sun':
      return (
        <svg {...common}>
          <circle cx="10" cy="10" r="3.3" stroke="currentColor" strokeWidth="1.5" />
          <path d="M10 2.4V4M10 16V17.6M2.4 10H4M16 10H17.6M4.6 4.6L5.8 5.8M14.2 14.2L15.4 15.4M15.4 4.6L14.2 5.8M5.8 14.2L4.6 15.4" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
        </svg>
      );
    case 'moon':
      return (
        <svg {...common}>
          <path d="M15.7 12.6A6.2 6.2 0 0 1 7.4 4.3A6.4 6.4 0 1 0 15.7 12.6Z" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
        </svg>
      );
    case 'motion':
      return (
        <svg {...common}>
          <path d="M3 6.8C5.2 4.8 7.4 4.8 9.5 6.8C11.6 8.8 13.8 8.8 17 6.3M3 10.6C5.2 8.6 7.4 8.6 9.5 10.6C11.6 12.6 13.8 12.6 17 10.1M3 14.4C5.2 12.4 7.4 12.4 9.5 14.4C11.6 16.4 13.8 16.4 17 13.9" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        </svg>
      );
    case 'plus':
      return (
        <svg {...common}>
          <path d="M10 4V16M4 10H16" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
        </svg>
      );
    case 'close':
      return (
        <svg {...common}>
          <path d="M5.2 5.2L14.8 14.8M14.8 5.2L5.2 14.8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
        </svg>
      );
    case 'check':
      return (
        <svg {...common}>
          <path d="M4.2 10.4L8.1 14.2L15.8 5.8" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case 'restore':
      return (
        <svg {...common}>
          <path d="M4.1 7.2A6.3 6.3 0 1 1 4 11.8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          <path d="M4 3.9V7.3H7.4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case 'test':
      return (
        <svg {...common}>
          <path d="M3.2 13.4L7.1 9.5L9.8 12.2L14.2 7.8L16.8 10.4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
          <path d="M13.2 7.8H16.8V11.4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
          <path d="M3.2 16H16.8" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" opacity="0.5" />
        </svg>
      );
    case 'attach':
      return (
        <svg {...common}>
          <path d="M8.2 10.9L13.8 5.3A2.7 2.7 0 0 1 17.6 9.1L10.8 15.9A4.5 4.5 0 0 1 4.4 9.5L10.7 3.2" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case 'play':
      return (
        <svg {...common}>
          <circle cx="10" cy="10" r="7.2" stroke="currentColor" strokeWidth="1.4" opacity="0.55" />
          <path d="M8.4 6.9L13.3 10L8.4 13.1V6.9Z" fill="currentColor" />
        </svg>
      );
    case 'arrow':
      return (
        <svg {...common}>
          <path d="M4 10H15.4M11.2 5.8L15.4 10L11.2 14.2" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case 'file':
    case 'text':
      return (
        <svg {...common}>
          <path d="M5 2.8H12.2L15.2 5.8V17.2H5V2.8Z" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
          <path d="M12 2.9V6H15.1M7.3 9.2H12.8M7.3 12H12.8M7.3 14.8H10.6" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case 'link':
      return (
        <svg {...common}>
          <path d="M8.3 11.7L11.7 8.3" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          <path d="M7.3 13.7L5.9 15.1A2.9 2.9 0 0 1 1.8 11L4.6 8.2A2.9 2.9 0 0 1 8.7 8.2" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          <path d="M12.7 6.3L14.1 4.9A2.9 2.9 0 0 1 18.2 9L15.4 11.8A2.9 2.9 0 0 1 11.3 11.8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        </svg>
      );
    case 'image':
      return (
        <svg {...common}>
          <rect x="3" y="3.5" width="14" height="13" rx="2.2" stroke="currentColor" strokeWidth="1.5" />
          <circle cx="7.4" cy="7.8" r="1.3" fill="currentColor" />
          <path d="M4.2 14.5L8.2 10.6L11.2 13.4L13.5 11.3L16 14.2" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case 'video':
      return (
        <svg {...common}>
          <rect x="3" y="4.5" width="14" height="11" rx="2.2" stroke="currentColor" strokeWidth="1.5" />
          <path d="M8.3 7.5L13 10L8.3 12.5V7.5Z" fill="currentColor" />
        </svg>
      );
    default:
      return null;
  }
};
