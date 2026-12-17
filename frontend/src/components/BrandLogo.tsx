interface BrandLogoProps {
  size?: number;
  className?: string;
}

export function BrandLogo({ size = 22, className = '' }: BrandLogoProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      className={`text-light-primary dark:text-dark-primary shrink-0 ${className}`}
    >
      <path
        d="M6.5 19H17.5C19.9853 19 22 16.9853 22 14.5C22 12.1642 20.2208 10.2442 17.9434 10.0218C17.2131 6.58298 14.1604 4 10.5 4C6.35786 4 3 7.35786 3 11.5C3 11.7975 3.01733 12.091 3.05108 12.3795C1.83232 13.0956 1 14.4212 1 15.95C1 17.6345 2.36553 19 4.05 19H6.5Z"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinejoin="round"
      />
      <path
        d="M12 9.5V15.5M12 15.5L9.5 13M12 15.5L14.5 13"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
