// What the workspace publishes: its events, where they go, and its audiences.
import type { Config } from "@olanva/config";
import { webhookUrl } from "./stage.ts";

export function leadsPlan(c: Config) {
  c.plan = {
    "*": { unplanned: "flag" },
    "Lead Created": { conversion: true, properties: { type: "object", properties: { form: { type: "string" } } } },
    "Lead Qualified": {},
    "Heard About Us": {},
    "WhatsApp Opened": {},
    "Deal Won": {
      conversion: true,
      properties: {
        type: "object",
        required: ["value"],
        properties: { deal_id: { type: "string" }, value: { type: "number" }, currency: { type: "string" } },
      },
    },
  };
  c.destinations = {
    events: {
      module: "webhook",
      settings: { url: webhookUrl, headers: {} },
      purposes: ["analytics"],
      enabled: true,
    },
  };
  c.consent = {
    purposes: ["analytics", "marketing", "personalization"],
    adapter: { adapter: "api" },
    gpc: { deny: ["marketing"] },
  };
  c.audiences = {
    "open-leads": {
      name: "Leads not won yet",
      rule: { all: [{ event: "Lead Created", days: 60 }, { not: { event: "Deal Won", days: 60 } }] },
      destinations: [],
    },
    customers: { name: "Customers", rule: { event: "Deal Won", days: 90 }, destinations: [] },
  };
}

export function shopPlan(c: Config) {
  c.plan = {
    "*": { unplanned: "flag" },
    "Product Viewed": {
      properties: {
        type: "object",
        required: ["product_id", "price"],
        properties: { product_id: { type: "string" }, category: { type: "string" }, price: { type: "number" } },
      },
    },
    "Product Added": {
      properties: {
        type: "object",
        required: ["product_id"],
        properties: { product_id: { type: "string" }, price: { type: "number" }, quantity: { type: "integer" } },
      },
    },
    "Checkout Started": { properties: { type: "object", properties: { value: { type: "number" } } } },
    "Order Completed": {
      conversion: true,
      properties: {
        type: "object",
        required: ["order_id", "value"],
        properties: {
          order_id: { type: "string" },
          value: { type: "number" },
          currency: { type: "string" },
          category: { type: "string" },
        },
      },
    },
    "Signed Up": {},
    "Heard About Us": {},
    "WhatsApp Opened": {},
    "Order Refunded": {},
  };
  c.destinations = {
    events: {
      module: "webhook",
      settings: { url: webhookUrl, headers: {} },
      purposes: ["analytics"],
      enabled: true,
    },
    warehouse: {
      module: "postgres",
      connection: "warehouse",
      settings: { schema: "olanva" },
      purposes: [],
      enabled: true,
    },
  };
  c.consent = {
    purposes: ["analytics", "marketing", "personalization"],
    adapter: { adapter: "api" },
    gpc: { deny: ["marketing"] },
  };
  c.rollups = { "Order Completed": ["category"] };
  c.audiences = {
    "repeat-buyers": {
      name: "Bought twice or more",
      rule: { event: "Order Completed", days: 60, count: { atLeast: 2 } },
      destinations: [],
    },
    lapsed: {
      name: "Lapsed buyers",
      rule: { all: [{ event: "Order Completed", days: 60 }, { not: { event: "Order Completed", days: 21 } }] },
      destinations: [],
    },
    "cart-left": {
      name: "Left a cart this week",
      rule: { all: [{ event: "Product Added", days: 7 }, { not: { event: "Order Completed", days: 7 } }] },
      destinations: [],
    },
    "plant-people": {
      name: "Plant buyers",
      rule: { event: "Order Completed", days: 60, where: { category: "plants" } },
      destinations: [],
    },
    newsletter: {
      name: "Newsletter readers",
      rule: { trait: "newsletter", op: "equals", value: true },
      destinations: [],
    },
  };
}

// Halfway, the team adds two audiences and a trait from the warehouse.
export function laterPlan(c: Config) {
  c.traitQueries = {
    ltv: {
      warehouse: "warehouse",
      sql: "select user_id, sum(value) as lifetime_value, count(*) as orders from olanva.order_completed group by user_id",
      match: "user_id",
      every: "1d",
    },
  };
  c.audiences["big-spenders"] = {
    name: "Spent over $150",
    rule: { event: "Order Completed", days: 60, valueSum: { over: 150 } },
    destinations: [],
  };
  c.audiences["vip"] = {
    name: "VIPs",
    rule: { any: [{ trait: "lifetime_value", op: "gte", value: 200 }, { audience: "repeat-buyers" }] },
    destinations: [],
  };
}
