import { useEffect, useRef, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { Icon } from './icons';

export function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(' ');
}

// ---------- buttons ----------

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger';
  size?: 'md' | 'lg' | 'sm';
  block?: boolean;
};

export function Button({ variant = 'secondary', size = 'md', block, className, type = 'button', ...rest }: ButtonProps) {
  return (
    <button
      type={type}
      className={cx(
        'inline-flex items-center justify-center gap-2 rounded-[var(--radius-ctl)] font-medium tracking-[0.01em] transition-colors duration-150 disabled:opacity-40',
        size === 'lg' && 'h-12 px-5 text-[15px]',
        size === 'md' && 'h-10 px-4 text-[14px]',
        size === 'sm' && 'h-8 px-3 text-[12px]',
        block && 'w-full',
        variant === 'primary' && 'bg-fg text-ink-0 active:bg-fg-2',
        variant === 'secondary' && 'border border-line-2 bg-ink-3 text-fg active:bg-ink-4',
        variant === 'ghost' && 'text-fg-2 active:bg-ink-3 active:text-fg',
        variant === 'danger' && 'border border-bad/40 bg-bad/10 text-bad active:bg-bad/20',
        className,
      )}
      {...rest}
    />
  );
}

type IconButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  label: string;
  active?: boolean;
  tone?: 'default' | 'rec' | 'warn';
  caption?: string;
};

/** Square control used on top of live video. `active` reads as a lit key. */
export function IconButton({ label, active, tone = 'default', caption, className, children, type = 'button', ...rest }: IconButtonProps) {
  return (
    <button
      type={type}
      aria-label={label}
      aria-pressed={active === undefined ? undefined : active}
      title={label}
      className={cx(
        'relative flex h-11 min-w-11 shrink-0 flex-col items-center justify-center gap-0.5 rounded-[var(--radius-ctl)] border px-1.5 transition-colors duration-150 disabled:opacity-35',
        active
          ? tone === 'rec'
            ? 'border-rec/60 bg-rec/20 text-rec'
            : tone === 'warn'
              ? 'border-warn/50 bg-warn/15 text-warn'
              : 'border-line-3 bg-fg/[0.14] text-fg'
          : 'border-transparent text-fg-2 active:bg-fg/10 active:text-fg',
        className,
      )}
      {...rest}
    >
      {children}
      {caption && <span className="label !text-[8px] !leading-none !tracking-[0.1em] text-current opacity-80">{caption}</span>}
    </button>
  );
}

// ---------- indicators ----------

export function StatusDot({ tone, blink }: { tone: 'ok' | 'warn' | 'bad' | 'idle' | 'rec'; blink?: boolean }) {
  return (
    <span
      className={cx(
        'inline-block h-1.5 w-1.5 shrink-0 rounded-full',
        tone === 'ok' && 'bg-ok',
        tone === 'warn' && 'bg-warn',
        tone === 'bad' && 'bg-bad',
        tone === 'rec' && 'bg-rec',
        tone === 'idle' && 'bg-fg-4',
        blink && 'animate-tally',
      )}
    />
  );
}

export function SignalBars({ bars, className }: { bars: 0 | 1 | 2 | 3 | 4; className?: string }) {
  const tone = bars >= 3 ? 'bg-ok' : bars === 2 ? 'bg-warn' : 'bg-bad';
  return (
    <span className={cx('inline-flex h-3 items-end gap-[2px]', className)} role="img" aria-label={`Signal ${bars} of 4`}>
      {[1, 2, 3, 4].map((n) => (
        <span key={n} className={cx('w-[3px] rounded-[1px]', n <= bars ? tone : 'bg-fg-4')} style={{ height: `${3 + n * 2.25}px` }} />
      ))}
    </span>
  );
}

/** One HUD cell: tiny label above a mono value. */
export function Readout({
  label,
  value,
  unit,
  tone,
  className,
  testId,
}: {
  label: string;
  value: ReactNode;
  unit?: string;
  tone?: 'ok' | 'warn' | 'bad';
  className?: string;
  testId?: string;
}) {
  return (
    <div className={cx('flex min-w-0 flex-col justify-center px-2.5 leading-none', className)} data-testid={testId}>
      <span className="label !text-[8px]">{label}</span>
      <span
        className={cx(
          'readout mt-[3px] whitespace-nowrap text-[12px] leading-none',
          tone === 'ok' && 'text-ok',
          tone === 'warn' && 'text-warn',
          tone === 'bad' && 'text-bad',
          !tone && 'text-fg',
        )}
      >
        {value}
        {unit && <span className="ml-[2px] text-[9px] text-fg-3">{unit}</span>}
      </span>
    </div>
  );
}

export function Divider({ vertical }: { vertical?: boolean }) {
  return <span className={vertical ? 'h-5 w-px shrink-0 bg-line-2' : 'block h-px w-full bg-line'} />;
}

// ---------- form controls ----------

