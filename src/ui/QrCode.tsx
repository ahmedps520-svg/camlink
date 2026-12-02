import QRCode from 'qrcode';
import { useMemo } from 'react';

/**
 * Renders a QR code as crisp SVG. Always dark modules on a white card with a
 * full quiet zone: that is what phone cameras decode fastest, whatever the app
 * theme looks like.
 */
export function QrCode({ value, size, className }: { value: string; size: number; className?: string }) {
  const model = useMemo(() => {
    const qr = QRCode.create(value, { errorCorrectionLevel: 'M' });
    const count = qr.modules.size;
    const data = qr.modules.data;
    let path = '';
    for (let y = 0; y < count; y++) {
      let runStart = -1;
      for (let x = 0; x <= count; x++) {
        const dark = x < count && data[y * count + x] === 1;
        if (dark && runStart < 0) runStart = x;
        else if (!dark && runStart >= 0) {
          path += `M${runStart} ${y}h${x - runStart}v1h-${x - runStart}z`;
          runStart = -1;
        }
      }
    }
    return { count, path };
  }, [value]);

  const quiet = 4;
  const total = model.count + quiet * 2;
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox={`${-quiet} ${-quiet} ${total} ${total}`}
      shapeRendering="crispEdges"
      role="img"
      aria-label="Pairing QR code"
    >
      <rect x={-quiet} y={-quiet} width={total} height={total} fill="#fff" />
      <path d={model.path} fill="#000" />
    </svg>
  );
}
