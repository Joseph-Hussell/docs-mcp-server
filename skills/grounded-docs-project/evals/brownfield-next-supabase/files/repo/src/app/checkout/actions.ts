"use server";

import Stripe from "stripe";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY ?? "");

const CheckoutInput = z.object({
  priceId: z.string().min(1),
  quantity: z.number().int().positive(),
});

export async function startCheckout(raw: unknown) {
  const input = CheckoutInput.parse(raw);
  const supabase = await createClient();
  const { data: user } = await supabase.auth.getUser();
  const session = await stripe.checkout.sessions.create({
    mode: "payment",
    line_items: [{ price: input.priceId, quantity: input.quantity }],
    customer_email: user.user?.email,
    success_url: "/checkout/done",
  });
  return session.url;
}
