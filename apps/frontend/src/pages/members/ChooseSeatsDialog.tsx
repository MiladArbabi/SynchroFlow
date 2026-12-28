// apps/frontend/src/pages/members/ChooseSeatsDialog.tsx
//
// PLAN-ACCESS-01 B4: the owner chooses who can start new work when the plan has
// fewer seats than members. Roles, access and work in hand do not change.
import { useState } from 'react';
import { Box, Dialog, DialogActions, DialogContent, DialogTitle, Typography } from '@mui/material';
import { ActionButton, CheckField, InlineNotice } from '@lasyncro/shared/ui';
import { useChooseSeats } from './useMembers';

export interface SeatMember { id: number; name: string; role: string; hasSeat: boolean }

export function ChooseSeatsDialog({ members, limit, onClose }: { members: SeatMember[]; limit: number; onClose: () => void }) {
  const [chosen, setChosen] = useState(() => members.filter((member) => member.hasSeat).map((member) => member.id));
  const [error, setError] = useState<string | null>(null);
  const { mutate: chooseSeats, isPending } = useChooseSeats();
  const save = () => {
    setError(null);
    chooseSeats(chosen, {
      onSuccess: onClose,
      onError: (err: Error & { response?: { data?: { message?: string } } }) =>
        setError(err.response?.data?.message ?? 'The seats could not be saved. Nothing has changed. Please try again.'),
    });
  };
  return (
    <Dialog open onClose={() => { if (!isPending) onClose(); }} maxWidth="xs" fullWidth aria-labelledby="choose-seats-title">
      <DialogTitle id="choose-seats-title">Choose seats</DialogTitle>
      <DialogContent>
        <Typography sx={{ fontSize: 13, color: 'var(--ink-2)' }}>
          Members with a seat can start new work. Others keep their role and finish what they started. A seat you leave free goes to your longest-standing member.
        </Typography>
        <Box role="group" aria-label="Members" sx={{ mt: 1.5, display: 'grid' }}>
          {members.map((member) => (
            <CheckField
              key={member.id}
              label={`${member.name} (${member.role})`}
              checked={chosen.includes(member.id)}
              disabled={isPending}
              onChange={(checked) => setChosen((now) => (checked ? [...now, member.id] : now.filter((id) => id !== member.id)))}
            />
          ))}
        </Box>
        <Typography role="status" sx={{ mt: 1, fontSize: 12, color: chosen.length > limit ? 'var(--critical-text)' : 'var(--ink-3)' }}>
          {`${chosen.length} of ${limit} ${limit === 1 ? 'seat' : 'seats'} chosen`}
        </Typography>
        {error && <InlineNotice tone="error" spacing={{ mt: 1.5 }}>{error}</InlineNotice>}
      </DialogContent>
      <DialogActions>
        <ActionButton tone="secondary" size="adaptive" disabled={isPending} onClick={onClose}>Cancel</ActionButton>
        <ActionButton tone="primary" size="adaptive" disabled={isPending || chosen.length > limit} onClick={save}>{isPending ? 'Saving…' : 'Save seats'}</ActionButton>
      </DialogActions>
    </Dialog>
  );
}
