/* eslint-disable @typescript-eslint/no-unused-vars */
// apps/frontend/src/layouts/AppLayout/SidenavContent.tsx
import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  Box,
  List,
  ListItemButton,
  ListItemIcon,
  ListItemText,
  Typography,
  Tooltip,
  Grow,
  ButtonBase,
} from '@mui/material';
import { useNavigate, useLocation } from 'react-router-dom';
import { ArrowUp, ChevronDown, ChevronRight, Settings, LogOut, CircleArrowUp, CircleHelp, Bell, UserRound } from 'lucide-react';
import { UpgradePrompt } from '../../components/UpgradePrompt';
import { getCapabilityPresentation } from '../../commercial/capabilityPresentation';
import SimpleBar from '../../ui-component/third-party/SimpleBar';
import { useResolvedNavigation } from '../../runtime/useResolvedNavigation';
import { useModuleHealth } from '../../runtime/useModuleHealth';
import { useAlerts } from '../../pages/alerts/useAlerts';
import type { ResolvedNavItem, ResolvedNavGroup } from '../../runtime/resolveNavigation';
import type { AccessDecision, CapabilityId } from '@lasyncro/commercial-policy';
import { Popper, Paper, ClickAwayListener, Divider } from '@mui/material';
import { useTheme, alpha } from '@mui/material/styles';
import { useAuth } from '../../contexts/AuthContext';
import { warehouseNavigationPath } from '../../pages/ft2-pages/warehouseModuleTabs';
import { useCommercialAccess } from '../../runtime/commercialContext';
import { axiosInstance } from '../../api/axiosConfig';
import { ThemeToggle } from '../../components/ThemeToggle';
import { ShopifyConnectionBadge } from '../../components/ShopifyConnectionBadge/ShopifyConnectionBadge';
import { useEntitlements } from '../../contexts/EntitlementsContext';

type SidenavState = 'EXPANDED' | 'COMPACT';

interface SidenavProps {
  brandName: string;
  routes: unknown[];
  sidenavState: SidenavState;
  isConnected: boolean;
  /** FT2_READY === Shopify connected and syncing. Used for Sync Status stub until Channels surface is built. */
  isFt2Ready: boolean;
}

