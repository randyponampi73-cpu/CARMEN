interface CarmenBrandMarkProps {
  size?: 'sm' | 'md' | 'lg';
  className?: string;
}

export function CarmenBrandMark({ size = 'md', className = '' }: CarmenBrandMarkProps) {
  const dim =
    size === 'lg'
      ? 'h-8 w-[28px]'
      : size === 'sm'
        ? 'h-5 w-[18px]'
        : 'h-6 w-[21px]';
  return (
    <img
      src="/logos/carmen-mark.svg"
      alt=""
      aria-hidden="true"
      className={`${dim} object-contain shrink-0 select-none ${className}`.trim()}
    />
  );
}

interface CarmenLogoProps {
  size?: 'sm' | 'md' | 'lg';
  className?: string;
}

export function CarmenLogo({ size = 'md', className = '' }: CarmenLogoProps) {
  const markDim =
    size === 'lg'
      ? 'h-[28px] w-[25px]'
      : size === 'sm'
        ? 'h-[20px] w-[18px]'
        : 'h-[22px] w-[20px]';
  const textSize =
    size === 'lg'
      ? 'text-[24px]'
      : size === 'sm'
        ? 'text-[17px]'
        : 'text-[19px]';

  return (
    <span className={`inline-flex items-center gap-[1.5px] shrink-0 select-none ${className}`.trim()}>
      <img
        src="/logos/carmen-mark.svg"
        alt=""
        aria-hidden="true"
        className={`${markDim} object-contain shrink-0`}
      />
      <span
        className={`${textSize} font-extrabold text-[#FFFFFF] tracking-[-0.03em] leading-none`}
        style={{ fontFamily: "'Plus Jakarta Sans', system-ui, sans-serif" }}
      >
        <span className="sr-only">C</span>armen
      </span>
    </span>
  );
}
