import React from 'react';
import {
  Box,
  Button,
  Dialog,
  DialogContent,
  DialogTitle,
  IconButton,
  SvgIcon,
  Typography,
} from '@mui/material';

const SHOPIFY_ADMIN = 'https://admin.shopify.com/';
const CONNECTION_HELP =
  'https://www.lasyncro.com/help/shopify/shopify-connection';

export interface ShopifyRecovery {
  id: string;
  title: string;
  message: string;
  actionLabel: string;
  actionHref?: string;
}

export function getShopifyRecovery(
  params: URLSearchParams,
): ShopifyRecovery | null {
  const connect = params.get('connect');
  const reason = params.get('reason');
  const reconnect = params.get('flow') === 'reconnect';

  if (connect === 'access_denied') {
    if (reason === 'owner_linkage') {
      return {
        id: 'shopify-owner-linkage-required',
        title: 'Verify your store ownership',
        message: 'Sign in below with your LaSyncro email and password, or contact LaSyncro support to verify store ownership.',
        actionLabel: 'Sign in',
      };
    }

    if (reason === 'relaunch') {
      return {
        id: 'shopify-handoff-relaunch',
        title: 'Sign in again',
        message: 'Open LaSyncro again from Shopify Admin, or sign in with your LaSyncro account.',
        actionLabel: 'Open Shopify',
        actionHref: SHOPIFY_ADMIN,
      };
    }

    return {
      id: 'shopify-access-denied',
      title: 'Store owner required',
      message: 'Only the verified Shopify store owner can open LaSyncro from Shopify Admin. Team members: ask your store owner for an invitation.',
      actionLabel: 'Return to Shopify',
      actionHref: SHOPIFY_ADMIN,
    };
  }

  if (connect !== 'error') return null;

  const recovery = (
    title: string,
    message: string,
    actionLabel: string,
    actionHref?: string,
  ): ShopifyRecovery => ({
    id: 'shopify-connection-recovery',
    title,
    message,
    actionLabel,
    actionHref,
  });

  switch (reason) {
    case 'installation_expired':
      return recovery(
        'Start your installation again',
        'Return to Shopify to finish connecting your store.',
        'Open Shopify',
        SHOPIFY_ADMIN,
      );

    case 'configuration_unavailable':
      return recovery(
        'Installation unavailable',
        "We can't connect your store right now. Please contact support.",
        'Get help',
        CONNECTION_HELP,
      );

    case 'authorization_cancelled':
      return recovery(
        reconnect ? 'Connection paused' : 'Installation paused',
        reconnect
          ? "You haven't finished reconnecting your store."
          : "You haven't finished connecting your store.",
        reconnect ? 'Sign in' : 'Open Shopify',
        reconnect ? undefined : SHOPIFY_ADMIN,
      );

    case 'connection_in_progress':
    case 'outcome_unconfirmed':
      return recovery(
        'Check your connection',
        "We couldn't confirm your connection status. Check it before trying again.",
        reconnect ? 'Sign in' : 'Open Shopify',
        reconnect ? undefined : SHOPIFY_ADMIN,
      );

    case 'erasure_in_progress':
      return recovery(
        'Your previous data is being deleted',
        reconnect
          ? "Shopify asked us to delete this store's previous LaSyncro data. You can reconnect as soon as that finishes. Check again in a few minutes, or contact support if this continues."
          : "Shopify asked us to delete this store's previous LaSyncro data. You can install again as soon as that finishes. To check, open LaSyncro from Shopify in a few minutes, or contact support if this continues.",
        reconnect ? 'Sign in' : 'Check again in Shopify',
        reconnect ? undefined : SHOPIFY_ADMIN,
      );

    case 'permissions_required':
      return recovery(
        'Connection needs attention',
        'LaSyncro needs permission from Shopify to connect your store.',
        'Get help',
        CONNECTION_HELP,
      );

    case 'relaunch':
      return recovery(
        'Sign in again',
        'Open LaSyncro again from Shopify Admin to continue.',
        'Open Shopify',
        SHOPIFY_ADMIN,
      );

    default:
      return recovery(
        "Couldn't connect your store",
        'Your connection could not be completed. Please try again.',
        reconnect ? 'Sign in' : 'Open Shopify',
        reconnect ? undefined : SHOPIFY_ADMIN,
      );
  }
}

interface ConnectionErrorModalProps {
  recovery: ShopifyRecovery;
  onClose: () => void;
  onAction: () => void;
}

export const ConnectionErrorModal: React.FC<
  ConnectionErrorModalProps
> = ({ recovery, onClose, onAction }) => {
  const titleId = React.useId();
  const descriptionId = React.useId();

  return (
    <Dialog
      open
      onClose={onClose}
      maxWidth="xs"
      fullWidth
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      data-testid="connection-error-modal"
      sx={{
        '& .MuiDialog-paper': {
          borderRadius: '16px',
          p: 3,
          m: 2,
        },
      }}
    >
      <Box
        data-testid={recovery.id}
        sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}
      >
        <Box sx={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
        }}>
          <Box sx={{
            width: 44,
            height: 44,
            borderRadius: '10px',
            bgcolor: 'action.hover',
            display: 'grid',
            placeItems: 'center',
          }}>
            <SvgIcon aria-hidden="true">
              <path
                d="M20 11a8 8 0 1 0-2.34 6M20 4v7h-7"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.7"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </SvgIcon>
          </Box>

          <IconButton
            aria-label="Close recovery"
            onClick={onClose}
            sx={{ width: 44, height: 44 }}
          >
            <SvgIcon>
              <path
                d="m6 6 12 12M18 6 6 18"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.7"
                strokeLinecap="round"
              />
            </SvgIcon>
          </IconButton>
        </Box>

        <DialogTitle id={titleId} sx={{ p: 0, fontWeight: 700 }}>
          {recovery.title}
        </DialogTitle>

        <DialogContent sx={{ p: 0 }}>
          <Typography id={descriptionId} color="text.secondary">
            {recovery.message}
          </Typography>
        </DialogContent>

        {recovery.actionHref ? (
          <Button
            fullWidth
            variant="contained"
            href={recovery.actionHref}
            sx={{ minHeight: 44, textTransform: 'none' }}
          >
            {recovery.actionLabel}
          </Button>
        ) : (
          <Button
            fullWidth
            variant="contained"
            onClick={onAction}
            sx={{ minHeight: 44, textTransform: 'none' }}
          >
            {recovery.actionLabel}
          </Button>
        )}

        <Button
          onClick={onClose}
          color="inherit"
          sx={{ minHeight: 44, textTransform: 'none' }}
        >
          Not now
        </Button>
      </Box>
    </Dialog>
  );
};