const SidenavContent: React.FC<SidenavProps> = ({ sidenavState, isFt2Ready }) => {
  const navigate = useNavigate();
  const location = useLocation();

  const { groups } = useResolvedNavigation();
  const moduleHealth = useModuleHealth();
  const theme = useTheme();
  const { user, logout } = useAuth();
  const isExpanded = sidenavState === 'EXPANDED';
  const isCompact = sidenavState === 'COMPACT';
  const iconSize = isCompact ? 20 : 18;

  const {
    context: commercialContext,
    isResolved: isCommercialResolved,
    decide,
  } = useCommercialAccess();
  const pathname = isCommercialResolved
    ? warehouseNavigationPath(location.pathname, decide('warehouse.operations')?.allowed === true)
    : location.pathname;
  const {
    subscriptionStatus,
    billingProvider,
    trialEndsAt,
    isLoading: isEntitlementsLoading,
    hasResolved: hasEntitlementsResolved,
    error: entitlementsError,
  } = useEntitlements();

  // F4-R02: reuse the existing commercial card for canonical plan state.
  const isOwner = user?.role === 'owner';
  const currentTier = commercialContext.tier;
  const isPaidTier =
    currentTier === 'core' ||
    currentTier === 'growth' ||
    currentTier === 'scale';

  const hasBillingProvider =
    billingProvider === 'stripe' || billingProvider === 'shopify';

  const remainingMs = Date.parse(trialEndsAt ?? '') - Date.now();
  const isGrowthTrial =
    currentTier === 'growth' &&
    subscriptionStatus === 'trialing' &&
    Number.isFinite(remainingMs) &&
    remainingMs > 0;

  const trialDaysRemaining = isGrowthTrial
    ? Math.ceil(remainingMs / 86400000)
    : null;

  const trialUrgency =
    trialDaysRemaining === null || trialDaysRemaining > 7
      ? 'neutral'
      : trialDaysRemaining > 3
        ? 'awareness'
        : trialDaysRemaining > 1
          ? 'warning'
          : 'urgent';

  const trialCountdownColor = {
    neutral: 'var(--ink-3)',
    awareness: theme.palette.success.main,
    warning: theme.palette.warning.main,
    urgent: theme.palette.error.main,
  }[trialUrgency];

  const isBasic =
    currentTier === 'starter' && subscriptionStatus === 'active';

  const isPaidActive =
    isPaidTier &&
    subscriptionStatus === 'active' &&
    hasBillingProvider;

  const planName = {
    starter: 'Basic',
    core: 'Core',
    growth: 'Growth',
    scale: 'Scale',
  }[currentTier];

  const billingCardState = isGrowthTrial
    ? 'trial'
    : isBasic
      ? 'basic'
      : isPaidActive
        ? 'paid'
        : 'recovery';

  const billingCardTitle = isGrowthTrial
    ? 'Growth trial'
    : isBasic || isPaidActive
      ? `${planName} plan`
      : 'Your plan';

  const billingCardDescription = isGrowthTrial
    ? `${trialDaysRemaining} ${trialDaysRemaining === 1 ? 'day' : 'days'} left`
    : isBasic
      ? 'Free plan'
      : isPaidActive
        ? 'Active'
        : 'Review billing';

  const billingCardAction = !isOwner
    ? 'Owner manages billing'
    : isGrowthTrial
      ? 'View plans'
      : isBasic
        ? 'Upgrade'
        : isPaidActive
          ? 'Manage plan'
          : 'Review';

  const showBillingSetup =
    isExpanded &&
    isCommercialResolved &&
    hasEntitlementsResolved &&
    !entitlementsError &&
    !isEntitlementsLoading &&
    !!subscriptionStatus &&
    (subscriptionStatus !== 'trialing' || isGrowthTrial) &&
    (isOwner || user?.role === 'admin');

  // Unread alert count for badge
  const { data: alertsData } = useAlerts();
  const unreadAlerts = alertsData?.data?.length ?? 0;

  const [upgradeOpen, setUpgradeOpen] = useState(false);
  const [upgradeFeature, setUpgradeFeature] = useState<string | undefined>();
  const [upgradeBenefits, setUpgradeBenefits] = useState<string[] | undefined>();
  // SECURITY/UX FIX (audit ISS-P15/P17): requiredTier was hardcoded to
  // 'growth' in the modal JSX below regardless of which item was clicked —
  // a Scale-gated item would incorrectly tell the user to upgrade to
  // Growth. Mirrors the tier-tracking pattern already used correctly in
  // ModuleTabBar.tsx.
  // COMMERCIAL-ACCESS-ARCH-01 P0-A2B: for capabilityId-migrated items the
  // canonical AccessDecision is authoritative — no fabricated tier fallback.
  // Legacy items (no decision) still fall back to the raw requiredTier string.
  const [upgradeDecision, setUpgradeDecision] = useState<AccessDecision | null>(null);
  const [upgradeLegacyTier, setUpgradeLegacyTier] = useState<string | undefined>();

  const openDenial = (title: string, decision: AccessDecision | undefined, legacyTier: string | undefined, capabilityId?: CapabilityId) => {
    const presentation = getCapabilityPresentation(capabilityId);
    setUpgradeFeature(presentation?.featureName ?? title);
    setUpgradeBenefits(presentation?.benefits);
    setUpgradeDecision(decision ?? null);
    setUpgradeLegacyTier(decision ? undefined : legacyTier);
    setUpgradeOpen(true);
  };

  // ISS-269-B: the clicked element is the source of truth for both anchoring
  // and visibility. Popper must never open with a null/stale ref and fall back
  // to the viewport origin.
  const [profileAnchorEl, setProfileAnchorEl] = useState<HTMLElement | null>(null);
  const profileOpen = Boolean(profileAnchorEl);

  const toggleProfileMenu = (anchor: HTMLElement) => {
    setProfileAnchorEl((current) => current ? null : anchor);
  };

  const handleProfileClose = (event: MouseEvent | TouchEvent) => {
    if (profileAnchorEl?.contains(event.target as Node)) return;
    setProfileAnchorEl(null);
  };

  useEffect(() => {
    if (!profileOpen) return;

    const handleEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;

      const anchor = profileAnchorEl;
      setProfileAnchorEl(null);
      anchor?.focus();
    };

    document.addEventListener('keydown', handleEscape);

    return () => {
      document.removeEventListener('keydown', handleEscape);
    };
  }, [profileOpen, profileAnchorEl]);

  const handleProfileNavigate = (path: string) => {
    setProfileAnchorEl(null);
    navigate(path, { state: { backgroundLocation: location } });
  };

  // OV-V1-1A: Settings is permanent shell navigation in the footer, not an
  // account-menu item. Same modal-route semantics the menu item used.
  const isSettingsActive = pathname === '/settings' || pathname.startsWith('/settings/');
  const handleSettingsNavigate = () => {
    navigate('/settings', { state: { backgroundLocation: location } });
  };

  const handleGetHelp = () => {
    setProfileAnchorEl(null);
    window.open('https://www.lasyncro.com/help', '_blank', 'noopener,noreferrer');
  };

  const handleLogout = async () => {
    setProfileAnchorEl(null);
    await logout();
    navigate('/login');
  };

  const displayName = [user?.first_name, user?.last_name].filter(Boolean).join(' ') || user?.email || 'Account';
  const initial = (displayName[0] ?? 'U').toUpperCase();

  const planLabel = isCommercialResolved
    ? `${{ starter: 'Basic', core: 'Core', growth: 'Growth', scale: 'Scale' }[commercialContext.tier]} plan`
    : undefined;

  const profileMenuItemSx = {
    minHeight: 44,
    px: 2,
    py: 0.75,
    gap: 1.25,
    color: 'var(--ink)',
    '&:hover': {
      bgcolor: 'var(--bg-2)',
    },
  };

  // Tracks which top-level item has its accordion open in expanded mode.
  // Only one item open at a time. Null = all collapsed.
  const [expandedItem, setExpandedItem] = useState<string | null>(null);
   // Exact-match precedence: prevents a relocated route (e.g. /wms/readiness,
  // now an Inventory child) from being re-claimed by a sibling module whose
  // own path happens to be a string-prefix of it (e.g. Warehouse's '/wms').
  const findExactMatchItemId = useCallback((path: string): string | null => {
    for (const group of groups) {
      for (const item of group.items) {
        if (path === item.path) return item.id;
        for (const child of item.children ?? []) {
          if (path === child.path) return item.id;
        }
      }
    }
    return null;
  }, [groups]);

  // Auto-expand parent accordion when child route is active (e.g. landing via tab bar).
  useEffect(() => {
    const exactMatchId = findExactMatchItemId(pathname);
    if (exactMatchId) {
      const matchedItem = groups.flatMap(g => g.items).find(i => i.id === exactMatchId);
      if (matchedItem && (matchedItem.children ?? []).length > 0) {
        setExpandedItem(matchedItem.id);
      }
      return;
    }
    for (const group of groups) {
      for (const item of group.items) {
        if ((item.children ?? []).some(c => pathname === c.path || pathname.startsWith(c.path + '/') || pathname.startsWith(c.path + '?'))) {
          setExpandedItem(item.id);
          return;
        }
      }
    }
  }, [pathname, groups, findExactMatchItemId]);

  // Hover popover anchor for compact mode submodule flyout.
  const [popoverAnchor, setPopoverAnchor] = useState<{ el: HTMLElement; itemId: string } | null>(null);
  const popoverCloseTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isItemActive = (item: ResolvedNavItem): boolean => {
    const exactMatchId = findExactMatchItemId(pathname);
    if (exactMatchId) return exactMatchId === item.id;
    // Item is active if current path matches it directly OR any of its children
    if (pathname === item.path || pathname.startsWith(item.path + '?')) return true;
    return (item.children ?? []).some(
      c => pathname === c.path || pathname.startsWith(c.path + '/') || pathname.startsWith(c.path + '?')
    );
  };

  const renderChild = (child: { id: string; title: string; path: string; requiredTier?: string; capabilityId?: CapabilityId; decision?: AccessDecision; disabled: boolean }) => {
    // Children are leaf routes — exact match only. startsWith would cause/wms to match /wms/analytics.
    const isActive = pathname === child.path || pathname.startsWith(child.path + '?');
    const isLocked = child.disabled;
    // ISS-069/082: children previously navigated unconditionally regardless
    // of requiredTier — now mirrors renderItem's gate exactly (upgrade
    // prompt on click, dimmed styling) instead of letting the sidebar
    // bypass the same tier restriction ModuleTabBar already enforces.
    const handleChildClick = () => {
      if (isLocked) {
        openDenial(child.title, child.decision, child.requiredTier, child.capabilityId);
        return;
      }
      navigate(child.path);
    };
    return (
      <ListItemButton
        key={child.id}
        selected={isActive}
        onClick={handleChildClick}
        sx={{
          borderRadius: '6px',
          pl: 4.5, pr: 1.5, py: 0.625,
          mb: 0.125,
          fontSize: 12,
          opacity: isLocked ? 0.6 : 1,
          color: isActive ? 'var(--accent)' : 'var(--ink-3)',
          bgcolor: isActive ? 'var(--accent-ghost)' : 'transparent',
          '&:hover': { bgcolor: 'var(--bg-2)', color: 'var(--ink)' },
          '&.Mui-selected': { bgcolor: 'var(--accent-ghost)' },
          transition: 'background 0.15s, color 0.15s',
        }}
      >
        <Typography sx={{ fontSize: 12, fontWeight: isActive ? 500 : 400, color: 'inherit', lineHeight: 1.4 }}>
          {child.title}
        </Typography>
        {isLocked && (child.requiredTier ?? child.decision?.requiredTier) && (
          <Box sx={{
            ml: 'auto', display: 'flex', alignItems: 'center', gap: '2px',
            bgcolor: 'var(--accent-ghost)', border: '1px solid var(--accent-border)',
            borderRadius: '4px', px: '4px', py: '1px', flexShrink: 0,
          }}>
            <ArrowUp size={8} color="var(--accent)" strokeWidth={2.5} />
            <Typography sx={{ fontSize: 9, fontWeight: 700, color: 'var(--accent-text)', lineHeight: 1.6 }}>
              {(child.requiredTier ?? child.decision?.requiredTier)!.charAt(0).toUpperCase() + (child.requiredTier ?? child.decision?.requiredTier)!.slice(1)}
            </Typography>
          </Box>
        )}
      </ListItemButton>
    );
  };

  const renderItem = (item: ResolvedNavItem) => {
    const isActive = isItemActive(item);
    const isLocked = item.disabled;
    const hasHealth = moduleHealth.has(item.id);
    const hasChildren = (item.children ?? []).length > 0;
    const isOpen = expandedItem === item.id;

    // Label/icon click → navigate only. Chevron click → toggle only.
    const handleClick = () => {
      if (isLocked) {
        openDenial(item.title, item.decision, item.requiredTier);
        return;
      }
      navigate(item.path);
    };

    const handleChevronClick = (e: React.MouseEvent) => {
      e.stopPropagation();
      setExpandedItem(prev => prev === item.id ? null : item.id);
    };

    const buttonContent = (
      <ListItemButton
        key={item.id}
        selected={isActive}
        onClick={handleClick}
        onMouseEnter={isCompact && hasChildren ? (e) => {
          if (popoverCloseTimer.current) clearTimeout(popoverCloseTimer.current);
          setPopoverAnchor({ el: e.currentTarget, itemId: item.id });
        } : undefined}
        onMouseLeave={isCompact && hasChildren ? () => {
          popoverCloseTimer.current = setTimeout(() => setPopoverAnchor(null), 100);
        } : undefined}
        sx={{
          borderRadius: '8px',
          justifyContent: isExpanded ? 'flex-start' : 'center',
          px: isExpanded ? 1.5 : 0,
          py: 0.875,
          mb: 0.25,
          position: 'relative',
          color: isActive ? 'var(--accent)' : 'var(--ink-3)',
          bgcolor: isActive ? 'var(--accent-ghost)' : 'transparent',
          borderLeft: isActive ? '2px solid var(--accent)' : '2px solid transparent',
          opacity: isLocked ? 0.6 : 1,
          '&:hover': {
            bgcolor: isActive ? 'var(--accent-ghost)' : 'var(--bg-2)',
            color: isActive ? 'var(--accent)' : 'var(--ink)',
          },
          '&.Mui-selected': {
            bgcolor: 'var(--accent-ghost)',
            '&:hover': { bgcolor: 'var(--accent-ghost)' },
          },
          transition: 'background 0.15s, color 0.15s',
        }}
      >
        {/* ICON */}
        <ListItemIcon sx={{ minWidth: 0, mr: isExpanded ? 1.5 : 0, justifyContent: 'center', color: 'inherit', position: 'relative' }}>
          {item.icon ? React.createElement(item.icon, { size: iconSize, strokeWidth: isActive ? 2.5 : 1.75 }) : null}
          {hasHealth && (
            <Box sx={{ position: 'absolute', top: -2, right: -2, width: 7, height: 7, borderRadius: '50%', bgcolor: 'warning.main', border: '1.5px solid var(--bg)' }} />
          )}
        </ListItemIcon>

        {/* LABEL + CHEVRON + BADGES (expanded only) */}
        {isExpanded && (
          <>
            <ListItemText
              primary={
                <Typography sx={{ fontSize: 13, fontWeight: isActive ? 600 : 400, color: 'inherit', lineHeight: 1.4 }}>
                  {item.title}
                </Typography>
              }
            />
            {hasChildren && !isLocked && (
              <Box
                onClick={handleChevronClick}
                sx={{ ml: 'auto', color: 'var(--ink-4)', display: 'flex', alignItems: 'center', transition: 'transform 0.2s', transform: isOpen ? 'rotate(180deg)' : 'rotate(0deg)', p: '4px', borderRadius: '4px', borderLeft: '1px solid var(--rule)', '&:hover': { bgcolor: 'var(--bg-3)', borderLeftColor: 'transparent' } }}
              >
                <ChevronDown size={14} strokeWidth={1.75} />
              </Box>
            )}
            {isLocked && (item.requiredTier ?? item.decision?.requiredTier) && (
              <Box sx={{ display: 'flex', alignItems: 'center', gap: '2px', bgcolor: 'var(--accent-ghost)', border: '1px solid var(--accent-border)', borderRadius: '4px', px: '5px', py: '1px', flexShrink: 0 }}>
                <ArrowUp size={9} color="var(--accent)" strokeWidth={2.5} />
                <Typography sx={{ fontSize: 9, fontWeight: 700, color: 'var(--accent-text)', lineHeight: 1.6 }}>
                  {(item.requiredTier ?? item.decision?.requiredTier)!.charAt(0).toUpperCase() + (item.requiredTier ?? item.decision?.requiredTier)!.slice(1)}
                </Typography>
              </Box>
            )}
          </>
        )}
      </ListItemButton>
    );

    return (
      <React.Fragment key={item.id}>
        {/* Compact: plain tooltip when no children, popover handled via onMouseEnter when has children */}
        {isCompact && !hasChildren
          ? <Tooltip title={item.title} placement="right" arrow><span>{buttonContent}</span></Tooltip>
          : buttonContent
        }
        {/* Expanded: inline accordion children */}
        {isExpanded && hasChildren && isOpen && (
          <List disablePadding sx={{ mb: 0.25 }}>
            {item.children!.map(renderChild)}
          </List>
        )}
      </React.Fragment>
    );
  };

  const renderGroup = (group: ResolvedNavGroup, showLabel = true) => (
    <Box key={group.id} sx={{ mb: 0.5 }}>
      {isExpanded && showLabel && (
        <Typography sx={{ fontSize: 10, fontWeight: 600, color: 'var(--ink-4)', textTransform: 'uppercase', letterSpacing: '0.08em', px: 1.5, py: 0.75, mt: 0.5 }}>
          {group.label}
        </Typography>
      )}
      {!isExpanded && showLabel && <Box sx={{ height: 8 }} />}
      <List disablePadding>
        {group.items.map(renderItem)}
      </List>
    </Box>
  );

  // Compact mode: popover flyout for submodule children on hover
  const popoverItem = popoverAnchor
    ? groups.flatMap(g => g.items).find(i => i.id === popoverAnchor.itemId)
    : null;

  return (
    <Box sx={{ height: '100%', display: 'flex', flexDirection: 'column', bgcolor: 'var(--bg)' }}>

      {/* MAIN NAV — scrollable */}
      <SimpleBar sx={{ flexGrow: 1, '& .simplebar-content': { display: 'flex', flexDirection: 'column' }, px: isExpanded ? 1 : 0.5, py: 1 }}>
        {groups.map(g => renderGroup(g))}
      </SimpleBar>

      {/* F4: existing expanded-sidenav commercial card. */}
      {showBillingSetup && (
        <Box sx={{ px: 1, pb: 1.75, flexShrink: 0 }}>
          <Box
            component={isOwner ? ButtonBase : 'div'}
            data-testid="sidenav-billing-card"
            data-billing-state={billingCardState}
            role={isOwner ? undefined : 'group'}
            {...(isOwner ? { disableRipple: true } : {})}
            onClick={isOwner ? () =>
              navigate('/settings/billing', {
                state: { backgroundLocation: location },
              }) : undefined
            }
            sx={{
              width: '100%',
              minWidth: 0,
              display: 'flex',
              alignItems: 'stretch',
              flexDirection: 'column',
              gap: 0.5,
              px: 1.5,
              py: 1.25,
              borderRadius: '8px',
              border: '1px solid var(--rule)',
              bgcolor: 'var(--bg-2)',
              textAlign: 'left',
              color: 'var(--ink)',
              transition: 'border-color 150ms ease, background 150ms ease',
              ...(isOwner ? {
                '&:hover': {
                  bgcolor: 'var(--bg-2)',
                  borderColor: 'var(--accent-border)',
                },
              } : {}),
            }}
          >
            <Typography
                sx={{
                  fontSize: 13,
                  fontWeight: 500,
                  lineHeight: 1.2,
                  color: 'var(--ink)',
                }}
              >
                {billingCardTitle}
            </Typography>
            <Box sx={{
              display: 'flex',
              flexDirection: isOwner ? 'row' : 'column',
              alignItems: isOwner ? 'center' : 'stretch',
              justifyContent: 'space-between',
              gap: 0.5,
              minWidth: 0,
            }}>
              <Typography
                data-testid="sidenav-billing-description"
                data-trial-urgency={isGrowthTrial ? trialUrgency : undefined}
                sx={{
                  fontSize: 11,
                  fontWeight: isGrowthTrial && trialUrgency !== 'neutral' ? 500 : 300,
                  lineHeight: 1.35,
                  color: isGrowthTrial ? trialCountdownColor : 'var(--ink-3)',
                }}
              >
                {billingCardDescription}
              </Typography>

            <Box
              component="span"
              sx={{
                display: 'flex',
                alignItems: 'center',
                gap: 0.25,
                flexShrink: isOwner ? 0 : 1,
                minWidth: 0,
                overflowWrap: 'anywhere',
                fontSize: 11,
                fontWeight: 500,
                color: 'var(--ink-3)',
                '.MuiButtonBase-root:hover &': {
                  color: 'var(--accent-text)',
                },
              }}
            >
              {billingCardAction}
              {isOwner && <ChevronRight size={12} strokeWidth={1.8} />}
            </Box>
            </Box>
          </Box>
        </Box>
      )}

      {/* FOOTER — theme control directly above the profile trigger (GH-1158) */}
      {isFt2Ready && (
        <Box
          data-testid="sidenav-footer"
          sx={{
            borderTop: '1px solid var(--rule)',
            pt: 0.75,
            px: isExpanded ? 1 : 0.5,
            display: 'flex',
            flexDirection: 'column',
            alignItems: isCompact ? 'center' : 'stretch',
            gap: 0.5,
            flexShrink: 0,
          }}
        >
          <Box data-testid="platform-connections" sx={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: isCompact ? 'center' : 'stretch',
            gap: 0.75,
            pb: 1,
            minWidth: 0,
          }}>
            <ShopifyConnectionBadge compact={isCompact} />
          </Box>
          <ThemeToggle variant={isExpanded ? 'row' : 'icon'} />

          {/* SETTINGS — permanent shell navigation (OV-V1-1A). Geometry mirrors
              the ThemeToggle row/icon variants directly above it. */}
          {isCompact ? (
            <Tooltip title="Settings" placement="right" arrow describeChild>
              <ButtonBase
                aria-label="Settings"
                aria-current={isSettingsActive ? 'page' : undefined}
                disableRipple
                onClick={handleSettingsNavigate}
                sx={{
                  width: 36, height: 36, borderRadius: '8px', flexShrink: 0,
                  color: isSettingsActive ? 'var(--accent)' : 'var(--ink-3)',
                  bgcolor: isSettingsActive ? 'var(--accent-ghost)' : 'transparent',
                  outline: 'none',
                  transition: 'background 150ms ease, color 150ms ease',
                  '&:hover': {
                    bgcolor: isSettingsActive ? 'var(--accent-ghost)' : 'var(--bg-2)',
                    color: isSettingsActive ? 'var(--accent)' : 'var(--ink)',
                  },
                  '&.Mui-focusVisible': { boxShadow: 'inset 0 0 0 2px var(--accent)' },
                }}
              >
                <Box
                  component="span"
                  data-testid="settings-glyph"
                  sx={{
                    display: 'inline-flex',
                    transition: 'transform 300ms cubic-bezier(0.16, 1, 0.3, 1)',
                    '.MuiButtonBase-root:hover &': { transform: 'rotate(24deg)' },
                    '@media (prefers-reduced-motion: reduce)': { transition: 'none' },
                  }}
                >
                  <Settings size={20} strokeWidth={isSettingsActive ? 2.5 : 1.75} aria-hidden="true" />
                </Box>
              </ButtonBase>
            </Tooltip>
          ) : (
            <ButtonBase
              aria-current={isSettingsActive ? 'page' : undefined}
              disableRipple
              onClick={handleSettingsNavigate}
              sx={{
                width: '100%',
                display: 'flex', alignItems: 'center', justifyContent: 'flex-start',
                gap: 1.25,
                pl: 1.5, pr: 1.25, py: 0.75,
                borderRadius: '8px',
                color: isSettingsActive ? 'var(--accent)' : 'var(--ink-3)',
                bgcolor: isSettingsActive ? 'var(--accent-ghost)' : 'transparent',
                outline: 'none',
                transition: 'background 150ms ease, color 150ms ease',
                '&:hover': {
                  bgcolor: isSettingsActive ? 'var(--accent-ghost)' : 'var(--bg-2)',
                  color: isSettingsActive ? 'var(--accent)' : 'var(--ink)',
                },
                '&.Mui-focusVisible': { boxShadow: 'inset 0 0 0 2px var(--accent)' },
              }}
            >
              <Box
                component="span"
                data-testid="settings-glyph"
                sx={{
                  display: 'inline-flex',
                  transition: 'transform 300ms cubic-bezier(0.16, 1, 0.3, 1)',
                  '.MuiButtonBase-root:hover &': { transform: 'rotate(24deg)' },
                  '@media (prefers-reduced-motion: reduce)': { transition: 'none' },
                }}
              >
                <Settings size={18} strokeWidth={isSettingsActive ? 2.5 : 1.75} aria-hidden="true" />
              </Box>
              <span style={{ fontSize: 13, lineHeight: 1.4, color: 'inherit', fontWeight: isSettingsActive ? 600 : 400 }}>
                Settings
              </span>
            </ButtonBase>
          )}

          {/* PROFILE TRIGGER — bottom of sidenav */}
          <Box
            role="button"
            tabIndex={0}
            aria-haspopup="menu"
            aria-expanded={profileOpen}
            aria-controls={profileOpen ? 'profile-menu' : undefined}
            onClick={(event) => toggleProfileMenu(event.currentTarget)}
            onKeyDown={(event) => {
              if (event.key !== 'Enter' && event.key !== ' ') return;
              event.preventDefault();
              toggleProfileMenu(event.currentTarget);
            }}
            sx={{
              px: isExpanded ? 1.5 : 0,
              py: 1,
              mx: isExpanded ? -1 : 0,
              mb: 0.5,
              alignSelf: 'stretch',
              display: 'flex',
              alignItems: 'center',
              gap: 1.25,
              cursor: 'pointer',
              borderRadius: isExpanded ? 0 : '8px',
              justifyContent: isCompact ? 'center' : 'flex-start',
              outline: 'none',
              '&:hover': { bgcolor: 'var(--bg-2)' },
              '&:focus-visible': {
                boxShadow: 'inset 0 0 0 2px var(--accent)',
              },
              transition: 'background 0.15s',
              flexShrink: 0,
            }}
          >
            {/* AVATAR */}
            <Box sx={{
              width: 28, height: 28, borderRadius: '50%', flexShrink: 0,
              bgcolor: alpha(theme.palette.primary.main, 0.15),
              border: `1.5px solid ${profileOpen ? theme.palette.primary.main : 'var(--rule)'}`,
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              transition: 'border-color 0.15s',
            }}>
              <Typography sx={{ fontSize: 12, fontWeight: 700, color: theme.palette.primary.main, lineHeight: 1 }}>
                {initial}
              </Typography>
            </Box>

            {/* NAME — expanded only */}
            {isExpanded && (
              <Box sx={{ minWidth: 0, flex: 1 }}>
                <Typography sx={{ fontSize: 12, fontWeight: 500, color: 'var(--ink)', lineHeight: 1.3, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {displayName}
                </Typography>
                <Typography sx={{ fontSize: 10, color: 'var(--ink-3)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {user?.email}
                </Typography>
              </Box>
            )}
          </Box>
        </Box>
      )}

      {/* PROFILE POPOVER — target parity: above and left-aligned to trigger */}
      <Popper
        open={profileOpen}
        anchorEl={profileAnchorEl}
        placement="top-start"
        transition
        disablePortal={false}
        popperOptions={{
          strategy: 'fixed',
          modifiers: [
            {
              name: 'offset',
              options: { offset: [0, 8] },
            },
            {
              name: 'flip',
              options: {
                fallbackPlacements: ['top-end', 'right-end'],
              },
            },
            {
              name: 'preventOverflow',
              options: { padding: 8 },
            },
          ],
        }}
        sx={{ zIndex: theme.zIndex.modal + 1 }}
      >
        {({ TransitionProps }) => (
          <Grow
            {...TransitionProps}
            timeout={120}
            style={{ transformOrigin: 'bottom left' }}
          >
            <Paper
              elevation={0}
              sx={{
                width: 272,
                maxWidth: 'calc(100vw - 16px)',
                overflow: 'hidden',
                bgcolor: 'var(--surface)',
                backgroundImage: 'none',
                border: '0.5px solid var(--rule)',
                borderRadius: '14px',
                boxShadow: '0 14px 38px rgba(0, 0, 0, 0.32)',
              }}
            >
              <ClickAwayListener onClickAway={handleProfileClose}>
                <Box
                  id="profile-menu"
                  role="menu"
                  aria-label="Account menu"
                >
                  {/* Target hierarchy uses the account identity as a quiet header. */}
                  <Box
                    sx={{
                      minHeight: 48,
                      px: 2,
                      display: 'flex',
                      flexDirection: 'column',
                      justifyContent: 'center',
                      alignItems: 'flex-start',
                    }}
                  >
                    <Typography
                      noWrap
                      sx={{
                        width: '100%',
                        fontSize: 12,
                        color: 'var(--ink-3)',
                      }}
                    >
                      {user?.email}
                    </Typography>
                    {planLabel && (
                      <Typography
                        noWrap
                        sx={{
                          width: '100%',
                          mt: 0.25,
                          fontSize: 11,
                          fontWeight: 500,
                          color: 'var(--ink-4)',
                        }}
                      >
                        {planLabel}
                      </Typography>
                    )}
                  </Box>

                  <Box sx={{ py: 0.5 }}>
                    <ListItemButton
                      role="menuitem"
                      onClick={handleGetHelp}
                      sx={profileMenuItemSx}
                    >
                      <CircleHelp size={18} strokeWidth={1.75} />
                      <Typography sx={{ fontSize: 14, color: 'inherit' }}>
                        Get help
                      </Typography>
                    </ListItemButton>
                  </Box>

                  <Divider sx={{ mx: 1.5, borderColor: 'var(--rule)' }} />

                  <Box sx={{ py: 0.5 }}>
                    {isOwner && (
                      <ListItemButton
                        role="menuitem"
                        onClick={() => handleProfileNavigate('/settings/billing')}
                        sx={profileMenuItemSx}
                      >
                        <CircleArrowUp size={18} strokeWidth={1.75} />
                        <Typography sx={{ fontSize: 14, color: 'inherit' }}>
                          Upgrade plan
                        </Typography>
                      </ListItemButton>
                    )}

                    <ListItemButton
                      role="menuitem"
                      onClick={() => handleProfileNavigate('/alerts')}
                      sx={profileMenuItemSx}
                    >
                      <Bell size={18} strokeWidth={1.75} />
                      <Typography sx={{ fontSize: 14, color: 'inherit' }}>
                        Alerts
                      </Typography>
                    </ListItemButton>
                  </Box>

                  <Divider sx={{ mx: 1.5, borderColor: 'var(--rule)' }} />

                  <Box sx={{ py: 0.5 }}>
                    {isOwner && (
                    <ListItemButton
                      role="menuitem"
                      onClick={() => {
                        setProfileAnchorEl(null);
                        const background = (location.state as { backgroundLocation?: typeof location } | null)?.backgroundLocation;
                        const inSettings = location.pathname === '/settings' || location.pathname.startsWith('/settings/') || location.pathname.startsWith('/team');
                        navigate('/settings/account', { state: { backgroundLocation: inSettings ? background : location } });
                      }}
                      sx={profileMenuItemSx}
                    >
                      <UserRound size={18} strokeWidth={1.75} />
                      <Typography sx={{ fontSize: 14, color: 'inherit' }}>Account</Typography>
                    </ListItemButton>
                    )}
                    <ListItemButton
                      role="menuitem"
                      onClick={handleLogout}
                      sx={profileMenuItemSx}
                    >
                      <LogOut size={18} strokeWidth={1.75} />
                      <Typography sx={{ fontSize: 14, color: 'inherit' }}>
                        Log out
                      </Typography>
                    </ListItemButton>
                  </Box>
                </Box>
              </ClickAwayListener>
            </Paper>
          </Grow>
        )}
      </Popper>

      {/* COMPACT MODE — submodule hover popover */}
      {isCompact && popoverItem?.children && (
        <Box
          onMouseEnter={() => { if (popoverCloseTimer.current) clearTimeout(popoverCloseTimer.current); }}
          onMouseLeave={() => { popoverCloseTimer.current = setTimeout(() => setPopoverAnchor(null), 100); }}
          sx={{
            position: 'fixed',
            left: 56,
            top: popoverAnchor?.el.getBoundingClientRect().top ?? 0,
            zIndex: 1300,
            bgcolor: 'var(--bg)',
            border: '1px solid var(--rule)',
            borderRadius: '8px',
            boxShadow: '0 4px 16px rgba(0,0,0,0.12)',
            py: 0.5,
            minWidth: 160,
          }}
        >
          <Typography sx={{ fontSize: 10, fontWeight: 600, color: 'var(--ink-4)', textTransform: 'uppercase', letterSpacing: '0.08em', px: 1.5, pt: 0.5, pb: 0.75 }}>
            {popoverItem.title}
          </Typography>
          {/* SECURITY/UX FIX (B6 compact denial parity): a locked submodule must
              never navigate directly — it must go through the SAME denial
              handling (openDenial → UpgradePrompt) expanded mode already uses.
              Reusing renderChild(child) guarantees the two modes can never
              diverge again. */}
          <List disablePadding sx={{ px: 0.5 }} onClick={() => setPopoverAnchor(null)}>
            {popoverItem.children.map((child) => renderChild(child))}
          </List>
        </Box>
      )}

      <UpgradePrompt
        requiredTier={upgradeLegacyTier}
        decision={upgradeDecision ?? undefined}
        mode="modal"
        featureName={upgradeFeature}
        benefits={upgradeBenefits}
        open={upgradeOpen}
        onClose={() => setUpgradeOpen(false)}
      />
    </Box>
  );
};

export default SidenavContent;
