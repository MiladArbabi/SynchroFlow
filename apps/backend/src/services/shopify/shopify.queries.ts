 /**
 * SHOPIFY GRAPHQL QUERIES
 * -----------------------
 * Centralized query definitions.
 *
 * Guarantees:
 * - reuse across services
 * - easier testing and debugging
 * - prevents query drift
 */

const PAGE_INFO_FIELDS = `
pageInfo {
  hasNextPage
  endCursor
}
`;

const CATALOG_VARIANT_FIELDS = `
id
sku
barcode
image {
  url
}
title
price
compareAtPrice
createdAt
updatedAt
inventoryItem {
  id
  unitCost {
    amount
  }
  updatedAt
  requiresShipping
  measurement {
    weight {
      value
      unit
    }
  }
}
`;

const OPENING_INVENTORY_VARIANT_FIELDS = `
id
inventoryQuantity
`;

/**
 * Catalog queries paginate products ($cursor) and nested variants. A product
 * whose first variants page has hasNextPage=true is continued by product
 * identity with the matching *_VARIANTS_QUERY (GH-1262 A2.1).
 */
export const GET_PRODUCTS_QUERY = `
query getProducts($cursor: String) {
  products(first: 50, after: $cursor) {
    edges {
      node {
        id
        title
        vendor
        productType
        status
        updatedAt
        featuredImage {
          url
        }
        totalInventory
        variants(first: 100) {
          edges {
            node {
              ${CATALOG_VARIANT_FIELDS}
            }
          }
          ${PAGE_INFO_FIELDS}
        }
      }
    }
    ${PAGE_INFO_FIELDS}
  }
  shop {
    id
    name
    email
    currencyCode
    timezoneOffset
  }
}
`;

export const GET_PRODUCT_VARIANTS_QUERY = `
query getProductVariants($id: ID!, $cursor: String) {
  product(id: $id) {
    id
    variants(first: 100, after: $cursor) {
      edges {
        node {
          ${CATALOG_VARIANT_FIELDS}
        }
      }
      ${PAGE_INFO_FIELDS}
    }
  }
}
`;

/**
 * One product by identity, with the same product and variant fields as
 * GET_PRODUCTS_QUERY (GH-1262 A2.2 B1 reconciliation). Further variant pages
 * continue through GET_PRODUCT_VARIANTS_QUERY.
 */
export const GET_PRODUCT_QUERY = `
query getProduct($id: ID!) {
  product(id: $id) {
    id
    title
    vendor
    productType
    status
    updatedAt
    featuredImage {
      url
    }
    totalInventory
    variants(first: 100) {
      edges {
        node {
          ${CATALOG_VARIANT_FIELDS}
        }
      }
      ${PAGE_INFO_FIELDS}
    }
  }
}
`;

export const GET_OPENING_INVENTORY_PRODUCTS_QUERY = `
query getOpeningInventoryProducts($cursor: String) {
  products(first: 50, after: $cursor) {
    edges {
      node {
        id
        variants(first: 100) {
          edges {
            node {
              ${OPENING_INVENTORY_VARIANT_FIELDS}
            }
          }
          ${PAGE_INFO_FIELDS}
        }
      }
    }
    ${PAGE_INFO_FIELDS}
  }
}
`;

export const GET_OPENING_INVENTORY_VARIANTS_QUERY = `
query getOpeningInventoryVariants($id: ID!, $cursor: String) {
  product(id: $id) {
    id
    variants(first: 100, after: $cursor) {
      edges {
        node {
          ${OPENING_INVENTORY_VARIANT_FIELDS}
        }
      }
      ${PAGE_INFO_FIELDS}
    }
  }
}
`;

