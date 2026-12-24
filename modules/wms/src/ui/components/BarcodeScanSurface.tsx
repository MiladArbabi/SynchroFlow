/**
 * SCAN-UX-01 — the camera view of the phone scanner: preview, scanning frame, the confirmation pulse, and what the
 * camera needs from the worker. It gives no sound or vibration and holds no workflow rules; the phone's scanner does the
 * former and the workflow the latter. Never used on desktop pages.
 */
import { Alert, Box, Button, CircularProgress, IconButton, Typography } from '@mui/material';
import { Flashlight, FlashlightOff } from 'lucide-react';
import { SCAN_FRAME, useBarcodeScanner, type BarcodeScannerOptions, type CameraProblem, type Guidance, type ScanPulse } from '../hooks/useBarcodeScanner.js';

export type { CaptureOutcome } from '../hooks/useBarcodeScanner.js';
export type { BarcodeType } from '../hooks/barcodeFrame.js';
export type BarcodeScanSurfaceProps = BarcodeScannerOptions;

const PROBLEMS: Record<CameraProblem, string> = {
  denied: 'Camera access is off. Allow it in your browser settings, or type the code.',
  no_camera: 'This phone has no camera we can use. Type the code.',
  unsupported: 'This browser can’t use the camera here. Type the code.',
  unavailable: 'The camera isn’t available. Close other camera apps, or type the code.',
};

const PULSE = {
  '@keyframes sfScanPulse': { '0%': { opacity: 0.2 }, '35%': { opacity: 1 }, '65%': { opacity: 0.55 }, '100%': { opacity: 1 } },
  animation: 'sfScanPulse 0.8s ease-out',
  '@media (prefers-reduced-motion: reduce)': { animation: 'none' },
};
const GUIDANCE: Record<Guidance, string> = { aim: 'Aim at one barcode.', closer: 'Move closer or type.' };
const CORNERS = [{ top: 0, left: 0, borderWidth: '3px 0 0 3px' }, { top: 0, right: 0, borderWidth: '3px 3px 0 0' },
  { bottom: 0, left: 0, borderWidth: '0 0 3px 3px' }, { bottom: 0, right: 0, borderWidth: '0 3px 3px 0' }];
const share = (part: number) => `${part * 100}%`;

/** The scanning frame and its mark. Only what is inside it is searched, and only a barcode under the mark is read. */
function ScanFrame() {
  return (
    <Box data-testid="scan-frame" aria-hidden="true" sx={{ position: 'absolute', pointerEvents: 'none', width: share(SCAN_FRAME.wide), height: share(SCAN_FRAME.tall),
      left: share((1 - SCAN_FRAME.wide) / 2), top: share((1 - SCAN_FRAME.tall) / 2) }}>
      {CORNERS.map((corner, index) => (
        <Box key={index} sx={{ position: 'absolute', width: 24, height: 24, borderStyle: 'solid', borderColor: 'var(--ink)', ...corner }} />
      ))}
      <Box sx={{ position: 'absolute', top: '50%', left: '50%', width: 12, height: 12, transform: 'translate(-50%, -50%)', borderRadius: '50%',
        bgcolor: 'var(--accent)', border: '2px solid var(--bg-2)' }} />
    </Box>
  );
}

/** Drawn in frame coordinates, cropped exactly as the video is. */
function Pulse({ pulse }: { pulse: ScanPulse }) {
  if (!pulse.box) {
    return <Box key={pulse.id} data-testid="scan-pulse" data-shape="frame" aria-hidden="true"
      sx={{ position: 'absolute', inset: 8, borderRadius: '10px', border: '4px solid var(--confirm-ink)', pointerEvents: 'none', ...PULSE }} />;
  }
  return (
    <Box component="svg" key={pulse.id} data-testid="scan-pulse" data-shape="barcode" aria-hidden="true"
      viewBox={`0 0 ${pulse.frame.width} ${pulse.frame.height}`} preserveAspectRatio="xMidYMid slice"
      sx={{ position: 'absolute', inset: 0, width: '100%', height: '100%', pointerEvents: 'none', ...PULSE }}>
      <rect {...pulse.box} rx={12} fill="none" stroke="var(--confirm-ink)" strokeWidth={6} vectorEffect="non-scaling-stroke" />
    </Box>
  );
}

export function BarcodeScanSurface(options: BarcodeScanSurfaceProps) {
  const { videoRef, isScanning, problem, restart, torchSupported, torchOn, toggleTorch, waiting, guidance, pulse } = useBarcodeScanner(options);
  const message = !isScanning || problem ? '' : guidance ? GUIDANCE[guidance] : waiting ? 'Checking…' : '';

  return (
    <Box sx={{ position: 'relative', width: '100%', aspectRatio: '4 / 3', borderRadius: '12px', overflow: 'hidden', bgcolor: 'var(--bg-2)',
      border: '1px solid var(--rule)' }}>
      <Box component="video" ref={videoRef} aria-label="Camera view" muted playsInline
        sx={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }} />
      {!isScanning && !problem && (
        <Box sx={{ position: 'absolute', inset: 0, display: 'grid', placeItems: 'center' }}>
          <CircularProgress size={28} aria-label="Starting camera" sx={{ color: 'var(--ink-3)' }} />
        </Box>
      )}
      {isScanning && !problem && <ScanFrame />}
      {pulse && !problem && <Pulse pulse={pulse} />}
      <Box role="status" sx={{ position: 'absolute', left: 0, right: 0, bottom: 0, textAlign: 'center' }}>
        {message && <Typography variant="body1" component="span" sx={{ display: 'block', py: 0.75, px: 1.5, bgcolor: 'var(--bg-2)', color: 'var(--ink)' }}>{message}</Typography>}
      </Box>
      {torchSupported && !problem && (
        <IconButton aria-label="Torch" aria-pressed={torchOn} onClick={() => { void toggleTorch(); }}
          sx={{ position: 'absolute', top: 8, right: 8, width: 44, height: 44, bgcolor: 'var(--bg-2)', color: torchOn ? 'var(--accent)' : 'var(--ink)' }}>
          {torchOn ? <FlashlightOff size={20} aria-hidden="true" /> : <Flashlight size={20} aria-hidden="true" />}
        </IconButton>
      )}
      {problem && (
        <Box sx={{ position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
          gap: 1.5, p: 2, bgcolor: 'var(--bg-2)' }}>
          <Alert severity="warning" sx={{ bgcolor: 'var(--warning-ghost)', color: 'var(--ink)', border: '1px solid var(--warning-border)',
            '& .MuiAlert-icon': { color: 'var(--warning-text)' } }}>
            {PROBLEMS[problem]}
          </Alert>
          <Button onClick={restart} sx={{ minHeight: 44, textTransform: 'none', color: 'var(--ink)' }}>Try again</Button>
        </Box>
      )}
    </Box>
  );
}
