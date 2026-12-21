import { Box, Button, Typography } from '@mui/material';
import { UserRound, Trash2 } from 'lucide-react';
import { useAuth } from 'contexts/AuthContext';
import { SettingsCard, SettingsPageWrapper, destructiveOutlineSx } from './ShopSettingsShared';

export default function PersonalAccountSettings() {
  const { user } = useAuth();
  const name = [user?.first_name, user?.last_name].filter(Boolean).join(' ');
  return (
    <SettingsPageWrapper>
      <SettingsCard icon={<UserRound size={18} />} title="Personal information" description="Your LaSyncro account details.">
        <Box component="dl" sx={{ m: 0, display: 'flex', flexDirection: 'column', gap: 1.5 }}>
          {name && <Box>
            <Typography component="dt" sx={{ fontSize: 12, color: 'var(--ink-3)' }}>Name</Typography>
            <Typography component="dd" sx={{ m: 0, fontSize: 13, color: 'var(--ink)', overflowWrap: 'anywhere' }}>{name}</Typography>
          </Box>}
          <Box>
            <Typography component="dt" sx={{ fontSize: 12, color: 'var(--ink-3)' }}>Email</Typography>
            <Typography component="dd" sx={{ m: 0, fontSize: 13, color: 'var(--ink)', overflowWrap: 'anywhere' }}>{user?.email}</Typography>
          </Box>
        </Box>
      </SettingsCard>
      <SettingsCard icon={<Trash2 size={18} />} title="Delete your account" description="Personal account deletion">
        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1.5, alignItems: 'flex-start' }}>
          <Typography sx={{ fontSize: 13, color: 'var(--ink-2)' }}>Request account deletion through support. Shopify store and customer data are handled separately.</Typography>
          <Button component="a" href="mailto:contact@lasyncro.com?subject=Account%20deletion%20request" variant="outlined" sx={destructiveOutlineSx}>Request deletion</Button>
        </Box>
      </SettingsCard>
    </SettingsPageWrapper>
  );
}
