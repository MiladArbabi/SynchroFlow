import { Box, Button, Dialog, DialogContent, IconButton, Typography } from '@mui/material';
import { X } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';

export interface AddSeatsModalProps {
  open: boolean;
  onClose: () => void;
  /** Called after a successful add-seats request, before the modal closes. */
  onSuccess?: () => void;
}

export function AddSeatsModal({ open, onClose }: AddSeatsModalProps) {
  const { user } = useAuth();
  return <Dialog open={open} onClose={onClose} maxWidth="xs" fullWidth>
    <DialogContent sx={{ p: 3.5, position: 'relative' }}>
      <IconButton aria-label="close" onClick={onClose} sx={{ position: 'absolute', top: 12, right: 12 }}><X size={18} /></IconButton>
      <Typography variant="h6" sx={{ pr: 3 }}>Team seat limit</Typography>
      <Typography sx={{ mt: 2 }}>Additional seat purchases are currently unavailable. Your existing seat allowance is unchanged.</Typography>
      <Box sx={{ mt: 2 }}>
        {user?.role === 'owner'
          ? <Button component="a" href="/settings/billing">Review Shopify billing</Button>
          : <Typography>Contact your shop owner about plan access.</Typography>}
      </Box>
    </DialogContent>
  </Dialog>;
}

export default AddSeatsModal;
