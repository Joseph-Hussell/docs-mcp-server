import { PrismaClient } from "@prisma/client";
import Fastify from "fastify";
import Stripe from "stripe";

const app = Fastify({ logger: true });
const prisma = new PrismaClient();
const stripe = new Stripe(process.env.STRIPE_SECRET_KEY ?? "");

app.post("/orders/:id/refund", async (request) => {
  const { id } = request.params as { id: string };
  const order = await prisma.order.findUniqueOrThrow({ where: { id } });
  await stripe.refunds.create({ payment_intent: order.paymentIntentId });
  return prisma.order.update({ where: { id }, data: { status: "refunded" } });
});

await app.listen({ port: 3000 });
