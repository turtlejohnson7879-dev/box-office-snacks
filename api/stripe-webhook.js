module.exports.config = {
  api: {
    bodyParser: false,
  },
};
const Stripe = require("stripe");
const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);

module.exports = async (req, res) => {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  const signature = req.headers["stripe-signature"];

  try {
   const chunks = [];

for await (const chunk of req) {
  chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
}

const rawBody = Buffer.concat(chunks);

  let event;

try {
  event = stripe.webhooks.constructEvent(
    rawBody,
    signature,
    process.env.STRIPE_WEBHOOK_SECRET_SANDBOX
  );
} catch (sandboxError) {
console.error("Sandbox webhook error:", sandboxError.message); 
  event = stripe.webhooks.constructEvent(
    rawBody,
    signature,
    process.env.STRIPE_WEBHOOK_SECRET
  );
}
    

 if (
  event.type === "checkout.session.completed" ||
  event.type === "checkout.session.async_payment_succeeded"
) {
  const session = event.data.object;
  const metadata = session.metadata || {};

if (
  event.livemode === false &&
  metadata.purpose === "shirt_sandbox_test"
) {
  console.log("T-SHIRT TEST PAYMENT - NO FULFILLMENT");
  return res.status(200).json({ received: true });
}

  const shipping =
    session.collected_information?.shipping_details ||
    session.shipping_details;

  const address = shipping?.address || {};

  const normalize = value =>
    String(value || "").trim().toLowerCase();

  const mismatch =
    metadata.fulfillment !== "Local pickup" &&
    (
      !metadata.shipping_zip ||
      !address.postal_code ||
      normalize(metadata.shipping_street) !== normalize(address.line1) ||
      normalize(metadata.shipping_city) !== normalize(address.city) ||
      normalize(metadata.shipping_state) !== normalize(address.state) ||
      normalize(metadata.shipping_zip) !== normalize(address.postal_code)
    );

  if (mismatch) {
    console.warn("SHIPPING ADDRESS MISMATCH - REVIEW ORDER", {
      id: session.id
    });
  } else if (session.payment_status === "paid") {
    console.log("PAID ORDER:", {
      id: session.id,
      amount_total: session.amount_total,
      payment_status: session.payment_status
    });
  }
}

    return res.status(200).json({ received: true });
  } catch (error) {
    console.error("Webhook error:", error.message);

    res.statusCode = 400;
res.setHeader("Content-Type", "application/json");
return res.end(JSON.stringify({ error: "Webhook signature verification failed" }));
  }
};
