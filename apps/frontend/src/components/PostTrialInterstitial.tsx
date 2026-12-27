// POST-TRIAL INTERSTITIAL (UX-07 / F4)
// Authoritative expiry evidence is supplied by AppLayout.
// Dismissal is scoped to the shop and commercial transition.

import { useState } from 'react';
import { Dialog, Box, Typography, Button, useTheme } from '@mui/material';
import { useNavigate, useLocation } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import { useEntitlements } from '../contexts/EntitlementsContext';

interface PostTrialInterstitialProps {
  show: boolean;
}

export function PostTrialInterstitial({ show }: PostTrialInterstitialProps) {
  const theme = useTheme();
  const navigate = useNavigate();
  const location = useLocation();
  const { user } = useAuth();
  const { shopId, trialExpiry } = useEntitlements();
  const [dismissedKeys, setDismissedKeys] = useState<Set<string>>(
    () => new Set()
  );

  const key = shopId != null && trialExpiry?.transitionId
    ? `post_trial_interstitial_dismissed:${shopId}:${trialExpiry.transitionId}`
    : null;

  if (!show || !key || dismissedKeys.has(key)) return null;

  try {
    if (localStorage.getItem(key) === 'true') return null;
  } catch {
    // In-memory dismissal remains available.
  }

  const isOwner = user?.role === 'owner';

  const handleDismiss = () => {
    setDismissedKeys(previous => new Set(previous).add(key));
    try {
      localStorage.setItem(key, 'true');
    } catch {
      // Storage unavailable.
    }
  };

  const handleViewPlans = () => {
    handleDismiss();
    navigate('/settings/billing', {
      state: { backgroundLocation: location },
    });
  };

  return (
    <Dialog
      open
      onClose={handleDismiss}
      aria-labelledby="post-trial-title"
      maxWidth={false}
      PaperProps={{
        sx: {
          width: 720,
          maxWidth: '100%',
          m: 2,
          borderRadius: '16px',
          border: `1px solid ${theme.palette.divider}`,
          display: 'grid',
          gridTemplateColumns: { xs: '1fr', sm: '1fr 1fr' },
        },
      }}
    >
      <Box sx={{
        background: '#151D29',
        color: '#F0EEE8',
        p: { xs: 3, sm: 4 },
      }}>
        <Typography id="post-trial-title" sx={{
          fontSize: 26,
          lineHeight: 1.2,
          mt: 2,
        }}>
          Your Growth trial has ended
        </Typography>
        <Typography sx={{
          fontSize: 13.5,
          lineHeight: 1.6,
          color: '#C8C4BB',
          mt: 2,
        }}>
          You're now on the free Basic plan.
          It includes 50 orders a month at no charge. Your data is kept, and your team can finish the work it has started.
        </Typography>
      </Box>

      <Box sx={{
        p: { xs: 3, sm: 4 },
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'center',
        gap: 2,
      }}>
        {!isOwner && (
          <Typography variant="body2" color="text.secondary">
            Your workspace owner manages billing.
          </Typography>
        )}

        {isOwner && (
          <Button
            variant="contained"
            fullWidth
            data-testid="post-trial-view-plans"
            onClick={handleViewPlans}
          >
            View plans
          </Button>
        )}

        <Button
          variant="text"
          fullWidth
          data-testid="post-trial-dismiss"
          onClick={handleDismiss}
        >
          Keep using Basic
        </Button>
      </Box>
    </Dialog>
  );
}

export default PostTrialInterstitial;
