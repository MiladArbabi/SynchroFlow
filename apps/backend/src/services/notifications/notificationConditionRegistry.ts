export type NotificationConditionKey =
  | 'orders_cannot_be_fulfilled'
  | 'not_enough_stock_to_fulfill_orders'
  | 'privacy_review_required'
  | 'trial_reminder';

export type NotificationConditionUrgency =
  | 'critical'
  | 'important'
  | 'informational';

export type NotificationConditionDefinition = Readonly<{
  key: NotificationConditionKey;
  area: 'fulfillment' | 'inventory' | 'settings';
  merchantLabel: string;
  urgency: NotificationConditionUrgency;
  defaultEnabled: boolean;
  criticalInAppProtection: boolean;
  action: Readonly<{
    route: string;
    label: string;
  }>;
}>;

const DEFINITIONS = Object.freeze({
  trial_reminder: Object.freeze({
    key: 'trial_reminder',
    area: 'settings',
    merchantLabel: 'Growth trial reminder',
    urgency: 'important',
    defaultEnabled: true,
    criticalInAppProtection: false,
    action: Object.freeze({
      route: '/settings/billing',
      label: 'View plans',
    }),
  } satisfies NotificationConditionDefinition),
  orders_cannot_be_fulfilled: Object.freeze({
    key: 'orders_cannot_be_fulfilled',
    area: 'fulfillment',
    merchantLabel: 'Orders cannot be fulfilled',
    urgency: 'critical',
    defaultEnabled: true,
    criticalInAppProtection: true,
    action: Object.freeze({
      route: '/orders',
      label: 'Review orders',
    }),
  } satisfies NotificationConditionDefinition),
  privacy_review_required: Object.freeze({
    key: 'privacy_review_required',
    area: 'settings',
    merchantLabel: 'Privacy request needs review',
    urgency: 'critical',
    defaultEnabled: true,
    criticalInAppProtection: true,
    action: Object.freeze({
      route: '/settings/connections?connection=shopify&tab=privacy',
      label: 'Review privacy request',
    }),
  } satisfies NotificationConditionDefinition),
  not_enough_stock_to_fulfill_orders: Object.freeze({
    key: 'not_enough_stock_to_fulfill_orders',
    area: 'inventory',
    merchantLabel: 'Not enough stock to fulfill orders',
    urgency: 'important',
    defaultEnabled: true,
    criticalInAppProtection: false,
    action: Object.freeze({
      route: '/orders/flow?constraint=inventory',
      label: 'Resolve stockouts',
    }),
  } satisfies NotificationConditionDefinition),
});

function cloneDefinition(
  definition: NotificationConditionDefinition,
): NotificationConditionDefinition {
  return Object.freeze({
    ...definition,
    action: Object.freeze({ ...definition.action }),
  });
}

export function listNotificationConditions(): NotificationConditionDefinition[] {
  return Object.values(DEFINITIONS).map(cloneDefinition);
}

export function getNotificationCondition(
  conditionKey: string,
): NotificationConditionDefinition | null {
  const definition = DEFINITIONS[conditionKey as NotificationConditionKey];
  return definition ? cloneDefinition(definition) : null;
}