export const GET_ORDERS_QUERY = `
query getOrders($cursor: String) {
  orders(
    first: 50
    after: $cursor
    sortKey: CREATED_AT
    reverse: false
  ) {
    edges {
      node {
        id
        name
        createdAt
        updatedAt
        processedAt
        subtotalPriceSet { shopMoney { amount } }
        totalTaxSet { shopMoney { amount } }
        totalPriceSet {
          shopMoney { amount currencyCode }
        }
        currencyCode
        sourceName
        displayFulfillmentStatus
        displayFinancialStatus
        customer {
          id
        }
        shippingAddress {
          name
          address1
          address2
          city
          zip
          phone
          provinceCode
          countryCode
        }
        lineItems(first: 20) {
          edges {
            node {
              id
              quantity
              sku
              product { id }
              variant { id sku }
              originalUnitPriceSet { shopMoney { amount } }
              discountedUnitPriceSet { shopMoney { amount } }
              discountAllocations { allocatedAmountSet { shopMoney { amount } } }
              originalTotalSet { shopMoney { amount } }
            }
          }
          pageInfo { hasNextPage }
        }
      }
    }
    pageInfo {
      hasNextPage
      endCursor
    }
  }
}
`;

/**
 * AMD-2 — present financial figures for bulk order synchronization. Separate, like the delivery query below, so the
 * bulk order query keeps its cost.
 */
/**
 * Every line of one order, for an order whose first line page in GET_ORDERS_QUERY or in the identity guard was
 * not the last. Asks for every line field either of them does.
 */
export const GET_ORDER_LINES_QUERY = `
query getOrderLines($id: ID!, $cursor: String) {
  order(id: $id) {
    updatedAt
    lineItems(first: 100, after: $cursor) {
      edges {
        node {
          id
          title
          quantity
          sku
          product { id }
          variant { id sku }
          originalUnitPriceSet { shopMoney { amount } }
          discountedUnitPriceSet { shopMoney { amount } }
          discountAllocations { allocatedAmountSet { shopMoney { amount } } }
          originalTotalSet { shopMoney { amount } }
          discountedTotalSet { shopMoney { amount } }
        }
      }
      pageInfo { hasNextPage endCursor }
    }
  }
}
`;

export const GET_ORDER_FINANCIALS_QUERY = `
query getOrderFinancials($cursor: String) {
  orders(first: 25, after: $cursor, sortKey: CREATED_AT, reverse: false) {
    edges {
      node {
        id
        updatedAt
        currencyCode
        displayFinancialStatus
        currentTotalPriceSet { shopMoney { amount currencyCode } }
        currentSubtotalPriceSet { shopMoney { amount currencyCode } }
        currentTotalTaxSet { shopMoney { amount currencyCode } }
        totalReceivedSet { shopMoney { amount currencyCode } }
        totalRefundedSet { shopMoney { amount currencyCode } }
        netPaymentSet { shopMoney { amount currencyCode } }
        totalOutstandingSet { shopMoney { amount currencyCode } }
      }
    }
    pageInfo { hasNextPage endCursor }
  }
}
`;

/**
 * SF-SHIP-S3 C01 — customer delivery commitments for bulk order synchronization. A separate, small query so the
 * bulk order query (and its cost) is unchanged; fields are the ones verified for the order snapshot (2026-04).
 */
export const GET_ORDER_DELIVERY_QUERY = `
query getOrderDelivery($cursor: String) {
  orders(first: 25, after: $cursor, sortKey: CREATED_AT, reverse: false) {
    edges {
      node {
        id
        updatedAt
        shippingLines(first: 5) {
          edges { node { title code source carrierIdentifier deliveryCategory isRemoved originalPriceSet { shopMoney { amount currencyCode } } } }
          pageInfo { hasNextPage }
        }
        fulfillmentOrders(first: 5) {
          edges { node { deliveryMethod { methodType serviceCode presentedName minDeliveryDateTime maxDeliveryDateTime } } }
          pageInfo { hasNextPage }
        }
      }
    }
    pageInfo { hasNextPage endCursor }
  }
}
`;

/**
 * Authoritative order snapshot for amendment reconciliation.
 * Preserve original and current commercial quantities.
 * Never infer physical custody from commercial quantities.
 */
