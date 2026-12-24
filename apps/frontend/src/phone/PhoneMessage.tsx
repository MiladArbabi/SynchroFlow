/** GH-1392 — a whole-screen message: something is over, done or needed. A button appears only if it does something. */
import type { ReactNode } from 'react';
import { Box, Typography, Zoom } from '@mui/material';
import type { LucideIcon } from 'lucide-react';
import { MobileAppLayout } from './MobileAppLayout';

const TONE = {
  neutral: { bgcolor: 'var(--surface)', borderColor: 'var(--rule-2)', color: 'var(--ink-2)' },
  done: { bgcolor: 'var(--confirm-ghost)', borderColor: 'var(--confirm-border)', color: 'var(--confirm-ink)' },
  attention: { bgcolor: 'var(--warning-ghost)', borderColor: 'var(--warning-border)', color: 'var(--warning-text)' },
};

export function PhoneMessage({ icon: Icon, tone = 'neutral', title, children, action }: {
  icon: LucideIcon; tone?: keyof typeof TONE; title: string; children?: ReactNode; action?: ReactNode;
}) {
  return (
    <MobileAppLayout action={action}>
      <Box sx={{ m: 'auto', py: 3, display: 'grid', justifyItems: 'center', gap: 1.5, textAlign: 'center' }}>
        <Zoom in appear={tone === 'done'}>
          <Box sx={{ width: 72, height: 72, borderRadius: '50%', border: '1px solid', display: 'grid', placeItems: 'center', ...TONE[tone] }}>
            <Icon size={32} aria-hidden="true" />
          </Box>
        </Zoom>
        <Typography variant="h2" component="h1" sx={{ color: 'var(--ink)', textWrap: 'balance' }}>{title}</Typography>
        <Box sx={{ typography: 'body1', lineHeight: 1.5, color: 'var(--ink-2)', display: 'grid', gap: 1, maxWidth: 320 }}>{children}</Box>
      </Box>
    </MobileAppLayout>
  );
}
