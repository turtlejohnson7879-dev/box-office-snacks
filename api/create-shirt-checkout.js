const { timingSafeEqual } = require("node:crypto");

const prices = {
  S: 2999,
  M: 2999,
  L: 2999,
  XL: 2999,
  "2XL": 3499,
  "3XL": 3499
};

module.exports = async (req, res) => {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  if (process.env.SHIRT_PREVIEW_ENABLED !== "true") {
    return res.status(503).json({ error: "T-shirt checkout coming soon" });
  }

  try {
    const { items, shippingAddress, action, testAccessCode } = req.body || {};
    const testPayment = action === "test-payment";
const livePayment = action === "live-payment";

if (livePayment && process.env.SHIRT_LIVE_CHECKOUT_ENABLED !== "true") {
  return res.status(503).json({ error: "Live checkout is disabled" });
}
    if (testPayment) {
      const expected = process.env.SHIRT_TEST_CHECKOUT_TOKEN || "";
      if (process.env.SHIRT_TEST_PAYMENTS_ENABLED !== "true" || expected.length < 24) {
        return res.status(503).json({ error: "Test payments are disabled" });
      }
      const supplied = Buffer.from(typeof testAccessCode === "string" ? testAccessCode : "");
      const secret = Buffer.from(expected);
      if (supplied.length !== secret.length || !timingSafeEqual(supplied, secret)) {
        return res.status(403).json({ error: "Test access denied" });
      }
    }

    if (!Array.isArray(items) || !items.length || items.length > 10) {
      return res.status(400).json({ error: "Invalid cart" });
    }

    let subtotal = 0;
    let quantity = 0;
    const lineItems = [];

    for (const item of items) {
      if (!item || !Object.hasOwn(prices, item.size) ||
          !Number.isInteger(item.qty) || item.qty < 1 || item.qty > 10) {
        return res.status(400).json({ error: "Invalid shirt selection" });
      }
      const amount = prices[item.size] * item.qty;
      subtotal += amount;
      quantity += item.qty;
      lineItems.push({
        amount,
        quantity: item.qty,
        reference: String(lineItems.length + 1),
        tax_code: "txcd_30011000",
        tax_behavior: "exclusive"
      });
    }

    if (quantity > 10) {
      return res.status(400).json({ error: "Maximum 10 shirts per preview order" });
    }
    if (testPayment && quantity !== 1) {
      return res.status(400).json({ error: "Test payments currently support one shirt only" });
    }

    const address = shippingAddress || {};
    const match = String(address.cityStateZip || "")
      .match(/^(.+?),?\s+([A-Z]{2})\s+(\d{5}(?:-\d{4})?)$/i);

    if (!match || !address.address || !address.name) {
      return res.status(400).json({ error: "Please enter a complete shipping address" });
    }

    const delivery = {
      name: address.name,
      street1: address.address,
      city: match[1].replace(/,$/, "").trim(),
      state: match[2].toUpperCase(),
      zip: match[3],
      country: "US"
    };

    const profiles = JSON.parse(process.env.SHIRT_PACKAGE_PROFILES || "{}");
    const parcel = profiles[quantity];
    if (!parcel || !["length", "width", "height", "weight"]
        .every(key => Number.isFinite(Number(parcel[key])) && Number(parcel[key]) > 0)) {
      return res.status(503).json({ error: "Shirt shipping measurements not configured" });
    }

    const shippoKey = process.env.SHIRT_SHIPPO_TEST_TOKEN;
    const stripeKey = process.env.SHIRT_STRIPE_TEST_KEY;
    if (!shippoKey?.startsWith("shippo_test_") ||
        !(stripeKey?.startsWith("sk_test_") || stripeKey?.startsWith("rk_test_"))) {
      return res.status(503).json({ error: "Test shipping and tax accounts not configured" });
    }

    const origin = JSON.parse(process.env.SHIRT_SHIP_FROM || "{}");
    if (!origin.street1 || !origin.city || !origin.state || !origin.zip || origin.country !== "US") {
      return res.status(503).json({ error: "Shipping origin not configured" });
    }

    const response = await fetch("https://api.goshippo.com/shipments/", {
      method: "POST",
      headers: {
        Authorization: "ShippoToken " + shippoKey,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        address_from: origin,
        address_to: delivery,
        parcels: [{
          length: String(parcel.length),
          width: String(parcel.width),
          height: String(parcel.height),
          weight: String(parcel.weight),
          distance_unit: "in",
          mass_unit: "lb"
        }],
        async: false
      })
    });
    if (!response.ok) throw new Error("Shipping request failed");

    const shipment = await response.json();
    const rates = (shipment.rates || []).filter(rate =>
      rate.provider === "UPS" && rate.servicelevel?.token === "ups_ground" &&
      rate.currency === "USD" && Number(rate.amount) > 0
    );
    rates.sort((a, b) => Number(a.amount) - Number(b.amount));
    if (!rates.length) {
      return res.status(400).json({ error: "UPS Ground shipping unavailable" });
    }

    const shipping = Math.round(Number(rates[0].amount) * 100);
    const stripe = require("stripe")(stripeKey);
    const tax = await stripe.tax.calculations.create({
      currency: "usd",
      line_items: lineItems,
      customer_details: {
        address: {
          line1: delivery.street1,
          city: delivery.city,
          state: delivery.state,
          postal_code: delivery.zip,
          country: "US"
        },
        address_source: "shipping"
      },
      shipping_cost: {
        amount: shipping,
        tax_behavior: "exclusive",
        tax_code: "txcd_92010001"
      }
    });

    if (testPayment) {
      // Sandbox payment smoke test only. Never fulfill or file taxes from this session.
      const salesTax = tax.tax_amount_exclusive;
      if (tax.livemode !== false || !Number.isSafeInteger(shipping) || shipping <= 0 ||
          !Number.isSafeInteger(salesTax) || salesTax < 0 ||
          tax.amount_total !== subtotal + shipping + salesTax) {
        throw new Error("Invalid sandbox quote");
      }

      const checkoutItem = (name, amount, qty = 1) => ({
        price_data: {
          currency: "usd",
          product_data: { name },
          unit_amount: amount
        },
        quantity: qty
      });
      const checkoutItems = items.map(item =>
        checkoutItem("TEST - Box Office Snacks T-shirt - " + item.size, prices[item.size], item.qty)
      );
      checkoutItems.push(checkoutItem("TEST - UPS Ground estimate", shipping));
      if (salesTax > 0) {
        checkoutItems.push(checkoutItem("TEST - Sales tax estimate", salesTax));
      }

      const session = await stripe.checkout.sessions.create({
        mode: "payment",
        payment_method_types: ["card"],
        automatic_tax: { enabled: false },
        line_items: checkoutItems,
        success_url: "https://www.boxofficesnacks.com/shirts.html?test_payment_return=1#shirt-cart",
        cancel_url: "https://www.boxofficesnacks.com/shirts.html?test_payment_cancelled=1#shirt-cart",
        metadata: { purpose: "shirt_sandbox_test", fulfillment: "none" },
        payment_intent_data: {
          metadata: { purpose: "shirt_sandbox_test", fulfillment: "none" }
        }
      });
      if (session.livemode !== false || !session.id?.startsWith("cs_test_") ||
          !session.url || session.amount_total !== tax.amount_total || session.currency !== "usd") {
        throw new Error("Invalid sandbox checkout session");
      }
      const diagnosticUrl = new URL(session.url);
console.log("Stripe URL diagnostic", {
  origin: diagnosticUrl.origin,
  pathShape: diagnosticUrl.pathname.split("/").map(p => ["", "c", "pay"].includes(p) ? p : p.startsWith("cs_test_") ? "cs_test_REDACTED" : "REDACTED").join("/")
});
      return res.status(200).json({
        preview: true,
        testMode: true,
        subtotal,
        shipping,
        salesTax,
        total: tax.amount_total,
        checkoutEnabled: false,
        testCheckoutEnabled: true,
        testCheckoutUrl: session.url
      });
    }

    return res.status(200).json({
      preview: true,
      testMode: true,
      subtotal,
      shipping,
      salesTax: tax.tax_amount_exclusive,
      total: tax.amount_total,
      checkoutEnabled: false
    });
  } catch (error) {
    console.error("Shirt preview calculation failed", error.type || error.name,
      error.code, error.statusCode, error.message === "Shipping request failed" ? "Shippo" : "");
    return res.status(500).json({ error: "Unable to calculate shipping and tax" });
  }
};