export const GET_ORDER_SNAPSHOT_QUERY = `
query getOrderSnapshot($id: ID!, $cursor: String) {
  order(id: $id) {
    id
    name
    createdAt
    updatedAt
    processedAt
    cancelledAt
    currencyCode
    sourceName
    displayFulfillmentStatus
    displayFinancialStatus
    subtotalPriceSet { shopMoney { amount } }
    totalTaxSet { shopMoney { amount } }
    totalPriceSet { shopMoney { amount currencyCode } }
    currentSubtotalPriceSet { shopMoney { amount currencyCode } }
    currentTotalTaxSet { shopMoney { amount currencyCode } }
    currentTotalPriceSet { shopMoney { amount currencyCode } }
    currentTotalDiscountsSet { shopMoney { amount currencyCode } }
    totalReceivedSet { shopMoney { amount currencyCode } }
    totalRefundedSet { shopMoney { amount currencyCode } }
    netPaymentSet { shopMoney { amount currencyCode } }
    totalOutstandingSet { shopMoney { amount currencyCode } }
    customer { id }
    shippingAddress {
      name
      address1
      address2
      city
      zip
      phone
      provinceCode
      countryCode
    }
    shippingLines(first: 10) {
      edges {
        node {
          title
          code
          source
          carrierIdentifier
          deliveryCategory
          isRemoved
          originalPriceSet { shopMoney { amount currencyCode } }
        }
      }
      pageInfo { hasNextPage }
    }
    fulfillmentOrders(first: 10) {
      edges {
        node {
          deliveryMethod {
            methodType
            serviceCode
            presentedName
            minDeliveryDateTime
            maxDeliveryDateTime
          }
        }
      }
      pageInfo { hasNextPage }
    }
    lineItems(first: 100, after: $cursor) {
      edges {
        node {
          id
          title
          quantity
          currentQuantity
          unfulfilledQuantity
          sku
          product { id }
          variant { id sku }
          originalUnitPriceSet { shopMoney { amount } }
          discountedUnitPriceSet { shopMoney { amount } }
          originalTotalSet { shopMoney { amount } }
          discountedTotalSet { shopMoney { amount } }
          totalDiscountSet { shopMoney { amount } }
        }
      }
      ${PAGE_INFO_FIELDS}
    }
  }
}
`;

/**
 * Commercial change evidence.
 * Preserve edit, refund and return agreements separately.
 * Both agreements and their sales require complete pagination.
 */
export const GET_ORDER_AGREEMENT_PAGE_QUERY = `
query getOrderAgreementPage(
  $id: ID!,
  $agreementCursor: String,
  $salesCursor: String
) {
  order(id: $id) {
    id
    updatedAt
    agreements(first: 1, after: $agreementCursor) {
      edges {
        cursor
        node {
          __typename
          id
          reason
          happenedAt
          ... on RefundAgreement {
            refund { id }
          }
          sales(first: 100, after: $salesCursor) {
            edges {
              node {
                __typename
                id
                actionType
                lineType
                quantity
                totalAmount {
                  shopMoney { amount currencyCode }
                }
                totalTaxAmount {
                  shopMoney { amount currencyCode }
                }
                totalDiscountAmountBeforeTaxes {
                  shopMoney { amount currencyCode }
                }
                totalDiscountAmountAfterTaxes {
                  shopMoney { amount currencyCode }
                }
                ... on ProductSale {
                  lineItem { id }
                }
              }
            }
            ${PAGE_INFO_FIELDS}
          }
        }
      }
      ${PAGE_INFO_FIELDS}
    }
  }
}
`;

/** AMD-2 recovery: what each refund returned, and each line's exact price after every discount. */
export const GET_ORDER_FINANCIAL_RECOVERY_QUERY = `
query getOrderFinancialRecovery($id: ID!) {
  order(id: $id) {
    id
    updatedAt
    refunds(first: 50) {
      id
      transactions(first: 20) {
        edges { node { kind status amountSet { shopMoney { amount currencyCode } } } }
        pageInfo { hasNextPage }
      }
    }
    lineItems(first: 100) {
      edges {
        node {
          id
          quantity
          originalTotalSet { shopMoney { amount currencyCode } }
          discountAllocations { allocatedAmountSet { shopMoney { amount currencyCode } } }
        }
      }
      pageInfo { hasNextPage }
    }
  }
}
`;