export function Segmented<T extends string | number>({
  options,
  value,
  onChange,
  disabled,
  size = 'md',
  ariaLabel,
}: {
  options: Array<{ value: T; label: string; hint?: string; disabled?: boolean }>;
  value: T | null;
  onChange: (value: T) => void;
  disabled?: boolean;
  size?: 'sm' | 'md';
  ariaLabel?: string;
}) {
  return (
    <div
      role="radiogroup"
      aria-label={ariaLabel}
      className={cx('flex flex-wrap gap-1', disabled && 'pointer-events-none opacity-40')}
    >
      {options.map((opt) => {
        const selected = opt.value === value;
        return (
          <button
            key={String(opt.value)}
            type="button"
            role="radio"
            aria-checked={selected}
            disabled={opt.disabled}
            title={opt.hint}
            onClick={() => onChange(opt.value)}
            className={cx(
              'readout rounded-[6px] border transition-colors duration-150 disabled:opacity-35',
              size === 'sm' ? 'h-8 px-2.5 text-[11px]' : 'h-9 px-3 text-[12px]',
              selected ? 'border-fg bg-fg text-ink-0' : 'border-line-2 bg-ink-3 text-fg-2 active:bg-ink-4',
            )}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}

export function Toggle({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cx(
        'relative h-6 w-10 shrink-0 rounded-full border transition-colors duration-150 disabled:opacity-40',
        checked ? 'border-fg bg-fg' : 'border-line-3 bg-ink-4',
      )}
    >
      <span
        className={cx(
          'absolute top-1/2 h-4 w-4 -translate-y-1/2 rounded-full transition-[left] duration-150',
          checked ? 'left-[19px] bg-ink-0' : 'left-[3px] bg-fg-2',
        )}
      />
    </button>
  );
}

export function Slider({
  value,
  min,
  max,
  step,
  onChange,
  label,
  disabled,
}: {
  value: number;
  min: number;
  max: number;
  step: number;
  onChange: (v: number) => void;
  label: string;
  disabled?: boolean;
}) {
  const pct = max > min ? ((value - min) / (max - min)) * 100 : 0;
  return (
    <input
      type="range"
      aria-label={label}
      className="camlink-range no-touch w-full"
      style={{ ['--pct' as string]: `${Math.min(100, Math.max(0, pct))}%` }}
      min={min}
      max={max}
      step={step}
      value={value}
      disabled={disabled}
      onChange={(e) => onChange(Number(e.target.value))}
    />
  );
}

/** Label + control row used inside panels. */
export function Field({ label, hint, children, stacked }: { label: string; hint?: ReactNode; children: ReactNode; stacked?: boolean }) {
  return (
    <div className={cx('py-2.5', stacked ? 'flex flex-col gap-2' : 'flex items-center justify-between gap-4')}>
      <div className="min-w-0">
        <div className="label">{label}</div>
        {hint && <div className="mt-1 text-[11px] leading-snug text-fg-3">{hint}</div>}
      </div>
      <div className={stacked ? '' : 'shrink-0'}>{children}</div>
    </div>
  );
}

export function SectionTitle({ children }: { children: ReactNode }) {
  return <h3 className="label mb-1 mt-4 border-b border-line pb-2 !text-fg-2 first:mt-0">{children}</h3>;
}

// ---------- panel / sheet ----------

/**
 * Side panel on wide screens, bottom sheet on narrow ones. Rendered above live
 * video, so it is translucent and never covers the whole picture on a tablet.
 */
export function Sheet({
  title,
  onClose,
  children,
  wide,
  testId,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  wide?: boolean;
  testId?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="animate-fade-in absolute inset-0 z-40 flex items-end justify-center sm:items-stretch sm:justify-end" data-testid={testId}>
      <button type="button" aria-label="Close panel" className="absolute inset-0 bg-black/35 sm:bg-black/15" onClick={onClose} />
      <div
        ref={ref}
        role="dialog"
        aria-label={title}
        className={cx(
          'glass relative flex max-h-[82%] w-full flex-col rounded-t-[14px] sm:max-h-none sm:rounded-none sm:border-y-0 sm:border-r-0',
          wide ? 'sm:w-[460px]' : 'sm:w-[380px]',
        )}
        style={{ paddingBottom: 'var(--sab)', paddingRight: 'var(--sar)' }}
      >
        <div className="flex h-12 shrink-0 items-center justify-between border-b border-line pl-4 pr-2 sm:mt-[var(--sat)]">
          <span className="label !text-[10px] !text-fg">{title}</span>
          <button type="button" aria-label="Close" onClick={onClose} className="flex h-10 w-10 items-center justify-center rounded-md text-fg-2 active:bg-fg/10">
            <Icon.Close size={18} />
          </button>
        </div>
        <div className="scroll-y min-h-0 flex-1 px-4 pb-5 pt-3">{children}</div>
      </div>
    </div>
  );
}

/** Inline message block: explanation plus optional action. */
export function Notice({
  tone = 'info',
  title,
  children,
  action,
}: {
  tone?: 'info' | 'warn' | 'bad' | 'ok';
  title?: string;
  children?: ReactNode;
  action?: ReactNode;
}) {
  const color = tone === 'warn' ? 'border-warn/35 text-warn' : tone === 'bad' ? 'border-bad/40 text-bad' : tone === 'ok' ? 'border-ok/35 text-ok' : 'border-line-2 text-fg-2';
  return (
    <div className={cx('rounded-[8px] border bg-ink-2/80 px-3 py-2.5', color)}>
      {title && <div className="text-[13px] font-medium leading-snug">{title}</div>}
      {children && <div className={cx('text-[12px] leading-relaxed text-fg-2', title && 'mt-1')}>{children}</div>}
      {action && <div className="mt-2.5">{action}</div>}
    </div>
  );
}

export function Spinner({ size = 16 }: { size?: number }) {
  return (
    <span className="relative inline-block overflow-hidden rounded-full bg-fg-4/60" style={{ width: size * 3, height: 2 }} role="status" aria-label="Working">
      <span className="animate-sweep absolute inset-y-0 left-0 w-1/3 bg-fg" />
    </span>
  );
}
