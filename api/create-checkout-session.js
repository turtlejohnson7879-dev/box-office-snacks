const stripe = require("stripe")(process.env.STRIPE_SECRET_KEY);

module.exports = async (req, res) => {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  try {
   const { packageName, friendsCode, order, shippingAddress } = req.body;

    const packages = {
      "Solo Scene": { name: "Solo Scene", price: 5000 },
      "Dynamic Duo": { name: "Dynamic Duo", price: 8000 },
      "Date Night Bucket": { name: "Date Night Bucket", price: 8000 },
  
"Christmas Solo Scene Special Edition": {
  name: "Christmas Solo Scene Special Edition",
  price: 5999,
},

"Halloween Special Edition": {
  name: "Halloween Special Edition",
  price: 5999,
},

"Valentine's Special Edition": {
  name: "Valentine's Special Edition",
  price: 5999,
},





   
    };

    const selected = packages[packageName];

    if (!selected) {
      return res.status(400).json({ error: "Invalid package" });
    }

    const isFriendsOrder = Boolean(
      process.env.FRIENDS_PICKUP_CODE &&
      typeof friendsCode === "string" &&
      friendsCode === process.env.FRIENDS_PICKUP_CODE
    );

  
let shippingAmount = 0;
let deliveryAddress = null;

if (!isFriendsOrder) {
  const address = shippingAddress || {};
  const match = String(address.cityStateZip || "")
    .match(/^(.+?),?\s+([A-Z]{2})\s+(\d{5}(?:-\d{4})?)$/i);

  if (!match || !address.address || !address.name) {
    return res.status(400).json({
      error: "Please enter a complete shipping address."
    });
  }

  deliveryAddress = {
    name: address.name,
    street1: address.address,
    city: match[1].replace(/,$/, "").trim(),
    state: match[2].toUpperCase(),
    zip: match[3],
    country: "US"
  };

  const weight = ["Dynamic Duo", "Date Night Bucket"]
    .includes(selected.name) ? "7" : "5.5";

  const response = await fetch(
    "https://api.goshippo.com/shipments/",
    {
      method: "POST",
      headers: {
        Authorization: "ShippoToken " + process.env.SHIPPO_API_TOKEN,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        address_from: {
          name: "Box Office Snacks",
          street1: "3424 Terrell St",
          city: "Dallas",
          state: "TX",
          zip: "75223",
          country: "US"
        },
        address_to: deliveryAddress,
        parcels: [{
          length: "12",
          width: "12",
          height: "12",
          distance_unit: "in",
          weight: weight,
          mass_unit: "lb"
        }],
        async: false
      })
    }
  );

  const shipment = await response.json();

  if (!response.ok) {
    throw new Error("Shippo shipping request failed");
  }

  const rates = (shipment.rates || []).filter(rate =>
    rate.provider === "UPS" &&
    rate.servicelevel?.token === "ups_ground" &&
    rate.currency === "USD" &&
    Number(rate.amount) > 0
  );

  rates.sort((a, b) => Number(a.amount) - Number(b.amount));

  if (!rates.length) {
    return res.status(400).json({
      error: "UPS Ground shipping is unavailable for this address."
    });
  }

  shippingAmount = Math.round(Number(rates[0].amount) * 100);
}

const shippingOptions = [{
  shipping_rate_data: {
    type: "fixed_amount",
    tax_behavior: "exclusive",
    fixed_amount: {
      amount: shippingAmount,
      currency: "usd"
    },
    display_name: isFriendsOrder
      ? "Family & Friends Local Pickup - FREE"
      : "UPS Ground"
  }
}];


    const metadata = {
      package: selected.name,
      fulfillment: isFriendsOrder ? "Local pickup" : "Shipping",
      selections_received: order ? "yes" : "no",
      packing_version: "1",
    };
if (deliveryAddress) {
  metadata.shipping_name = deliveryAddress.name;
  metadata.shipping_street = deliveryAddress.street1;
  metadata.shipping_city = deliveryAddress.city;
  metadata.shipping_state = deliveryAddress.state;
  metadata.shipping_zip = deliveryAddress.zip;
  metadata.shipping_country = deliveryAddress.country;
}
    if (order) {
      const limits = {
        snacks: 48,
        drinks: 4,
        shirts: 4,
        popcorns: 2,
      };

      for (const [field, limit] of Object.entries(limits)) {
        const items = order[field] || [];

        if (
          !Array.isArray(items) ||
          items.length > limit ||
          items.some(item =>
            typeof item !== "string" || item.length > 80
          )
        ) {
          return res.status(400).json({
            error: "Invalid order selections",
          });
        }

        if (field === "snacks") {
          for (let i = 0; i < items.length; i += 5) {
            const key =
              "snacks_" + String(i / 5 + 1).padStart(2, "0");

            metadata[key] = JSON.stringify(items.slice(i, i + 5));
          }

          metadata.snack_count = String(items.length);
        } else {
          metadata[field] = JSON.stringify(items);
        }
      }

      for (const field of ["theme", "bubbly"]) {
        if (order[field] !== undefined) {
          if (
            typeof order[field] !== "string" ||
            order[field].length > 80
          ) {
            return res.status(400).json({
              error: "Invalid order selections",
            });
          }

          metadata[field] = order[field];
        }
      }
    }

    const people = {
      "Solo Scene": 1,
      "Dynamic Duo": 2,
      "Date Night Bucket": 2,
"Christmas Solo Scene Special Edition": 1,
"Halloween Special Edition": 1,
"Valentine's Special Edition": 1,
    }[selected.name];

    metadata.candy_cups = String(people);

    if (selected.name === "Date Night Bucket") {
      metadata.included =
        "2 wine glasses; His & Hers trivia card set; " +
        "2 keepsake tickets; LED candle and rose petals";
    }

    const session = await stripe.checkout.sessions.create({
     mode: "payment",
automatic_tax: { enabled: true },
      metadata,
      payment_intent_data: { metadata },

      line_items: [{
        price_data: {
          currency: "usd",
          product_data: { name: selected.name },
         unit_amount: selected.price,
tax_behavior: "exclusive",
        },
        quantity: 1,
      }],

      shipping_address_collection: {
        allowed_countries: ["US"],
      },

      shipping_options: shippingOptions,

      success_url: `${req.headers.origin}/?payment=success`,
      cancel_url: `${req.headers.origin}/?payment=cancelled`,
    });

    return res.status(200).json({ url: session.url });
  } catch (error) {
    console.error(error);

    return res.status(500).json({
      error: "Unable to create checkout session",
    });
  }
};
